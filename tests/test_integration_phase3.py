"""Unit tests for House 3D integration phase 3 (QR, subentry constraints, sensor helpers)."""

from __future__ import annotations

import base64
import json
import sys
import types
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from custom_components.house3d.const import (
    CONF_BINDING_ID,
    CONF_BINDING_LABEL,
    CONF_KEY_VER,
    CONF_PANEL_ICON,
    CONF_PANEL_PATH,
    CONF_PANEL_TITLE,
    CONF_PLAN_ID,
    CONF_PSK,
    CONF_SHOW_IN_SIDEBAR,
    DOMAIN,
    SUBENTRY_TYPE_PLAN,
    SUBENTRY_TYPE_WECHAT,
)
from custom_components.house3d.coordinator import collect_wechat_subentries
from custom_components.house3d.qrcode import render_qr_data_uri


def _load_sensor_helpers():
    ha = sys.modules.setdefault("homeassistant", types.ModuleType("homeassistant"))
    comp = sys.modules.setdefault("homeassistant.components", types.ModuleType("homeassistant.components"))
    sensor_mod = types.ModuleType("homeassistant.components.sensor")
    sensor_mod.SensorEntity = type("SensorEntity", (), {})
    sys.modules.setdefault("homeassistant.components.sensor", sensor_mod)

    helpers = sys.modules.setdefault("homeassistant.helpers", types.ModuleType("homeassistant.helpers"))
    dev_reg = types.ModuleType("homeassistant.helpers.device_registry")
    dev_reg.DeviceInfo = dict
    sys.modules.setdefault("homeassistant.helpers.device_registry", dev_reg)

    uc = types.ModuleType("homeassistant.helpers.update_coordinator")
    uc.CoordinatorEntity = type("CoordinatorEntity", (), {})
    sys.modules.setdefault("homeassistant.helpers.update_coordinator", uc)

    from custom_components.house3d.sensor import (
        bytes_to_mb_floor,
        format_expiry_date,
        make_binding_entity_id,
    )

    return bytes_to_mb_floor, format_expiry_date, make_binding_entity_id


