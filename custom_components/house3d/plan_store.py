"""Persistent floor-plan storage, legacy migration, and WebSocket commands."""

from __future__ import annotations

import hashlib
import json
import logging
from collections.abc import Callable
from datetime import datetime, timezone
from pathlib import Path
from typing import TYPE_CHECKING, Any

from .const import (
    DOMAIN,
    LEGACY_PLAN_STORAGE_FILE,
    PLAN_STORAGE_KEY,
    PLAN_STORAGE_VERSION,
)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

_LOGGER = logging.getLogger(__name__)

_WS_REGISTERED_KEY = f"{DOMAIN}_ws_registered"
_PLAN_STORE_KEY = f"{DOMAIN}_plan_store"


def plan_version(plan: dict[str, Any] | None) -> str | None:
    """Return a deterministic content hash for a plan dict, or None when empty."""
    if not isinstance(plan, dict):
        return None
    canonical = json.dumps(plan, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:16]


def _extract_ha_id(link: Any) -> str | None:
    if not isinstance(link, dict):
        return None
    if link.get("service") != "homeassistant":
        return None
    entity_id = link.get("id")
    if not isinstance(entity_id, str):
        return None
    entity_id = entity_id.strip()
    if "." not in entity_id:
        return None
    domain, obj = entity_id.split(".", 1)
    if not domain or not obj:
        return None
    return entity_id


def extract_plan_entities(plan: dict[str, Any] | None) -> list[str]:
    """Return sorted, deduplicated Home Assistant entity IDs referenced by the plan."""
    if not isinstance(plan, dict):
        return []
    found: set[str] = set()

    for light in plan.get("lights") or ():
        if isinstance(light, dict):
            eid = _extract_ha_id(light.get("link"))
            if eid:
                found.add(eid)

    for ac in plan.get("acs") or ():
        if isinstance(ac, dict):
            for key in ("link", "sensor"):
                eid = _extract_ha_id(ac.get(key))
                if eid:
                    found.add(eid)

    for scene in plan.get("scenes") or ():
        if isinstance(scene, dict):
            eid = _extract_ha_id(scene.get("link"))
            if eid:
                found.add(eid)

    return sorted(found)


def read_legacy_plan(storage_dir: Path) -> dict[str, Any] | None:
    """Read an existing plan from the legacy house3d-data Lovelace storage file (read-only)."""
    legacy_file = storage_dir / LEGACY_PLAN_STORAGE_FILE
    if not legacy_file.is_file():
        return None
    try:
        raw = json.loads(legacy_file.read_text(encoding="utf-8"))
    except (OSError, ValueError) as err:
        _LOGGER.warning("Could not read legacy House 3D storage %s: %s", legacy_file, err)
        return None

    data = raw.get("data") if isinstance(raw, dict) else None
    cfg = data.get("config") if isinstance(data, dict) else None
    if not isinstance(cfg, dict):
        return None
    plan = cfg.get("house3d_plan")
    if not isinstance(plan, dict):
        return None

    prev = cfg.get("house3d_plan_prev")
    return {
        "plan": plan,
        "prev": prev if isinstance(prev, dict) else None,
        "version": plan_version(plan),
        "saved": cfg.get("saved") if isinstance(cfg.get("saved"), str) else None,
        "by": cfg.get("by") if isinstance(cfg.get("by"), str) else None,
    }


