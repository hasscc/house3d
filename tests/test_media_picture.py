"""Tests for media picture fetching, resizing, caching, and relay subscription enforcement."""

from __future__ import annotations

import asyncio
import base64
import io
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from PIL import Image

from custom_components.house3d.media import (
    FEATURE_MEDIA_PICTURE,
    MediaPictureCache,
    _is_public_ip,
    _sniff_image_mime,
    _url_for_log,
    _validate_public_url,
    async_fetch_media_picture,
    resize_image_to_jpeg,
)
from custom_components.house3d.relay.commands import RelayCommandDispatcher
from custom_components.house3d.relay.e2ee import generate_psk
from custom_components.house3d.relay.protocol import FrameType, encode_json_frame
from custom_components.house3d.relay.tunnel import TunnelMultiplexer


def _make_sample_png(width: int = 800, height: int = 450) -> bytes:
    img = Image.new("RGBA", (width, height), (30, 120, 220, 200))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


class _FakeMediaEntity:
    def __init__(self, payload: bytes | None) -> None:
        self.payload = payload
        self.calls = 0

    async def async_get_media_image(self):
        self.calls += 1
        return self.payload, "image/png"


class _BlockingMediaEntity:
    def __init__(self, payload: bytes | None) -> None:
        self.payload = payload
        self.calls = 0
        self.release = asyncio.Event()

    async def async_get_media_image(self):
        self.calls += 1
        await self.release.wait()
        return self.payload, "image/png"


class _FakeMediaComponent:
    def __init__(self, entities: dict[str, _FakeMediaEntity]) -> None:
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


