"""Sensor entities for each bound WeChat subentry."""

from __future__ import annotations

import math
import re
from datetime import datetime, timezone
from typing import TYPE_CHECKING, Any

from homeassistant.components.sensor import SensorEntity
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .const import CONF_BINDING_ID, CONF_BINDING_LABEL, DOMAIN, SUBENTRY_TYPE_WECHAT

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback


def format_expiry_date(expiry_exclusive: int | None) -> str | None:
    """Format left-closed right-open expiry_exclusive as YYYY-MM-DD (inclusive end day)."""
    if not isinstance(expiry_exclusive, int) or expiry_exclusive <= 0:
        return None
    inclusive_ts = expiry_exclusive - 1
    dt = datetime.fromtimestamp(inclusive_ts, tz=timezone.utc).astimezone()
    return dt.strftime("%Y-%m-%d")


def bytes_to_mb_floor(total_bytes: int | None) -> float:
    """Convert bytes to MB floored to 2 decimal places (1 MB = 1024 * 1024 bytes)."""
    if not isinstance(total_bytes, int) or total_bytes <= 0:
        return 0.0
    return math.floor(total_bytes * 100 / (1024 * 1024)) / 100


def _sync_subentry_sensors(
    entry: ConfigEntry,
    coordinator: Any,
    runtime: Any,
    async_add_entities: AddConfigEntryEntitiesCallback,
    registered_subentries: set[str],
) -> None:
    """Register sensor entities for any newly added WeChat binding subentries."""
    registered_subentries.intersection_update(entry.subentries.keys())
    for subentry_id, subentry in entry.subentries.items():
        if subentry_id in registered_subentries:
            continue
        if subentry.subentry_type != SUBENTRY_TYPE_WECHAT:
            continue
        binding_id = str(subentry.data.get(CONF_BINDING_ID, ""))
        if not binding_id:
            continue
        label = str(subentry.data.get(CONF_BINDING_LABEL) or subentry.title)
        entities = [
            House3DBindingSensor(coordinator, runtime, binding_id, label, "status"),
            House3DBindingSensor(coordinator, runtime, binding_id, label, "plan"),
            House3DBindingSensor(coordinator, runtime, binding_id, label, "usage_mb"),
            House3DBindingSensor(coordinator, runtime, binding_id, label, "expires_at"),
        ]
        async_add_entities(entities, config_subentry_id=subentry_id)
        registered_subentries.add(subentry_id)


async def async_setup_entry(
    hass: HomeAssistant,
    entry: ConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Set up sensors for every WeChat binding subentry."""
    entry_data = hass.data.get(DOMAIN, {}).get(entry.entry_id)
    if not entry_data:
        return
    coordinator = entry_data.get("coordinator")
    runtime = entry_data.get("relay_runtime")
    if coordinator is None or runtime is None:
        return

    registered_subentries: set[str] = set()
    _sync_subentry_sensors(
        entry, coordinator, runtime, async_add_entities, registered_subentries
    )

    async def _on_entry_updated(_hass: HomeAssistant, updated_entry: ConfigEntry) -> None:
        _sync_subentry_sensors(
            updated_entry, coordinator, runtime, async_add_entities, registered_subentries
        )

    entry.async_on_unload(entry.add_update_listener(_on_entry_updated))


_NON_ALNUM_RE = re.compile(r"[^a-z0-9]+")


def make_binding_entity_id(binding_id: str, label: str, kind: str) -> str:
    """Build a clean ASCII entity_id with a fixed sensor.house3d_ prefix."""
    slug = _NON_ALNUM_RE.sub("_", (label or "").lower()).strip("_")
    if not slug:
        slug = _NON_ALNUM_RE.sub("", binding_id.lower())[:8] or "binding"
    return f"sensor.house3d_{slug}_{kind}"


_SENSOR_ICONS: dict[str, str] = {
    "status": "mdi:connection",
    "plan": "mdi:crown-outline",
    "usage_mb": "mdi:swap-vertical",
    "expires_at": "mdi:calendar-clock",
}


class House3DBindingSensor(CoordinatorEntity, SensorEntity):
    """Represents one metric of a bound WeChat remote account."""

    _attr_has_entity_name = True

    def __init__(
        self,
        coordinator: Any,
        runtime: Any,
        binding_id: str,
        label: str,
        kind: str,
    ) -> None:
        super().__init__(coordinator)
        self._runtime = runtime
        self._binding_id = binding_id
        self._label = label
        self._kind = kind
        self._attr_unique_id = f"{binding_id}_{kind}"
        self._attr_translation_key = f"binding_{kind}"
        self._attr_icon = _SENSOR_ICONS.get(kind)
        self.entity_id = make_binding_entity_id(binding_id, label, kind)
        if kind == "usage_mb":
            self._attr_native_unit_of_measurement = "MB"
            self._attr_suggested_display_precision = 2
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, binding_id)},
            name=f"3D智家 ({label})",
            manufacturer="3D智家",
            model="WeChat Relay Binding",
        )

    def _status_item(self) -> dict[str, Any]:
        data = self.coordinator.data
        if isinstance(data, dict):
            item = data.get(self._binding_id)
            if isinstance(item, dict):
                return item
        return {}

    @property
    def native_value(self) -> Any:
        item = self._status_item()
        if self._kind == "status":
            if self._runtime.state.is_binding_frozen(self._binding_id):
                return "repair" if self._binding_id in self._runtime.state.repairs else "frozen"
            if item.get("status") == "revoked":
                return "revoked"
            if item and not item.get("qualified", 1):
                return "paused"
            return "active" if self._runtime.is_running else "disabled"

        if self._kind == "plan":
            return item.get("plan") or "free"

        if self._kind == "usage_mb":
            raw_used = item.get("used_bytes")
            if raw_used is None:
                raw_used = int(item.get("quota_used_up", 0) or 0) + int(
                    item.get("quota_used_down", 0) or 0
                )
            return bytes_to_mb_floor(int(raw_used or 0))

        if self._kind == "expires_at":
            return format_expiry_date(item.get("expiry_exclusive"))

        return None
