"""Parent-entry persistent relay state, 9-cell reconciliation, and key rotation."""

from __future__ import annotations

import secrets
import time
from dataclasses import dataclass, field
from typing import Any

from .e2ee import decode_psk, encode_psk

TOMB_RETENTION_SECONDS = 90 * 24 * 3600


@dataclass
class ReconcileResult:
    """Actions produced by reconciling local state, HA subentries, and relay snapshot."""

    delete_subentries: list[str] = field(default_factory=list)
    create_subentries: list[dict[str, Any]] = field(default_factory=list)
    pending_revocations: list[str] = field(default_factory=list)
    repairs: dict[str, str] = field(default_factory=dict)
    state_changed: bool = False


class RelayStateManager:
    """In-memory + serializable state machine stored in the parent config entry's Store.

    Invariant: `known` and `tombs` are strictly mutually exclusive.
    Tombstones always take precedence over pending pairings, subentries, and remote lists.
    """

    def __init__(self, initial: dict[str, Any] | None = None) -> None:
        raw = initial if isinstance(initial, dict) else {}
        self.known: dict[str, dict[str, Any]] = {
            k: dict(v) for k, v in (raw.get("known") or {}).items() if isinstance(v, dict)
        }
        self.tombs: dict[str, dict[str, Any]] = {
            k: dict(v) for k, v in (raw.get("tombs") or {}).items() if isinstance(v, dict)
        }
        self.pending: dict[str, dict[str, Any]] = {
            k: dict(v) for k, v in (raw.get("pending") or {}).items() if isinstance(v, dict)
        }
        self.rotations: dict[str, dict[str, Any]] = {
            k: dict(v) for k, v in (raw.get("rotations") or {}).items() if isinstance(v, dict)
        }
        self.repairs: dict[str, str] = {
            k: str(v) for k, v in (raw.get("repairs") or {}).items()
        }
        # Enforce invariant on load: tombs win if both somehow exist.
        for bid in list(self.tombs):
            self.known.pop(bid, None)

        self.synced: bool = False

    def to_dict(self) -> dict[str, Any]:
        return {
            "known": self.known,
            "tombs": self.tombs,
            "pending": self.pending,
            "rotations": self.rotations,
            "repairs": self.repairs,
        }

    # ---- Pending pairings ----

    def add_pending_pairing(
        self,
        *,
        pairing_id: str,
        kind: str,
        label: str,
        psk: bytes,
        expires_at: int,
        binding_id: str | None = None,
        key_ver: int = 1,
    ) -> None:
        self.pending[pairing_id] = {
            "kind": kind,
            "binding_id": binding_id,
            "key_ver": key_ver,
            "psk": encode_psk(psk),
            "label": label,
            "expires_at": int(expires_at),
            "state": "pending",
        }

    def prune_expired_pending(self, now: int | None = None) -> bool:
        now_ts = int(time.time()) if now is None else now
        removed = False
        for pid in list(self.pending):
            if int(self.pending[pid].get("expires_at", 0)) < now_ts:
                self.pending.pop(pid, None)
                removed = True
        return removed

    # ---- Deletion & tombstone lifecycle ----

    def mark_deleted(self, binding_id: str, *, now: int | None = None) -> bool:
        """Atomically move binding from known -> tombs with revoked_at=None."""
        now_ts = int(time.time()) if now is None else now
        if binding_id in self.tombs:
            return False
        info = self.known.pop(binding_id, {})
        self.rotations.pop(binding_id, None)
        self.repairs.pop(binding_id, None)
        self.tombs[binding_id] = {
            "label": info.get("label", ""),
            "deleted_at": now_ts,
            "revoked_at": None,
        }
        return True

    def mark_revoked_confirmed(self, binding_id: str, *, now: int | None = None) -> bool:
        """Record that relay confirmed revocation for a tombstoned binding."""
        now_ts = int(time.time()) if now is None else now
        tomb = self.tombs.get(binding_id)
        if tomb is None:
            return False
        if tomb.get("revoked_at") is None:
            tomb["revoked_at"] = now_ts
            return True
        return False

    def pending_revocations(self) -> list[str]:
        return [bid for bid, tomb in self.tombs.items() if tomb.get("revoked_at") is None]

    # ---- Key rotation protocol ----

    def begin_rotation(
        self,
        binding_id: str,
        *,
        expected_key_ver: int,
        new_psk: bytes,
    ) -> dict[str, Any]:
        """Freeze a binding and create an idempotent rotation intent."""
        if binding_id in self.tombs or binding_id not in self.known:
            raise ValueError(f"Cannot rotate unknown or tombstoned binding {binding_id}")
        existing = self.rotations.get(binding_id)
        if existing and existing.get("state") in ("frozen", "requested", "confirmed"):
            return existing

        intent = {
            "rotation_id": secrets.token_hex(16),
            "binding_id": binding_id,
            "expected_key_ver": int(expected_key_ver),
            "new_key_ver": int(expected_key_ver) + 1,
            "new_psk": encode_psk(new_psk),
            "state": "frozen",
        }
        self.rotations[binding_id] = intent
        return intent

    def begin_repair_rotation(
        self,
        binding_id: str,
        *,
        trusted_remote_key_ver: int,
        new_psk: bytes,
    ) -> dict[str, Any]:
        """Create a fresh rotation intent using relay's trusted mirror key_ver as CAS base."""
        if binding_id in self.tombs:
            raise ValueError(f"Cannot repair-rotate tombstoned binding {binding_id}")
        intent = {
            "rotation_id": secrets.token_hex(16),
            "binding_id": binding_id,
            "expected_key_ver": int(trusted_remote_key_ver),
            "new_key_ver": int(trusted_remote_key_ver) + 1,
            "new_psk": encode_psk(new_psk),
            "state": "frozen",
        }
        self.rotations[binding_id] = intent
        return intent

    def mark_rotation_requested(self, binding_id: str) -> None:
        intent = self.rotations.get(binding_id)
        if intent and intent.get("state") == "frozen":
            intent["state"] = "requested"

    def commit_rotation(
        self, binding_id: str, rotation_id: str, new_key_ver: int
    ) -> tuple[bytes, int]:
        """Commit an accepted rotation and return (new_psk_bytes, new_key_ver)."""
        intent = self.rotations.get(binding_id)
        if not intent or intent.get("rotation_id") != rotation_id:
            raise ValueError("Rotation ID mismatch")
        if int(intent.get("new_key_ver", -1)) != int(new_key_ver):
            raise ValueError("Rotation new_key_ver mismatch")

        new_psk = decode_psk(intent["new_psk"])
        if binding_id in self.known:
            self.known[binding_id]["key_ver"] = int(new_key_ver)
        self.repairs.pop(binding_id, None)
        self.rotations.pop(binding_id, None)
        return new_psk, int(new_key_ver)

    def fail_rotation_to_repair(self, binding_id: str, reason: str) -> None:
        intent = self.rotations.get(binding_id)
        if intent:
            intent["state"] = "failed"
        self.repairs[binding_id] = reason

    def is_binding_frozen(self, binding_id: str) -> bool:
        rot = self.rotations.get(binding_id)
        if rot and rot.get("state") in ("frozen", "requested", "confirmed", "failed"):
            return True
        return binding_id in self.repairs

    # ---- Stream OPEN authorization ----

    def authorize_open(
        self,
        binding_id: str,
        remote_key_ver: int,
        *,
        subentry_psk: bytes | None,
        subentry_key_ver: int | None,
    ) -> tuple[bytes | None, str | None]:
        """Run the 4 pre-crypto checks for an incoming tunnel OPEN frame."""
        if not self.synced:
            return None, "not_synced"
        if binding_id in self.tombs or binding_id not in self.known or subentry_psk is None:
            return None, "binding_unknown"
        if self.is_binding_frozen(binding_id):
            return None, "not_ready"
        local_kv = (
            int(subentry_key_ver)
            if subentry_key_ver is not None
            else int(self.known[binding_id].get("key_ver", 1))
        )
        if int(remote_key_ver) != local_kv:
            return None, "key_rotated"
        return subentry_psk, None

    # ---- 9-cell startup & BINDINGS_SYNC reconciliation ----

    def reconcile(
        self,
        *,
        subentries: dict[str, dict[str, Any]],
        remote_bindings: list[dict[str, Any]],
        complete: bool,
        now: int | None = None,
    ) -> ReconcileResult:
        """Reconcile (known, subentries, tombs, remote_bindings) per the 9-cell truth table.

        If `complete` is False, never delete local bindings or clear tombstones based on
        remote absence.
        """
        now_ts = int(time.time()) if now is None else now
        res = ReconcileResult()

        remote_map: dict[str, dict[str, Any]] = {}
        for item in remote_bindings:
            bid = item.get("binding_id") or item.get("id")
            if isinstance(bid, str) and bid:
                remote_map[bid] = item

        all_ids = set(self.known) | set(subentries) | set(self.tombs) | set(remote_map)

        for bid in sorted(all_ids):
            in_known = bid in self.known
            in_sub = bid in subentries
            in_tomb = bid in self.tombs
            in_remote = bid in remote_map

            # Tombstone always wins over everything else.
            if in_tomb:
                if in_sub:
                    res.delete_subentries.append(bid)
                if in_remote:
                    res.pending_revocations.append(bid)
                elif complete:
                    tomb = self.tombs[bid]
                    if tomb.get("revoked_at") is None:
                        tomb["revoked_at"] = now_ts
                        res.state_changed = True
                    if now_ts - int(tomb.get("revoked_at", now_ts)) >= TOMB_RETENTION_SECONDS:
                        self.tombs.pop(bid, None)
                        res.state_changed = True
                continue

            # Cell 1: known + subentry + remote -> normal (check key_ver rollback!)
            if in_known and in_sub and in_remote:
                remote_kv = int(remote_map[bid].get("key_ver", 1))
                local_kv = int(
                    subentries[bid].get("key_ver", self.known[bid].get("key_ver", 1))
                )
                if local_kv < remote_kv:
                    self.repairs[bid] = "key_ver_rollback"
                    res.repairs[bid] = "key_ver_rollback"
                    res.state_changed = True
                elif bid in self.repairs and self.repairs[bid] == "key_ver_rollback":
                    self.repairs.pop(bid, None)
                    res.state_changed = True
                continue

            # Cell 2: known + subentry + not remote -> relay revoked (only if complete snapshot)
            if in_known and in_sub and not in_remote:
                if complete:
                    info = self.known.pop(bid)
                    self.rotations.pop(bid, None)
                    self.repairs.pop(bid, None)
                    self.tombs[bid] = {
                        "label": info.get("label", ""),
                        "deleted_at": now_ts,
                        "revoked_at": now_ts,
                    }
                    res.delete_subentries.append(bid)
                    res.state_changed = True
                continue

            # Cell 5: known + no subentry + remote -> crash between subentry delete & tomb write
            if in_known and not in_sub and in_remote:
                self.repairs[bid] = "subentry_missing"
                res.repairs[bid] = "subentry_missing"
                res.state_changed = True
                continue

            # Cell 6: not known + subentry + remote -> subentry without provenance
            if not in_known and in_sub and in_remote:
                self.repairs[bid] = "unknown_subentry"
                res.repairs[bid] = "unknown_subentry"
                res.state_changed = True
                continue

            # Cell 7: not known + no subentry + remote -> allow create ONLY if matching pending PSK
            if not in_known and not in_sub and in_remote:
                r = remote_map[bid]
                pid = r.get("pairing_id")
                pend = self.pending.get(pid) if isinstance(pid, str) else None
                if pend and pend.get("kind") == "new" and pend.get("psk"):
                    kv = int(r.get("key_ver", 1))
                    label = str(pend.get("label") or r.get("label") or "")
                    self.known[bid] = {
                        "label": label,
                        "key_ver": kv,
                        "first_seen": now_ts,
                        "pairing_id": pid,
                    }
                    self.pending.pop(pid, None)
                    res.create_subentries.append(
                        {
                            "binding_id": bid,
                            "label": label,
                            "key_ver": kv,
                            "psk": pend["psk"],
                            "pairing_id": pid,
                        }
                    )
                    res.state_changed = True
                else:
                    self.repairs[bid] = "unmatched_remote_binding"
                    res.repairs[bid] = "unmatched_remote_binding"
                    res.state_changed = True
                continue

            # Cell 8: not known + subentry + not remote -> local orphan
            if not in_known and in_sub and not in_remote:
                self.repairs[bid] = "orphan_subentry"
                res.repairs[bid] = "orphan_subentry"
                res.state_changed = True
                continue

            # Cell 9: known + no subentry + not remote -> local delete before tomb + remote gone
            if in_known and not in_sub and not in_remote:
                if complete:
                    info = self.known.pop(bid)
                    self.rotations.pop(bid, None)
                    self.repairs.pop(bid, None)
                    self.tombs[bid] = {
                        "label": info.get("label", ""),
                        "deleted_at": now_ts,
                        "revoked_at": now_ts,
                    }
                    res.state_changed = True
                else:
                    self.repairs[bid] = "incomplete_sync_missing_subentry"
                    res.repairs[bid] = "incomplete_sync_missing_subentry"
                    res.state_changed = True

        if complete:
            self.synced = True
        return res
