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

    from aiohttp import web
    from homeassistant.components.http import HomeAssistantView

    index_html = root / "index.html"

    class House3DAppIndexView(HomeAssistantView):
        """Serve frontend/index.html at /house3d-app/ and redirect /house3d-app."""

        url = STATIC_URL_PATH
        extra_urls = [f"{STATIC_URL_PATH}/"]
        name = f"{DOMAIN}:app_index"
        requires_auth = False

        async def get(self, request: web.Request) -> web.StreamResponse:
            if not request.path.endswith("/"):
                target = f"{STATIC_URL_PATH}/"
                if request.query_string:
                    target = f"{target}?{request.query_string}"
                raise web.HTTPFound(location=target)
            return web.FileResponse(
                index_html,
                headers={"Cache-Control": "no-store"},
            )

    hass.http.register_view(House3DAppIndexView())
    hass.data[_STATIC_REGISTERED_KEY] = True
    return True


async def async_get_system_default_panel(hass: HomeAssistant) -> str | None:
    """Return the system-wide default dashboard URL path from HA frontend storage."""
    try:
        from homeassistant.components.frontend import storage as frontend_storage

        store = await frontend_storage.async_system_store(hass)
        core = store.data.get("core")
        if isinstance(core, dict):
            value = core.get("default_panel")
            if isinstance(value, str) and value.strip():
                return value.strip()
    except Exception as err:
        _LOGGER.debug("Could not read HA system default_panel: %s", err)
    return None


async def async_set_system_default_panel(
    hass: HomeAssistant, panel_path: str | None
) -> None:
    """Set or clear the system-wide default dashboard URL path in HA frontend storage."""
    from homeassistant.components.frontend import storage as frontend_storage

    store = await frontend_storage.async_system_store(hass)
    raw_core = store.data.get("core")
    core = dict(raw_core) if isinstance(raw_core, dict) else {}
    cleaned = panel_path.strip().strip("/") if isinstance(panel_path, str) else ""
    if cleaned:
        core["default_panel"] = cleaned
    else:
        core.pop("default_panel", None)
    await store.async_set_item("core", core)


def _get_frontend_panels(hass: Any) -> dict[str, Any]:
    data_panels = getattr(frontend, "DATA_PANELS", "frontend_panels")
    panels = hass.data.get(data_panels, {})
    return panels if isinstance(panels, dict) else {}


def _get_active_panel_map(hass: Any) -> dict[str, Any]:
    active = hass.data.get(_ACTIVE_PANEL_PATHS_KEY)
    if isinstance(active, dict):
        return active
    if isinstance(active, set):
        upgraded = {str(p): None for p in active}
        hass.data[_ACTIVE_PANEL_PATHS_KEY] = upgraded
        return upgraded
    upgraded = {}
    hass.data[_ACTIVE_PANEL_PATHS_KEY] = upgraded
    return upgraded


def _is_panel_owned(panels: dict[str, Any], url_path: str, recorded_panel: Any) -> bool:
    if recorded_panel is not None:
        return panels.get(url_path) is recorded_panel
    return url_path not in panels


def get_owned_panel_paths(hass: Any) -> set[str]:
    """Return panel paths currently registered and owned by House 3D."""
    panels = _get_frontend_panels(hass)
    active = _get_active_panel_map(hass)
    return {
        path
        for path, recorded in active.items()
        if _is_panel_owned(panels, path, recorded)
    }


def get_external_panel_paths(
    hass: Any, *, own_paths: set[str] | None = None
) -> set[str]:
    """Return registered HA frontend panel paths not owned by this integration."""
    panels = _get_frontend_panels(hass)
    owned = get_owned_panel_paths(hass)
    allowed = own_paths or set()
    return {
        str(path)
        for path in panels
        if path not in allowed and path not in owned
    }


async def async_sync_panels(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """Register, update, or remove built-in iframe panels for every floor_plan subentry."""
    plans = collect_plan_subentries(entry)
    desired: dict[str, dict[str, Any]] = {}
    for meta in plans.values():
        if meta["show_in_sidebar"]:
            desired[meta["path"]] = meta

    panels = _get_frontend_panels(hass)
    active = _get_active_panel_map(hass)

    removed_paths: set[str] = set()
    for stale_path in list(active.keys() - set(desired)):
        recorded = active.pop(stale_path, None)
        if _is_panel_owned(panels, stale_path, recorded):
            frontend.async_remove_panel(hass, stale_path)
            removed_paths.add(stale_path)

    if removed_paths:
        current_default = await async_get_system_default_panel(hass)
        if current_default in removed_paths:
            try:
                await async_set_system_default_panel(hass, None)
            except Exception as err:
                _LOGGER.warning("Could not reset default_panel after removal: %s", err)

    if not desired:
        return

    version = await hass.async_add_executor_job(read_build_version)
    panels = _get_frontend_panels(hass)
    for url_path, meta in desired.items():
        in_registry = url_path in panels
        is_owned = url_path in active and _is_panel_owned(
            panels, url_path, active.get(url_path)
        )
        if in_registry and not is_owned:
            active.pop(url_path, None)
            _LOGGER.warning(
                "Skipping House 3D panel '%s': path is already owned by another panel",
                url_path,
            )
            continue
        frontend.async_register_built_in_panel(
            hass,
            component_name="iframe",
            sidebar_title=meta["title"],
            sidebar_icon=meta["icon"],
            frontend_url_path=url_path,
            config={"url": build_panel_iframe_url(meta["plan_id"], version)},
            require_admin=False,
            update=is_owned,
        )
        active[url_path] = _get_frontend_panels(hass).get(url_path)


async def async_unregister_panels(hass: HomeAssistant) -> set[str]:
    """Remove all registered House 3D sidebar panels and return the removed paths."""
    active = hass.data.pop(_ACTIVE_PANEL_PATHS_KEY, {})
    if isinstance(active, set):
        active = {str(p): None for p in active}
    panels = _get_frontend_panels(hass)
    removed: set[str] = set()
    for path, recorded in list(active.items()):
        if _is_panel_owned(panels, path, recorded):
            frontend.async_remove_panel(hass, path)
            removed.add(path)
    return removed
