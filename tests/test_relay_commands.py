"""Tests for the 6 in-process relay commands and default-deny call_service policy."""

from __future__ import annotations

import sys
import unittest
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from custom_components.house3d.relay.commands import (
    CommandDeniedError,
    RelayCommandDispatcher,
    validate_service_call,
)


@dataclass
class FakeState:
    entity_id: str
    state: str
    attributes: dict[str, Any]

    def as_dict(self) -> dict[str, Any]:
        return {
            "entity_id": self.entity_id,
            "state": self.state,
            "attributes": self.attributes,
        }


class FakeStates:
    def __init__(self, items: list[FakeState]) -> None:
        self._items = items

    def async_all(self) -> list[FakeState]:
        return list(self._items)


class FakeBus:
    def __init__(self) -> None:
        self.listeners: list[Any] = []

    def async_listen(self, event_type: str, cb: Any):
        self.listeners.append((event_type, cb))

        def _unsub():
            self.listeners = [(t, f) for t, f in self.listeners if f is not cb]

        return _unsub

    def fire(self, event_type: str, data: dict[str, Any]) -> None:
        evt = type("Evt", (), {"event_type": event_type, "data": data})()
        for t, cb in list(self.listeners):
            if t == event_type:
                cb(evt)


class FakeServices:
    def __init__(self) -> None:
        self.calls: list[tuple[str, str, dict[str, Any]]] = []

    async def async_call(
        self, domain: str, service: str, data: dict[str, Any], *, blocking: bool = True, context: Any = None
    ) -> None:
        self.calls.append((domain, service, dict(data)))


class FakeHass:
    def __init__(self, states: list[FakeState]) -> None:
        self.states = FakeStates(states)
        self.bus = FakeBus()
        self.services = FakeServices()


