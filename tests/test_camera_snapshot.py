"""Tests for camera snapshot fetching, relay gating, and camera power services."""

from __future__ import annotations

import asyncio
import base64
import io
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from PIL import Image

from custom_components.house3d import media
from custom_components.house3d.media import (
    FEATURE_CAMERA_SNAPSHOT,
    FEATURE_MEDIA_PICTURE,
    async_fetch_camera_snapshot,
)
from custom_components.house3d.relay.commands import (
    CommandDeniedError,
    RelayCommandDispatcher,
    validate_service_call,
)
from custom_components.house3d.relay.e2ee import generate_psk
from custom_components.house3d.relay.protocol import FrameType, encode_json_frame
from custom_components.house3d.relay.tunnel import TunnelMultiplexer


def _make_sample_png(width: int = 800, height: int = 450) -> bytes:
    img = Image.new("RGB", (width, height), (30, 120, 220))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


class _FakeCameraEntity:
    def __init__(self, payload: bytes | None) -> None:
        self.payload = payload
        self.calls = 0

    async def async_camera_image(self):
        self.calls += 1
        return self.payload


class _BlockingCameraEntity:
    def __init__(self, payload: bytes | None) -> None:
        self.payload = payload
        self.calls = 0
        self.release = asyncio.Event()

    async def async_camera_image(self):
        self.calls += 1
        await self.release.wait()
        return self.payload


class _FakeComponent:
    def __init__(self, entities: dict[str, object]) -> None:
        self._entities = entities

    def get_entity(self, entity_id: str):
        return self._entities.get(entity_id)


class _FakeStates:
    def __init__(self, states: dict[str, SimpleNamespace]) -> None:
        self._states = states

    def get(self, entity_id: str):
        return self._states.get(entity_id)

    def async_all(self):
        return list(self._states.values())


def _camera_state(entity_id: str = "camera.front_door", state: str = "idle") -> SimpleNamespace:
    return SimpleNamespace(entity_id=entity_id, state=state, attributes={})


def _camera_hass(entity: object, state: str = "idle", entity_id: str = "camera.front_door"):
    states = {entity_id: _camera_state(entity_id, state)}
    return SimpleNamespace(
        states=_FakeStates(states),
        data={"entity_components": {"camera": _FakeComponent({entity_id: entity})}},
    )


