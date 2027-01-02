"""Unit tests for House 3D integration phase 1 (no HA runtime required)."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from custom_components.house3d import is_supported_ha_version
from custom_components.house3d.const import (
    DEFAULT_PANEL_PATH,
    DOMAIN,
    LEGACY_PLAN_STORAGE_FILE,
    MIN_HA_VERSION,
    RELAY_URL,
)
from custom_components.house3d.plan_store import (
    extract_plan_entities,
    migrate_v1_to_v2,
    plan_version,
    read_legacy_plan,
)

# Import read_build_version without requiring homeassistant at import time
import importlib.util
import types


def _load_frontend_read_build_version():
    ha = types.ModuleType("homeassistant")
    ha_comp = types.ModuleType("homeassistant.components")
    ha_fe = types.ModuleType("homeassistant.components.frontend")
    ha_http = types.ModuleType("homeassistant.components.http")
    ha_http.StaticPathConfig = object
    sys.modules.setdefault("homeassistant", ha)
    sys.modules.setdefault("homeassistant.components", ha_comp)
    sys.modules.setdefault("homeassistant.components.frontend", ha_fe)
    sys.modules.setdefault("homeassistant.components.http", ha_http)

    from custom_components.house3d.frontend import read_build_version

    return read_build_version


class TestPhase1ConstantsAndVersion(unittest.TestCase):
    def test_constants(self) -> None:
        self.assertEqual(DOMAIN, "house3d")
        self.assertEqual(MIN_HA_VERSION, "2026.12.2")
        self.assertEqual(RELAY_URL, "https://ha-relay.anan.pro")
        self.assertEqual(DEFAULT_PANEL_PATH, "house3d")

    def test_version_gate(self) -> None:
        self.assertTrue(is_supported_ha_version("2026.12.2"))
        self.assertTrue(is_supported_ha_version("2026.12.3"))
        self.assertTrue(is_supported_ha_version("2027.1.0"))
        self.assertFalse(is_supported_ha_version("2026.12.1"))
        self.assertFalse(is_supported_ha_version("2026.11.1"))
        self.assertFalse(is_supported_ha_version(""))


class TestPlanStoreHelpers(unittest.TestCase):
    def test_plan_version_deterministic(self) -> None:
        a = {"name": "Home", "rooms": [{"id": "living", "rect": [0, 0, 4, 4]}]}
        b = {"rooms": [{"rect": [0, 0, 4, 4], "id": "living"}], "name": "Home"}
        c = {"name": "Other", "rooms": [{"id": "living", "rect": [0, 0, 4, 4]}]}

        self.assertIsNotNone(plan_version(a))
        self.assertEqual(plan_version(a), plan_version(b))
        self.assertNotEqual(plan_version(a), plan_version(c))
        self.assertIsNone(plan_version(None))

    def test_extract_plan_entities(self) -> None:
        plan = {
            "lights": [
                {"id": "l1", "link": {"service": "homeassistant", "id": "light.living"}},
                {"id": "l2", "link": {"service": "homeassistant", "id": "media_player.tv"}},
                {"id": "l3", "link": {"service": "hue", "id": "light.ignored"}},
                {"id": "l4", "link": {"service": "homeassistant", "id": "light.living"}},
                {"id": "l5", "link": {"service": "homeassistant", "id": "bad_no_dot"}},
                {
                    "id": "cam1",
                    "type": "camera",
                    "link": {"service": "homeassistant", "id": "camera.entry"},
                    "presence": "binary_sensor.entry_presence",
                    "distance": "sensor.entry_distance",
                    "inBed": "switch.not_a_sensor",
                },
                {
                    "id": "vac1",
                    "type": "vacuum",
                    "vacuumEntity": "vacuum.robot_cleaner",
                },
                {
                    "id": "car1",
                    "type": "car",
                    "plugConnected": "binary_sensor.car_plug",
                    "charging": "binary_sensor.car_charging",
                    "powered": "lock.car_power",
                },
                {
                    "id": "tv1",
                    "type": "tv",
                    "follow": "input_boolean.tv_follows",
                    "remote": "remote.tv",
                    "volumeScript": "script.tv_volume",
                    "tvColour": {
                        "interval": "input_number.tv_interval",
                        "band": "input_number.tv_band",
                        "light": "living.tv_backlight",
                        "target": "input_select.tv_target",
                        "fade": "input_number.tv_fade",
                    },
                },
            ],
            "acs": [
                {
                    "id": "ac1",
                    "link": {"service": "homeassistant", "id": "climate.master"},
                    "sensor": {"service": "homeassistant", "id": "sensor.master_temp"},
                }
            ],
            "scenes": [
                {"id": "s1", "link": {"service": "homeassistant", "id": "scene.movie"}}
            ],
        }
        self.assertEqual(
            extract_plan_entities(plan),
            [
                "binary_sensor.car_charging",
                "binary_sensor.car_plug",
                "binary_sensor.entry_presence",
                "camera.entry",
                "climate.master",
                "input_boolean.tv_follows",
                "input_number.tv_band",
                "input_number.tv_fade",
                "input_number.tv_interval",
                "input_select.tv_target",
                "light.living",
                "lock.car_power",
                "media_player.tv",
                "remote.tv",
                "scene.movie",
                "script.tv_volume",
                "sensor.entry_distance",
                "sensor.master_temp",
                "vacuum.robot_cleaner",
            ],
        )
        self.assertEqual(extract_plan_entities(None), [])

    def test_read_legacy_plan(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            storage = Path(tmp)
            self.assertIsNone(read_legacy_plan(storage))

            legacy_file = storage / LEGACY_PLAN_STORAGE_FILE
            legacy_file.write_text("{not valid json", encoding="utf-8")
            self.assertIsNone(read_legacy_plan(storage))

            plan = {"name": "Legacy Home", "rooms": []}
            prev = {"name": "Older Home", "rooms": []}
            legacy_file.write_text(
                json.dumps(
                    {
                        "version": 1,
                        "data": {
                            "config": {
                                "views": [],
                                "house3d_plan": plan,
                                "house3d_plan_prev": prev,
                                "saved": "2026-12-10T15:00:00Z",
                                "by": "Admin",
                            }
                        },
                    }
                ),
                encoding="utf-8",
            )
            migrated = read_legacy_plan(storage)
            self.assertIsNotNone(migrated)
            assert migrated is not None
            self.assertEqual(migrated["plan"], plan)
            self.assertEqual(migrated["prev"], prev)
            self.assertEqual(migrated["version"], plan_version(plan))
            self.assertEqual(migrated["saved"], "2026-12-10T15:00:00Z")
            self.assertEqual(migrated["by"], "Admin")

    def test_migrate_v1_to_v2(self) -> None:
        v1 = {"plan": {"name": "Main", "rooms": []}, "prev": None, "version": "abc"}
        v2 = migrate_v1_to_v2(v1)
        self.assertEqual(v2["default_id"], "default")
        self.assertIn("default", v2["plans"])
        self.assertEqual(v2["plans"]["default"]["plan"]["name"], "Main")
        # Already v2 passes through
        self.assertEqual(migrate_v1_to_v2(v2), v2)


class TestFrontendAndMetadata(unittest.TestCase):
    def test_read_build_version(self) -> None:
        read_build_version = _load_frontend_read_build_version()
        manifest = json.loads(
            (ROOT / "custom_components" / "house3d" / "manifest.json").read_text(encoding="utf-8")
        )
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            # Missing index.html falls back to manifest version
            self.assertEqual(read_build_version(root), manifest["version"])

            (root / "index.html").write_text(
                '<script type="module" src="./assets/index-AbCd1234.js"></script>',
                encoding="utf-8",
            )
            self.assertEqual(read_build_version(root), "AbCd1234")

    def test_json_metadata_and_translations(self) -> None:
        comp = ROOT / "custom_components" / "house3d"
        manifest = json.loads((comp / "manifest.json").read_text(encoding="utf-8"))
        hacs = json.loads((ROOT / "hacs.json").read_text(encoding="utf-8"))
        en = json.loads((comp / "translations" / "en.json").read_text(encoding="utf-8"))
        zh = json.loads((comp / "translations" / "zh-Hans.json").read_text(encoding="utf-8"))

        self.assertEqual(manifest["domain"], "house3d")
        self.assertTrue(manifest["single_config_entry"])
        self.assertTrue(hacs["zip_release"])
        self.assertEqual(hacs["filename"], "house3d.zip")
        self.assertEqual(hacs["homeassistant"], "2026.12.2")

        def _keys(obj: dict, prefix: str = "") -> set[str]:
            out: set[str] = set()
            for k, v in obj.items():
                full = f"{prefix}.{k}" if prefix else k
                if isinstance(v, dict):
                    out |= _keys(v, full)
                else:
                    out.add(full)
            return out

        self.assertEqual(_keys(en), _keys(zh))


class TestSystemDefaultPanel(unittest.IsolatedAsyncioTestCase):
    async def test_get_set_and_clear_default_panel(self) -> None:
        _load_frontend_read_build_version()
        from custom_components.house3d import frontend as fe_mod

        class _FakeStore:
            def __init__(self) -> None:
                self.data = {"core": {"theme": "dark"}}

            async def async_set_item(self, key: str, value) -> None:
                self.data[key] = value

        fake_store = _FakeStore()
        fake_storage = types.ModuleType("homeassistant.components.frontend.storage")

        async def _fake_async_system_store(_hass):
            return fake_store

        fake_storage.async_system_store = _fake_async_system_store
        prev_storage = sys.modules.get("homeassistant.components.frontend.storage")
        sys.modules["homeassistant.components.frontend.storage"] = fake_storage
        sys.modules["homeassistant.components.frontend"].storage = fake_storage
        try:
            self.assertIsNone(await fe_mod.async_get_system_default_panel(object()))

            await fe_mod.async_set_system_default_panel(object(), "/house3d/")
            self.assertEqual(fake_store.data["core"], {"theme": "dark", "default_panel": "house3d"})
            self.assertEqual(await fe_mod.async_get_system_default_panel(object()), "house3d")

            await fe_mod.async_set_system_default_panel(object(), None)
            self.assertEqual(fake_store.data["core"], {"theme": "dark"})
            self.assertIsNone(await fe_mod.async_get_system_default_panel(object()))
        finally:
            if prev_storage is None:
                sys.modules.pop("homeassistant.components.frontend.storage", None)
                if hasattr(sys.modules["homeassistant.components.frontend"], "storage"):
                    delattr(sys.modules["homeassistant.components.frontend"], "storage")
            else:
                sys.modules["homeassistant.components.frontend.storage"] = prev_storage
                sys.modules["homeassistant.components.frontend"].storage = prev_storage

    async def test_sync_panels_resets_default_when_removed(self) -> None:
        _load_frontend_read_build_version()
        from custom_components.house3d import frontend as fe_mod

        class _FakeStore:
            def __init__(self, default_panel: str) -> None:
                self.data = {"core": {"theme": "light", "default_panel": default_panel}}

            async def async_set_item(self, key: str, value) -> None:
                self.data[key] = value

        class _FakeHass:
            def __init__(self, active_paths: set[str]) -> None:
                self.data = {"house3d_active_panel_paths": set(active_paths)}

            async def async_add_executor_job(self, func, *args):
                return func(*args)

        class _FakeSub:
            def __init__(self, plan_id: str, path: str, show: bool = True) -> None:
                self.subentry_type = "floor_plan"
                self.title = plan_id
                self.data = {
                    "plan_id": plan_id,
                    "panel_title": plan_id,
                    "panel_icon": "mdi:home",
                    "panel_path": path,
                    "show_in_sidebar": show,
                }

        class _FakeEntry:
            def __init__(self, subs: dict, entry_id: str = "e1") -> None:
                self.entry_id = entry_id
                self.subentries = subs

        removed: list[str] = []
        registered: list[str] = []
        fe_api = sys.modules["homeassistant.components.frontend"]
        prev_remove = getattr(fe_api, "async_remove_panel", None)
        prev_reg = getattr(fe_api, "async_register_built_in_panel", None)
        fe_api.async_remove_panel = lambda _hass, path: removed.append(path)
        fe_api.async_register_built_in_panel = (
            lambda _hass, **kw: registered.append(kw["frontend_url_path"])
        )

        fake_storage = types.ModuleType("homeassistant.components.frontend.storage")
        fake_store = _FakeStore("house3d")

        async def _fake_async_system_store(_hass):
            return fake_store

        fake_storage.async_system_store = _fake_async_system_store
        prev_storage = sys.modules.get("homeassistant.components.frontend.storage")
        sys.modules["homeassistant.components.frontend.storage"] = fake_storage
        fe_api.storage = fake_storage
        try:
            # Removing an unrelated panel keeps default_panel intact.
            hass = _FakeHass({"house3d", "house3d_2"})
            entry = _FakeEntry({"s1": _FakeSub("default", "house3d")})
            await fe_mod.async_sync_panels(hass, entry)
            self.assertEqual(removed, ["house3d_2"])
            self.assertEqual(fake_store.data["core"].get("default_panel"), "house3d")

            # Hiding the default panel removes it and clears default_panel.
            removed.clear()
            entry_hidden = _FakeEntry({"s1": _FakeSub("default", "house3d", show=False)})
            await fe_mod.async_sync_panels(hass, entry_hidden)
            self.assertEqual(removed, ["house3d"])
            self.assertNotIn("default_panel", fake_store.data["core"])
            self.assertEqual(fake_store.data["core"].get("theme"), "light")

            # Removing the whole integration clears default_panel only if it belongs to this entry.
            import custom_components.house3d as integration_mod

            await fe_mod.async_sync_panels(hass, entry)
            fake_store.data["core"]["default_panel"] = "house3d"
            await integration_mod.async_remove_entry(hass, entry)
            self.assertNotIn("default_panel", fake_store.data["core"])

            fake_store.data["core"]["default_panel"] = "lovelace"
            await integration_mod.async_remove_entry(hass, entry)
            self.assertEqual(fake_store.data["core"].get("default_panel"), "lovelace")

            # Syncing panels never overwrites an external panel (e.g. lovelace).
            registered.clear()
            fe_api.DATA_PANELS = "frontend_panels"
            hass.data["frontend_panels"] = {"lovelace": object()}
            entry_conflict = _FakeEntry(
                {
                    "s1": _FakeSub("default", "house3d"),
                    "s2": _FakeSub("hijack", "lovelace"),
                }
            )
            entry_conflict.entry_id = "e_conflict"
            await fe_mod.async_sync_panels(hass, entry_conflict)
            self.assertEqual(registered, ["house3d"])
            self.assertNotIn("lovelace", hass.data[fe_mod._ACTIVE_PANEL_PATHS_KEY])

            # Removing the integration after skipping a conflicting path keeps external default_panel intact.
            fake_store.data["core"]["default_panel"] = "lovelace"
            removed_panels = await fe_mod.async_unregister_panels(hass)
            hass.data.setdefault(integration_mod._UNLOADED_PANELS_KEY, {})[
                entry_conflict.entry_id
            ] = removed_panels
            await integration_mod.async_remove_entry(hass, entry_conflict)
            self.assertEqual(fake_store.data["core"].get("default_panel"), "lovelace")

            # Removing the integration clears default_panel when it pointed to an owned panel.
            await fe_mod.async_sync_panels(hass, entry_conflict)
            fake_store.data["core"]["default_panel"] = "house3d"
            removed_panels = await fe_mod.async_unregister_panels(hass)
            hass.data.setdefault(integration_mod._UNLOADED_PANELS_KEY, {})[
                entry_conflict.entry_id
            ] = removed_panels
            await integration_mod.async_remove_entry(hass, entry_conflict)
            self.assertNotIn("default_panel", fake_store.data["core"])

            # Unload -> external panel reclaims the same path and becomes default -> remove preserves it.
            await fe_mod.async_sync_panels(hass, entry_conflict)
            removed_panels = await fe_mod.async_unregister_panels(hass)
            hass.data.setdefault(integration_mod._UNLOADED_PANELS_KEY, {})[
                entry_conflict.entry_id
            ] = removed_panels
            hass.data["frontend_panels"]["house3d"] = object()
            fake_store.data["core"]["default_panel"] = "house3d"
            await integration_mod.async_remove_entry(hass, entry_conflict)
            self.assertEqual(fake_store.data["core"].get("default_panel"), "house3d")

            # Disable -> restart HA (empty memory caches) -> remove clears dead default_panel.
            hass.data.pop(fe_mod._ACTIVE_PANEL_PATHS_KEY, None)
            hass.data.pop(integration_mod._UNLOADED_PANELS_KEY, None)
            hass.data["frontend_panels"] = {"lovelace": object()}
            fake_store.data["core"]["default_panel"] = "house3d"
            await integration_mod.async_remove_entry(hass, entry_conflict)
            self.assertNotIn("default_panel", fake_store.data["core"])

            # Disable -> restart HA -> external panel owns same path -> remove preserves it.
            hass.data["frontend_panels"] = {"lovelace": object(), "house3d": object()}
            fake_store.data["core"]["default_panel"] = "house3d"
            await integration_mod.async_remove_entry(hass, entry_conflict)
            self.assertEqual(fake_store.data["core"].get("default_panel"), "house3d")

            # Replaced at runtime -> subsequent sync skips overwrite and unload preserves external panel.
            hass.data["frontend_panels"] = {"lovelace": object()}
            hass.data.pop(fe_mod._ACTIVE_PANEL_PATHS_KEY, None)
            hass.data.pop(integration_mod._UNLOADED_PANELS_KEY, None)

            def _reg_with_obj(_hass, **kw):
                path = kw["frontend_url_path"]
                registered.append(path)
                _hass.data["frontend_panels"][path] = object()

            def _rm_from_reg(_hass, path):
                removed.append(path)
                _hass.data["frontend_panels"].pop(path, None)

            fe_api.async_register_built_in_panel = _reg_with_obj
            fe_api.async_remove_panel = _rm_from_reg
            registered.clear()
            removed.clear()

            await fe_mod.async_sync_panels(hass, entry)
            self.assertEqual(registered, ["house3d"])
            self.assertIn("house3d", fe_mod.get_owned_panel_paths(hass))

            # External panel replaces 'house3d' while House 3D is still running.
            ext_panel = object()
            hass.data["frontend_panels"]["house3d"] = ext_panel
            self.assertNotIn("house3d", fe_mod.get_owned_panel_paths(hass))

            registered.clear()
            await fe_mod.async_sync_panels(hass, entry)
            self.assertEqual(registered, [])
            self.assertIs(hass.data["frontend_panels"]["house3d"], ext_panel)

            fake_store.data["core"]["default_panel"] = "house3d"
            removed_panels = await fe_mod.async_unregister_panels(hass)
            self.assertEqual(removed, [])
            self.assertEqual(removed_panels, set())
            self.assertIs(hass.data["frontend_panels"]["house3d"], ext_panel)
            hass.data.setdefault(integration_mod._UNLOADED_PANELS_KEY, {})[
                entry.entry_id
            ] = removed_panels
            await integration_mod.async_remove_entry(hass, entry)
            self.assertEqual(fake_store.data["core"].get("default_panel"), "house3d")
        finally:
            if prev_remove is None:
                delattr(fe_api, "async_remove_panel")
            else:
                fe_api.async_remove_panel = prev_remove
            if prev_reg is None:
                delattr(fe_api, "async_register_built_in_panel")
            else:
                fe_api.async_register_built_in_panel = prev_reg
            if prev_storage is None:
                sys.modules.pop("homeassistant.components.frontend.storage", None)
                if hasattr(fe_api, "storage"):
                    delattr(fe_api, "storage")
            else:
                sys.modules["homeassistant.components.frontend.storage"] = prev_storage
                fe_api.storage = prev_storage

    def test_register_static_files_serves_dir_and_redirects_slash(self) -> None:
        import asyncio
        import sys
        import types

        from custom_components.house3d import frontend as fe_mod

        class _HTTPFound(Exception):
            def __init__(self, location: str) -> None:
                super().__init__(location)
                self.location = location

        fake_aiohttp = types.ModuleType("aiohttp")
        fake_aiohttp_web = types.SimpleNamespace(
            HTTPFound=_HTTPFound,
            FileResponse=lambda path, headers=None: {
                "path": str(path),
                "headers": headers or {},
            },
            Request=object,
            StreamResponse=object,
        )
        fake_aiohttp.web = fake_aiohttp_web

        http_mod = sys.modules["homeassistant.components.http"]
        prev_view = getattr(http_mod, "HomeAssistantView", None)
        prev_static = getattr(http_mod, "StaticPathConfig", None)

        class _BaseView:
            pass

        http_mod.HomeAssistantView = _BaseView
        http_mod.StaticPathConfig = lambda *a, **kw: (a, kw)
        prev_static_fe = getattr(fe_mod, "StaticPathConfig", None)
        fe_mod.StaticPathConfig = http_mod.StaticPathConfig
        prev_aiohttp = sys.modules.get("aiohttp")
        sys.modules["aiohttp"] = fake_aiohttp

        registered_paths: list = []
        registered_views: list = []

        class _FakeHTTP:
            async def async_register_static_paths(self, configs):
                registered_paths.extend(configs)

            def register_view(self, view):
                registered_views.append(view)

        try:
            with tempfile.TemporaryDirectory() as tmp:
                fe_root = Path(tmp)
                (fe_root / "index.html").write_text("<html></html>", encoding="utf-8")
                (fe_root / "assets").mkdir()
                hass = types.SimpleNamespace(data={}, http=_FakeHTTP())

                async def _run() -> None:
                    prev_dir = fe_mod.frontend_dir
                    fe_mod.frontend_dir = lambda: fe_root
                    try:
                        ok = await fe_mod.async_register_static_files(hass)
                    finally:
                        fe_mod.frontend_dir = prev_dir
                    self.assertTrue(ok)
                    self.assertEqual(len(registered_paths), 2)
                    self.assertEqual(len(registered_views), 1)
                    view = registered_views[0]
                    self.assertEqual(view.url, "/house3d-app")
                    self.assertEqual(view.extra_urls, ["/house3d-app/"])
                    self.assertFalse(view.requires_auth)

                    with self.assertRaises(_HTTPFound) as ctx:
                        await view.get(
                            types.SimpleNamespace(
                                path="/house3d-app", query_string="plan=studio&mode=editor"
                            )
                        )
                    self.assertEqual(
                        ctx.exception.location, "/house3d-app/?plan=studio&mode=editor"
                    )

                    resp = await view.get(
                        types.SimpleNamespace(path="/house3d-app/", query_string="")
                    )
                    self.assertEqual(resp["path"], str(fe_root / "index.html"))
                    self.assertEqual(resp["headers"].get("Cache-Control"), "no-store")

                asyncio.run(_run())
        finally:
            if prev_static_fe is not None:
                fe_mod.StaticPathConfig = prev_static_fe
            if prev_static is None:
                delattr(http_mod, "StaticPathConfig")
            else:
                http_mod.StaticPathConfig = prev_static
            if prev_view is None:
                delattr(http_mod, "HomeAssistantView")
            else:
                http_mod.HomeAssistantView = prev_view
            if prev_aiohttp is None:
                sys.modules.pop("aiohttp", None)
            else:
                sys.modules["aiohttp"] = prev_aiohttp


if __name__ == "__main__":
    unittest.main()
