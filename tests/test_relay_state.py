"""Tests for parent-entry relay state, 9-cell reconciliation, key rotation, and QR URLs."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from custom_components.house3d.relay.api import build_pairing_qr_url
from custom_components.house3d.relay.e2ee import encode_psk, generate_psk
from custom_components.house3d.relay.state import TOMB_RETENTION_SECONDS, RelayStateManager


class TestRelayStateReconciliation(unittest.TestCase):
    def test_nine_cell_truth_table(self) -> None:
        now = 1_700_000_000
        psk_new = generate_psk()

        mgr = RelayStateManager(
            {
                "known": {
                    "b_ok": {"label": "OK", "key_ver": 1},
                    "b_rollback": {"label": "RB", "key_ver": 2},
                    "b_remote_revoked": {"label": "RR", "key_ver": 1},
                    "b_missing_sub": {"label": "MS", "key_ver": 1},
                    "b_both_gone": {"label": "BG", "key_ver": 1},
                },
                "tombs": {
                    "b_tomb_pending": {"label": "TP", "deleted_at": now - 10, "revoked_at": None},
                    "b_tomb_expired": {
                        "label": "TE",
                        "deleted_at": now - TOMB_RETENTION_SECONDS - 10,
                        "revoked_at": now - TOMB_RETENTION_SECONDS - 5,
                    },
                },
                "pending": {
                    "p_match": {
                        "kind": "new",
                        "label": "NewPhone",
                        "psk": encode_psk(psk_new),
                        "expires_at": now + 300,
                        "state": "pending",
                    }
                },
            }
        )

        subentries = {
            "b_ok": {"key_ver": 1},
            "b_rollback": {"key_ver": 2},
            "b_remote_revoked": {"key_ver": 1},
            "b_no_provenance": {"key_ver": 1},
            "b_local_orphan": {"key_ver": 1},
        }
        remote = [
            {"binding_id": "b_ok", "key_ver": 1},
            {"binding_id": "b_rollback", "key_ver": 4},  # backup rollback -> repair!
            {"binding_id": "b_tomb_pending", "key_ver": 1},  # tomb -> keep revoking
            {"binding_id": "b_missing_sub", "key_ver": 1},  # crash before tomb -> repair
            {"binding_id": "b_no_provenance", "key_ver": 1},  # sub without known -> repair
            {"binding_id": "b_new_matched", "key_ver": 1, "pairing_id": "p_match"},  # create
            {"binding_id": "b_new_unmatched", "key_ver": 1, "pairing_id": "p_other"},  # repair
        ]

        res = mgr.reconcile(subentries=subentries, remote_bindings=remote, complete=True, now=now)

        self.assertTrue(mgr.synced)
        self.assertEqual(res.delete_subentries, ["b_remote_revoked"])
        self.assertEqual(res.pending_revocations, ["b_tomb_pending"])
        self.assertEqual([c["binding_id"] for c in res.create_subentries], ["b_new_matched"])
        self.assertEqual(res.repairs["b_rollback"], "key_ver_rollback")
        self.assertEqual(res.repairs["b_missing_sub"], "subentry_missing")
        self.assertEqual(res.repairs["b_no_provenance"], "unknown_subentry")
        self.assertEqual(res.repairs["b_new_unmatched"], "unmatched_remote_binding")
        self.assertEqual(res.repairs["b_local_orphan"], "orphan_subentry")
        # Expired confirmed tombstone was pruned
        self.assertNotIn("b_tomb_expired", mgr.tombs)
        # b_both_gone moved cleanly to confirmed tombstone
        self.assertNotIn("b_both_gone", mgr.known)
        self.assertIsNotNone(mgr.tombs["b_both_gone"]["revoked_at"])

    def test_incomplete_snapshot_never_deletes(self) -> None:
        mgr = RelayStateManager({"known": {"b1": {"label": "A", "key_ver": 1}}})
        res = mgr.reconcile(subentries={"b1": {"key_ver": 1}}, remote_bindings=[], complete=False)
        self.assertFalse(mgr.synced)
        self.assertEqual(res.delete_subentries, [])
        self.assertIn("b1", mgr.known)

    def test_key_rotation_freeze_and_commit(self) -> None:
        old_psk = generate_psk()
        new_psk = generate_psk()
        mgr = RelayStateManager({"known": {"b1": {"label": "A", "key_ver": 1}}})
        mgr.synced = True

        # Before rotation: OPEN allowed
        psk, err = mgr.authorize_open("b1", 1, subentry_psk=old_psk, subentry_key_ver=1)
        self.assertEqual(err, None)
        self.assertEqual(psk, old_psk)

        # Begin rotation: freezes immediately and is idempotent on retry
        intent1 = mgr.begin_rotation("b1", expected_key_ver=1, new_psk=new_psk)
        intent2 = mgr.begin_rotation("b1", expected_key_ver=1, new_psk=generate_psk())
        self.assertEqual(intent1["rotation_id"], intent2["rotation_id"])

        _, err = mgr.authorize_open("b1", 1, subentry_psk=old_psk, subentry_key_ver=1)
        self.assertEqual(err, "not_ready")

        # Commit rotation updates key_ver and unfreezes
        committed_psk, new_kv = mgr.commit_rotation("b1", intent1["rotation_id"], 2)
        self.assertEqual(committed_psk, new_psk)
        self.assertEqual(new_kv, 2)

        # Old key_ver now gets key_rotated, new key_ver succeeds
        _, err = mgr.authorize_open("b1", 1, subentry_psk=new_psk, subentry_key_ver=2)
        self.assertEqual(err, "key_rotated")
        psk, err = mgr.authorize_open("b1", 2, subentry_psk=new_psk, subentry_key_ver=2)
        self.assertIsNone(err)
        self.assertEqual(psk, new_psk)

    def test_pairing_qr_url_keeps_psk_in_fragment_only(self) -> None:
        psk = generate_psk()
        url = build_pairing_qr_url(
            relay_url="https://ha-relay.anan.pro/",
            token="tok123",
            kind="attach",
            psk=psk,
            key_ver=3,
            binding_id="b_abc",
        )
        parsed = urlparse(url)
        self.assertEqual(parsed.scheme, "https")
        self.assertEqual(parsed.netloc, "ha-relay.anan.pro")
        self.assertEqual(parsed.path, "/p/tok123")
        self.assertEqual(parsed.query, "")
        frag = parse_qs(parsed.fragment)
        self.assertEqual(frag["v"], ["1"])
        self.assertEqual(frag["kind"], ["attach"])
        self.assertEqual(frag["psk"], [encode_psk(psk)])
        self.assertEqual(frag["kv"], ["3"])
        self.assertEqual(frag["b"], ["b_abc"])


if __name__ == "__main__":
    unittest.main()
