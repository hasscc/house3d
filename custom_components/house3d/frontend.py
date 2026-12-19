"""Static frontend hosting and multi-plan built-in sidebar panels for House 3D."""

from __future__ import annotations

import json
import logging
import re
from pathlib import Path
from typing import TYPE_CHECKING, Any
from urllib.parse import urlencode

from homeassistant.components import frontend
from homeassistant.components.http import StaticPathConfig

from .const import (
    CONF_PANEL_ICON,
    CONF_PANEL_PATH,
    CONF_PANEL_TITLE,
    CONF_PLAN_ID,
    CONF_SHOW_IN_SIDEBAR,
    DEFAULT_PANEL_ICON,
    DEFAULT_PANEL_PATH,
    DEFAULT_PANEL_TITLE,
    DEFAULT_PLAN_ID,
    DOMAIN,
    STATIC_ASSETS_URL_PATH,
    STATIC_URL_PATH,
    SUBENTRY_TYPE_PLAN,
)

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

_LOGGER = logging.getLogger(__name__)

_BUILD_RE = re.compile(r'assets/index-([^".]+)\.js')
_STATIC_REGISTERED_KEY = f"{DOMAIN}_static_registered"
_ACTIVE_PANEL_PATHS_KEY = f"{DOMAIN}_active_panel_paths"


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


def collect_plan_subentries(entry: Any) -> dict[str, dict[str, Any]]:
    """Return {plan_id: {subentry_id, title, icon, path, show_in_sidebar}} from a ConfigEntry."""
    out: dict[str, dict[str, Any]] = {}
    subentries = getattr(entry, "subentries", None) or {}
    for sub_id, sub in subentries.items():
        if getattr(sub, "subentry_type", None) != SUBENTRY_TYPE_PLAN:
            continue
        data = getattr(sub, "data", None) or {}
        pid = str(data.get(CONF_PLAN_ID) or "").strip()
        if not pid:
            continue
        raw_path = str(data.get(CONF_PANEL_PATH) or "").strip().strip("/")
        default_path = DEFAULT_PANEL_PATH if pid == DEFAULT_PLAN_ID else f"{DEFAULT_PANEL_PATH}_{pid}"
        out[pid] = {
            "subentry_id": sub_id,
            "plan_id": pid,
            "title": str(
                data.get(CONF_PANEL_TITLE) or getattr(sub, "title", "") or DEFAULT_PANEL_TITLE
            ).strip()
            or DEFAULT_PANEL_TITLE,
            "icon": str(data.get(CONF_PANEL_ICON) or DEFAULT_PANEL_ICON).strip()
            or DEFAULT_PANEL_ICON,
            "path": raw_path or default_path,
            "show_in_sidebar": bool(data.get(CONF_SHOW_IN_SIDEBAR, True)),
        }
    return out


def build_panel_iframe_url(plan_id: str, build_version: str) -> str:
    """Build the iframe URL for a floor-plan subentry."""
    query = urlencode({"plan": plan_id, "v": build_version})
    return f"{STATIC_URL_PATH}/index.html?{query}"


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


async def async_sync_panels(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """Register, update, or remove built-in iframe panels for every floor_plan subentry."""
    plans = collect_plan_subentries(entry)
    desired: dict[str, dict[str, Any]] = {}
    for meta in plans.values():
        if meta["show_in_sidebar"]:
            desired[meta["path"]] = meta

    active_paths: set[str] = hass.data.setdefault(_ACTIVE_PANEL_PATHS_KEY, set())

    for stale_path in list(active_paths - set(desired)):
        frontend.async_remove_panel(hass, stale_path)
        active_paths.discard(stale_path)

    if not desired:
        return

    version = await hass.async_add_executor_job(read_build_version)
    for url_path, meta in desired.items():
        frontend.async_register_built_in_panel(
            hass,
            component_name="iframe",
            sidebar_title=meta["title"],
            sidebar_icon=meta["icon"],
            frontend_url_path=url_path,
            config={"url": build_panel_iframe_url(meta["plan_id"], version)},
            require_admin=False,
            update=True,
        )
        active_paths.add(url_path)


async def async_unregister_panels(hass: HomeAssistant) -> None:
    """Remove all registered House 3D sidebar panels."""
    active_paths: set[str] = hass.data.pop(_ACTIVE_PANEL_PATHS_KEY, set())
    for path in list(active_paths):
        frontend.async_remove_panel(hass, path)
