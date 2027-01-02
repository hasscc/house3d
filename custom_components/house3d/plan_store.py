"""Persistent multi-plan storage, legacy migration, and WebSocket commands."""

from __future__ import annotations

import hashlib
import json
import logging
from collections.abc import Callable, Iterable
from datetime import datetime, timezone
from pathlib import Path
from typing import TYPE_CHECKING, Any

from .const import (
    DEFAULT_PLAN_ID,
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


def get_ha_location_name(hass: Any) -> str | None:
    """Return the configured Home Assistant location_name, or None when unavailable."""
    raw = getattr(getattr(hass, "config", None), "location_name", None)
    if isinstance(raw, str):
        cleaned = raw.strip()
        if cleaned:
            return cleaned
    return None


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


def _add_plan_entity(found: set[str], raw: Any, domains: tuple[str, ...] | None = None) -> None:
    """Add one entity-like plan field when its domain is allowed."""
    if not isinstance(raw, str):
        return
    cleaned = raw.strip()
    domain, sep, obj = cleaned.partition(".")
    if not sep or not domain or not obj:
        return
    if domains is not None and domain not in domains:
        return
    found.add(cleaned)


def extract_plan_entities(plan: dict[str, Any] | None) -> list[str]:
    """Return sorted, deduplicated Home Assistant entity IDs referenced by one plan."""
    if not isinstance(plan, dict):
        return []
    found: set[str] = set()

    for light in plan.get("lights") or ():
        if isinstance(light, dict):
            eid = _extract_ha_id(light.get("link"))
            if eid:
                found.add(eid)
            for key in ("presence", "moving", "distance", "inBed"):
                _add_plan_entity(found, light.get(key), ("binary_sensor", "sensor"))
            _add_plan_entity(found, light.get("vacuumEntity"), ("vacuum",))
            # Car charger sensors: cable / charging are binary sensors, power accepts a lock too.
            _add_plan_entity(found, light.get("plugConnected"), ("binary_sensor",))
            _add_plan_entity(found, light.get("charging"), ("binary_sensor",))
            _add_plan_entity(found, light.get("powered"), ("binary_sensor", "lock"))
            _add_plan_entity(found, light.get("follow"), ("input_boolean",))
            _add_plan_entity(found, light.get("remote"), ("remote",))
            _add_plan_entity(found, light.get("volumeScript"), ("script",))
            colour = light.get("tvColour")
            if isinstance(colour, dict):
                for key in ("interval", "band", "target", "fade"):
                    _add_plan_entity(found, colour.get(key), ("input_number", "input_select"))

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

    weather = plan.get("weather")
    if isinstance(weather, str) and weather.strip().startswith("weather."):
        found.add(weather.strip())

    return sorted(found)


def _normalize_record(raw: Any) -> dict[str, Any]:
    if not isinstance(raw, dict):
        return {"plan": None, "prev": None, "version": None, "saved": None, "by": None}
    plan = raw.get("plan") if isinstance(raw.get("plan"), dict) else None
    prev = raw.get("prev") if isinstance(raw.get("prev"), dict) else None
    return {
        "plan": plan,
        "prev": prev,
        "version": raw.get("version") or plan_version(plan),
        "saved": raw.get("saved") if isinstance(raw.get("saved"), str) else None,
        "by": raw.get("by") if isinstance(raw.get("by"), str) else None,
    }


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


def migrate_v1_to_v2(raw: dict[str, Any] | None) -> dict[str, Any]:
    """Upgrade a v1 single-plan dict to the v2 multi-plan container."""
    if isinstance(raw, dict) and isinstance(raw.get("plans"), dict):
        plans = {
            str(pid): _normalize_record(rec)
            for pid, rec in raw["plans"].items()
            if isinstance(pid, str) and pid
        }
        default_id = str(raw.get("default_id") or DEFAULT_PLAN_ID)
        if default_id not in plans and plans:
            default_id = next(iter(plans))
        return {"default_id": default_id, "plans": plans}

    if isinstance(raw, dict) and isinstance(raw.get("plan"), dict):
        return {
            "default_id": DEFAULT_PLAN_ID,
            "plans": {DEFAULT_PLAN_ID: _normalize_record(raw)},
        }

    return {"default_id": DEFAULT_PLAN_ID, "plans": {}}


class PlanStore:
    """Manages one or more House 3D floor plans in Home Assistant's .storage directory."""

    def __init__(self, hass: HomeAssistant) -> None:
        from homeassistant.helpers.storage import Store

        self._hass = hass
        self._store: Store[dict[str, Any]] = Store(
            hass,
            PLAN_STORAGE_VERSION,
            PLAN_STORAGE_KEY,
            minor_version=1,
        )
        self._default_id: str = DEFAULT_PLAN_ID
        self._plans: dict[str, dict[str, Any]] = {}
        self._listeners: list[Callable[[str, dict[str, Any] | None, list[str]], None]] = []

    @property
    def default_id(self) -> str:
        return self._default_id

    @property
    def plan_ids(self) -> list[str]:
        return list(self._plans.keys())

    def _resolve_id(self, plan_id: str | None = None) -> str:
        if isinstance(plan_id, str) and plan_id.strip():
            return plan_id.strip()
        return self._default_id

    def get_record(self, plan_id: str | None = None) -> dict[str, Any]:
        pid = self._resolve_id(plan_id)
        return self._plans.get(
            pid, {"plan": None, "prev": None, "version": None, "saved": None, "by": None}
        )

    @property
    def plan(self) -> dict[str, Any] | None:
        return self.get_record().get("plan")

    @property
    def version(self) -> str | None:
        return self.get_record().get("version")

    @property
    def entities(self) -> list[str]:
        return self.entities_for(None)

    def entities_for(self, plan_ids: Iterable[str] | None = None) -> list[str]:
        """Return sorted HA entity IDs across selected plans (all plans when None/empty)."""
        selected = [pid for pid in (plan_ids or ()) if pid in self._plans]
        targets = selected if plan_ids else list(self._plans.keys())
        found: set[str] = set()
        for pid in targets:
            rec = self._plans.get(pid)
            if rec:
                found.update(extract_plan_entities(rec.get("plan")))
        return sorted(found)

    def list_plans(
        self,
        *,
        titles: dict[str, str] | None = None,
        allowed_ids: Iterable[str] | None = None,
    ) -> list[dict[str, Any]]:
        """Return lightweight plan summaries without full floor-plan JSON."""
        title_map = titles or {}
        all_ids: list[str] = []
        for pid in list(title_map.keys()) + list(self._plans.keys()):
            if pid not in all_ids:
                all_ids.append(pid)

        allowed_set = set(allowed_ids) if allowed_ids else None
        out: list[dict[str, Any]] = []
        for pid in all_ids:
            if allowed_set is not None and pid not in allowed_set:
                continue
            rec = self._plans.get(pid) or {}
            plan_obj = rec.get("plan")
            name = (
                title_map.get(pid)
                or (plan_obj.get("name") if isinstance(plan_obj, dict) else None)
                or pid
            )
            out.append(
                {
                    "id": pid,
                    "name": str(name),
                    "version": rec.get("version"),
                    "saved": rec.get("saved"),
                    "is_default": pid == self._default_id,
                }
            )
        return out

    def add_listener(
        self, callback: Callable[[str, dict[str, Any] | None, list[str]], None]
    ) -> Callable[[], None]:
        """Subscribe to plan updates. Returns an unsubscribe callable."""
        self._listeners.append(callback)

        def _unsub() -> None:
            if callback in self._listeners:
                self._listeners.remove(callback)

        return _unsub

    async def _async_persist(self) -> None:
        await self._store.async_save(
            {"default_id": self._default_id, "plans": self._plans}
        )

    async def async_load(self) -> None:
        """Load plans from Store, migrating from v1 or legacy house3d-data if needed."""
        loaded = await self._store.async_load()
        if isinstance(loaded, dict):
            upgraded = migrate_v1_to_v2(loaded)
            self._default_id = upgraded["default_id"]
            self._plans = upgraded["plans"]
            if "plans" not in loaded and self._plans:
                await self._async_persist()
            if self._plans:
                return

        storage_dir = Path(self._hass.config.path(".storage"))
        migrated = await self._hass.async_add_executor_job(read_legacy_plan, storage_dir)
        if migrated is not None:
            self._default_id = DEFAULT_PLAN_ID
            self._plans[DEFAULT_PLAN_ID] = migrated
            await self._async_persist()
            _LOGGER.info(
                "Migrated existing House 3D plan from %s into plan '%s' (version %s)",
                LEGACY_PLAN_STORAGE_FILE,
                DEFAULT_PLAN_ID,
                migrated["version"],
            )

    async def async_save(
        self,
        plan: dict[str, Any],
        *,
        plan_id: str | None = None,
        by: str | None = None,
    ) -> dict[str, Any]:
        """Persist a plan under plan_id (defaulting to default_id)."""
        if not isinstance(plan, dict):
            raise ValueError("Plan must be a JSON object")

        pid = self._resolve_id(plan_id)
        prev = self._plans.get(pid, {}).get("plan")
        version = plan_version(plan)
        saved = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        self._plans[pid] = {
            "plan": plan,
            "prev": prev if isinstance(prev, dict) else None,
            "version": version,
            "saved": saved,
            "by": by,
        }
        await self._async_persist()

        entities = extract_plan_entities(plan)
        for listener in list(self._listeners):
            try:
                listener(pid, plan, entities)
            except Exception:  # pragma: no cover
                _LOGGER.exception("Error in House 3D plan update listener")

        return {"plan_id": pid, "version": version, "saved": saved}

    async def async_delete(self, plan_id: str) -> bool:
        """Delete a stored plan (e.g. when its floor_plan subentry is removed)."""
        if plan_id not in self._plans:
            return False
        self._plans.pop(plan_id, None)
        if self._default_id == plan_id:
            self._default_id = next(iter(self._plans), DEFAULT_PLAN_ID)
        await self._async_persist()
        return True

    def as_payload(self, plan_id: str | None = None) -> dict[str, Any]:
        """Return the payload for house3d/plan/get."""
        pid = self._resolve_id(plan_id)
        rec = self.get_record(pid)
        return {
            "plan_id": pid,
            "plan": rec.get("plan"),
            "version": rec.get("version"),
            "saved": rec.get("saved"),
            "by": rec.get("by"),
        }

    def as_lovelace_payload(self, plan_id: str | None = None) -> dict[str, Any]:
        """Return a lovelace/config-compatible payload for legacy/relay callers."""
        rec = self.get_record(plan_id)
        return {
            "views": [],
            "house3d_plan": rec.get("plan"),
            "house3d_plan_prev": rec.get("prev"),
            "saved": rec.get("saved"),
            "by": rec.get("by"),
            "version": rec.get("version"),
        }


def get_plan_store(hass: HomeAssistant) -> PlanStore | None:
    return hass.data.get(_PLAN_STORE_KEY)


def set_plan_store(hass: HomeAssistant, store: PlanStore | None) -> None:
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

    from .frontend import collect_plan_subentries

    @websocket_api.websocket_command({vol.Required("type"): "house3d/plan/list"})
    @websocket_api.async_response
    async def ws_plan_list(
        hass: HomeAssistant,
        connection: websocket_api.ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        store = get_plan_store(hass)
        if store is None:
            connection.send_error(msg["id"], "not_ready", "House 3D integration is not loaded")
            return
        titles: dict[str, str] = {}
        for entry in hass.config_entries.async_entries(DOMAIN):
            for pid, meta in collect_plan_subentries(entry).items():
                titles[pid] = meta["title"]
        connection.send_result(
            msg["id"],
            {
                "plans": store.list_plans(titles=titles),
                "ha_name": get_ha_location_name(hass),
            },
        )

    @websocket_api.websocket_command(
        {
            vol.Required("type"): "house3d/plan/get",
            vol.Optional("plan_id"): str,
        }
    )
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
        connection.send_result(msg["id"], store.as_payload(msg.get("plan_id")))

    @websocket_api.websocket_command(
        {
            vol.Required("type"): "house3d/plan/save",
            vol.Required("plan"): dict,
            vol.Optional("plan_id"): str,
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
        result = await store.async_save(
            msg["plan"],
            plan_id=msg.get("plan_id"),
            by=user_name,
        )
        connection.send_result(msg["id"], result)

    websocket_api.async_register_command(hass, ws_plan_list)
    websocket_api.async_register_command(hass, ws_plan_get)
    websocket_api.async_register_command(hass, ws_plan_save)
    hass.data[_WS_REGISTERED_KEY] = True
