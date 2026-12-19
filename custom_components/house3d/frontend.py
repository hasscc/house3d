"""Static frontend hosting and built-in sidebar panel registration for House 3D."""

from __future__ import annotations

import json
import logging
import re
from pathlib import Path
from typing import TYPE_CHECKING, Any

from homeassistant.components import frontend
from homeassistant.components.http import StaticPathConfig

from .const import (
    CONF_PANEL_ICON,
    CONF_PANEL_PATH,
    CONF_PANEL_TITLE,
    CONF_SHOW_IN_SIDEBAR,
    DEFAULT_PANEL_ICON,
    DEFAULT_PANEL_PATH,
    DEFAULT_PANEL_TITLE,
    DOMAIN,
    STATIC_ASSETS_URL_PATH,
    STATIC_URL_PATH,
)

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

_LOGGER = logging.getLogger(__name__)

_BUILD_RE = re.compile(r'assets/index-([^".]+)\.js')
_STATIC_REGISTERED_KEY = f"{DOMAIN}_static_registered"
_ACTIVE_PANEL_PATH_KEY = f"{DOMAIN}_active_panel_path"


def frontend_dir() -> Path:
    """Return the bundled frontend directory inside the integration."""
    return Path(__file__).resolve().parent / "frontend"


def read_build_version(base_dir: Path | None = None) -> str:
    """Extract the Vite entry hash from index.html, falling back to manifest version."""
    root = base_dir or frontend_dir()
    index_html = root / "index.html"
    if index_html.is_file():
        try:
            text = index_html.read_text(encoding="utf-8")
            match = _BUILD_RE.search(text)
            if match:
                return match.group(1)
        except OSError as err:
            _LOGGER.warning("Could not read House 3D index.html: %s", err)

    manifest = Path(__file__).resolve().parent / "manifest.json"
    try:
        data = json.loads(manifest.read_text(encoding="utf-8"))
        return str(data.get("version", "0.1.0"))
    except (OSError, ValueError):
        return "0.1.0"


def panel_options(entry: ConfigEntry) -> dict[str, Any]:
    """Resolve effective panel options from entry.options with fallback to entry.data."""
    merged = {**entry.data, **entry.options}
    raw_path = str(merged.get(CONF_PANEL_PATH, DEFAULT_PANEL_PATH)).strip().strip("/")
    return {
        CONF_SHOW_IN_SIDEBAR: bool(merged.get(CONF_SHOW_IN_SIDEBAR, True)),
        CONF_PANEL_TITLE: str(merged.get(CONF_PANEL_TITLE, DEFAULT_PANEL_TITLE)).strip()
        or DEFAULT_PANEL_TITLE,
        CONF_PANEL_ICON: str(merged.get(CONF_PANEL_ICON, DEFAULT_PANEL_ICON)).strip()
        or DEFAULT_PANEL_ICON,
        CONF_PANEL_PATH: raw_path or DEFAULT_PANEL_PATH,
    }


async def async_register_static_files(hass: HomeAssistant) -> bool:
    """Register static HTTP paths for the bundled House 3D web app."""
    if hass.data.get(_STATIC_REGISTERED_KEY):
        return True

    root = frontend_dir()
    if not (root / "index.html").is_file():
        _LOGGER.warning(
            "House 3D frontend files are missing at %s. "
            "Run tools/build_integration.sh or install a packaged release.",
            root,
        )
        return False

    configs = []
    assets_dir = root / "assets"
    if assets_dir.is_dir():
        configs.append(
            StaticPathConfig(
                STATIC_ASSETS_URL_PATH,
                str(assets_dir),
                cache_headers=True,
            )
        )
    # Keep index.html uncached so integration upgrades take effect immediately.
    configs.append(
        StaticPathConfig(
            STATIC_URL_PATH,
            str(root),
            cache_headers=False,
        )
    )

    await hass.http.async_register_static_paths(configs)
    hass.data[_STATIC_REGISTERED_KEY] = True
    return True


async def async_sync_panel(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """Register, update, or remove the built-in iframe panel based on entry options."""
    opts = panel_options(entry)
    previous_path: str | None = hass.data.get(_ACTIVE_PANEL_PATH_KEY)
    target_path = opts[CONF_PANEL_PATH]

    if previous_path and (not opts[CONF_SHOW_IN_SIDEBAR] or previous_path != target_path):
        frontend.async_remove_panel(hass, previous_path)
        hass.data.pop(_ACTIVE_PANEL_PATH_KEY, None)

    if not opts[CONF_SHOW_IN_SIDEBAR]:
        return

    version = await hass.async_add_executor_job(read_build_version)
    iframe_url = f"{STATIC_URL_PATH}/index.html?v={version}"

    frontend.async_register_built_in_panel(
        hass,
        component_name="iframe",
        sidebar_title=opts[CONF_PANEL_TITLE],
        sidebar_icon=opts[CONF_PANEL_ICON],
        frontend_url_path=target_path,
        config={"url": iframe_url},
        require_admin=False,
        update=True,
    )
    hass.data[_ACTIVE_PANEL_PATH_KEY] = target_path


async def async_unregister_panel(hass: HomeAssistant) -> None:
    """Remove the registered sidebar panel if present."""
    active_path: str | None = hass.data.pop(_ACTIVE_PANEL_PATH_KEY, None)
    if active_path:
        frontend.async_remove_panel(hass, active_path)
