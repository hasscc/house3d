"""Home Assistant Repair issue helpers for House 3D relay anomalies."""

from __future__ import annotations

from typing import TYPE_CHECKING

from .const import DOMAIN

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

_ACTIVE_ISSUES_KEY = f"{DOMAIN}_active_repair_issues"


def _issue_id(entry_id: str, kind: str, target_id: str) -> str:
    return f"{entry_id}_{kind}_{target_id}"


def async_sync_repairs(
    hass: HomeAssistant,
    entry_id: str,
    *,
    binding_repairs: dict[str, str],
    failed_revocations: list[str],
) -> None:
    """Create new HA Repair issues and clear resolved ones for a config entry."""
    from homeassistant.helpers import issue_registry as ir

    desired: dict[str, tuple[str, dict[str, str]]] = {}
    for binding_id, reason in binding_repairs.items():
        iid = _issue_id(entry_id, "binding", binding_id)
        desired[iid] = (
            "relay_binding_repair",
            {"binding_id": binding_id, "reason": reason},
        )
    for binding_id in failed_revocations:
        iid = _issue_id(entry_id, "revoke", binding_id)
        desired[iid] = (
            "relay_revoke_failed",
            {"binding_id": binding_id},
        )

    tracked: set[str] = hass.data.setdefault(_ACTIVE_ISSUES_KEY, {}).setdefault(entry_id, set())

    for stale_id in list(tracked - set(desired)):
        ir.async_delete_issue(hass, DOMAIN, stale_id)
        tracked.discard(stale_id)

    for iid, (translation_key, placeholders) in desired.items():
        ir.async_create_issue(
            hass,
            DOMAIN,
            iid,
            is_fixable=False,
            is_persistent=True,
            severity=ir.IssueSeverity.WARNING,
            translation_key=translation_key,
            translation_placeholders=placeholders,
        )
        tracked.add(iid)


def async_clear_all_repairs(hass: HomeAssistant, entry_id: str) -> None:
    """Delete all repair issues owned by this config entry on unload."""
    from homeassistant.helpers import issue_registry as ir

    by_entry: dict[str, set[str]] = hass.data.get(_ACTIVE_ISSUES_KEY, {})
    for iid in list(by_entry.pop(entry_id, set())):
        ir.async_delete_issue(hass, DOMAIN, iid)
