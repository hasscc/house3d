"""Binary tunnel frame encoding, decoding, and per-stream message reassembly."""

from __future__ import annotations

import json
import struct
from dataclasses import dataclass
from enum import IntEnum
from typing import Any

from .e2ee import MAX_CIPHERTEXT_BYTES

HEADER_STRUCT = struct.Struct(">BI")  # 1-byte type + 4-byte unsigned stream_id
DATA_HEADER_STRUCT = struct.Struct(">IIB")  # 4B msg_seq + 4B chunk_seq + 1B last
HEADER_SIZE = HEADER_STRUCT.size
DATA_HEADER_SIZE = DATA_HEADER_STRUCT.size

DEFAULT_CHUNK_SIZE = 64 * 1024  # 64 KiB per DATA frame


class TunnelProtocolError(Exception):
    """Fatal tunnel-level framing or ordering corruption; close the tunnel."""


class StreamProtocolError(Exception):
    """Per-stream framing/reassembly error; close only the offending stream."""


class FrameType(IntEnum):
    OPEN = 0x01
    OPEN_OK = 0x02
    OPEN_ERR = 0x03
    DATA = 0x04
    CLOSE = 0x05

    KEY_ROTATE = 0x10
    KEY_ROTATE_OK = 0x11
    KEY_ROTATE_ERR = 0x12

    BINDINGS_SYNC_REQ = 0x20
    BINDINGS_SYNC = 0x21
    BINDINGS_SYNC_ACK = 0x22

    PAIRING_RESULT_REQ = 0x23
    PAIRING_RESULT = 0x24

    BINDING_REVOKED = 0x25


NODE_CONTROL_TYPES = frozenset(
    {
        FrameType.KEY_ROTATE,
        FrameType.KEY_ROTATE_OK,
        FrameType.KEY_ROTATE_ERR,
        FrameType.BINDINGS_SYNC_REQ,
        FrameType.BINDINGS_SYNC,
        FrameType.BINDINGS_SYNC_ACK,
        FrameType.PAIRING_RESULT_REQ,
        FrameType.PAIRING_RESULT,
        FrameType.BINDING_REVOKED,
    }
)


@dataclass(frozen=True, slots=True)
class TunnelFrame:
    frame_type: FrameType
    stream_id: int
    payload: bytes


@dataclass(frozen=True, slots=True)
class DataChunk:
    msg_seq: int
    chunk_seq: int
    last: bool
    data: bytes


def encode_frame(frame_type: FrameType, stream_id: int, payload: bytes = b"") -> bytes:
    """Encode a raw tunnel binary frame."""
    if stream_id < 0 or stream_id > 0xFFFFFFFF:
        raise ValueError("stream_id out of uint32 range")
    return HEADER_STRUCT.pack(int(frame_type), stream_id) + payload