class TestCameraSnapshot(unittest.TestCase):
    def test_fetch_snapshot_resizes_and_does_not_cache_frames(self) -> None:
        async def run() -> None:
            raw = _make_sample_png(800, 450)
            entity = _FakeCameraEntity(raw)
            hass = _camera_hass(entity)

            first = await async_fetch_camera_snapshot(hass, "camera.front_door")
            second = await async_fetch_camera_snapshot(hass, "camera.front_door")

            self.assertTrue(first["available"])
            self.assertEqual(first["mime"], "image/jpeg")
            self.assertEqual(first["width"], 320)
            self.assertEqual(first["height"], 180)
            self.assertNotIn("etag", first)
            self.assertGreater(len(base64.b64decode(first["data"])), 100)
            self.assertEqual(entity.calls, 2)
            self.assertEqual(second["width"], 320)

        asyncio.run(run())

    def test_inactive_camera_skips_fetch_and_non_camera_is_rejected(self) -> None:
        async def run() -> None:
            entity = _FakeCameraEntity(_make_sample_png(640, 360))
            hass = _camera_hass(entity, state="off")
            res = await async_fetch_camera_snapshot(hass, "camera.front_door")
            self.assertEqual(res, {"available": False})
            self.assertEqual(entity.calls, 0)

            with self.assertRaises(ValueError):
                await async_fetch_camera_snapshot(hass, "light.living")

        asyncio.run(run())

    def test_concurrent_snapshot_requests_are_coalesced(self) -> None:
        async def run() -> None:
            entity = _BlockingCameraEntity(_make_sample_png(640, 360))
            hass = _camera_hass(entity)
            t1 = asyncio.create_task(
                async_fetch_camera_snapshot(hass, "camera.front_door")
            )
            t2 = asyncio.create_task(
                async_fetch_camera_snapshot(hass, "camera.front_door")
            )
            while entity.calls == 0:
                await asyncio.sleep(0)
            await asyncio.sleep(0)
            entity.release.set()
            r1, r2 = await asyncio.gather(t1, t2)
            self.assertEqual(entity.calls, 1)
            self.assertEqual(r1["width"], 320)
            self.assertEqual(r1["data"], r2["data"])

        asyncio.run(run())

    def test_ha_camera_helper_is_preferred_when_available(self) -> None:
        async def run() -> None:
            raw = _make_sample_png(640, 360)
            entity = _FakeCameraEntity(raw)
            hass = _camera_hass(entity)

            async def _helper(_hass, _entity_id):
                return True, raw

            with patch.object(media, "_fetch_via_camera_helper", _helper):
                res = await async_fetch_camera_snapshot(hass, "camera.front_door")
            self.assertTrue(res["available"])
            self.assertEqual(res["width"], 320)
            self.assertEqual(entity.calls, 0)

        asyncio.run(run())

    def test_relay_camera_command_checks_feature_entity_and_returns_jpeg(self) -> None:
        async def run() -> None:
            raw = _make_sample_png(640, 360)
            entity = _FakeCameraEntity(raw)
            states = {
                "camera.front_door": _camera_state("camera.front_door", "idle"),
                "camera.secret": _camera_state("camera.secret", "idle"),
            }
            hass = SimpleNamespace(
                states=_FakeStates(states),
                data={
                    "entity_components": {
                        "camera": _FakeComponent(
                            {
                                "camera.front_door": entity,
                                "camera.secret": _FakeCameraEntity(raw),
                            }
                        )
                    }
                },
            )
            sent: list[tuple[int, dict]] = []
            stream_features = {
                1: frozenset({FEATURE_MEDIA_PICTURE}),
                2: frozenset({FEATURE_CAMERA_SNAPSHOT}),
            }
            dispatcher = RelayCommandDispatcher(
                hass=hass,
                get_plan_entities=lambda bid: {"camera.front_door"},
                get_plan_payload=lambda bid, pid: {},
                get_lovelace_payload=lambda bid: {},
                is_binding_active=lambda bid: True,
                get_binding_label=lambda bid: "Test",
                send_response=lambda sid, msg: (sent.append((sid, msg)), True)[1],
                attach_unsubscriber=lambda sid, unsub: None,
                get_stream_features=lambda sid: stream_features.get(sid, frozenset()),
            )

            # media_picture alone does not unlock camera snapshots
            await dispatcher.handle_message(
                1, "b1", {"id": 1, "type": "house3d/camera/snapshot", "entity_id": "camera.front_door"}
            )
            self.assertEqual(sent[-1][1]["error"]["code"], "subscription_required")

            await dispatcher.handle_message(
                2, "b1", {"id": 2, "type": "house3d/camera/snapshot", "entity_id": "camera.secret"}
            )
            self.assertEqual(sent[-1][1]["error"]["code"], "forbidden")

            await dispatcher.handle_message(
                2, "b1", {"id": 3, "type": "house3d/camera/snapshot", "entity_id": "light.living"}
            )
            self.assertEqual(sent[-1][1]["error"]["code"], "invalid_entity")

            await dispatcher.handle_message(
                2,
                "b1",
                {"id": 4, "type": "house3d/camera/snapshot", "entity_id": "camera.front_door", "max_width": 480},
            )
            self.assertTrue(sent[-1][1]["success"])
            res = sent[-1][1]["result"]
            self.assertTrue(res["available"])
            self.assertEqual(res["mime"], "image/jpeg")
            self.assertEqual(res["width"], 480)
            self.assertEqual(res["height"], 270)

            await dispatcher.handle_message(
                2, "b1", {"id": 5, "type": "house3d/camera/snapshot", "entity_id": "camera.front_door", "max_width": 999}
            )
            self.assertEqual(sent[-1][1]["error"]["code"], "invalid_params")

        asyncio.run(run())

    def test_relay_camera_command_rate_limit_and_error_hiding(self) -> None:
        async def run() -> None:
            sent: list[tuple[int, dict]] = []
            dispatcher = RelayCommandDispatcher(
                hass=SimpleNamespace(states=_FakeStates({}), data={}),
                get_plan_entities=lambda bid: {"camera.front_door"},
                get_plan_payload=lambda bid, pid: {},
                get_lovelace_payload=lambda bid: {},
                is_binding_active=lambda bid: True,
                get_binding_label=lambda bid: "Test",
                send_response=lambda sid, msg: (sent.append((sid, msg)), True)[1],
                attach_unsubscriber=lambda sid, unsub: None,
                get_stream_features=lambda sid: frozenset({FEATURE_CAMERA_SNAPSHOT}),
            )
            for i in range(10):
                await dispatcher.handle_message(
                    1, "b1", {"id": i, "type": "house3d/camera/snapshot", "entity_id": "camera.front_door"}
                )
                self.assertNotEqual(sent[-1][1].get("error", {}).get("code"), "rate_limited")
            await dispatcher.handle_message(
                1, "b1", {"id": 99, "type": "house3d/camera/snapshot", "entity_id": "camera.front_door"}
            )
            self.assertEqual(sent[-1][1]["error"]["code"], "rate_limited")

            dispatcher2 = RelayCommandDispatcher(
                hass=SimpleNamespace(states=_FakeStates({}), data={}),
                get_plan_entities=lambda bid: {"camera.front_door"},
                get_plan_payload=lambda bid, pid: {},
                get_lovelace_payload=lambda bid: {},
                is_binding_active=lambda bid: True,
                get_binding_label=lambda bid: "Test",
                send_response=lambda sid, msg: (sent.append((sid, msg)), True)[1],
                attach_unsubscriber=lambda sid, unsub: None,
                get_stream_features=lambda sid: frozenset({FEATURE_CAMERA_SNAPSHOT}),
            )
            with patch(
                "custom_components.house3d.relay.commands.async_fetch_camera_snapshot",
                side_effect=RuntimeError("secret internal /tmp/path"),
            ):
                await dispatcher2.handle_message(
                    2, "b1", {"id": 20, "type": "house3d/camera/snapshot", "entity_id": "camera.front_door"}
                )
            msg = sent[-1][1]
            self.assertFalse(msg["success"])
            self.assertEqual(msg["error"]["code"], "fetch_failed")
            self.assertEqual(msg["error"]["message"], "Failed to fetch camera snapshot")
            self.assertNotIn("secret", msg["error"]["message"])

        asyncio.run(run())

    def test_tunnel_accepts_camera_snapshot_feature(self) -> None:
        async def run() -> None:
            psk = generate_psk()

            async def _noop_app(stream_id, binding_id, msg):
                pass

            mux = TunnelMultiplexer(
                node_id="11" * 16,
                authorize_open=lambda bid, kv: (psk, None),
                on_app_message=_noop_app,
            )
            await mux.handle_frame(
                encode_json_frame(
                    FrameType.OPEN,
                    1,
                    {
                        "binding_id": "a" * 32,
                        "key_ver": 1,
                        "plan": "yearly",
                        "features": [FEATURE_MEDIA_PICTURE, FEATURE_CAMERA_SNAPSHOT, "bogus"],
                    },
                )
            )
            self.assertEqual(
                mux.get_stream_features(1),
                frozenset({FEATURE_MEDIA_PICTURE, FEATURE_CAMERA_SNAPSHOT}),
            )

        asyncio.run(run())

    def test_camera_turn_on_and_turn_off_service_policy(self) -> None:
        allowed = frozenset({"camera.front_door"})
        for service in ("turn_on", "turn_off"):
            call = validate_service_call(
                {"domain": "camera", "service": service, "target": {"entity_id": "camera.front_door"}},
                allowed,
            )
            self.assertEqual(call.domain, "camera")
            self.assertEqual(call.entity_ids, ["camera.front_door"])
            self.assertEqual(call.service_data, {})

        with self.assertRaises(CommandDeniedError) as ctx:
            validate_service_call(
                {
                    "domain": "camera",
                    "service": "turn_on",
                    "target": {"entity_id": "camera.front_door"},
                    "service_data": {"extra": 1},
                },
                allowed,
            )
        self.assertEqual(ctx.exception.code, "forbidden_param")

        with self.assertRaises(CommandDeniedError) as ctx:
            validate_service_call(
                {"domain": "camera", "service": "enable_motion_detection", "target": {"entity_id": "camera.front_door"}},
                allowed,
            )
        self.assertEqual(ctx.exception.code, "forbidden_service")

        with self.assertRaises(CommandDeniedError) as ctx:
            validate_service_call(
                {"domain": "camera", "service": "turn_on", "target": {"entity_id": "camera.secret"}},
                allowed,
            )
        self.assertEqual(ctx.exception.code, "forbidden_entity")

    def test_ws_entity_read_permission_guard(self) -> None:
        class _FakePermissions:
            def __init__(self, allowed_entities: set[str]) -> None:
                self._allowed = allowed_entities

            def check_entity(self, entity_id: str, policy: str) -> bool:
                return policy == "read" and entity_id in self._allowed

        conn_ok = SimpleNamespace(
            user=SimpleNamespace(permissions=_FakePermissions({"camera.front_door"}))
        )
        conn_denied = SimpleNamespace(
            user=SimpleNamespace(permissions=_FakePermissions(set()))
        )
        self.assertTrue(media._can_read_entity(conn_ok, "camera.front_door"))
        self.assertFalse(media._can_read_entity(conn_denied, "camera.front_door"))

    def test_rate_limit_buckets_cleaned_up_on_stream_close(self) -> None:
        async def run() -> None:
            sent: list[tuple[int, dict]] = []
            unsubs: dict[int, list] = {}

            def _attach(sid: int, fn) -> None:
                unsubs.setdefault(sid, []).append(fn)

            dispatcher = RelayCommandDispatcher(
                hass=SimpleNamespace(states=_FakeStates({}), data={}),
                get_plan_entities=lambda bid: {"camera.front_door"},
                get_plan_payload=lambda bid, pid: {},
                get_lovelace_payload=lambda bid: {},
                is_binding_active=lambda bid: True,
                get_binding_label=lambda bid: "Test",
                send_response=lambda sid, msg: (sent.append((sid, msg)), True)[1],
                attach_unsubscriber=_attach,
                get_stream_features=lambda sid: frozenset({FEATURE_CAMERA_SNAPSHOT}),
            )

            await dispatcher.handle_message(
                7, "b1", {"id": 1, "type": "house3d/camera/snapshot", "entity_id": "camera.front_door"}
            )
            self.assertIn(7, dispatcher._camera_requests)
            for fn in unsubs.get(7, []):
                fn()
            self.assertNotIn(7, dispatcher._camera_requests)

        asyncio.run(run())


if __name__ == "__main__":
    unittest.main()