class TestServiceValidation(unittest.TestCase):
    ALLOWED = frozenset(
        {
            "light.living",
            "switch.fan_plug",
            "climate.master",
            "media_player.tv",
            "vacuum.roborock",
            "scene.movie",
            "cover.living_curtain",
        }
    )

    def test_valid_calls_pass(self) -> None:
        call = validate_service_call(
            {
                "domain": "light",
                "service": "turn_on",
                "target": {"entity_id": "light.living"},
                "service_data": {"brightness_pct": 80, "color_temp_kelvin": 4000},
            },
            self.ALLOWED,
        )
        self.assertEqual(call.entity_ids, ["light.living"])
        self.assertEqual(call.service_data["brightness_pct"], 80)

        call2 = validate_service_call(
            {
                "domain": "vacuum",
                "service": "send_command",
                "service_data": {
                    "entity_id": "vacuum.roborock",
                    "command": "app_segment_clean",
                    "params": [16, 17],
                },
            },
            self.ALLOWED,
        )
        self.assertEqual(call2.entity_ids, ["vacuum.roborock"])

        call3 = validate_service_call(
            {
                "domain": "cover",
                "service": "set_cover_position",
                "target": {"entity_id": "cover.living_curtain"},
                "service_data": {"position": 50},
            },
            self.ALLOWED,
        )
        self.assertEqual(call3.entity_ids, ["cover.living_curtain"])
        self.assertEqual(call3.service_data["position"], 50)

        with self.assertRaises(CommandDeniedError) as ctx:
            validate_service_call(
                {
                    "domain": "cover",
                    "service": "set_cover_position",
                    "target": {"entity_id": "cover.living_curtain"},
                    "service_data": {"position": 101},
                },
                self.ALLOWED,
            )
        self.assertEqual(ctx.exception.code, "invalid_param")

    def test_rule1_reject_entity_outside_plan(self) -> None:
        with self.assertRaises(CommandDeniedError) as ctx:
            validate_service_call(
                {"domain": "light", "service": "turn_on", "target": {"entity_id": "light.secret"}},
                self.ALLOWED,
            )
        self.assertEqual(ctx.exception.code, "forbidden_entity")

    def test_rule2_reject_forbidden_domain_cross_domain_and_unlisted_service(self) -> None:
        with self.assertRaises(CommandDeniedError) as ctx:
            validate_service_call(
                {"domain": "shell_command", "service": "run", "target": {"entity_id": "light.living"}},
                self.ALLOWED,
            )
        self.assertEqual(ctx.exception.code, "forbidden_domain")

        with self.assertRaises(CommandDeniedError) as ctx:
            validate_service_call(
                {"domain": "lock", "service": "unlock", "target": {"entity_id": "lock.front"}},
                self.ALLOWED | {"lock.front"},
            )
        self.assertEqual(ctx.exception.code, "forbidden_domain")

        with self.assertRaises(CommandDeniedError) as ctx:
            validate_service_call(
                {"domain": "light", "service": "turn_on", "target": {"entity_id": "switch.fan_plug"}},
                self.ALLOWED,
            )
        self.assertEqual(ctx.exception.code, "domain_mismatch")

        with self.assertRaises(CommandDeniedError) as ctx:
            validate_service_call(
                {"domain": "light", "service": "reload", "target": {"entity_id": "light.living"}},
                self.ALLOWED,
            )
        self.assertEqual(ctx.exception.code, "forbidden_service")

    def test_rule3_reject_missing_all_wildcard_and_template_entity(self) -> None:
        for bad_target in (None, "all", "light.*", "{{ states('light.living') }}"):
            msg: dict[str, Any] = {"domain": "light", "service": "turn_on"}
            if bad_target is not None:
                msg["target"] = {"entity_id": bad_target}
            with self.assertRaises(CommandDeniedError):
                validate_service_call(msg, self.ALLOWED)

    def test_rule4_reject_non_entity_selectors(self) -> None:
        for selector in ("area_id", "device_id", "floor_id", "label_id"):
            with self.assertRaises(CommandDeniedError) as ctx:
                validate_service_call(
                    {
                        "domain": "light",
                        "service": "turn_on",
                        "target": {"entity_id": "light.living", selector: "living"},
                    },
                    self.ALLOWED,
                )
            self.assertEqual(ctx.exception.code, "forbidden_selector")

    def test_rule5_reject_unknown_out_of_range_or_template_params(self) -> None:
        with self.assertRaises(CommandDeniedError) as ctx:
            validate_service_call(
                {
                    "domain": "light",
                    "service": "turn_on",
                    "target": {"entity_id": "light.living"},
                    "service_data": {"extra_evil": 1},
                },
                self.ALLOWED,
            )
        self.assertEqual(ctx.exception.code, "forbidden_param")

        with self.assertRaises(CommandDeniedError) as ctx:
            validate_service_call(
                {
                    "domain": "light",
                    "service": "turn_on",
                    "target": {"entity_id": "light.living"},
                    "service_data": {"brightness_pct": 150},
                },
                self.ALLOWED,
            )
        self.assertEqual(ctx.exception.code, "invalid_param")

        with self.assertRaises(CommandDeniedError) as ctx:
            validate_service_call(
                {
                    "domain": "media_player",
                    "service": "select_source",
                    "target": {"entity_id": "media_player.tv"},
                    "service_data": {"source": "{{ secret }}"},
                },
                self.ALLOWED,
            )
        self.assertEqual(ctx.exception.code, "invalid_param")