def encode_json_frame(
    frame_type: FrameType, stream_id: int, body: dict[str, Any] | None = None
) -> bytes:
    """Encode a JSON-payload control frame."""
    payload = (
        json.dumps(body, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        if body is not None
        else b""
    )
    return encode_frame(frame_type, stream_id, payload)


def decode_frame(raw: bytes) -> TunnelFrame:
    """Decode a raw tunnel binary frame."""
    if not isinstance(raw, (bytes, bytearray, memoryview)) or len(raw) < HEADER_SIZE:
        raise TunnelProtocolError("Tunnel frame shorter than 5-byte header")
    raw_type, stream_id = HEADER_STRUCT.unpack_from(raw, 0)
    try:
        frame_type = FrameType(raw_type)
    except ValueError as err:
        raise TunnelProtocolError(f"Unknown frame type: 0x{raw_type:02x}") from err
    if frame_type in NODE_CONTROL_TYPES and stream_id != 0:
        raise TunnelProtocolError(
            f"Node control frame {frame_type.name} must use stream_id=0 (got {stream_id})"
        )
    return TunnelFrame(frame_type=frame_type, stream_id=stream_id, payload=bytes(raw[HEADER_SIZE:]))


def decode_json_payload(payload: bytes) -> dict[str, Any]:
    """Decode a JSON object from a control frame payload."""
    if not payload:
        return {}
    try:
        obj = json.loads(payload.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as err:
        raise TunnelProtocolError(f"Invalid JSON control payload: {err}") from err
    if not isinstance(obj, dict):
        raise TunnelProtocolError("Control payload must be a JSON object")
    return obj


def encode_data_frame(
    stream_id: int, msg_seq: int, chunk_seq: int, last: bool, data: bytes
) -> bytes:
    """Encode a single DATA chunk frame."""
    header = DATA_HEADER_STRUCT.pack(msg_seq, chunk_seq, 1 if last else 0)
    return encode_frame(FrameType.DATA, stream_id, header + data)


def decode_data_payload(payload: bytes) -> DataChunk:
    """Decode a DATA frame payload into (msg_seq, chunk_seq, last, data)."""
    if len(payload) < DATA_HEADER_SIZE:
        raise TunnelProtocolError("DATA frame shorter than chunk header")
    msg_seq, chunk_seq, last_flag = DATA_HEADER_STRUCT.unpack_from(payload, 0)
    if last_flag not in (0, 1):
        raise TunnelProtocolError(f"Invalid DATA last flag: {last_flag}")
    return DataChunk(
        msg_seq=msg_seq,
        chunk_seq=chunk_seq,
        last=bool(last_flag),
        data=payload[DATA_HEADER_SIZE:],
    )


def chunk_message(
    stream_id: int,
    msg_seq: int,
    message: bytes,
    chunk_size: int = DEFAULT_CHUNK_SIZE,
) -> list[bytes]:
    """Split a complete E2EE ciphertext into one or more DATA frames."""
    if len(message) > MAX_CIPHERTEXT_BYTES:
        raise StreamProtocolError(f"Message exceeds {MAX_CIPHERTEXT_BYTES} bytes")
    if chunk_size <= 0:
        raise ValueError("chunk_size must be positive")
    if not message:
        return [encode_data_frame(stream_id, msg_seq, 0, True, b"")]

    frames: list[bytes] = []
    total = len(message)
    chunk_seq = 0
    for offset in range(0, total, chunk_size):
        end = min(offset + chunk_size, total)
        frames.append(
            encode_data_frame(
                stream_id,
                msg_seq,
                chunk_seq,
                end == total,
                message[offset:end],
            )
        )
        chunk_seq += 1
    return frames


class DataReassembler:
    """Reassembles chunked DATA frames for a single stream direction.

    Enforces:
      - No interleaving of different msg_seq before the current message completes.
      - Strict contiguous chunk_seq starting from 0.
      - Hard cap at MAX_CIPHERTEXT_BYTES (8 MiB).
    """

    def __init__(self, max_bytes: int = MAX_CIPHERTEXT_BYTES) -> None:
        self._max_bytes = max_bytes
        self._active_msg_seq: int | None = None
        self._expected_chunk_seq: int = 0
        self._next_msg_seq: int | None = None
        self._buf = bytearray()

    def feed(self, chunk: DataChunk) -> bytes | None:
        """Feed one DataChunk; return complete message bytes when last=True, else None."""
        if self._active_msg_seq is None:
            if chunk.chunk_seq != 0:
                raise StreamProtocolError(
                    f"First chunk must have chunk_seq=0 (got {chunk.chunk_seq})"
                )
            if self._next_msg_seq is not None and chunk.msg_seq != self._next_msg_seq:
                raise StreamProtocolError(
                    f"Unexpected msg_seq={chunk.msg_seq}, expected {self._next_msg_seq}"
                )
            self._active_msg_seq = chunk.msg_seq
            self._expected_chunk_seq = 0
            self._buf.clear()
        else:
            if chunk.msg_seq != self._active_msg_seq:
                raise StreamProtocolError(
                    f"Interleaved msg_seq={chunk.msg_seq} while assembling {self._active_msg_seq}"
                )
            if chunk.chunk_seq != self._expected_chunk_seq:
                raise StreamProtocolError(
                    f"Out-of-order chunk_seq={chunk.chunk_seq}, expected {self._expected_chunk_seq}"
                )

        if len(self._buf) + len(chunk.data) > self._max_bytes:
            self._buf.clear()
            self._active_msg_seq = None
            raise StreamProtocolError(f"Reassembled message exceeds {self._max_bytes} bytes")

        self._buf.extend(chunk.data)
        self._expected_chunk_seq += 1

        if chunk.last:
            complete = bytes(self._buf)
            self._buf.clear()
            self._next_msg_seq = (self._active_msg_seq + 1) & 0xFFFFFFFF
            self._active_msg_seq = None
            self._expected_chunk_seq = 0
            return complete
        return None
