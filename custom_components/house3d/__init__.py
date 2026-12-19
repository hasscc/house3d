"""House 3D Home Assistant integration."""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING

from .const import DOMAIN, MIN_HA_VERSION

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


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Set up House 3D from a config entry."""
    from homeassistant.exceptions import ConfigEntryError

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

    entry.async_on_unload(entry.add_update_listener(_async_options_updated))

    hass.data.setdefault(DOMAIN, {})[entry.entry_id] = {
        "plan_store": plan_store,
    }
    return True


async def _async_options_updated(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """Apply panel option updates in place without reloading the parent entry."""
    from .frontend import async_sync_panel

    await async_sync_panel(hass, entry)


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Unload a House 3D config entry."""
    from .frontend import async_unregister_panel
    from .plan_store import set_plan_store

    await async_unregister_panel(hass)
    set_plan_store(hass, None)
    domain_data = hass.data.get(DOMAIN)
    if isinstance(domain_data, dict):
        domain_data.pop(entry.entry_id, None)
    return True