class PlanStore:
    """Manages House 3D plan persistence in Home Assistant's .storage directory."""

    def __init__(self, hass: HomeAssistant) -> None:
        from homeassistant.helpers.storage import Store

        self._hass = hass
        self._store: Store[dict[str, Any]] = Store(hass, PLAN_STORAGE_VERSION, PLAN_STORAGE_KEY)
        self._data: dict[str, Any] = {
            "plan": None,
            "prev": None,
            "version": None,
            "saved": None,
            "by": None,
        }
        self._listeners: list[Callable[[dict[str, Any] | None, list[str]], None]] = []

    @property
    def plan(self) -> dict[str, Any] | None:
        return self._data.get("plan")

    @property
    def version(self) -> str | None:
        return self._data.get("version")

    @property
    def saved(self) -> str | None:
        return self._data.get("saved")

    @property
    def saved_by(self) -> str | None:
        return self._data.get("by")

    @property
    def entities(self) -> list[str]:
        return extract_plan_entities(self.plan)

    def add_listener(
        self, callback: Callable[[dict[str, Any] | None, list[str]], None]
    ) -> Callable[[], None]:
        """Subscribe to plan updates. Returns an unsubscribe callable."""
        self._listeners.append(callback)

        def _unsub() -> None:
            if callback in self._listeners:
                self._listeners.remove(callback)

        return _unsub

    async def async_load(self) -> None:
        """Load plan from Store, migrating from legacy house3d-data on first run if present."""
        loaded = await self._store.async_load()
        if isinstance(loaded, dict) and isinstance(loaded.get("plan"), dict):
            self._data = {
                "plan": loaded["plan"],
                "prev": loaded.get("prev") if isinstance(loaded.get("prev"), dict) else None,
                "version": loaded.get("version") or plan_version(loaded["plan"]),
                "saved": loaded.get("saved"),
                "by": loaded.get("by"),
            }
            return

        storage_dir = Path(self._hass.config.path(".storage"))
        migrated = await self._hass.async_add_executor_job(read_legacy_plan, storage_dir)
        if migrated is not None:
            self._data = migrated
            await self._store.async_save(self._data)
            _LOGGER.info(
                "Migrated existing House 3D plan from %s (version %s)",
                LEGACY_PLAN_STORAGE_FILE,
                self._data["version"],
            )

    async def async_save(self, plan: dict[str, Any], by: str | None = None) -> dict[str, Any]:
        """Persist a new plan, preserving the previous version and notifying listeners."""
        if not isinstance(plan, dict):
            raise ValueError("Plan must be a JSON object")

        prev = self._data.get("plan")
        version = plan_version(plan)
        saved = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        self._data = {
            "plan": plan,
            "prev": prev if isinstance(prev, dict) else None,
            "version": version,
            "saved": saved,
            "by": by,
        }
        await self._store.async_save(self._data)

        entities = self.entities
        for listener in list(self._listeners):
            try:
                listener(plan, entities)
            except Exception:  # pragma: no cover - defensive listener isolation
                _LOGGER.exception("Error in House 3D plan update listener")

        return {"version": version, "saved": saved}

    def as_payload(self) -> dict[str, Any]:
        """Return the payload for house3d/plan/get."""
        return {
            "plan": self._data.get("plan"),
            "version": self._data.get("version"),
            "saved": self._data.get("saved"),
            "by": self._data.get("by"),
        }

    def as_lovelace_payload(self) -> dict[str, Any]:
        """Return a lovelace/config-compatible payload for legacy/relay callers."""
        return {
            "views": [],
            "house3d_plan": self._data.get("plan"),
            "house3d_plan_prev": self._data.get("prev"),
            "saved": self._data.get("saved"),
            "by": self._data.get("by"),
            "version": self._data.get("version"),
        }


def get_plan_store(hass: HomeAssistant) -> PlanStore | None:
    """Return the active PlanStore instance if loaded."""
    return hass.data.get(_PLAN_STORE_KEY)


def set_plan_store(hass: HomeAssistant, store: PlanStore | None) -> None:
    """Store or clear the active PlanStore instance in hass.data."""
    if store is None:
        hass.data.pop(_PLAN_STORE_KEY, None)
    else:
        hass.data[_PLAN_STORE_KEY] = store


def async_register_ws_commands(hass: HomeAssistant) -> None:
    """Register House 3D WebSocket API commands once per HA runtime."""
    if hass.data.get(_WS_REGISTERED_KEY):
        return

    import voluptuous as vol
    from homeassistant.components import websocket_api

    @websocket_api.websocket_command({vol.Required("type"): "house3d/plan/get"})
    @websocket_api.async_response
    async def ws_plan_get(
        hass: HomeAssistant,
        connection: websocket_api.ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        store = get_plan_store(hass)
        if store is None:
            connection.send_error(msg["id"], "not_ready", "House 3D integration is not loaded")
            return
        connection.send_result(msg["id"], store.as_payload())

    @websocket_api.websocket_command(
        {
            vol.Required("type"): "house3d/plan/save",
            vol.Required("plan"): dict,
        }
    )
    @websocket_api.require_admin
    @websocket_api.async_response
    async def ws_plan_save(
        hass: HomeAssistant,
        connection: websocket_api.ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        store = get_plan_store(hass)
        if store is None:
            connection.send_error(msg["id"], "not_ready", "House 3D integration is not loaded")
            return
        user_name = connection.user.name if connection.user else None
        result = await store.async_save(msg["plan"], by=user_name)
        connection.send_result(msg["id"], result)

    websocket_api.async_register_command(hass, ws_plan_get)
    websocket_api.async_register_command(hass, ws_plan_save)
    hass.data[_WS_REGISTERED_KEY] = True
