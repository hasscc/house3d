"""Relay runtime lifecycle, binding reconciliation, and status coordinator."""

from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timedelta, timezone
from typing import TYPE_CHECKING, Any

from .const import (
    CONF_BINDING_ID,
    CONF_BINDING_LABEL,
    CONF_DEVICE_TOKEN,
    CONF_KEY_VER,
    CONF_NODE_ID,
    CONF_PLAN_IDS,
    CONF_PSK,
    DOMAIN,
    RELAY_STORAGE_KEY_PREFIX,
    RELAY_STORAGE_VERSION,
    RELAY_URL,
    REVOKE_RETRY_INTERVAL_SECONDS,
    ROTATION_WAIT_TIMEOUT_SECONDS,
    STATUS_POLL_INTERVAL_SECONDS,
    SUBENTRY_TYPE_WECHAT,
)
from .relay.api import RelayAPIClient, RelayAPIError, build_pairing_qr_url
from .relay.commands import RelayCommandDispatcher
from .relay.e2ee import decode_psk, encode_psk, generate_psk
from .relay.protocol import FrameType
from .relay.state import RelayStateManager
from .relay.tunnel import CLOSE_KEY_ROTATED, CLOSE_REVOKED, TunnelClient, TunnelMultiplexer
from .repairs import async_clear_all_repairs, async_sync_repairs

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

    from .plan_store import PlanStore

_LOGGER = logging.getLogger(__name__)


def collect_wechat_subentries(entry: Any) -> dict[str, dict[str, Any]]:
    """Return {binding_id: {subentry_id, label, key_ver, psk}} from a ConfigEntry."""
    out: dict[str, dict[str, Any]] = {}
    subentries = getattr(entry, "subentries", None) or {}
    for sub_id, sub in subentries.items():
        if getattr(sub, "subentry_type", None) != SUBENTRY_TYPE_WECHAT:
            continue
        data = getattr(sub, "data", None) or {}
        bid = data.get(CONF_BINDING_ID)
        if not isinstance(bid, str) or not bid:
            continue
        raw_plan_ids = data.get(CONF_PLAN_IDS)
        plan_ids = (
            [str(pid) for pid in raw_plan_ids if isinstance(pid, str) and pid]
            if isinstance(raw_plan_ids, list)
            else []
        )
        out[bid] = {
            "subentry_id": sub_id,
            "label": str(data.get(CONF_BINDING_LABEL) or getattr(sub, "title", "")),
            "key_ver": int(data.get(CONF_KEY_VER, 1)),
            "psk": data.get(CONF_PSK),
            "plan_ids": plan_ids,
        }
    return out