class TestMediaPicture(unittest.TestCase):
    def test_resize_image_to_jpeg_scales_down_and_flattens_alpha(self) -> None:
        raw = _make_sample_png(800, 450)
        encoded, mime, width, height = resize_image_to_jpeg(raw, max_width=320, quality=72)
        self.assertEqual(mime, "image/jpeg")
        self.assertEqual(width, 320)
        self.assertEqual(height, 180)
        self.assertLess(len(encoded), len(raw))
        with Image.open(io.BytesIO(encoded)) as decoded:
            self.assertEqual(decoded.format, "JPEG")
            self.assertEqual(decoded.size, (320, 180))

    def test_fetch_media_picture_caches_and_honors_etag(self) -> None:
        async def run() -> None:
            raw = _make_sample_png(640, 360)
            entity = _FakeMediaEntity(raw)
            states = {
                "media_player.living_tv": SimpleNamespace(
                    entity_id="media_player.living_tv",
                    state="playing",
                    attributes={"entity_picture": "/api/media_player_proxy/living_tv?token=abc"},
                )
            }
            hass = SimpleNamespace(
                states=_FakeStates(states),
                data={"entity_components": {"media_player": _FakeMediaComponent({"media_player.living_tv": entity})}},
            )
            cache = MediaPictureCache()

            first = await async_fetch_media_picture(hass, "media_player.living_tv", cache=cache)
            self.assertTrue(first["available"])
            self.assertFalse(first["unchanged"])
            self.assertEqual(first["width"], 320)
            self.assertEqual(first["height"], 180)
            self.assertTrue(first["etag"])
            self.assertGreater(len(base64.b64decode(first["data"])), 100)
            self.assertEqual(entity.calls, 1)

            # Second fetch with matching etag hits cache and skips bytes
            second = await async_fetch_media_picture(
                hass, "media_player.living_tv", if_none_match=first["etag"], cache=cache
            )
            self.assertEqual(second, {"available": True, "unchanged": True, "etag": first["etag"]})
            self.assertEqual(entity.calls, 1)

            # Off TV returns available=False
            states["media_player.living_tv"].state = "off"
            off_res = await async_fetch_media_picture(hass, "media_player.living_tv", cache=cache)
            self.assertEqual(off_res, {"available": False})

        asyncio.run(run())

    def test_sniff_image_mime_recognizes_common_image_formats(self) -> None:
        self.assertEqual(_sniff_image_mime(_make_sample_png(10, 10)), "image/png")
        self.assertEqual(_sniff_image_mime(b"\xff\xd8\xff\xe0rest"), "image/jpeg")
        self.assertEqual(_sniff_image_mime(b"GIF89a..."), "image/gif")
        self.assertEqual(_sniff_image_mime(b"RIFF\x00\x00\x00\x00WEBPVP8 "), "image/webp")
        self.assertEqual(_sniff_image_mime(b"BM\x00\x00"), "image/bmp")
        self.assertIsNone(_sniff_image_mime(b"not an image"))

    def test_public_url_guard_rejects_internal_and_credentialed_targets(self) -> None:
        async def run() -> None:
            for url in [
                "http://127.0.0.1/x",
                "http://10.0.0.1/x",
                "http://169.254.169.254/latest/meta-data",
                "http://[::1]/x",
                "http://user:pass@example.com/x",
                "file:///etc/passwd",
            ]:
                self.assertIsNone(await _validate_public_url(url), url)
            self.assertEqual(
                await _validate_public_url("http://93.184.216.34/pic.jpg"),
                "http://93.184.216.34/pic.jpg",
            )
            self.assertFalse(_is_public_ip("198.18.0.1"))
            self.assertFalse(_is_public_ip("::ffff:127.0.0.1"))
            self.assertTrue(_is_public_ip("93.184.216.34"))
            self.assertIsNone(await _validate_public_url("http://example.com:bad/x"))
            self.assertEqual(
                _url_for_log("https://user:pass@example.com/pic.jpg?token=secret#frag"),
                "https://example.com/pic.jpg",
            )

        asyncio.run(run())

    def test_concurrent_requests_for_same_picture_are_coalesced(self) -> None:
        async def run() -> None:
            raw = _make_sample_png(640, 360)
            entity = _BlockingMediaEntity(raw)
            states = {
                "media_player.living_tv": SimpleNamespace(
                    entity_id="media_player.living_tv",
                    state="playing",
                    attributes={"entity_picture": "/api/media_player_proxy/living_tv?token=same"},
                )
            }
            hass = SimpleNamespace(
                states=_FakeStates(states),
                data={"entity_components": {"media_player": _FakeMediaComponent({"media_player.living_tv": entity})}},
            )
            cache = MediaPictureCache()
            t1 = asyncio.create_task(async_fetch_media_picture(hass, "media_player.living_tv", cache=cache))
            t2 = asyncio.create_task(async_fetch_media_picture(hass, "media_player.living_tv", cache=cache))
            while entity.calls == 0:
                await asyncio.sleep(0)
            await asyncio.sleep(0)
            entity.release.set()
            r1, r2 = await asyncio.gather(t1, t2)
            self.assertEqual(entity.calls, 1)
            self.assertEqual(r1["etag"], r2["etag"])
            self.assertEqual(r1["width"], 320)

        asyncio.run(run())

    def test_relay_command_hides_internal_fetch_error(self) -> None:
        async def run() -> None:
            sent: list[tuple[int, dict]] = []
            dispatcher = RelayCommandDispatcher(
                hass=SimpleNamespace(states=_FakeStates({}), data={}),
                get_plan_entities=lambda bid: {"media_player.living_tv"},
                get_plan_payload=lambda bid, pid: {},
                get_lovelace_payload=lambda bid: {},
                is_binding_active=lambda bid: True,
                get_binding_label=lambda bid: "Test",
                send_response=lambda sid, msg: (sent.append((sid, msg)), True)[1],
                attach_unsubscriber=lambda sid, unsub: None,
                get_stream_features=lambda sid: frozenset({FEATURE_MEDIA_PICTURE}),
            )
            with patch(
                "custom_components.house3d.relay.commands.async_fetch_media_picture",
                side_effect=RuntimeError("secret internal /tmp/path"),
            ):
                await dispatcher.handle_message(
                    1, "b1", {"id": 20, "type": "house3d/media/picture", "entity_id": "media_player.living_tv"}
                )
            msg = sent[-1][1]
            self.assertFalse(msg["success"])
            self.assertEqual(msg["error"]["code"], "fetch_failed")
            self.assertEqual(msg["error"]["message"], "Failed to fetch media picture")
            self.assertNotIn("secret", msg["error"]["message"])

        asyncio.run(run())

    def test_tunnel_open_records_stream_features(self) -> None:
        async def run() -> None:
            psk = generate_psk()

            async def _noop_app(stream_id, binding_id, msg):
                pass

            mux = TunnelMultiplexer(
                node_id="11" * 16,
                authorize_open=lambda bid, kv: (psk, None),
                on_app_message=_noop_app,
            )

            b1 = "a" * 32
            b2 = "b" * 32

            # Stream 1: subscribed with media_picture
            await mux.handle_frame(
                encode_json_frame(
                    FrameType.OPEN,
                    1,
                    {
                        "binding_id": b1,
                        "key_ver": 1,
                        "plan": "yearly",
                        "features": [FEATURE_MEDIA_PICTURE, "unknown_feature"],
                    },
                )
            )
            self.assertEqual(mux.get_stream_features(1), frozenset({FEATURE_MEDIA_PICTURE}))

            # Stream 2: free / legacy OPEN without features
            await mux.handle_frame(
                encode_json_frame(FrameType.OPEN, 2, {"binding_id": b2, "key_ver": 1})
            )
            self.assertEqual(mux.get_stream_features(2), frozenset())

        asyncio.run(run())

    def test_relay_command_enforces_subscription_and_entity_allowlist(self) -> None:
        async def run() -> None:
            raw = _make_sample_png(640, 360)
            entity = _FakeMediaEntity(raw)
            states = {
                "media_player.living_tv": SimpleNamespace(
                    entity_id="media_player.living_tv",
                    state="playing",
                    attributes={"entity_picture": "/api/media_player_proxy/living_tv?token=xyz"},
                ),
                "media_player.secret_tv": SimpleNamespace(
                    entity_id="media_player.secret_tv",
                    state="playing",
                    attributes={"entity_picture": "/api/media_player_proxy/secret?token=1"},
                ),
            }
            hass = SimpleNamespace(
                states=_FakeStates(states),
                data={"entity_components": {"media_player": _FakeMediaComponent({"media_player.living_tv": entity})}},
            )

            sent: list[tuple[int, dict]] = []
            stream_features = {
                1: frozenset(),
                2: frozenset({FEATURE_MEDIA_PICTURE}),
            }
            dispatcher = RelayCommandDispatcher(
                hass=hass,
                get_plan_entities=lambda bid: {"media_player.living_tv"},
                get_plan_payload=lambda bid, pid: {},
                get_lovelace_payload=lambda bid: {},
                is_binding_active=lambda bid: True,
                get_binding_label=lambda bid: "Test",
                send_response=lambda sid, msg: (sent.append((sid, msg)), True)[1],
                attach_unsubscriber=lambda sid, unsub: None,
                get_stream_features=lambda sid: stream_features.get(sid, frozenset()),
            )

            # 1) Free stream -> subscription_required
            await dispatcher.handle_message(
                1, "b1", {"id": 10, "type": "house3d/media/picture", "entity_id": "media_player.living_tv"}
            )
            self.assertFalse(sent[-1][1]["success"])
            self.assertEqual(sent[-1][1]["error"]["code"], "subscription_required")

            # 2) Subscribed stream, unlisted entity -> forbidden
            await dispatcher.handle_message(
                2, "b1", {"id": 11, "type": "house3d/media/picture", "entity_id": "media_player.secret_tv"}
            )
            self.assertFalse(sent[-1][1]["success"])
            self.assertEqual(sent[-1][1]["error"]["code"], "forbidden")

            # 3) Subscribed stream, non-media_player -> invalid_entity
            await dispatcher.handle_message(
                2, "b1", {"id": 12, "type": "house3d/media/picture", "entity_id": "light.living"}
            )
            self.assertFalse(sent[-1][1]["success"])
            self.assertEqual(sent[-1][1]["error"]["code"], "invalid_entity")

            # 4) Subscribed stream, allowed entity -> succeeds with compressed JPEG
            await dispatcher.handle_message(
                2, "b1", {"id": 13, "type": "house3d/media/picture", "entity_id": "media_player.living_tv"}
            )
            self.assertTrue(sent[-1][1]["success"])
            res = sent[-1][1]["result"]
            self.assertTrue(res["available"])
            self.assertEqual(res["mime"], "image/jpeg")
            self.assertEqual(res["width"], 320)

        asyncio.run(run())

    def test_relay_command_rate_limits_media_picture_requests(self) -> None:
        async def run() -> None:
            sent: list[tuple[int, dict]] = []
            dispatcher = RelayCommandDispatcher(
                hass=SimpleNamespace(states=_FakeStates({}), data={}),
                get_plan_entities=lambda bid: {"media_player.living_tv"},
                get_plan_payload=lambda bid, pid: {},
                get_lovelace_payload=lambda bid: {},
                is_binding_active=lambda bid: True,
                get_binding_label=lambda bid: "Test",
                send_response=lambda sid, msg: (sent.append((sid, msg)), True)[1],
                attach_unsubscriber=lambda sid, unsub: None,
                get_stream_features=lambda sid: frozenset({FEATURE_MEDIA_PICTURE}),
            )
            for i in range(10):
                await dispatcher.handle_message(
                    1, "b1", {"id": i, "type": "house3d/media/picture", "entity_id": "media_player.living_tv"}
                )
                self.assertNotEqual(sent[-1][1].get("error", {}).get("code"), "rate_limited")
            await dispatcher.handle_message(
                1, "b1", {"id": 99, "type": "house3d/media/picture", "entity_id": "media_player.living_tv"}
            )
            self.assertEqual(sent[-1][1]["error"]["code"], "rate_limited")

        asyncio.run(run())

    def test_fetch_media_picture_resolves_modern_hass_data_media_player_key(self) -> None:
        async def run() -> None:
            raw = _make_sample_png(640, 360)
            entity = _FakeMediaEntity(raw)
            states = {
                "media_player.living_tv": SimpleNamespace(
                    entity_id="media_player.living_tv",
                    state="playing",
                    attributes={"entity_picture": "/api/media_player_proxy/living_tv?token=modern"},
                )
            }
            hass = SimpleNamespace(
                states=_FakeStates(states),
                data={"media_player": _FakeMediaComponent({"media_player.living_tv": entity})},
            )
            res = await async_fetch_media_picture(
                hass, "media_player.living_tv", cache=MediaPictureCache()
            )
            self.assertTrue(res["available"])
            self.assertEqual(res["width"], 320)
            self.assertEqual(entity.calls, 1)

        asyncio.run(run())


if __name__ == "__main__":
    unittest.main()
