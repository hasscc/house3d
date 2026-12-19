"""Tests for tunnel framing, reassembly, multiplexing, and fair scheduling."""

from __future__ import annotations

import asyncio
import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from custom_components.house3d.relay.e2ee import E2EESession, generate_psk
from custom_components.house3d.relay.protocol import (
    DataReassembler,
    FrameType,
    StreamProtocolError,
    TunnelProtocolError,
    chunk_message,
    decode_data_payload,
    decode_frame,
    decode_json_payload,
    encode_data_frame,
    encode_frame,
    encode_json_frame,
)
from custom_components.house3d.relay.tunnel import TunnelMultiplexer


class TestTunnelProtocol(unittest.TestCase):
    def test_chunk_and_reassemble(self) -> None:
        payload = bytes(range(256)) * 100  # 25.6 KiB
        frames = chunk_message(stream_id=3, msg_seq=7, message=payload, chunk_size=4096)
        self.assertEqual(len(frames), 7)

        reassembler = DataReassembler()
        result = None
        for raw in frames:
            f = decode_frame(raw)
            self.assertEqual(f.frame_type, FrameType.DATA)
            self.assertEqual(f.stream_id, 3)
            result = reassembler.feed(decode_data_payload(f.payload))
        self.assertEqual(result, payload)

    def test_reject_interleaved_msg_seq_and_gap_chunk(self) -> None:
        r = DataReassembler()
        f0 = decode_frame(encode_data_frame(1, 0, 0, False, b"abc"))
        self.assertIsNone(r.feed(decode_data_payload(f0.payload)))

        # Interleaved msg_seq=1 before msg_seq=0 finished
        f_bad = decode_frame(encode_data_frame(1, 1, 0, True, b"xyz"))
        with self.assertRaises(StreamProtocolError):
            r.feed(decode_data_payload(f_bad.payload))

        # Gap in chunk_seq
        r2 = DataReassembler()
        r2.feed(decode_data_payload(decode_frame(encode_data_frame(1, 0, 0, False, b"a")).payload))
        with self.assertRaises(StreamProtocolError):
            r2.feed(decode_data_payload(decode_frame(encode_data_frame(1, 0, 2, True, b"b")).payload))

    def test_reject_oversized_reassembly(self) -> None:
        r = DataReassembler(max_bytes=10)
        r.feed(decode_data_payload(decode_frame(encode_data_frame(1, 0, 0, False, b"123456")).payload))
        with self.assertRaises(StreamProtocolError):
            r.feed(decode_data_payload(decode_frame(encode_data_frame(1, 0, 1, True, b"78901")).payload))

    def test_node_control_frame_must_have_stream_zero(self) -> None:
        bad = encode_frame(FrameType.BINDING_REVOKED, 5, b'{"id":"x"}')
        with self.assertRaises(TunnelProtocolError):
            decode_frame(bad)