class TestPhase3Glue(unittest.TestCase):
    def test_qr_renders_svg_data_uri(self) -> None:
        uri = render_qr_data_uri("https://ha-relay.anan.pro/p/tok#v=1&kind=new&psk=abc&kv=1")
        self.assertTrue(uri.startswith("data:image/svg+xml;base64,"))
        svg = base64.b64decode(uri.split(",", 1)[1]).decode("utf-8")
        self.assertIn("<svg", svg)
        # Ensure explicit white background & black foreground for HA dark mode readability
        self.assertIn('fill="#fff"', svg.lower())
        self.assertIn('stroke="#000"', svg.lower())

    def test_sensor_formatters(self) -> None:
        bytes_to_mb_floor, format_expiry_date, make_binding_entity_id = _load_sensor_helpers()
        self.assertEqual(bytes_to_mb_floor(0), 0.0)
        self.assertEqual(bytes_to_mb_floor(512 * 1024), 0.5)
        self.assertEqual(bytes_to_mb_floor(1024 * 1024 - 1), 0.99)
        self.assertEqual(bytes_to_mb_floor(1024 * 1024), 1.0)
        self.assertEqual(bytes_to_mb_floor(300 * 1024 * 1024 + 500), 300.0)
        self.assertIsNone(format_expiry_date(None))
        self.assertIsNotNone(format_expiry_date(1800000000))
        self.assertEqual(
            make_binding_entity_id("a1b2c3d4e5f6", "My Phone", "status"),
            "sensor.house3d_my_phone_status",
        )
        self.assertEqual(
            make_binding_entity_id("a1b2c3d4e5f6", "客厅平板", "usage_mb"),
            "sensor.house3d_a1b2c3d4_usage_mb",
        )

    def test_collect_wechat_subentries(self) -> None:
        sub_ok = types.SimpleNamespace(
            subentry_type=SUBENTRY_TYPE_WECHAT,
            title="Phone A",
            data={
                CONF_BINDING_ID: "b1",
                CONF_BINDING_LABEL: "Phone A",
                CONF_KEY_VER: 2,
                CONF_PSK: "psk_val",
            },
        )
        sub_other = types.SimpleNamespace(
            subentry_type="other_type",
            title="Other",
            data={CONF_BINDING_ID: "b2"},
        )
        fake_entry = types.SimpleNamespace(subentries={"s1": sub_ok, "s2": sub_other})
        collected = collect_wechat_subentries(fake_entry)
        self.assertEqual(list(collected.keys()), ["b1"])
        self.assertEqual(collected["b1"]["key_ver"], 2)
        self.assertEqual(collected["b1"]["subentry_id"], "s1")

    def test_subentry_api_invariants(self) -> None:
        comp = ROOT / "custom_components" / "house3d"
        flow_src = (comp / "config_flow.py").read_text(encoding="utf-8")
        # Never call async_update_reload_and_abort on subentries (reloads parent entry)
        self.assertNotIn("self.async_update_reload_and_abort", flow_src)
        self.assertIn("self.async_update_and_abort", flow_src)

        en = json.loads((comp / "translations" / "en.json").read_text(encoding="utf-8"))
        zh = json.loads((comp / "translations" / "zh-Hans.json").read_text(encoding="utf-8"))
        for sub_type in (SUBENTRY_TYPE_WECHAT, SUBENTRY_TYPE_PLAN):
            init_keys = set(en["config_subentries"][sub_type]["initiate_flow"].keys())
            # Official HA subentry API only supports 'user' and 'reconfigure'
            self.assertEqual(init_keys, {"user", "reconfigure"})

        for trans in (en, zh):
            wb = trans["config_subentries"][SUBENTRY_TYPE_WECHAT]
            post_bind = wb["step"]["post_bind"]
            self.assertEqual(
                set(post_bind["menu_options"].keys()),
                {"post_bind_upgrade", "post_bind_done"},
            )
            self.assertIn("{label}", post_bind["description"])
            self.assertIn("binding_created", wb["abort"])
            self.assertIn("binding_created_checkout_failed", wb["abort"])

    def test_collect_plan_subentries_and_panel_url(self) -> None:
        from custom_components.house3d.frontend import build_panel_iframe_url, collect_plan_subentries

        sub_home = types.SimpleNamespace(
            subentry_type=SUBENTRY_TYPE_PLAN,
            title="Home",
            data={
                CONF_PLAN_ID: "default",
                CONF_PANEL_TITLE: "Home",
                CONF_PANEL_ICON: "mdi:home",
                CONF_PANEL_PATH: "house3d",
                CONF_SHOW_IN_SIDEBAR: True,
            },
        )
        sub_studio = types.SimpleNamespace(
            subentry_type=SUBENTRY_TYPE_PLAN,
            title="Studio",
            data={
                CONF_PLAN_ID: "studio",
                CONF_PANEL_TITLE: "Studio",
                CONF_PANEL_ICON: "mdi:desk",
                CONF_PANEL_PATH: "house3d_studio",
                CONF_SHOW_IN_SIDEBAR: True,
            },
        )
        fake_entry = types.SimpleNamespace(subentries={"p1": sub_home, "p2": sub_studio})
        plans = collect_plan_subentries(fake_entry)
        self.assertEqual(set(plans.keys()), {"default", "studio"})
        self.assertEqual(plans["studio"]["path"], "house3d_studio")
        self.assertEqual(
            build_panel_iframe_url("studio", "v123"),
            "/house3d-app/index.html?plan=studio&v=v123",
        )

    def test_dynamic_wechat_subentry_registers_sensors(self) -> None:
        import asyncio

        class _SensorEntity:
            pass

        class _CoordinatorEntity:
            def __init__(self, coordinator) -> None:
                self.coordinator = coordinator

        class _DeviceInfo(dict):
            def __init__(self, **kw) -> None:
                super().__init__(**kw)

        ha_sensor = types.ModuleType("homeassistant.components.sensor")
        ha_sensor.SensorEntity = _SensorEntity
        ha_dr = types.ModuleType("homeassistant.helpers.device_registry")
        ha_dr.DeviceInfo = _DeviceInfo
        ha_uc = types.ModuleType("homeassistant.helpers.update_coordinator")
        ha_uc.CoordinatorEntity = _CoordinatorEntity

        stubs = {
            "homeassistant.components.sensor": ha_sensor,
            "homeassistant.helpers.device_registry": ha_dr,
            "homeassistant.helpers.update_coordinator": ha_uc,
        }
        prev = {name: sys.modules.get(name) for name in stubs}
        sys.modules.update(stubs)
        try:
            from custom_components.house3d.sensor import async_setup_entry

            listeners: list = []
            unload_cbs: list = []
            added: list[tuple[list, str | None]] = []

            sub1 = types.SimpleNamespace(
                subentry_type=SUBENTRY_TYPE_WECHAT,
                title="Phone A",
                data={CONF_BINDING_ID: "b1", CONF_BINDING_LABEL: "Phone A"},
            )
            sub2 = types.SimpleNamespace(
                subentry_type=SUBENTRY_TYPE_WECHAT,
                title="Phone B",
                data={CONF_BINDING_ID: "b2", CONF_BINDING_LABEL: "Phone B"},
            )

            entry = types.SimpleNamespace(
                entry_id="e1",
                subentries={"s1": sub1},
                add_update_listener=lambda fn: (listeners.append(fn), lambda: None)[1],
                async_on_unload=lambda cb: unload_cbs.append(cb),
            )
            coordinator = types.SimpleNamespace(
                data={}, async_add_listener=lambda *_a, **_kw: lambda: None
            )
            runtime = types.SimpleNamespace(
                is_running=True,
                state=types.SimpleNamespace(is_binding_frozen=lambda _bid: False, repairs={}),
            )
            hass = types.SimpleNamespace(
                data={DOMAIN: {"e1": {"coordinator": coordinator, "relay_runtime": runtime}}}
            )

            def _add_entities(entities, config_subentry_id=None):
                added.append((list(entities), config_subentry_id))

            async def _run() -> None:
                await async_setup_entry(hass, entry, _add_entities)
                self.assertEqual(len(added), 1)
                self.assertEqual(added[0][1], "s1")
                self.assertEqual(len(added[0][0]), 4)

                # Re-firing with no new subentries does not duplicate entities.
                await listeners[0](hass, entry)
                self.assertEqual(len(added), 1)

                # Adding a new subentry dynamically registers its 4 sensor entities.
                entry.subentries["s2"] = sub2
                await listeners[0](hass, entry)
                self.assertEqual(len(added), 2)
                self.assertEqual(added[1][1], "s2")
                self.assertEqual(len(added[1][0]), 4)

            asyncio.run(_run())
        finally:
            for name, old in prev.items():
                if old is None:
                    sys.modules.pop(name, None)
                else:
                    sys.modules[name] = old


if __name__ == "__main__":
    unittest.main()
