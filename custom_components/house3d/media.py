"""Shared media picture fetching, resizing, caching and WS registration for House 3D.

Serves TV/media_player cover art (`house3d/media/picture`) and camera snapshots
(`house3d/camera/snapshot`) with shared resizing and size-guard helpers.
"""

from __future__ import annotations

import asyncio
import base64
from collections import OrderedDict
from dataclasses import dataclass
import hashlib
import ipaddress
import io
import logging
import socket
import time
from typing import Any
from urllib.parse import urljoin, urlparse

_LOGGER = logging.getLogger(__name__)

FEATURE_MEDIA_PICTURE = "media_picture"
FEATURE_CAMERA_SNAPSHOT = "camera_snapshot"

DEFAULT_MAX_WIDTH = 320
MIN_WIDTH = 64
MAX_WIDTH = 512
DEFAULT_JPEG_QUALITY = 72
DEFAULT_CAMERA_JPEG_QUALITY = 60
MAX_SOURCE_BYTES = 5 * 1024 * 1024  # 5 MiB raw download cap
FETCH_TIMEOUT_SECONDS = 5.0
MAX_REDIRECTS = 3
CACHE_MAX_ITEMS = 16
CACHE_TTL_SECONDS = 300.0

_INACTIVE_MEDIA_STATES = frozenset({"off", "standby", "unavailable", "unknown"})
_CAMERA_INACTIVE_STATES = _INACTIVE_MEDIA_STATES
_MEDIA_WS_REGISTERED_KEY = "house3d_media_ws_registered"
_INFLIGHT: dict[tuple[Any, ...], asyncio.Task[dict[str, Any]]] = {}
_CAMERA_INFLIGHT: dict[tuple[Any, ...], asyncio.Task[dict[str, Any]]] = {}


@dataclass
class _CachedPicture:
    etag: str
    mime: str
    data_b64: str
    width: int
    height: int
    stored_at: float


class MediaPictureCache:
    """Small bounded LRU + TTL cache keyed by (entity_id, source, width, quality)."""

    def __init__(
        self,
        *,
        max_items: int = CACHE_MAX_ITEMS,
        ttl_seconds: float = CACHE_TTL_SECONDS,
    ) -> None:
        self._max_items = max_items
        self._ttl = ttl_seconds
        self._items: OrderedDict[tuple[Any, ...], _CachedPicture] = OrderedDict()

    def get(self, key: tuple[Any, ...]) -> _CachedPicture | None:
        item = self._items.get(key)
        if item is None:
            return None
        if time.monotonic() - item.stored_at > self._ttl:
            self._items.pop(key, None)
            return None
        self._items.move_to_end(key)
        return item

    def put(self, key: tuple[Any, ...], item: _CachedPicture) -> None:
        self._items[key] = item
        self._items.move_to_end(key)
        while len(self._items) > self._max_items:
            self._items.popitem(last=False)


_CACHE = MediaPictureCache()


def resize_image_to_jpeg(
    raw_bytes: bytes,
    *,
    max_width: int = DEFAULT_MAX_WIDTH,
    quality: int = DEFAULT_JPEG_QUALITY,
) -> tuple[bytes, str, int, int]:
    """Resize raw image bytes to a compact JPEG suitable for 3D textures / thumbnails.

    Returns (encoded_bytes, mime_type, width, height).
    Falls back to returning raw bytes only if Pillow is unavailable and payload is small.
    """
    try:
        from PIL import Image
    except ImportError:
        mime = _sniff_image_mime(raw_bytes)
        if mime is not None and len(raw_bytes) <= 128 * 1024:
            return raw_bytes, mime, 0, 0
        raise RuntimeError("Pillow is required to resize media pictures")

    with Image.open(io.BytesIO(raw_bytes)) as img:
        img.load()
        width, height = img.size
        if width <= 0 or height <= 0:
            raise ValueError("Invalid image dimensions")

        if width > max_width:
            new_height = max(1, round(height * max_width / width))
            resampling = getattr(Image, "Resampling", Image).LANCZOS
            img = img.resize((max_width, new_height), resampling)
            width, height = img.size

        if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
            bg = Image.new("RGB", img.size, (0, 0, 0))
            alpha = img.convert("RGBA")
            bg.paste(alpha, mask=alpha.split()[-1])
            out_img = bg
        elif img.mode != "RGB":
            out_img = img.convert("RGB")
        else:
            out_img = img

        buf = io.BytesIO()
        out_img.save(buf, format="JPEG", quality=quality, optimize=True)
        return buf.getvalue(), "image/jpeg", width, height


