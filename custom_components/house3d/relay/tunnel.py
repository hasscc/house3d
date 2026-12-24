"""Multiplexed relay tunnel state machine, fair scheduler, and WebSocket client."""

from __future__ import annotations

import asyncio
import json
import logging
import random
import threading
import uuid
from collections import deque
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from enum import Enum
from typing import Any

from ..media import FEATURE_CAMERA_SNAPSHOT, FEATURE_MEDIA_PICTURE
from .e2ee import E2EEError, E2EESession, HANDSHAKE_TIMEOUT_SECONDS, SessionState
from .protocol import (
    DEFAULT_CHUNK_SIZE,
    DataReassembler,
    FrameType,
    StreamProtocolError,
    TunnelProtocolError,
    chunk_message,
    decode_data_payload,
    decode_frame,
    decode_json_payload,
    encode_json_frame,
)

_LOGGER = logging.getLogger(__name__)

TUNNEL_PROTOCOL_VERSION = 1
MAX_CONCURRENT_STREAMS = 20
PING_INTERVAL_SECONDS = 25.0
PONG_TIMEOUT_SECONDS = 60.0
RECONNECT_MIN_SECONDS = 2.0
RECONNECT_MAX_SECONDS = 30.0
REPLACED_BACKOFF_SECONDS = 30.0

CLOSE_NORMAL = 1000
CLOSE_PROTOCOL_ERROR = 1002
CLOSE_REVOKED = 4003
CLOSE_KEY_ROTATED = 4006
CLOSE_CONCURRENCY_LIMIT = 4008
CLOSE_SLOW_CONSUMER = 4010


class StreamLifecycle(str, Enum):
    ACTIVE = "active"
    CLOSED = "closed"


@dataclass
class StreamContext:
    stream_id: int
    binding_id: str
    session: E2EESession
    plan: str = "free"
    features: frozenset[str] = field(default_factory=frozenset)
    reassembler: DataReassembler = field(default_factory=DataReassembler)
    tx_msg_seq: int = 0
    tx_queue: deque[bytes] = field(default_factory=deque)
    lifecycle: StreamLifecycle = StreamLifecycle.ACTIVE
    handshake_timer: asyncio.TimerHandle | None = None
    unsubscribers: list[Callable[[], None]] = field(default_factory=list)


def _json_default(obj: Any) -> Any:
    if hasattr(obj, "isoformat"):
        return obj.isoformat()
    if isinstance(obj, set):
        return list(obj)
    return str(obj)


# Lookup callback returns (psk_bytes, None) when allowed, or (None, error_code) when rejected.
# Error codes: "not_synced", "binding_unknown", "not_ready", "key_rotated".
OpenAuthorizer = Callable[[str, int], tuple[bytes | None, str | None]]
AppMessageHandler = Callable[[int, str, dict[str, Any]], Awaitable[None]]
ControlFrameHandler = Callable[[FrameType, dict[str, Any]], Awaitable[None]]


