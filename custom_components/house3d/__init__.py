"""House 3D Home Assistant integration."""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any

from .const import CONF_RELAY_ENABLED, DOMAIN, MIN_HA_VERSION

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

_LOGGER = logging.getLogger(__name__)


def is_supported_ha_version(current: str, minimum: str = MIN_HA_VERSION) -> bool:
    """Return True if the running Home Assistant version satisfies the minimum requirement."""
    try:
        from awesomeversion import AwesomeVersion

        return AwesomeVersion(current) >= AwesomeVersion(minimum)
    except Exception:
        def _parts(ver: str) -> tuple[int, ...]:
            nums = []
            for part in ver.split("."):
                digits = "".join(ch for ch in part if ch.isdigit())
                nums.append(int(digits) if digits else 0)
            return tuple(nums)

        return _parts(current) >= _parts(minimum)


def _is_relay_enabled(entry: Any) -> bool:
    merged = {**(getattr(entry, "data", None) or {}), **(getattr(entry, "options", None) or {})}
    return bool(merged.get(CONF_RELAY_ENABLED, False))


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Set up House 3D from a config entry."""
    from homeassistant.const import Platform
    from homeassistant.exceptions import ConfigEntryError

    from .coordinator import House3DRelayRuntime, create_status_coordinator
    from .frontend import async_register_static_files, async_sync_panel
    from .plan_store import PlanStore, async_register_ws_commands, set_plan_store

    current_version = getattr(hass.config, "version", "") or ""
    if not is_supported_ha_version(current_version, MIN_HA_VERSION):
        raise ConfigEntryError(
            f"House 3D requires Home Assistant {MIN_HA_VERSION} or newer "
            f"(running {current_version or 'unknown'})."
        )

    plan_store = PlanStore(hass)
    await plan_store.async_load()
    set_plan_store(hass, plan_store)
    async_register_ws_commands(hass)

    await async_register_static_files(hass)
    await async_sync_panel(hass, entry)

    relay_runtime = House3DRelayRuntime(hass, entry, plan_store)
    coordinator = create_status_coordinator(hass, relay_runtime)

    hass.data.setdefault(DOMAIN, {})[entry.entry_id] = {
        "plan_store": plan_store,
        "relay_runtime": relay_runtime,
        "coordinator": coordinator,
    }

    if _is_relay_enabled(entry):
        try:
            await relay_runtime.async_start()
            await coordinator.async_refresh()
        except Exception as err:
            _LOGGER.warning("House 3D relay failed to start on setup: %s", err)

    await hass.config_entries.async_forward_entry_setups(entry, [Platform.SENSOR])
    entry.async_on_unload(entry.add_update_listener(_async_entry_updated))
    return True


async def _async_entry_updated(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """Handle options or subentry updates in place without reloading the parent entry."""
    from .frontend import async_sync_panel

    await async_sync_panel(hass, entry)

    entry_data = hass.data.get(DOMAIN, {}).get(entry.entry_id) or {}
    relay_runtime = entry_data.get("relay_runtime")
    coordinator = entry_data.get("coordinator")
    if relay_runtime is None:
        return

    want_relay = _is_relay_enabled(entry)
    if want_relay and not relay_runtime.is_running:
        try:
            await relay_runtime.async_start()
            if coordinator is not None:
                await coordinator.async_refresh()
        except Exception as err:
            _LOGGER.warning("Failed to enable House 3D relay: %s", err)
    elif not want_relay and relay_runtime.is_running:
        await relay_runtime.async_stop()
    elif relay_runtime.is_running:
        await relay_runtime.async_handle_subentries_changed()


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Unload a House 3D config entry."""
    from homeassistant.const import Platform

    from .frontend import async_unregister_panel
    from .plan_store import set_plan_store

    unload_ok = await hass.config_entries.async_unload_platforms(entry, [Platform.SENSOR])

    domain_data = hass.data.get(DOMAIN)
    entry_data = domain_data.pop(entry.entry_id, None) if isinstance(domain_data, dict) else None
    if isinstance(entry_data, dict) and entry_data.get("relay_runtime") is not None:
        await entry_data["relay_runtime"].async_stop()

    await async_unregister_panel(hass)
    set_plan_store(hass, None)
    return unload_ok