class TestTunnelMultiplexer(unittest.IsolatedAsyncioTestCase):
    async def test_open_rejections_and_monotonic_stream_ids(self) -> None:
        node_id = "11" * 16
        binding_id = "22" * 16
        psk = generate_psk()

        reasons = {"mode": "not_synced"}

        def auth(bid: str, kv: int):
            if reasons["mode"] == "ok":
                return psk, None
            return None, reasons["mode"]

        mux = TunnelMultiplexer(
            node_id=node_id,
            authorize_open=auth,
            on_app_message=self._noop_app,
        )

        # 1. Rejected before sync
        await mux.handle_frame(encode_json_frame(FrameType.OPEN, 1, {"binding_id": binding_id, "key_ver": 1}))
        out = decode_frame(mux.pop_next_outbound())
        self.assertEqual(out.frame_type, FrameType.OPEN_ERR)
        self.assertEqual(decode_json_payload(out.payload)["code"], "not_synced")

        # 2. Skipped stream_id (expected 2, sent 4) -> fatal TunnelProtocolError
        with self.assertRaises(TunnelProtocolError):
            await mux.handle_frame(encode_json_frame(FrameType.OPEN, 4, {"binding_id": binding_id, "key_ver": 1}))

        # 3. Late DATA on already-rejected stream 1 is isolated (not fatal)
        await mux.handle_frame(encode_data_frame(1, 0, 0, True, b"late"))

    async def test_end_to_end_e2ee_stream_and_fair_scheduling(self) -> None:
        node_id = "aa" * 16
        binding_id = "bb" * 16
        psk = generate_psk()
        received_apps: list[tuple[int, str, dict]] = []
        cleaned_up: list[int] = []

        async def on_app(sid: int, bid: str, msg: dict) -> None:
            received_apps.append((sid, bid, msg))
            if msg.get("type") == "ping":
                mux.send_app_json(sid, {"id": msg["id"], "type": "pong"})

        mux = TunnelMultiplexer(
            node_id=node_id,
            authorize_open=lambda bid, kv: (psk, None) if (bid == binding_id and kv == 1) else (None, "binding_unknown"),
            on_app_message=on_app,
            chunk_size=16,
        )

        # Open stream 1
        await mux.handle_frame(encode_json_frame(FrameType.OPEN, 1, {"binding_id": binding_id, "key_ver": 1}))
        mux.add_stream_unsubscriber(1, lambda: cleaned_up.append(1))
        out = decode_frame(mux.pop_next_outbound())
        self.assertEqual(out.frame_type, FrameType.OPEN_OK)
        self.assertEqual(out.stream_id, 1)

        # Client performs E2EE handshake over DATA frames
        client = E2EESession(role="c", node_id=node_id, binding_id=binding_id, psk=psk)
        ch = client.start_client_hello()
        for raw in chunk_message(1, 0, ch, chunk_size=32):
            await mux.handle_frame(raw)

        # Collect ServerHello + ServerConfirm from mux outbound queue
        reasm = DataReassembler()
        server_msgs: list[bytes] = []
        while (raw := mux.pop_next_outbound()) is not None:
            f = decode_frame(raw)
            self.assertEqual(f.frame_type, FrameType.DATA)
            done = reasm.feed(decode_data_payload(f.payload))
            if done is not None:
                server_msgs.append(done)
        self.assertEqual(len(server_msgs), 2)

        c_confirm = client.accept_server_hello(server_msgs[0])
        client.accept_confirm(server_msgs[1])
        for raw in chunk_message(1, 1, c_confirm, chunk_size=16):
            await mux.handle_frame(raw)

        # Send encrypted application ping
        ping_ct = client.encrypt(json.dumps({"id": 42, "type": "ping"}).encode("utf-8"))
        for raw in chunk_message(1, 2, ping_ct, chunk_size=16):
            await mux.handle_frame(raw)

        self.assertEqual(received_apps, [(1, binding_id, {"id": 42, "type": "ping"})])

        # Queue a high-priority control frame while DATA chunks are pending; control must pop first
        mux.send_control(FrameType.BINDINGS_SYNC_ACK, {"sync_id": "s1"})
        first_out = decode_frame(mux.pop_next_outbound())
        self.assertEqual(first_out.frame_type, FrameType.BINDINGS_SYNC_ACK)

        # Remaining outbound chunks reassemble into encrypted pong
        pong_ct = None
        while (raw := mux.pop_next_outbound()) is not None:
            f = decode_frame(raw)
            pong_ct = reasm.feed(decode_data_payload(f.payload))
        assert pong_ct is not None
        self.assertEqual(json.loads(client.decrypt(pong_ct)), {"id": 42, "type": "pong"})

        # Tunnel disconnect destroys all streams and runs unsubscribers
        mux.destroy_all()
        self.assertEqual(mux.active_stream_count, 0)
        self.assertEqual(cleaned_up, [1])

    async def _noop_app(self, sid: int, bid: str, msg: dict) -> None:
        return None


if __name__ == "__main__":
    unittest.main()