def _sniff_image_mime(raw_bytes: bytes) -> str | None:
    if raw_bytes.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if raw_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if raw_bytes[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    if len(raw_bytes) >= 12 and raw_bytes[:4] == b"RIFF" and raw_bytes[8:12] == b"WEBP":
        return "image/webp"
    if raw_bytes.startswith(b"BM"):
        return "image/bmp"
    return None


def _validate_external_url(url: str) -> str | None:
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https"):
        return None
    if not parsed.netloc or parsed.username or parsed.password:
        return None
    return url


def _is_public_ip(value: str) -> bool:
    try:
        ip = ipaddress.ip_address(value)
    except ValueError:
        return False
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return bool(ip.is_global and not ip.is_multicast)


async def _validate_public_url(url: str) -> str | None:
    """Reject non-HTTP(S), credentialed, internal and loopback targets (SSRF guard)."""
    safe_url = _validate_external_url(url)
    if safe_url is None:
        return None
    parsed = urlparse(safe_url)
    host = parsed.hostname
    if not host:
        return None
    try:
        literal = str(ipaddress.ip_address(host))
    except ValueError:
        try:
            port = parsed.port or (443 if parsed.scheme == "https" else 80)
        except ValueError:
            return None
        try:
            infos = await asyncio.get_running_loop().getaddrinfo(
                host, port, type=socket.SOCK_STREAM
            )
        except Exception:
            return None
        if not infos:
            return None
        if any(not _is_public_ip(str(sockaddr[0])) for *_, sockaddr in infos):
            return None
        return safe_url
    return safe_url if _is_public_ip(literal) else None


def _url_for_log(url: str) -> str:
    """Strip query/fragment/userinfo so entity_picture tokens never reach debug logs."""
    try:
        parsed = urlparse(url)
        host = parsed.hostname or ""
        port = f":{parsed.port}" if parsed.port else ""
        return f"{parsed.scheme}://{host}{port}{parsed.path}"
    except Exception:
        return "<invalid-url>"


def _resolve_media_player_component(hass: Any) -> Any:
    """Locate the media_player EntityComponent across HA versions."""
    data = getattr(hass, "data", None)
    if not isinstance(data, dict):
        return None
    try:
        from homeassistant.components.media_player import DATA_COMPONENT

        comp = data.get(DATA_COMPONENT)
        if comp is not None and hasattr(comp, "get_entity"):
            return comp
    except ImportError:
        pass
    comp = data.get("media_player")
    if comp is not None and hasattr(comp, "get_entity"):
        return comp
    components = data.get("entity_components")
    if isinstance(components, dict):
        comp = components.get("media_player")
        if comp is not None and hasattr(comp, "get_entity"):
            return comp
    return None


async def _fetch_via_media_entity(hass: Any, entity_id: str) -> bytes | None:
    """Use Home Assistant's in-process media_player.async_get_media_image() when available."""
    comp = _resolve_media_player_component(hass)
    if comp is None:
        return None
    entity = comp.get_entity(entity_id)
    if entity is None or not hasattr(entity, "async_get_media_image"):
        return None
    try:
        data, _content_type = await asyncio.wait_for(
            entity.async_get_media_image(),
            timeout=FETCH_TIMEOUT_SECONDS,
        )
    except Exception as err:
        _LOGGER.debug("media_player.async_get_media_image failed for %s: %s", entity_id, err)
        return None
    if isinstance(data, (bytes, bytearray)) and 0 < len(data) <= MAX_SOURCE_BYTES:
        return bytes(data)
    return None


async def _fetch_via_http(hass: Any, url: str) -> bytes | None:
    """Download an external entity_picture URL with strict timeout and size cap."""
    if _validate_external_url(url) is None:
        return None
    try:
        from homeassistant.helpers.aiohttp_client import async_get_clientsession
    except ImportError:
        return None

    session = async_get_clientsession(hass)
    current = url
    try:
        async with asyncio.timeout(FETCH_TIMEOUT_SECONDS):
            for _ in range(MAX_REDIRECTS + 1):
                safe_url = await _validate_public_url(current)
                if safe_url is None:
                    return None
                async with session.get(safe_url, allow_redirects=False) as resp:
                    if resp.status in (301, 302, 303, 307, 308):
                        location = resp.headers.get("Location")
                        if not location:
                            return None
                        current = urljoin(safe_url, location)
                        if _validate_external_url(current) is None:
                            return None
                        continue
                    if resp.status != 200:
                        return None
                    ctype = (resp.headers.get("Content-Type") or "").split(";")[0].strip().lower()
                    if ctype and ctype != "application/octet-stream" and not ctype.startswith("image/"):
                        return None
                    if resp.content_length and resp.content_length > MAX_SOURCE_BYTES:
                        return None
                    chunks: list[bytes] = []
                    total = 0
                    async for chunk in resp.content.iter_chunked(32 * 1024):
                        total += len(chunk)
                        if total > MAX_SOURCE_BYTES:
                            return None
                        chunks.append(chunk)
                    return b"".join(chunks) if chunks else None
            return None
    except Exception as err:
        _LOGGER.debug("HTTP fetch failed for media picture %s: %s", _url_for_log(current), err)
        return None


async def async_fetch_media_picture(
    hass: Any,
    entity_id: str,
    *,
    max_width: int = DEFAULT_MAX_WIDTH,
    quality: int = DEFAULT_JPEG_QUALITY,
    if_none_match: str | None = None,
    cache: MediaPictureCache | None = None,
) -> dict[str, Any]:
    """Fetch and compress the active entity_picture for a media_player entity."""
    if not isinstance(entity_id, str) or not entity_id.startswith("media_player."):
        raise ValueError("entity_id must be a media_player entity")

    width_cap = max(MIN_WIDTH, min(MAX_WIDTH, int(max_width)))
    state = hass.states.get(entity_id)
    if state is None or str(getattr(state, "state", "")) in _INACTIVE_MEDIA_STATES:
        return {"available": False}

    attrs = getattr(state, "attributes", None) or {}
    picture = attrs.get("entity_picture")
    if not isinstance(picture, str) or not picture.strip():
        return {"available": False}

    pic_cache = cache if cache is not None else _CACHE
    cache_key = (entity_id, picture, width_cap, quality)
    cached = pic_cache.get(cache_key)
    if cached is not None:
        if if_none_match and if_none_match == cached.etag:
            return {"available": True, "unchanged": True, "etag": cached.etag}
        return {
            "available": True,
            "unchanged": False,
            "mime": cached.mime,
            "data": cached.data_b64,
            "width": cached.width,
            "height": cached.height,
            "etag": cached.etag,
        }

    async def _load() -> dict[str, Any]:
        # Prefer in-process HA media_player proxy (handles /api/media_player_proxy/* without loopback HTTP).
        raw_bytes = await _fetch_via_media_entity(hass, entity_id)
        if raw_bytes is None and picture.startswith(("http://", "https://")):
            raw_bytes = await _fetch_via_http(hass, picture)
        if not raw_bytes:
            return {"available": False}

        if hasattr(hass, "async_add_executor_job"):
            encoded, mime, width, height = await hass.async_add_executor_job(
                lambda: resize_image_to_jpeg(raw_bytes, max_width=width_cap, quality=quality)
            )
        else:
            encoded, mime, width, height = resize_image_to_jpeg(
                raw_bytes, max_width=width_cap, quality=quality
            )

        etag = hashlib.sha256(encoded).hexdigest()[:16]
        data_b64 = base64.b64encode(encoded).decode("ascii")
        pic_cache.put(
            cache_key,
            _CachedPicture(
                etag=etag,
                mime=mime,
                data_b64=data_b64,
                width=width,
                height=height,
                stored_at=time.monotonic(),
            ),
        )
        return {
            "available": True,
            "unchanged": False,
            "mime": mime,
            "data": data_b64,
            "width": width,
            "height": height,
            "etag": etag,
        }

    # Coalesce concurrent requests for the exact same picture/width/quality.
    task = _INFLIGHT.get(cache_key)
    owner = task is None
    if owner:
        task = asyncio.create_task(_load())
        _INFLIGHT[cache_key] = task

        def _cleanup(t: asyncio.Task[dict[str, Any]]) -> None:
            if _INFLIGHT.get(cache_key) is t:
                _INFLIGHT.pop(cache_key, None)
            if not t.cancelled():
                t.exception()  # mark retrieved even if every waiter went away

        task.add_done_callback(_cleanup)
    result = await asyncio.shield(task)
    if not result.get("available"):
        return result
    etag = result["etag"]
    if if_none_match and if_none_match == etag:
        return {"available": True, "unchanged": True, "etag": etag}
    return result


def _resolve_camera_component(hass: Any) -> Any:
    """Locate the camera EntityComponent across HA versions."""
    data = getattr(hass, "data", None)
    if not isinstance(data, dict):
        return None
    try:
        from homeassistant.components.camera import DATA_COMPONENT

        comp = data.get(DATA_COMPONENT)
        if comp is not None and hasattr(comp, "get_entity"):
            return comp
    except ImportError:
        pass
    comp = data.get("camera")
    if comp is not None and hasattr(comp, "get_entity"):
        return comp
    components = data.get("entity_components")
    if isinstance(components, dict):
        comp = components.get("camera")
        if comp is not None and hasattr(comp, "get_entity"):
            return comp
    return None


async def _fetch_via_camera_helper(hass: Any, entity_id: str) -> tuple[bool, bytes | None]:
    """Use Home Assistant's camera.async_get_image() in process when available.

    Returns (helper_available, bytes). When the helper is available, a failure is
    final so a slow/unavailable camera is not fetched twice.
    """
    try:
        from homeassistant.components.camera import async_get_image
    except ImportError:
        return False, None
    try:
        image = await async_get_image(
            hass, entity_id, timeout=FETCH_TIMEOUT_SECONDS
        )
    except Exception as err:
        _LOGGER.debug("camera.async_get_image failed for %s: %s", entity_id, err)
        return True, None
    content = getattr(image, "content", None)
    if not isinstance(content, (bytes, bytearray)) or not content:
        return True, None
    if len(content) > MAX_SOURCE_BYTES:
        return True, None
    return True, bytes(content)


async def _fetch_via_camera_entity(hass: Any, entity_id: str) -> bytes | None:
    """Fallback: call the camera entity's async_camera_image() in process."""
    comp = _resolve_camera_component(hass)
    if comp is None:
        return None
    entity = comp.get_entity(entity_id)
    if entity is None or not hasattr(entity, "async_camera_image"):
        return None
    try:
        data = await asyncio.wait_for(
            entity.async_camera_image(),
            timeout=FETCH_TIMEOUT_SECONDS,
        )
    except Exception as err:
        _LOGGER.debug("camera.async_camera_image failed for %s: %s", entity_id, err)
        return None
    if isinstance(data, (bytes, bytearray)) and 0 < len(data) <= MAX_SOURCE_BYTES:
        return bytes(data)
    return None


async def async_fetch_camera_snapshot(
    hass: Any,
    entity_id: str,
    *,
    max_width: int = DEFAULT_MAX_WIDTH,
    quality: int = DEFAULT_CAMERA_JPEG_QUALITY,
) -> dict[str, Any]:
    """Fetch, resize and base64-encode one live snapshot from a camera entity.

    Camera frames are inherently time-varying, so this deliberately bypasses the
    media picture LRU cache and only coalesces concurrent requests.
    """
    if not isinstance(entity_id, str) or not entity_id.startswith("camera."):
        raise ValueError("entity_id must be a camera entity")

    width_cap = max(MIN_WIDTH, min(MAX_WIDTH, int(max_width)))
    state = hass.states.get(entity_id)
    if state is None or str(getattr(state, "state", "")) in _CAMERA_INACTIVE_STATES:
        return {"available": False}

    async def _load() -> dict[str, Any]:
        handled, raw_bytes = await _fetch_via_camera_helper(hass, entity_id)
        if not handled:
            raw_bytes = await _fetch_via_camera_entity(hass, entity_id)
        if not raw_bytes:
            return {"available": False}

        if hasattr(hass, "async_add_executor_job"):
            encoded, mime, width, height = await hass.async_add_executor_job(
                lambda: resize_image_to_jpeg(
                    raw_bytes, max_width=width_cap, quality=quality
                )
            )
        else:
            encoded, mime, width, height = resize_image_to_jpeg(
                raw_bytes, max_width=width_cap, quality=quality
            )

        return {
            "available": True,
            "mime": mime,
            "data": base64.b64encode(encoded).decode("ascii"),
            "width": width,
            "height": height,
        }

    cache_key = (entity_id, width_cap, quality)
    task = _CAMERA_INFLIGHT.get(cache_key)
    if task is None:
        task = asyncio.create_task(_load())
        _CAMERA_INFLIGHT[cache_key] = task

        def _cleanup(t: asyncio.Task[dict[str, Any]]) -> None:
            if _CAMERA_INFLIGHT.get(cache_key) is t:
                _CAMERA_INFLIGHT.pop(cache_key, None)
            if not t.cancelled():
                t.exception()  # mark retrieved even if every waiter went away

        task.add_done_callback(_cleanup)
    return await asyncio.shield(task)


def _can_read_entity(connection: Any, entity_id: str) -> bool:
    """Check whether the HA WebSocket user is allowed to read the target entity."""
    user = getattr(connection, "user", None)
    if user is None:
        return True
    permissions = getattr(user, "permissions", None)
    if permissions is None or not hasattr(permissions, "check_entity"):
        return True
    try:
        from homeassistant.auth.permissions.const import POLICY_READ
    except ImportError:
        POLICY_READ = "read"
    return bool(permissions.check_entity(entity_id, POLICY_READ))


def async_register_media_ws_commands(hass: Any) -> None:
    """Register direct-LAN HA WebSocket commands for media pictures and camera snapshots."""
    if hass.data.get(_MEDIA_WS_REGISTERED_KEY):
        return

    import voluptuous as vol
    from homeassistant.components import websocket_api

    @websocket_api.websocket_command(
        {
            vol.Required("type"): "house3d/media/picture",
            vol.Required("entity_id"): str,
            vol.Optional("if_none_match"): str,
            vol.Optional("max_width", default=DEFAULT_MAX_WIDTH): vol.All(
                int, vol.Range(min=MIN_WIDTH, max=MAX_WIDTH)
            ),
        }
    )
    @websocket_api.async_response
    async def ws_media_picture(
        hass_inner: Any,
        connection: websocket_api.ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        entity_id = msg["entity_id"]
        if not entity_id.startswith("media_player."):
            connection.send_error(
                msg["id"], "invalid_entity", "Only media_player entities are supported"
            )
            return
        if not _can_read_entity(connection, entity_id):
            connection.send_error(
                msg["id"], "unauthorized", "User is not authorized to read this entity"
            )
            return
        try:
            result = await async_fetch_media_picture(
                hass_inner,
                entity_id,
                max_width=msg.get("max_width", DEFAULT_MAX_WIDTH),
                if_none_match=msg.get("if_none_match"),
            )
        except Exception as err:
            _LOGGER.debug("Direct media picture fetch failed for %s: %s", entity_id, err)
            connection.send_error(msg["id"], "fetch_failed", "Failed to fetch media picture")
            return
        connection.send_result(msg["id"], result)

    @websocket_api.websocket_command(
        {
            vol.Required("type"): "house3d/camera/snapshot",
            vol.Required("entity_id"): str,
            vol.Optional("max_width", default=DEFAULT_MAX_WIDTH): vol.All(
                int, vol.Range(min=MIN_WIDTH, max=MAX_WIDTH)
            ),
        }
    )
    @websocket_api.async_response
    async def ws_camera_snapshot(
        hass_inner: Any,
        connection: websocket_api.ActiveConnection,
        msg: dict[str, Any],
    ) -> None:
        entity_id = msg["entity_id"]
        if not entity_id.startswith("camera."):
            connection.send_error(
                msg["id"], "invalid_entity", "Only camera entities are supported"
            )
            return
        if not _can_read_entity(connection, entity_id):
            connection.send_error(
                msg["id"], "unauthorized", "User is not authorized to view this camera"
            )
            return
        try:
            result = await async_fetch_camera_snapshot(
                hass_inner,
                entity_id,
                max_width=msg.get("max_width", DEFAULT_MAX_WIDTH),
            )
        except Exception as err:
            _LOGGER.debug("Direct camera snapshot fetch failed for %s: %s", entity_id, err)
            connection.send_error(msg["id"], "fetch_failed", "Failed to fetch camera snapshot")
            return
        connection.send_result(msg["id"], result)

    websocket_api.async_register_command(hass, ws_media_picture)
    websocket_api.async_register_command(hass, ws_camera_snapshot)
    hass.data[_MEDIA_WS_REGISTERED_KEY] = True
