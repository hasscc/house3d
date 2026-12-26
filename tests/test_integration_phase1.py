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


if __name__ == "__main__":
    unittest.main()