class TunnelMultiplexer:
    """Transport-agnostic node-side tunnel multiplexer with E2EE & fair scheduling."""

    def __init__(
        self,
        *,
        node_id: str,
        authorize_open: OpenAuthorizer,
        on_app_message: AppMessageHandler,
        on_control_frame: ControlFrameHandler | None = None,
        chunk_size: int = DEFAULT_CHUNK_SIZE,
        max_streams: int = MAX_CONCURRENT_STREAMS,
        loop: asyncio.AbstractEventLoop | None = None,
    ) -> None:
        self._node_id = node_id
        self._authorize_open = authorize_open
        self._on_app_message = on_app_message
        self._on_control_frame = on_control_frame
        self._chunk_size = chunk_size
        self._max_streams = max_streams
        self._loop = loop

        self._streams: dict[int, StreamContext] = {}
        self._max_allocated_stream_id: int = 0
        self._control_queue: deque[bytes] = deque()
        self._rr_streams: deque[int] = deque()
        self._tx_ready = asyncio.Event()
        self._tx_lock = threading.RLock()
        self._closed = False

    @property
    def active_stream_count(self) -> int:
        return len(self._streams)

    def get_stream(self, stream_id: int) -> StreamContext | None:
        return self._streams.get(stream_id)

    def add_stream_unsubscriber(self, stream_id: int, unsub: Callable[[], None]) -> None:
        """Attach a cleanup callback (e.g. state subscription) to a stream."""
        ctx = self._streams.get(stream_id)
        if ctx is None:
            unsub()
            return
        ctx.unsubscribers.append(unsub)

    def get_stream_features(self, stream_id: int) -> frozenset[str]:
        """Return the relay-granted feature set for an active stream."""
        ctx = self._streams.get(stream_id)
        if ctx is None or ctx.lifecycle != StreamLifecycle.ACTIVE:
            return frozenset()
        return ctx.features

    def _signal_tx_ready(self) -> None:
        loop = self._loop or self._try_running_loop()
        if loop is not None:
            try:
                running = asyncio.get_running_loop()
            except RuntimeError:
                running = None
            if running is loop:
                self._tx_ready.set()
            else:
                loop.call_soon_threadsafe(self._tx_ready.set)
        else:
            self._tx_ready.set()

    def _enqueue_control(self, frame: bytes) -> None:
        with self._tx_lock:
            self._control_queue.append(frame)
        self._signal_tx_ready()

    def send_control(self, frame_type: FrameType, body: dict[str, Any] | None = None) -> None:
        """Queue a node-level control frame (stream_id=0) with highest priority."""
        self._enqueue_control(encode_json_frame(frame_type, 0, body))

    def send_app_json(self, stream_id: int, message: dict[str, Any]) -> bool:
        """Encrypt and enqueue a JSON HA message on an established stream."""
        try:
            raw = json.dumps(
                message,
                separators=(",", ":"),
                ensure_ascii=False,
                default=_json_default,
            ).encode("utf-8")
        except (TypeError, ValueError) as err:
            _LOGGER.warning("JSON encode failed on stream %s: %s", stream_id, err)
            return False
        with self._tx_lock:
            ctx = self._streams.get(stream_id)
            if ctx is None or ctx.lifecycle != StreamLifecycle.ACTIVE:
                return False
            if ctx.session.state != SessionState.ESTABLISHED:
                return False
            try:
                ciphertext = ctx.session.encrypt(raw)
            except E2EEError as err:
                _LOGGER.warning("Encrypt failed on stream %s: %s", stream_id, err)
                self.close_stream(stream_id, CLOSE_PROTOCOL_ERROR)
                return False
            self._enqueue_stream_ciphertext_locked(ctx, ciphertext)
        self._signal_tx_ready()
        return True

    def _enqueue_stream_ciphertext(self, ctx: StreamContext, ciphertext: bytes) -> None:
        with self._tx_lock:
            self._enqueue_stream_ciphertext_locked(ctx, ciphertext)
        self._signal_tx_ready()

    def _enqueue_stream_ciphertext_locked(self, ctx: StreamContext, ciphertext: bytes) -> None:
        msg_seq = ctx.tx_msg_seq
        ctx.tx_msg_seq = (ctx.tx_msg_seq + 1) & 0xFFFFFFFF
        try:
            frames = chunk_message(ctx.stream_id, msg_seq, ciphertext, self._chunk_size)
        except StreamProtocolError as err:
            _LOGGER.warning("Chunking failed on stream %s: %s", ctx.stream_id, err)
            self.close_stream(ctx.stream_id, CLOSE_PROTOCOL_ERROR)
            return
        was_empty = not ctx.tx_queue
        ctx.tx_queue.extend(frames)
        if was_empty and ctx.stream_id not in self._rr_streams:
            self._rr_streams.append(ctx.stream_id)

    def pop_next_outbound(self) -> bytes | None:
        """Fair scheduler: control frames first, then round-robin one DATA chunk per stream."""
        with self._tx_lock:
            if self._control_queue:
                frame = self._control_queue.popleft()
                if not self._control_queue and not self._rr_streams:
                    self._tx_ready.clear()
                return frame

            while self._rr_streams:
                sid = self._rr_streams.popleft()
                ctx = self._streams.get(sid)
                if ctx is None or not ctx.tx_queue:
                    continue
                frame = ctx.tx_queue.popleft()
                if ctx.tx_queue:
                    self._rr_streams.append(sid)
                if not self._control_queue and not self._rr_streams:
                    self._tx_ready.clear()
                return frame

            self._tx_ready.clear()
            return None

    async def next_outbound(self) -> bytes:
        """Wait until an outbound frame is available and return it."""
        while True:
            frame = self.pop_next_outbound()
            if frame is not None:
                return frame
            await self._tx_ready.wait()

    def close_stream(self, stream_id: int, code: int = CLOSE_NORMAL, *, notify_peer: bool = True) -> None:
        """Destroy a single stream, run its unsubscribers, and optionally send CLOSE."""
        with self._tx_lock:
            ctx = self._streams.pop(stream_id, None)
            if ctx is None:
                return
            ctx.lifecycle = StreamLifecycle.CLOSED
            if ctx.handshake_timer is not None:
                ctx.handshake_timer.cancel()
                ctx.handshake_timer = None
            ctx.session.close()
            ctx.tx_queue.clear()
            unsubs = list(ctx.unsubscribers)
            ctx.unsubscribers.clear()
        for unsub in unsubs:
            try:
                unsub()
            except Exception:  # pragma: no cover - defensive cleanup
                _LOGGER.exception("Error cleaning up stream %s", stream_id)
        if notify_peer:
            self._enqueue_control(encode_json_frame(FrameType.CLOSE, stream_id, {"code": code}))

    def close_binding_streams(self, binding_id: str, code: int = CLOSE_REVOKED) -> int:
        """Immediately destroy all active streams belonging to a binding."""
        with self._tx_lock:
            sids = [sid for sid, ctx in self._streams.items() if ctx.binding_id == binding_id]
        for sid in sids:
            self.close_stream(sid, code, notify_peer=True)
        return len(sids)

    def destroy_all(self) -> None:
        """Destroy every active stream when the tunnel disconnects (do not wait for CLOSE)."""
        with self._tx_lock:
            self._closed = True
            sids = list(self._streams)
            self._control_queue.clear()
            self._rr_streams.clear()
            self._tx_ready.clear()
        for sid in sids:
            self.close_stream(sid, CLOSE_NORMAL, notify_peer=False)

    async def handle_frame(self, raw: bytes) -> None:
        """Handle one inbound binary frame from the relay tunnel."""
        frame = decode_frame(raw)

        if frame.frame_type in (
            FrameType.KEY_ROTATE_OK,
            FrameType.KEY_ROTATE_ERR,
            FrameType.BINDINGS_SYNC,
            FrameType.PAIRING_RESULT,
            FrameType.BINDING_REVOKED,
        ):
            body = decode_json_payload(frame.payload)
            if self._on_control_frame is not None:
                await self._on_control_frame(frame.frame_type, body)
            return

        if frame.frame_type == FrameType.OPEN:
            await self._handle_open(frame.stream_id, decode_json_payload(frame.payload))
            return

        if frame.frame_type == FrameType.CLOSE:
            # Duplicate CLOSE or already-closed stream is a benign stream-level event.
            if frame.stream_id in self._streams:
                self.close_stream(frame.stream_id, CLOSE_NORMAL, notify_peer=False)
            elif frame.stream_id == 0 or frame.stream_id > self._max_allocated_stream_id:
                raise TunnelProtocolError(f"CLOSE for unallocated stream {frame.stream_id}")
            return

        if frame.frame_type == FrameType.DATA:
            await self._handle_data(frame.stream_id, frame.payload)
            return

        raise TunnelProtocolError(f"Unexpected inbound frame type: {frame.frame_type.name}")

    async def _handle_open(self, stream_id: int, body: dict[str, Any]) -> None:
        # Strict monotonic stream_id allocation without gaps or reuse.
        expected = self._max_allocated_stream_id + 1
        if stream_id != expected:
            raise TunnelProtocolError(
                f"Invalid OPEN stream_id={stream_id} (expected {expected})"
            )
        self._max_allocated_stream_id = stream_id

        binding_id = body.get("binding_id")
        key_ver = body.get("key_ver")
        if not isinstance(binding_id, str) or not isinstance(key_ver, int):
            self._enqueue_control(
                encode_json_frame(FrameType.OPEN_ERR, stream_id, {"code": "invalid_open"})
            )
            return

        if len(self._streams) >= self._max_streams:
            self._enqueue_control(
                encode_json_frame(FrameType.OPEN_ERR, stream_id, {"code": "too_many_streams"})
            )
            return

        psk, err_code = self._authorize_open(binding_id, key_ver)
        if err_code is not None or psk is None:
            self._enqueue_control(
                encode_json_frame(
                    FrameType.OPEN_ERR,
                    stream_id,
                    {"code": err_code or "binding_unknown"},
                )
            )
            return

        try:
            session = E2EESession(
                role="s",
                node_id=self._node_id,
                binding_id=binding_id,
                psk=psk,
            )
        except E2EEError:
            self._enqueue_control(
                encode_json_frame(FrameType.OPEN_ERR, stream_id, {"code": "invalid_binding"})
            )
            return

        raw_plan = body.get("plan")
        plan = raw_plan[:32] if isinstance(raw_plan, str) and raw_plan else "free"
        raw_features = body.get("features")
        known_features = {FEATURE_MEDIA_PICTURE, FEATURE_CAMERA_SNAPSHOT}
        features = (
            frozenset(f for f in raw_features[:16] if isinstance(f, str) and f in known_features)
            if isinstance(raw_features, list)
            else frozenset()
        )

        ctx = StreamContext(
            stream_id=stream_id,
            binding_id=binding_id,
            session=session,
            plan=plan,
            features=features,
        )
        loop = self._loop or self._try_running_loop()
        if loop is not None:
            ctx.handshake_timer = loop.call_later(
                HANDSHAKE_TIMEOUT_SECONDS,
                self._on_handshake_timeout,
                stream_id,
            )
        self._streams[stream_id] = ctx
        self._enqueue_control(encode_json_frame(FrameType.OPEN_OK, stream_id, {}))

    def _try_running_loop(self) -> asyncio.AbstractEventLoop | None:
        try:
            return asyncio.get_running_loop()
        except RuntimeError:
            return None

    def _on_handshake_timeout(self, stream_id: int) -> None:
        ctx = self._streams.get(stream_id)
        if ctx is not None and ctx.session.state != SessionState.ESTABLISHED:
            _LOGGER.warning("E2EE handshake timed out on stream %s", stream_id)
            self.close_stream(stream_id, CLOSE_PROTOCOL_ERROR)

    async def _handle_data(self, stream_id: int, payload: bytes) -> None:
        if stream_id == 0 or stream_id > self._max_allocated_stream_id:
            raise TunnelProtocolError(f"DATA for unallocated stream {stream_id}")

        ctx = self._streams.get(stream_id)
        if ctx is None:
            # Late DATA for an already-closed stream is isolated and dropped.
            _LOGGER.debug("Dropping late DATA for closed stream %s", stream_id)
            return

        chunk = decode_data_payload(payload)
        try:
            message = ctx.reassembler.feed(chunk)
        except StreamProtocolError as err:
            _LOGGER.warning("Reassembly error on stream %s: %s", stream_id, err)
            self.close_stream(stream_id, CLOSE_PROTOCOL_ERROR)
            return

        if message is None:
            return

        await self._process_stream_message(ctx, message)

    async def _process_stream_message(self, ctx: StreamContext, message: bytes) -> None:
        state = ctx.session.state
        try:
            if state == SessionState.AWAIT_CLIENT_HELLO:
                server_hello, server_confirm = ctx.session.accept_client_hello(message)
                self._enqueue_stream_ciphertext(ctx, server_hello)
                self._enqueue_stream_ciphertext(ctx, server_confirm)
                return

            if state == SessionState.AWAIT_CONFIRM:
                ctx.session.accept_confirm(message)
                if ctx.handshake_timer is not None:
                    ctx.handshake_timer.cancel()
                    ctx.handshake_timer = None
                return

            if state == SessionState.ESTABLISHED:
                plaintext = ctx.session.decrypt(message)
            else:
                self.close_stream(ctx.stream_id, CLOSE_PROTOCOL_ERROR)
                return
        except E2EEError as err:
            _LOGGER.warning("E2EE error on stream %s: %s", ctx.stream_id, err)
            self.close_stream(ctx.stream_id, CLOSE_PROTOCOL_ERROR)
            return

        try:
            app_msg = json.loads(plaintext.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            _LOGGER.warning("Invalid JSON payload inside E2EE stream %s", ctx.stream_id)
            self.close_stream(ctx.stream_id, CLOSE_PROTOCOL_ERROR)
            return

        if not isinstance(app_msg, dict):
            self.close_stream(ctx.stream_id, CLOSE_PROTOCOL_ERROR)
            return

        await self._on_app_message(ctx.stream_id, ctx.binding_id, app_msg)


class TunnelClient:
    """Manages the persistent outbound WebSocket tunnel to the relay server."""

    def __init__(
        self,
        *,
        relay_url: str,
        node_id: str,
        device_token: str,
        session_factory: Callable[[], Any],
        authorize_open: OpenAuthorizer,
        on_app_message: AppMessageHandler,
        on_control_frame: ControlFrameHandler | None = None,
        on_connected: Callable[[TunnelMultiplexer], Awaitable[None]] | None = None,
        on_disconnected: Callable[[], Awaitable[None]] | None = None,
    ) -> None:
        self._relay_url = relay_url.rstrip("/")
        self._node_id = node_id
        self._device_token = device_token
        self._session_factory = session_factory
        self._authorize_open = authorize_open
        self._on_app_message = on_app_message
        self._on_control_frame = on_control_frame
        self._on_connected = on_connected
        self._on_disconnected = on_disconnected

        self._stop_event = asyncio.Event()
        self._task: asyncio.Task[None] | None = None
        self._mux: TunnelMultiplexer | None = None

    @property
    def mux(self) -> TunnelMultiplexer | None:
        return self._mux

    def _ws_url(self) -> str:
        base = self._relay_url
        if base.startswith("https://"):
            ws_base = "wss://" + base[len("https://") :]
        elif base.startswith("http://"):
            ws_base = "ws://" + base[len("http://") :]
        else:
            ws_base = base
        return f"{ws_base}/_tunnel?v={TUNNEL_PROTOCOL_VERSION}"

    def start(self) -> None:
        if self._task is None or self._task.done():
            self._stop_event.clear()
            self._task = asyncio.create_task(self._run_loop(), name="house3d_relay_tunnel")

    async def stop(self) -> None:
        self._stop_event.set()
        if self._mux is not None:
            self._mux.destroy_all()
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None

    async def _run_loop(self) -> None:
        import aiohttp

        backoff = RECONNECT_MIN_SECONDS
        headers = {"Authorization": f"Bearer {self._device_token}"}

        while not self._stop_event.is_set():
            mux = TunnelMultiplexer(
                node_id=self._node_id,
                authorize_open=self._authorize_open,
                on_app_message=self._on_app_message,
                on_control_frame=self._on_control_frame,
                loop=asyncio.get_running_loop(),
            )
            self._mux = mux
            replaced = False

            try:
                session = self._session_factory()
                async with session.ws_connect(
                    self._ws_url(),
                    headers=headers,
                    heartbeat=PING_INTERVAL_SECONDS,
                    receive_timeout=PONG_TIMEOUT_SECONDS,
                    max_msg_size=0,
                ) as ws:
                    backoff = RECONNECT_MIN_SECONDS
                    _LOGGER.info("House 3D relay tunnel connected")
                    mux.send_control(
                        FrameType.BINDINGS_SYNC_REQ,
                        {"sync_id": uuid.uuid4().hex},
                    )
                    if self._on_connected is not None:
                        await self._on_connected(mux)

                    writer = asyncio.create_task(self._write_loop(ws, mux))
                    try:
                        async for msg in ws:
                            if msg.type == aiohttp.WSMsgType.BINARY:
                                await mux.handle_frame(msg.data)
                            elif msg.type in (
                                aiohttp.WSMsgType.CLOSE,
                                aiohttp.WSMsgType.CLOSING,
                                aiohttp.WSMsgType.CLOSED,
                            ):
                                if ws.close_code == 4000:
                                    replaced = True
                                break
                            elif msg.type == aiohttp.WSMsgType.ERROR:
                                break
                    finally:
                        writer.cancel()
                        try:
                            await writer
                        except asyncio.CancelledError:
                            pass
            except asyncio.CancelledError:
                mux.destroy_all()
                self._mux = None
                raise
            except TunnelProtocolError as err:
                _LOGGER.warning("Relay tunnel protocol error, reconnecting: %s", err)
            except Exception as err:
                _LOGGER.warning("Relay tunnel connection failed: %s", err)
            finally:
                mux.destroy_all()
                self._mux = None
                if self._on_disconnected is not None:
                    try:
                        await self._on_disconnected()
                    except Exception:  # pragma: no cover
                        _LOGGER.exception("Error in on_disconnected callback")

            if self._stop_event.is_set():
                break

            delay = (
                REPLACED_BACKOFF_SECONDS
                if replaced
                else min(backoff, RECONNECT_MAX_SECONDS) * random.uniform(0.8, 1.2)
            )
            backoff = min(backoff * 2, RECONNECT_MAX_SECONDS)
            try:
                await asyncio.wait_for(self._stop_event.wait(), timeout=delay)
            except asyncio.TimeoutError:
                pass

    async def _write_loop(self, ws: Any, mux: TunnelMultiplexer) -> None:
        while True:
            frame = await mux.next_outbound()
            await ws.send_bytes(frame)
