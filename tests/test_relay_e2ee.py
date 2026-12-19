"""Tests for E2EE handshake, counter monotonicity, and cross-implementation test vectors."""

from __future__ import annotations

import hashlib
import hmac
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from nacl.bindings import crypto_scalarmult, crypto_scalarmult_base

from custom_components.house3d.relay.e2ee import (
    E2EEError,
    E2EESession,
    SessionState,
    SuspiciousHandshakeError,
    build_transcript_c,
    build_transcript_s,
    decode_psk,
    encode_psk,
    generate_psk,
    hkdf_sha256,
    nonce_from_int,
    secretbox_open,
    secretbox_seal,
)


class TestE2EEVectorsAndSession(unittest.TestCase):
    def test_deterministic_vectors_including_u32_rollover(self) -> None:
        psk = bytes(range(0x00, 0x20))
        sk_c = bytes([(i * 7 + 1) & 0xFF for i in range(32)])
        sk_s = bytes([(i * 11 + 3) & 0xFF for i in range(32)])
        node_id = bytes(range(0x10, 0x20))
        binding_id = bytes(range(0x20, 0x30))

        pk_c = crypto_scalarmult_base(sk_c)
        pk_s = crypto_scalarmult_base(sk_s)
        shared = crypto_scalarmult(sk_c, pk_s)

        tc = build_transcript_c(node_id, binding_id, pk_c)
        ts = build_transcript_s(node_id, binding_id, pk_c, pk_s)
        th = hashlib.sha256(ts).digest()
        k_c2s = hkdf_sha256(shared, psk, b"ha-relay v1 c2s" + th, 32)
        k_s2c = hkdf_sha256(shared, psk, b"ha-relay v1 s2c" + th, 32)

        # Verify nonce construction across uint32 boundary
        self.assertEqual(
            nonce_from_int(0xFFFFFFFF),
            b"\x00" * 16 + b"\x00\x00\x00\x00\xff\xff\xff\xff",
        )
        self.assertEqual(
            nonce_from_int(0x100000000),
            b"\x00" * 16 + b"\x00\x00\x00\x01\x00\x00\x00\x00",
        )

        # Verify seal/open across 0, 1, 0xFFFFFFFF, 0x100000000
        pt = b'{"type":"test","n":1}'
        for counter in (0, 1, 0xFFFFFFFF, 0x100000000):
            nonce = nonce_from_int(counter)
            ct = secretbox_seal(k_c2s, nonce, pt)
            self.assertEqual(len(ct), len(pt) + 16)
            self.assertEqual(secretbox_open(k_c2s, nonce, ct), pt)

        # Full handshake using deterministic ephemeral keys
        client = E2EESession(
            role="c", node_id=node_id.hex(), binding_id=binding_id.hex(), psk=psk, ephemeral_priv=sk_c
        )
        server = E2EESession(
            role="s", node_id=node_id.hex(), binding_id=binding_id.hex(), psk=psk, ephemeral_priv=sk_s
        )

        ch = client.start_client_hello()
        self.assertEqual(ch, pk_c + hmac.new(psk, tc, hashlib.sha256).digest())

        sh, s_confirm = server.accept_client_hello(ch)
        self.assertEqual(sh, pk_s + hmac.new(psk, ts, hashlib.sha256).digest())
        self.assertEqual(s_confirm, secretbox_seal(k_s2c, nonce_from_int(0), b"confirms"))

        c_confirm = client.accept_server_hello(sh)
        self.assertEqual(c_confirm, secretbox_seal(k_c2s, nonce_from_int(0), b"confirmc"))

        client.accept_confirm(s_confirm)
        server.accept_confirm(c_confirm)
        self.assertEqual(client.state, SessionState.ESTABLISHED)
        self.assertEqual(server.state, SessionState.ESTABLISHED)

        # Bidirectional encrypted messages starting at counter=1
        msg1 = b'{"id":1,"type":"ping"}'
        ct1 = client.encrypt(msg1)
        self.assertEqual(server.decrypt(ct1), msg1)

        msg2 = b'{"id":1,"type":"pong"}'
        ct2 = server.encrypt(msg2)
        self.assertEqual(client.decrypt(ct2), msg2)

    def test_wrong_psk_rejected_and_destroys_session(self) -> None:
        node_id = "10" * 16
        binding_id = "20" * 16
        client = E2EESession(role="c", node_id=node_id, binding_id=binding_id, psk=generate_psk())
        server = E2EESession(role="s", node_id=node_id, binding_id=binding_id, psk=generate_psk())

        ch = client.start_client_hello()
        with self.assertRaises(E2EEError):
            server.accept_client_hello(ch)
        self.assertEqual(server.state, SessionState.CLOSED)

    def test_skipped_or_replayed_counter_rejected(self) -> None:
        psk = generate_psk()
        node_id = "aa" * 16
        binding_id = "bb" * 16
        client = E2EESession(role="c", node_id=node_id, binding_id=binding_id, psk=psk)
        server = E2EESession(role="s", node_id=node_id, binding_id=binding_id, psk=psk)

        ch = client.start_client_hello()
        sh, s_confirm = server.accept_client_hello(ch)
        c_confirm = client.accept_server_hello(sh)
        client.accept_confirm(s_confirm)
        server.accept_confirm(c_confirm)

        ct1 = client.encrypt(b"first")
        ct2 = client.encrypt(b"second")
        # Delivering ct2 before ct1 (skipped counter) must fail and close session
        with self.assertRaises(E2EEError):
            server.decrypt(ct2)
        self.assertEqual(server.state, SessionState.CLOSED)
        # Session cannot be reused after error
        with self.assertRaises(E2EEError):
            server.decrypt(ct1)

    def test_low_order_point_rejected(self) -> None:
        psk = generate_psk()
        node_id = bytes.fromhex("aa" * 16)
        binding_id = bytes.fromhex("bb" * 16)
        zero_pub = b"\x00" * 32
        tc = build_transcript_c(node_id, binding_id, zero_pub)
        mac = hmac.new(psk, tc, hashlib.sha256).digest()

        server = E2EESession(role="s", node_id=node_id, binding_id=binding_id, psk=psk)
        with self.assertRaises(SuspiciousHandshakeError):
            server.accept_client_hello(zero_pub + mac)
        self.assertEqual(server.state, SessionState.CLOSED)

    def test_psk_encoding_validation(self) -> None:
        psk = generate_psk()
        enc = encode_psk(psk)
        self.assertEqual(len(enc), 43)
        self.assertEqual(decode_psk(enc), psk)

        with self.assertRaises(E2EEError):
            decode_psk("short")
        with self.assertRaises(E2EEError):
            decode_psk(enc + "=")


if __name__ == "__main__":
    unittest.main()
