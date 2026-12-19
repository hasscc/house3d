"""Config flow and options flow for the House 3D integration."""

from __future__ import annotations

import re
from typing import Any

import voluptuous as vol
from homeassistant.config_entries import ConfigEntry, ConfigFlow, ConfigFlowResult, OptionsFlow
from homeassistant.core import callback

from .const import (
    CONF_PANEL_ICON,
    CONF_PANEL_PATH,
    CONF_PANEL_TITLE,
    CONF_RELAY_ENABLED,
    CONF_SHOW_IN_SIDEBAR,
    DEFAULT_PANEL_ICON,
    DEFAULT_PANEL_PATH,
    DEFAULT_PANEL_TITLE,
    DOMAIN,
)

_PANEL_PATH_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")


def _normalize_path(raw: str) -> str:
    return raw.strip().strip("/").lower()


def _build_schema(defaults: dict[str, Any]) -> vol.Schema:
    return vol.Schema(
        {
            vol.Required(
                CONF_SHOW_IN_SIDEBAR,
                default=bool(defaults.get(CONF_SHOW_IN_SIDEBAR, True)),
            ): bool,
            vol.Required(
                CONF_PANEL_TITLE,
                default=str(defaults.get(CONF_PANEL_TITLE, DEFAULT_PANEL_TITLE)),
            ): str,
            vol.Required(
                CONF_PANEL_ICON,
                default=str(defaults.get(CONF_PANEL_ICON, DEFAULT_PANEL_ICON)),
            ): str,
            vol.Required(
                CONF_PANEL_PATH,
                default=str(defaults.get(CONF_PANEL_PATH, DEFAULT_PANEL_PATH)),
            ): str,
            vol.Required(
                CONF_RELAY_ENABLED,
                default=bool(defaults.get(CONF_RELAY_ENABLED, False)),
            ): bool,
        }
    )


def _validate_input(user_input: dict[str, Any]) -> tuple[dict[str, Any], dict[str, str]]:
    errors: dict[str, str] = {}
    cleaned = dict(user_input)
    path = _normalize_path(str(user_input.get(CONF_PANEL_PATH, DEFAULT_PANEL_PATH)))
    if not _PANEL_PATH_RE.match(path):
        errors[CONF_PANEL_PATH] = "invalid_panel_path"
    cleaned[CONF_PANEL_PATH] = path
    cleaned[CONF_PANEL_TITLE] = (
        str(user_input.get(CONF_PANEL_TITLE, DEFAULT_PANEL_TITLE)).strip() or DEFAULT_PANEL_TITLE
    )
    cleaned[CONF_PANEL_ICON] = (
        str(user_input.get(CONF_PANEL_ICON, DEFAULT_PANEL_ICON)).strip() or DEFAULT_PANEL_ICON
    )
    cleaned[CONF_SHOW_IN_SIDEBAR] = bool(user_input.get(CONF_SHOW_IN_SIDEBAR, True))
    cleaned[CONF_RELAY_ENABLED] = bool(user_input.get(CONF_RELAY_ENABLED, False))
    return cleaned, errors


class House3DConfigFlow(ConfigFlow, domain=DOMAIN):
    """Handle the initial setup flow for House 3D."""

    VERSION = 1

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        await self.async_set_unique_id(DOMAIN)
        self._abort_if_unique_id_configured()

        errors: dict[str, str] = {}
        defaults: dict[str, Any] = {
            CONF_SHOW_IN_SIDEBAR: True,
            CONF_PANEL_TITLE: DEFAULT_PANEL_TITLE,
            CONF_PANEL_ICON: DEFAULT_PANEL_ICON,
            CONF_PANEL_PATH: DEFAULT_PANEL_PATH,
            CONF_RELAY_ENABLED: False,
        }

        if user_input is not None:
            cleaned, errors = _validate_input(user_input)
            defaults = cleaned
            if not errors:
                return self.async_create_entry(title="House 3D", data=cleaned)

        return self.async_show_form(
            step_id="user",
            data_schema=_build_schema(defaults),
            errors=errors,
        )

    @staticmethod
    @callback
    def async_get_options_flow(config_entry: ConfigEntry) -> House3DOptionsFlow:
        return House3DOptionsFlow(config_entry)


class House3DOptionsFlow(OptionsFlow):
    """Handle options updates for House 3D without forcing unnecessary reloads."""

    def __init__(self, config_entry: ConfigEntry) -> None:
        self._config_entry = config_entry

    async def async_step_init(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        errors: dict[str, str] = {}
        defaults = {**self._config_entry.data, **self._config_entry.options}

        if user_input is not None:
            cleaned, errors = _validate_input(user_input)
            defaults = cleaned
            if not errors:
                return self.async_create_entry(title="", data=cleaned)

        return self.async_show_form(
            step_id="init",
            data_schema=_build_schema(defaults),
            errors=errors,
        )
