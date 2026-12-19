"""End-to-end encryption (E2EE) handshake and record layer for House 3D relay.

Protocol:
  - Suite 0x01: X25519 + PSK (32 bytes) + HKDF-SHA256 + XSalsa20-Poly1305
  - transcript_c = version(1) || suite(1) || node_id(16) || binding_id(16) || b"c" || C_eph_pub(32)
  - transcript_s = version(1) || suite(1) || node_id(16) || binding_id(16) || b"s" || C_eph_pub(32) || S_eph_pub(32)
  - th    = SHA256(transcript_s)
  - K_c2s = HKDF-SHA256(ikm=shared, salt=PSK, info=b"ha-relay v1 c2s" + th, len=32)
  - K_s2c = HKDF-SHA256(ikm=shared, salt=PSK, info=b"ha-relay v1 s2c" + th, len=32)
  - nonce = 16 * 0x00 || uint32_be(hi) || uint32_be(lo)  (never sent on wire)
  - wire ciphertext = tag(16) || ciphertext (matches TweetNaCl secretbox output)
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import os
import struct
from enum import Enum

from nacl.bindings import crypto_scalarmult, crypto_scalarmult_base
from nacl.exceptions import CryptoError
from nacl.secret import SecretBox

PROTO_VERSION = 0x01
SUITE_X25519_XSALSA20_SHA256 = 0x01

PSK_LEN = 32
ID_LEN = 16
PUBKEY_LEN = 32
HMAC_LEN = 32
HELLO_FRAME_LEN = PUBKEY_LEN + HMAC_LEN  # 64 bytes
TAG_LEN = 16
CONFIRM_PLAINTEXT_LEN = 8
CONFIRM_FRAME_LEN = TAG_LEN + CONFIRM_PLAINTEXT_LEN  # 24 bytes

MAX_CIPHERTEXT_BYTES = 8 * 1024 * 1024
MAX_PLAINTEXT_BYTES = MAX_CIPHERTEXT_BYTES - TAG_LEN
HANDSHAKE_TIMEOUT_SECONDS = 10.0

_ZERO_SHARED = b"\x00" * 32
_ZERO_PREFIX = b"\x00" * 16
_INFO_C2S = b"ha-relay v1 c2s"
_INFO_S2C = b"ha-relay v1 s2c"
_UINT32_MAX = 0xFFFFFFFF


class E2EEError(Exception):
    """Raised on any E2EE protocol, authentication, or decryption failure."""


class SuspiciousHandshakeError(E2EEError):
    """Raised when an X25519 exchange produces an all-zero shared secret."""


class SessionState(str, Enum):
    INIT = "init"
    AWAIT_CLIENT_HELLO = "await_client_hello"
    AWAIT_SERVER_HELLO = "await_server_hello"
    AWAIT_CONFIRM = "await_confirm"
    ESTABLISHED = "established"
    CLOSED = "closed"


def generate_psk() -> bytes:
    """Generate a fresh 32-byte pre-shared key."""
    return os.urandom(PSK_LEN)


def encode_psk(psk: bytes) -> str:
    """Encode a 32-byte PSK as unpadded base64url (43 chars)."""
    if not isinstance(psk, (bytes, bytearray)) or len(psk) != PSK_LEN:
        raise E2EEError("PSK must be exactly 32 bytes")
    return base64.urlsafe_b64encode(bytes(psk)).rstrip(b"=").decode("ascii")


def decode_psk(encoded: str) -> bytes:
    """Decode a 43-char unpadded base64url PSK into 32 raw bytes."""
    if not isinstance(encoded, str) or len(encoded) != 43:
        raise E2EEError("Encoded PSK must be 43 base64url characters")
    try:
        raw = base64.urlsafe_b64decode(encoded + "=")
    except Exception as err:
        raise E2EEError("Invalid base64url PSK") from err
    if len(raw) != PSK_LEN or encode_psk(raw) != encoded:
        raise E2EEError("Non-canonical or invalid PSK")
    return raw


def parse_id_bytes(value: str | bytes) -> bytes:
    """Convert a 32-char hex ID (or 16 raw bytes) into 16 raw bytes."""
    if isinstance(value, (bytes, bytearray)):
        raw = bytes(value)
        if len(raw) != ID_LEN:
            raise E2EEError(f"ID must be {ID_LEN} bytes")
        return raw
    if not isinstance(value, str) or len(value) != ID_LEN * 2:
        raise E2EEError(f"Hex ID must be {ID_LEN * 2} characters")
    try:
        return bytes.fromhex(value)
    except ValueError as err:
        raise E2EEError("Invalid hex ID") from err


def hkdf_sha256(ikm: bytes, salt: bytes, info: bytes, length: int = 32) -> bytes:
    """RFC 5869 HKDF-SHA256."""
    prk = hmac.new(salt, ikm, hashlib.sha256).digest()
    t = b""
    okm = bytearray()
    counter = 1
    while len(okm) < length:
        t = hmac.new(prk, t + info + bytes([counter]), hashlib.sha256).digest()
        okm.extend(t)
        counter += 1
    return bytes(okm[:length])


def build_transcript_c(node_id: bytes, binding_id: bytes, c_pub: bytes) -> bytes:
    """Build client transcript: version || suite || node_id || binding_id || 'c' || C_eph_pub."""
    return (
        bytes([PROTO_VERSION, SUITE_X25519_XSALSA20_SHA256])
        + node_id
        + binding_id
        + b"c"
        + c_pub
    )


def build_transcript_s(
    node_id: bytes, binding_id: bytes, c_pub: bytes, s_pub: bytes
) -> bytes:
    """Build server transcript: version || suite || node_id || binding_id || 's' || C_eph_pub || S_eph_pub."""
    return (
        bytes([PROTO_VERSION, SUITE_X25519_XSALSA20_SHA256])
        + node_id
        + binding_id
        + b"s"
        + c_pub
        + s_pub
    )


class _Counter:
    """Strict 64-bit monotonic counter stored as (hi, lo) uint32 pair."""

    __slots__ = ("hi", "lo", "exhausted")

    def __init__(self, initial: int = 0) -> None:
        if initial < 0 or initial > ((_UINT32_MAX << 32) | _UINT32_MAX):
            raise E2EEError("Counter out of 64-bit range")
        self.hi = (initial >> 32) & _UINT32_MAX
        self.lo = initial & _UINT32_MAX
        self.exhausted = False

    def nonce(self) -> bytes:
        if self.exhausted:
            raise E2EEError("Session counter exhausted; re-handshake required")
        return _ZERO_PREFIX + struct.pack(">II", self.hi, self.lo)

    def advance(self) -> None:
        if self.exhausted:
            raise E2EEError("Session counter exhausted; re-handshake required")
        if self.lo == _UINT32_MAX:
            if self.hi == _UINT32_MAX:
                self.exhausted = True
                return
            self.lo = 0
            self.hi += 1
        else:
            self.lo += 1


def nonce_from_int(counter: int) -> bytes:
    """Build a 24-byte nonce from an integer counter."""
    return _Counter(counter).nonce()


def secretbox_seal(key: bytes, nonce: bytes, plaintext: bytes) -> bytes:
    """Encrypt with XSalsa20-Poly1305 and return tag(16) || ciphertext (no nonce prefix)."""
    return SecretBox(key).encrypt(plaintext, nonce).ciphertext


def secretbox_open(key: bytes, nonce: bytes, ciphertext: bytes) -> bytes:
    """Decrypt tag(16) || ciphertext with XSalsa20-Poly1305."""
    if len(ciphertext) < TAG_LEN:
        raise E2EEError("Ciphertext shorter than Poly1305 tag")
    try:
        return SecretBox(key).decrypt(ciphertext, nonce)
    except CryptoError as err:
        raise E2EEError("AEAD authentication failed") from err


class E2EESession:
    """Stateful E2EE session supporting both node ('s') and client ('c') roles."""

    def __init__(
        self,
        *,
        role: str,
        node_id: str | bytes,
        binding_id: str | bytes,
        psk: bytes,
        ephemeral_priv: bytes | None = None,
    ) -> None:
        if role not in ("c", "s"):
            raise ValueError("role must be 'c' or 's'")
        if not isinstance(psk, (bytes, bytearray)) or len(psk) != PSK_LEN:
            raise E2EEError("PSK must be 32 bytes")
        if ephemeral_priv is not None and len(ephemeral_priv) != 32:
            raise E2EEError("Ephemeral private key must be 32 bytes")

        self.role = role
        self.node_id = parse_id_bytes(node_id)
        self.binding_id = parse_id_bytes(binding_id)
        self._psk = bytes(psk)
        self._eph_priv: bytes | None = bytes(ephemeral_priv) if ephemeral_priv is not None else None
        self._c_pub: bytes | None = None
        self._s_pub: bytes | None = None
        self._tx_key: bytes | None = None
        self._rx_key: bytes | None = None
        self._tx_counter = _Counter(0)
        self._rx_counter = _Counter(0)
        self.state = (
            SessionState.AWAIT_CLIENT_HELLO if role == "s" else SessionState.INIT
        )

    def close(self) -> None:
        """Destroy session keys and prevent any further use."""
        self.state = SessionState.CLOSED
        self._eph_priv = None
        self._tx_key = None
        self._rx_key = None

    def _fail(self, exc: E2EEError) -> None:
        self.close()
        raise exc

    def _derive_keys(self, shared: bytes, transcript_s: bytes) -> None:
        if shared == _ZERO_SHARED:
            self._fail(SuspiciousHandshakeError("All-zero X25519 shared secret"))
        th = hashlib.sha256(transcript_s).digest()
        k_c2s = hkdf_sha256(shared, self._psk, _INFO_C2S + th, 32)
        k_s2c = hkdf_sha256(shared, self._psk, _INFO_S2C + th, 32)
        if self.role == "s":
            self._rx_key = k_c2s
            self._tx_key = k_s2c
        else:
            self._tx_key = k_c2s
            self._rx_key = k_s2c
        # Ephemeral private key is no longer needed once keys are derived.
        self._eph_priv = None

    # ---- Node (server) handshake ----

    def accept_client_hello(self, frame: bytes) -> tuple[bytes, bytes]:
        """Process ClientHello (64B) and return (ServerHello 64B, ServerConfirm 24B)."""
        if self.role != "s" or self.state != SessionState.AWAIT_CLIENT_HELLO:
            self._fail(E2EEError("Unexpected ClientHello for current session state"))
        if len(frame) != HELLO_FRAME_LEN:
            self._fail(E2EEError(f"Invalid ClientHello length: {len(frame)}"))

        c_pub = frame[:PUBKEY_LEN]
        mac_c = frame[PUBKEY_LEN:]
        transcript_c = build_transcript_c(self.node_id, self.binding_id, c_pub)
        expected_mac_c = hmac.new(self._psk, transcript_c, hashlib.sha256).digest()
        if not hmac.compare_digest(mac_c, expected_mac_c):
            self._fail(E2EEError("ClientHello HMAC verification failed"))

        s_priv = self._eph_priv if self._eph_priv is not None else os.urandom(32)
        s_pub = crypto_scalarmult_base(s_priv)
        try:
            shared = crypto_scalarmult(s_priv, c_pub)
        except Exception as err:
            self._fail(SuspiciousHandshakeError(f"X25519 failed: {err}"))

        transcript_s = build_transcript_s(self.node_id, self.binding_id, c_pub, s_pub)
        mac_s = hmac.new(self._psk, transcript_s, hashlib.sha256).digest()
        self._c_pub = c_pub
        self._s_pub = s_pub
        self._derive_keys(shared, transcript_s)

        server_hello = s_pub + mac_s
        server_confirm = self._make_confirm()
        self.state = SessionState.AWAIT_CONFIRM
        return server_hello, server_confirm

    # ---- Client handshake (used by tests and symmetry) ----

    def start_client_hello(self) -> bytes:
        """Create ClientHello (64B)."""
        if self.role != "c" or self.state != SessionState.INIT:
            self._fail(E2EEError("Unexpected start_client_hello for current state"))
        c_priv = self._eph_priv if self._eph_priv is not None else os.urandom(32)
        self._eph_priv = c_priv
        c_pub = crypto_scalarmult_base(c_priv)
        self._c_pub = c_pub
        transcript_c = build_transcript_c(self.node_id, self.binding_id, c_pub)
        mac_c = hmac.new(self._psk, transcript_c, hashlib.sha256).digest()
        self.state = SessionState.AWAIT_SERVER_HELLO
        return c_pub + mac_c

    def accept_server_hello(self, frame: bytes) -> bytes:
        """Process ServerHello (64B) and return ClientConfirm (24B)."""
        if self.role != "c" or self.state != SessionState.AWAIT_SERVER_HELLO:
            self._fail(E2EEError("Unexpected ServerHello for current state"))
        if len(frame) != HELLO_FRAME_LEN:
            self._fail(E2EEError(f"Invalid ServerHello length: {len(frame)}"))
        assert self._c_pub is not None and self._eph_priv is not None

        s_pub = frame[:PUBKEY_LEN]
        mac_s = frame[PUBKEY_LEN:]
        transcript_s = build_transcript_s(self.node_id, self.binding_id, self._c_pub, s_pub)
        expected_mac_s = hmac.new(self._psk, transcript_s, hashlib.sha256).digest()
        if not hmac.compare_digest(mac_s, expected_mac_s):
            self._fail(E2EEError("ServerHello HMAC verification failed"))

        try:
            shared = crypto_scalarmult(self._eph_priv, s_pub)
        except Exception as err:
            self._fail(SuspiciousHandshakeError(f"X25519 failed: {err}"))

        self._s_pub = s_pub
        self._derive_keys(shared, transcript_s)

        client_confirm = self._make_confirm()
        self.state = SessionState.AWAIT_CONFIRM
        return client_confirm

    # ---- Shared confirm & record layer ----

    def _make_confirm(self) -> bytes:
        assert self._tx_key is not None
        plaintext = b"confirm" + self.role.encode("ascii")
        ct = secretbox_seal(self._tx_key, self._tx_counter.nonce(), plaintext)
        self._tx_counter.advance()
        return ct

    def accept_confirm(self, frame: bytes) -> None:
        """Verify peer confirm frame (24B) at counter=0 and transition to ESTABLISHED."""
        if self.state != SessionState.AWAIT_CONFIRM:
            self._fail(E2EEError("Unexpected confirm frame"))
        if len(frame) != CONFIRM_FRAME_LEN:
            self._fail(E2EEError(f"Invalid confirm length: {len(frame)}"))
        assert self._rx_key is not None

        expected_peer = b"c" if self.role == "s" else b"s"
        try:
            pt = secretbox_open(self._rx_key, self._rx_counter.nonce(), frame)
        except E2EEError as err:
            self._fail(err)
        if pt != b"confirm" + expected_peer:
            self._fail(E2EEError("Confirm plaintext mismatch"))
        self._rx_counter.advance()
        self.state = SessionState.ESTABLISHED

    def encrypt(self, plaintext: bytes) -> bytes:
        """Encrypt an application message after handshake confirmation."""
        if self.state != SessionState.ESTABLISHED or self._tx_key is None:
            self._fail(E2EEError("Cannot encrypt before session is established"))
        if len(plaintext) > MAX_PLAINTEXT_BYTES:
            self._fail(E2EEError(f"Plaintext exceeds {MAX_PLAINTEXT_BYTES} bytes"))
        try:
            nonce = self._tx_counter.nonce()
            ct = secretbox_seal(self._tx_key, nonce, plaintext)
            self._tx_counter.advance()
        except E2EEError as err:
            self._fail(err)
        return ct

    def decrypt(self, ciphertext: bytes) -> bytes:
        """Decrypt an application message with strict sequential counter checking."""
        if self.state != SessionState.ESTABLISHED or self._rx_key is None:
            self._fail(E2EEError("Cannot decrypt before session is established"))
        if len(ciphertext) > MAX_CIPHERTEXT_BYTES:
            self._fail(E2EEError(f"Ciphertext exceeds {MAX_CIPHERTEXT_BYTES} bytes"))
        try:
            nonce = self._rx_counter.nonce()
            pt = secretbox_open(self._rx_key, nonce, ciphertext)
            self._rx_counter.advance()
        except E2EEError as err:
            self._fail(err)
        return pt