class House3DRelayRuntime:
    """Coordinates the parent-entry relay state, tunnel, revocation queue, and subentries."""

    def __init__(
        self,
        hass: HomeAssistant,
        entry: ConfigEntry,
        plan_store: PlanStore,
    ) -> None:
        from homeassistant.helpers.aiohttp_client import async_get_clientsession
        from homeassistant.helpers.storage import Store

        self._hass = hass
        self._entry = entry
        self._plan_store = plan_store
        self._store: Store[dict[str, Any]] = Store(
            hass,
            RELAY_STORAGE_VERSION,
            f"{RELAY_STORAGE_KEY_PREFIX}.{entry.entry_id}",
        )
        self.state = RelayStateManager()
        self._session_getter = lambda: async_get_clientsession(hass)
        self.api = RelayAPIClient(
            relay_url=RELAY_URL,
            session=self._session_getter(),
            device_token=entry.data.get(CONF_DEVICE_TOKEN),
        )
        self._tunnel: TunnelClient | None = None
        self._revoke_task: asyncio.Task[None] | None = None
        self._failed_revocations: set[str] = set()
        self._rotation_waiters: dict[str, asyncio.Future[tuple[bool, Any]]] = {}
        self._pairing_waiters: dict[str, asyncio.Future[dict[str, Any]]] = {}
        self._running = False
        self.status_by_binding: dict[str, dict[str, Any]] = {}

        self._dispatcher = RelayCommandDispatcher(
            hass=hass,
            get_plan_entities=self._entities_for_binding,
            get_plan_payload=self._plan_payload_for_binding,
            get_lovelace_payload=self._lovelace_payload_for_binding,
            list_plans=self._list_plans_for_binding,
            is_binding_active=self._is_binding_active,
            get_binding_label=self._get_binding_label,
            send_response=self._send_stream_json,
            attach_unsubscriber=self._attach_stream_unsubscriber,
            get_stream_features=self._get_stream_features,
        )

    @property
    def is_running(self) -> bool:
        return self._running

    def has_active_work(self) -> bool:
        """Return True if any WeChat binding, pending pairing, or pending revocation exists."""
        return bool(
            collect_wechat_subentries(self._entry)
            or self.state.known
            or self.state.pending
            or self.state.pending_revocations()
        )

    @property
    def node_id(self) -> str | None:
        val = self._entry.data.get(CONF_NODE_ID)
        return str(val) if val else None

    @property
    def device_token(self) -> str | None:
        val = self._entry.data.get(CONF_DEVICE_TOKEN)
        return str(val) if val else None

    async def async_load_state(self) -> None:
        loaded = await self._store.async_load()
        self.state = RelayStateManager(loaded if isinstance(loaded, dict) else None)

    async def async_save_state(self) -> None:
        await self._store.async_save(self.state.to_dict())

    async def async_ensure_registered(self) -> tuple[str, str]:
        """Ensure this HA instance has a relay node_id and device_token."""
        if self.node_id and self.device_token:
            self.api.set_device_token(self.device_token)
            return self.node_id, self.device_token

        label = getattr(self._hass.config, "location_name", None) or "Home Assistant"
        data = await self.api.register_node(label)
        node_id = str(data["node_id"])
        device_token = str(data["device_token"])
        self.api.set_device_token(device_token)

        updated = {
            **self._entry.data,
            CONF_NODE_ID: node_id,
            CONF_DEVICE_TOKEN: device_token,
        }
        self._hass.config_entries.async_update_entry(self._entry, data=updated)
        return node_id, device_token

    async def async_start(self) -> None:
        """Start node registration, startup reconciliation, tunnel, and revocation loop."""
        if self._running:
            return
        await self.async_load_state()
        node_id, device_token = await self.async_ensure_registered()
        self._running = True

        # Detect any subentries deleted while HA was stopped.
        await self.async_handle_subentries_changed()

        self._tunnel = TunnelClient(
            relay_url=RELAY_URL,
            node_id=node_id,
            device_token=device_token,
            session_factory=self._session_getter,
            authorize_open=self._authorize_open,
            on_app_message=self._dispatcher.handle_message,
            on_control_frame=self._handle_control_frame,
            on_connected=self._on_tunnel_connected,
            on_disconnected=self._on_tunnel_disconnected,
        )
        self._tunnel.start()
        self._revoke_task = asyncio.create_task(
            self._revocation_retry_loop(), name="house3d_relay_revocations"
        )

    async def async_stop(self) -> None:
        """Stop tunnel, background revocation retries, and clear repair issues."""
        self._running = False
        current = asyncio.current_task()
        if self._revoke_task is not None and self._revoke_task is not current:
            self._revoke_task.cancel()
            try:
                await self._revoke_task
            except asyncio.CancelledError:
                pass
        if self._revoke_task is not current:
            self._revoke_task = None
        if self._tunnel is not None:
            await self._tunnel.stop()
            self._tunnel = None
        for fut in list(self._rotation_waiters.values()):
            if not fut.done():
                fut.set_result((False, "stopped"))
        self._rotation_waiters.clear()
        for fut in list(self._pairing_waiters.values()):
            if not fut.done():
                fut.set_result({"state": "stopped"})
        self._pairing_waiters.clear()
        async_clear_all_repairs(self._hass, self._entry.entry_id)

    # ---- Tunnel callbacks ----

    async def _on_tunnel_connected(self, mux: TunnelMultiplexer) -> None:
        self.state.synced = False
        # Resume any unfinished key rotations using the same idempotent rotation_id.
        for bid, intent in list(self.state.rotations.items()):
            if intent.get("state") in ("frozen", "requested", "confirmed"):
                self.state.mark_rotation_requested(bid)
                mux.send_control(
                    FrameType.KEY_ROTATE,
                    {
                        "rotation_id": intent["rotation_id"],
                        "binding_id": bid,
                        "expected_key_ver": intent["expected_key_ver"],
                        "new_key_ver": intent["new_key_ver"],
                    },
                )
        await self.async_save_state()

    async def _on_tunnel_disconnected(self) -> None:
        self.state.synced = False

    def _authorize_open(self, binding_id: str, remote_key_ver: int) -> tuple[bytes | None, str | None]:
        subs = collect_wechat_subentries(self._entry)
        sub = subs.get(binding_id)
        psk_bytes = None
        sub_kv = None
        if sub and isinstance(sub.get("psk"), str):
            try:
                psk_bytes = decode_psk(sub["psk"])
            except Exception:
                psk_bytes = None
            sub_kv = int(sub.get("key_ver", 1))
        return self.state.authorize_open(
            binding_id,
            remote_key_ver,
            subentry_psk=psk_bytes,
            subentry_key_ver=sub_kv,
        )

    def _is_binding_active(self, binding_id: str) -> bool:
        subs = collect_wechat_subentries(self._entry)
        return (
            binding_id in subs
            and binding_id in self.state.known
            and binding_id not in self.state.tombs
            and not self.state.is_binding_frozen(binding_id)
        )

    def _get_binding_label(self, binding_id: str) -> str:
        subs = collect_wechat_subentries(self._entry)
        if binding_id in subs:
            return subs[binding_id]["label"]
        return str(self.state.known.get(binding_id, {}).get("label", ""))

    def _allowed_plan_ids(self, binding_id: str) -> list[str] | None:
        subs = collect_wechat_subentries(self._entry)
        sub = subs.get(binding_id)
        if not sub:
            return []
        ids = sub.get("plan_ids") or []
        return list(ids) if ids else None  # None means all plans

    def _entities_for_binding(self, binding_id: str) -> set[str]:
        allowed = self._allowed_plan_ids(binding_id)
        if allowed == []:
            return set()
        return set(self._plan_store.entities_for(allowed))

    def _list_plans_for_binding(self, binding_id: str) -> list[dict[str, Any]]:
        from .frontend import collect_plan_subentries

        allowed = self._allowed_plan_ids(binding_id)
        if allowed == []:
            return []
        titles = {pid: meta["title"] for pid, meta in collect_plan_subentries(self._entry).items()}
        return self._plan_store.list_plans(titles=titles, allowed_ids=allowed)

    def _plan_payload_for_binding(
        self, binding_id: str, plan_id: str | None
    ) -> dict[str, Any] | None:
        allowed = self._allowed_plan_ids(binding_id)
        if allowed == []:
            return None
        target = plan_id
        if target is None:
            if allowed and self._plan_store.default_id not in allowed:
                target = allowed[0]
            else:
                target = self._plan_store.default_id
        elif allowed is not None and target not in allowed:
            return None
        return self._plan_store.as_payload(target)

    def _lovelace_payload_for_binding(self, binding_id: str) -> dict[str, Any]:
        allowed = self._allowed_plan_ids(binding_id)
        target = self._plan_store.default_id
        if allowed and target not in allowed:
            target = allowed[0]
        return self._plan_store.as_lovelace_payload(target)

    def _send_stream_json(self, stream_id: int, message: dict[str, Any]) -> bool:
        mux = self._tunnel.mux if self._tunnel else None
        if mux is None:
            return False
        return mux.send_app_json(stream_id, message)

    def _attach_stream_unsubscriber(self, stream_id: int, unsub: Any) -> None:
        mux = self._tunnel.mux if self._tunnel else None
        if mux is None:
            unsub()
            return
        mux.add_stream_unsubscriber(stream_id, unsub)

    def _get_stream_features(self, stream_id: int) -> frozenset[str]:
        mux = self._tunnel.mux if self._tunnel else None
        if mux is None:
            return frozenset()
        return mux.get_stream_features(stream_id)

    async def _handle_control_frame(self, frame_type: FrameType, body: dict[str, Any]) -> None:
        if frame_type == FrameType.BINDINGS_SYNC:
            sync_id = str(body.get("sync_id", ""))
            bindings = body.get("bindings") or []
            complete = bool(body.get("complete", False))
            await self._apply_reconcile(bindings, complete=complete)
            if self._tunnel and self._tunnel.mux and sync_id:
                self._tunnel.mux.send_control(FrameType.BINDINGS_SYNC_ACK, {"sync_id": sync_id})
            return

        if frame_type == FrameType.BINDING_REVOKED:
            bid = body.get("id")
            if isinstance(bid, str) and bid:
                await self._handle_remote_revoked(bid)
            return

        if frame_type == FrameType.KEY_ROTATE_OK:
            rid = str(body.get("rotation_id", ""))
            new_kv = int(body.get("new_key_ver", 0))
            await self._handle_key_rotate_ok(rid, new_kv)
            return

        if frame_type == FrameType.KEY_ROTATE_ERR:
            rid = str(body.get("rotation_id", ""))
            code = str(body.get("code", "error"))
            await self._handle_key_rotate_err(rid, code)
            return

        if frame_type == FrameType.PAIRING_RESULT:
            pid = str(body.get("pairing_id", ""))
            waiter = self._pairing_waiters.pop(pid, None)
            if waiter and not waiter.done():
                waiter.set_result(body)
            return

    # ---- Subentry synchronization & notifications ----

    async def async_handle_subentries_changed(self) -> None:
        """Detect deleted subentries, kill active streams immediately, and queue revocations."""
        subs = collect_wechat_subentries(self._entry)
        deleted_ids = [bid for bid in list(self.state.known) if bid not in subs]
        if not deleted_ids:
            return
        for bid in deleted_ids:
            if self._tunnel and self._tunnel.mux:
                self._tunnel.mux.close_binding_streams(bid, CLOSE_REVOKED)
            self.state.mark_deleted(bid)
        await self.async_save_state()
        await self.async_process_revocation_queue()

    async def _handle_remote_revoked(self, binding_id: str) -> None:
        if self._tunnel and self._tunnel.mux:
            self._tunnel.mux.close_binding_streams(binding_id, CLOSE_REVOKED)
        self.state.mark_deleted(binding_id)
        self.state.mark_revoked_confirmed(binding_id)
        await self.async_save_state()

        subs = collect_wechat_subentries(self._entry)
        sub = subs.get(binding_id)
        if sub is not None:
            self._hass.config_entries.async_remove_subentry(self._entry, sub["subentry_id"])
        self._sync_repairs()

    async def _apply_reconcile(
        self, remote_bindings: list[dict[str, Any]], *, complete: bool
    ) -> None:
        from homeassistant.config_entries import ConfigSubentry

        subs = collect_wechat_subentries(self._entry)
        res = self.state.reconcile(
            subentries=subs, remote_bindings=remote_bindings, complete=complete
        )

        for bid in res.delete_subentries:
            if self._tunnel and self._tunnel.mux:
                self._tunnel.mux.close_binding_streams(bid, CLOSE_REVOKED)
            sub = subs.get(bid)
            if sub is not None:
                self._hass.config_entries.async_remove_subentry(self._entry, sub["subentry_id"])

        for item in res.create_subentries:
            bid = item["binding_id"]
            label = item["label"] or bid[:8]
            subentry = ConfigSubentry(
                data={
                    CONF_BINDING_ID: bid,
                    CONF_BINDING_LABEL: label,
                    CONF_PSK: item["psk"],
                    CONF_KEY_VER: int(item["key_ver"]),
                },
                subentry_type=SUBENTRY_TYPE_WECHAT,
                title=label,
                unique_id=bid,
            )
            self._hass.config_entries.async_add_subentry(self._entry, subentry)
            await self.async_notify_new_binding(label, bid)

        if res.state_changed:
            await self.async_save_state()

        if res.pending_revocations:
            await self.async_process_revocation_queue()

        self._sync_repairs()

    async def async_notify_new_binding(self, label: str, binding_id: str) -> None:
        """Create a plain-text persistent notification whenever a new WeChat binding completes."""
        now_str = datetime.now(timezone.utc).astimezone().strftime("%Y-%m-%d %H:%M:%S")
        await self._hass.services.async_call(
            "persistent_notification",
            "create",
            {
                "title": "新设备已绑定",
                "message": f"{label} 已于 {now_str} 绑定。如非本人操作，请删除该子条目以撤销。",
                "notification_id": f"{DOMAIN}_bound_{binding_id}",
            },
            blocking=False,
        )

    # ---- Revocation retry queue ----

    async def async_process_revocation_queue(self) -> None:
        pending = self.state.pending_revocations()
        if not pending:
            self._failed_revocations.clear()
            self._sync_repairs()
            if self._running and not self.has_active_work():
                await self.async_stop()
            return

        changed = False
        for bid in pending:
            try:
                await self.api.revoke_binding(bid)
                self.state.mark_revoked_confirmed(bid)
                self._failed_revocations.discard(bid)
                changed = True
            except RelayAPIError as err:
                if err.status == 404:
                    self.state.mark_revoked_confirmed(bid)
                    self._failed_revocations.discard(bid)
                    changed = True
                else:
                    _LOGGER.warning("Revoking binding %s failed: %s", bid, err)
                    self._failed_revocations.add(bid)
            except Exception as err:
                _LOGGER.warning("Revoking binding %s error: %s", bid, err)
                self._failed_revocations.add(bid)

        if changed:
            await self.async_save_state()
        self._sync_repairs()
        if self._running and not self.has_active_work():
            await self.async_stop()

    async def _revocation_retry_loop(self) -> None:
        while self._running:
            try:
                await asyncio.sleep(REVOKE_RETRY_INTERVAL_SECONDS)
                if self.state.pending_revocations():
                    await self.async_process_revocation_queue()
                if self.state.prune_expired_pending():
                    await self.async_save_state()
                if self._running and not self.has_active_work():
                    await self.async_stop()
                    return
            except asyncio.CancelledError:
                raise
            except Exception:  # pragma: no cover
                _LOGGER.exception("Unexpected error in revocation retry loop")

    # ---- Pairing & key rotation helpers for ConfigSubentryFlow ----

    async def async_create_pairing(
        self,
        *,
        kind: str,
        label: str,
        binding_id: str | None = None,
        key_ver: int = 1,
        existing_psk: bytes | None = None,
    ) -> dict[str, Any]:
        """Request a one-time pairing token from relay and build the QR URL."""
        await self.async_ensure_registered()
        psk = existing_psk if (kind == "attach" and existing_psk is not None) else generate_psk()

        resp = await self.api.create_pairing_qr(
            kind=kind,
            label=label,
            binding_id=binding_id,
            key_ver=key_ver if kind == "attach" else None,
        )
        pairing_id = str(resp["pairing_id"])
        token = str(resp["token"])
        expires_at = int(resp.get("expires_at", 0))

        if kind == "new":
            self.state.add_pending_pairing(
                pairing_id=pairing_id,
                kind="new",
                label=label,
                psk=psk,
                expires_at=expires_at,
                key_ver=1,
            )
            await self.async_save_state()

        qr_url = build_pairing_qr_url(
            relay_url=RELAY_URL,
            token=token,
            kind=kind,
            psk=psk,
            key_ver=key_ver if kind == "attach" else 1,
            binding_id=binding_id,
        )
        return {
            "pairing_id": pairing_id,
            "qr_url": qr_url,
            "psk": encode_psk(psk),
            "expires_at": expires_at,
        }

    async def async_find_claimed_binding(self, pairing_id: str) -> dict[str, Any] | None:
        """Check whether a new pairing has been claimed via tunnel PAIRING_RESULT_REQ."""
        # If BINDINGS_SYNC already reconciled it in the background, return immediately.
        subs = collect_wechat_subentries(self._entry)
        for bid, info in self.state.known.items():
            if info.get("pairing_id") == pairing_id and bid in subs:
                return {
                    "already_created": True,
                    "binding_id": bid,
                    "label": subs[bid]["label"],
                    "key_ver": subs[bid]["key_ver"],
                    "psk": subs[bid]["psk"],
                }

        mux = self._tunnel.mux if self._tunnel else None
        if mux is None:
            raise RelayAPIError(503, "tunnel_offline", "Relay tunnel is currently offline")

        loop = asyncio.get_running_loop()
        waiter: asyncio.Future[dict[str, Any]] = loop.create_future()
        self._pairing_waiters[pairing_id] = waiter
        mux.send_control(FrameType.PAIRING_RESULT_REQ, {"pairing_id": pairing_id})

        try:
            body = await asyncio.wait_for(waiter, timeout=10.0)
        except asyncio.TimeoutError:
            self._pairing_waiters.pop(pairing_id, None)
            return None

        if body.get("state") != "claimed":
            return None

        bid = str(body.get("result_binding_id") or "")
        if not bid:
            return None

        pend = self.state.pending.pop(pairing_id, None)
        if pend is None:
            subs = collect_wechat_subentries(self._entry)
            if bid in subs:
                return {
                    "already_created": True,
                    "binding_id": bid,
                    "label": subs[bid]["label"],
                    "key_ver": subs[bid]["key_ver"],
                    "psk": subs[bid]["psk"],
                }
            return None

        kv = int(body.get("key_ver", 1))
        label = str(pend.get("label") or bid[:8])
        self.state.known[bid] = {
            "label": label,
            "key_ver": kv,
            "first_seen": int(datetime.now(timezone.utc).timestamp()),
            "pairing_id": pairing_id,
        }
        await self.async_save_state()
        return {
            "already_created": False,
            "binding_id": bid,
            "label": label,
            "key_ver": kv,
            "psk": pend["psk"],
        }

    async def async_rotate_binding_key(
        self,
        binding_id: str,
        *,
        expected_key_ver: int,
        repair_remote_key_ver: int | None = None,
    ) -> tuple[str, int]:
        """Freeze binding, close active streams, send KEY_ROTATE, and return (psk_b64, new_key_ver)."""
        new_psk = generate_psk()
        if repair_remote_key_ver is not None:
            intent = self.state.begin_repair_rotation(
                binding_id,
                trusted_remote_key_ver=repair_remote_key_ver,
                new_psk=new_psk,
            )
        else:
            intent = self.state.begin_rotation(
                binding_id,
                expected_key_ver=expected_key_ver,
                new_psk=new_psk,
            )

        if self._tunnel and self._tunnel.mux:
            self._tunnel.mux.close_binding_streams(binding_id, CLOSE_KEY_ROTATED)
        await self.async_save_state()

        mux = self._tunnel.mux if self._tunnel else None
        if mux is None:
            raise RelayAPIError(503, "tunnel_offline", "Relay tunnel is currently offline")

        rid = intent["rotation_id"]
        loop = asyncio.get_running_loop()
        waiter: asyncio.Future[tuple[bool, Any]] = loop.create_future()
        self._rotation_waiters[rid] = waiter

        self.state.mark_rotation_requested(binding_id)
        await self.async_save_state()
        mux.send_control(
            FrameType.KEY_ROTATE,
            {
                "rotation_id": rid,
                "binding_id": binding_id,
                "expected_key_ver": intent["expected_key_ver"],
                "new_key_ver": intent["new_key_ver"],
            },
        )

        try:
            ok, payload = await asyncio.wait_for(waiter, timeout=ROTATION_WAIT_TIMEOUT_SECONDS)
        except asyncio.TimeoutError as err:
            self._rotation_waiters.pop(rid, None)
            raise RelayAPIError(504, "rotation_timeout", "Key rotation confirmation timed out") from err

        if not ok:
            raise RelayAPIError(409, str(payload), f"Key rotation failed: {payload}")
        psk_bytes, new_kv = payload
        return encode_psk(psk_bytes), int(new_kv)

    async def _handle_key_rotate_ok(self, rotation_id: str, new_key_ver: int) -> None:
        target_bid = None
        for bid, intent in self.state.rotations.items():
            if intent.get("rotation_id") == rotation_id:
                target_bid = bid
                break
        if target_bid is None:
            return

        new_psk, committed_kv = self.state.commit_rotation(target_bid, rotation_id, new_key_ver)
        await self.async_save_state()

        # Also update subentry in case this OK arrived asynchronously after a restart.
        subs = collect_wechat_subentries(self._entry)
        sub = subs.get(target_bid)
        if sub is not None and rotation_id not in self._rotation_waiters:
            sub_obj = self._entry.subentries.get(sub["subentry_id"])
            if sub_obj is not None:
                self._hass.config_entries.async_update_subentry(
                    self._entry,
                    sub_obj,
                    data={
                        **sub_obj.data,
                        CONF_PSK: encode_psk(new_psk),
                        CONF_KEY_VER: committed_kv,
                    },
                )

        self._sync_repairs()
        waiter = self._rotation_waiters.pop(rotation_id, None)
        if waiter and not waiter.done():
            waiter.set_result((True, (new_psk, committed_kv)))

    async def _handle_key_rotate_err(self, rotation_id: str, code: str) -> None:
        target_bid = None
        for bid, intent in self.state.rotations.items():
            if intent.get("rotation_id") == rotation_id:
                target_bid = bid
                break
        if target_bid is not None:
            self.state.fail_rotation_to_repair(target_bid, f"rotation_{code}")
            await self.async_save_state()
            self._sync_repairs()

        waiter = self._rotation_waiters.pop(rotation_id, None)
        if waiter and not waiter.done():
            waiter.set_result((False, code))

    async def async_refresh_status(self) -> dict[str, dict[str, Any]]:
        """Fetch /api/nodes/self/status and index by binding_id."""
        if not self._running or not self.device_token:
            return {}
        data = await self.api.get_node_status()
        items = data.get("bindings") if isinstance(data, dict) else []
        indexed: dict[str, dict[str, Any]] = {}
        if isinstance(items, list):
            for item in items:
                bid = item.get("binding_id") or item.get("id")
                if isinstance(bid, str) and bid:
                    indexed[bid] = item
        self.status_by_binding = indexed
        return indexed

    def _sync_repairs(self) -> None:
        async_sync_repairs(
            self._hass,
            self._entry.entry_id,
            binding_repairs=self.state.repairs,
            failed_revocations=sorted(self._failed_revocations),
        )


def create_status_coordinator(hass: HomeAssistant, runtime: House3DRelayRuntime) -> Any:
    """Build a DataUpdateCoordinator polling relay binding/account statuses."""
    from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed

    async def _async_update() -> dict[str, dict[str, Any]]:
        if not runtime.is_running:
            return {}
        try:
            return await runtime.async_refresh_status()
        except Exception as err:
            raise UpdateFailed(f"Failed to fetch House 3D relay status: {err}") from err

    return DataUpdateCoordinator(
        hass,
        _LOGGER,
        name=f"{DOMAIN}_relay_status",
        update_method=_async_update,
        update_interval=timedelta(seconds=STATUS_POLL_INTERVAL_SECONDS),
    )