class TestRelayCommandDispatcher(unittest.IsolatedAsyncioTestCase):
    async def test_six_commands_and_filtering(self) -> None:
        hass = FakeHass(
            [
                FakeState("light.living", "on", {"brightness": 200}),
                FakeState("lock.front", "locked", {}),
                FakeState("sun.sun", "above_horizon", {"elevation": 30}),
            ]
        )
        sent: list[tuple[int, dict[str, Any]]] = []
        unsubs: list[Any] = []
        active = {"b1": True}

        disp = RelayCommandDispatcher(
            hass=hass,
            get_plan_entities=lambda bid: {"light.living"},
            get_plan_payload=lambda bid, pid: (
                {"plan_id": pid or "default", "plan": {"name": "Home"}, "version": "v1"}
                if pid in (None, "default")
                else None
            ),
            get_lovelace_payload=lambda bid: {"views": [], "house3d_plan": {"name": "Home"}, "version": "v1"},
            list_plans=lambda bid: [{"id": "default", "name": "Home", "version": "v1", "is_default": True}],
            is_binding_active=lambda bid: active.get(bid, False),
            get_binding_label=lambda bid: "Alice",
            send_response=lambda sid, msg: (sent.append((sid, msg)) or True),
            attach_unsubscriber=lambda sid, fn: unsubs.append(fn),
        )

        await disp.handle_message(1, "b1", {"id": 1, "type": "ping"})
        self.assertEqual(sent[-1][1], {"id": 1, "type": "pong"})

        await disp.handle_message(1, "b1", {"id": 2, "type": "auth/current_user"})
        user = sent[-1][1]["result"]
        self.assertEqual(user["name"], "Alice")
        self.assertFalse(user["is_admin"])

        # get_states must exclude lock.front
        await disp.handle_message(1, "b1", {"id": 3, "type": "get_states"})
        ids = {s["entity_id"] for s in sent[-1][1]["result"]}
        self.assertEqual(ids, {"light.living", "sun.sun"})

        # lovelace/config only allows house3d-data
        await disp.handle_message(1, "b1", {"id": 4, "type": "lovelace/config", "url_path": "other"})
        self.assertFalse(sent[-1][1]["success"])
        await disp.handle_message(1, "b1", {"id": 5, "type": "lovelace/config", "url_path": "house3d-data"})
        self.assertTrue(sent[-1][1]["success"])
        self.assertEqual(sent[-1][1]["result"]["house3d_plan"], {"name": "Home"})

        # house3d/plan/list and house3d/plan/get with per-binding authorization
        hass.config = SimpleNamespace(location_name="  我的家  ")
        await disp.handle_message(1, "b1", {"id": 51, "type": "house3d/plan/list"})
        self.assertTrue(sent[-1][1]["success"])
        self.assertEqual(sent[-1][1]["result"]["plans"][0]["id"], "default")
        self.assertEqual(sent[-1][1]["result"]["ha_name"], "我的家")

        hass.config = SimpleNamespace(location_name="   ")
        await disp.handle_message(1, "b1", {"id": 511, "type": "house3d/plan/list"})
        self.assertIsNone(sent[-1][1]["result"]["ha_name"])

        await disp.handle_message(1, "b1", {"id": 52, "type": "house3d/plan/get", "plan_id": "studio"})
        self.assertFalse(sent[-1][1]["success"])
        self.assertEqual(sent[-1][1]["error"]["code"], "forbidden")

        # subscribe_events filters state_changed to plan entities only
        await disp.handle_message(1, "b1", {"id": 6, "type": "subscribe_events", "event_type": "state_changed"})
        self.assertTrue(sent[-1][1]["success"])
        before = len(sent)
        hass.bus.fire("state_changed", {"entity_id": "lock.front", "new_state": FakeState("lock.front", "unlocked", {})})
        self.assertEqual(len(sent), before)
        hass.bus.fire("state_changed", {"entity_id": "light.living", "new_state": FakeState("light.living", "off", {})})
        self.assertEqual(len(sent), before + 1)
        self.assertEqual(sent[-1][1]["event"]["data"]["entity_id"], "light.living")

        # call_service executes when valid
        await disp.handle_message(
            1,
            "b1",
            {"id": 7, "type": "call_service", "domain": "light", "service": "turn_off", "target": {"entity_id": "light.living"}},
        )
        self.assertTrue(sent[-1][1]["success"])
        self.assertEqual(hass.services.calls, [("light", "turn_off", {"entity_id": "light.living"})])

        # Revoked binding is rejected immediately on next command
        active["b1"] = False
        await disp.handle_message(1, "b1", {"id": 8, "type": "get_states"})
        self.assertFalse(sent[-1][1]["success"])
        self.assertEqual(sent[-1][1]["error"]["code"], "unauthorized")

    async def test_nested_datetime_in_state_serializes_cleanly(self) -> None:
        import json

        dt = datetime(2026, 12, 21, 5, 1, 41, tzinfo=timezone.utc)
        hass = FakeHass(
            [
                FakeState(
                    "light.living",
                    "on",
                    {"updated_at": dt, "history": [{"at": dt}]},
                )
            ]
        )
        sent: list[tuple[int, dict[str, Any]]] = []
        disp = RelayCommandDispatcher(
            hass=hass,
            get_plan_entities=lambda bid: {"light.living"},
            get_plan_payload=lambda bid, pid: {"plan_id": pid or "default", "plan": {}, "version": "v1"},
            get_lovelace_payload=lambda bid: {},
            is_binding_active=lambda bid: True,
            get_binding_label=lambda bid: "Alice",
            send_response=lambda sid, msg: (sent.append((sid, msg)) or True),
            attach_unsubscriber=lambda sid, fn: None,
        )
        await disp.handle_message(1, "b1", {"id": 9, "type": "get_states"})
        payload = sent[-1][1]
        # Must be strictly JSON-serializable without TypeError
        encoded = json.dumps(payload)
        self.assertIn("2026-12-21T05:01:41+00:00", encoded)


if __name__ == "__main__":
    unittest.main()
