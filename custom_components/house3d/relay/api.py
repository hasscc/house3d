"""Node-side HTTP API client and pairing QR URL builder for House 3D relay."""

from __future__ import annotations

from typing import Any
from urllib.parse import urlencode

from .e2ee import encode_psk


class RelayAPIError(Exception):
    """Raised when the relay HTTP API returns a non-2xx response."""

    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(f"Relay API error {status} ({code}): {message}")
        self.status = status
        self.code = code
        self.message = message


def build_pairing_qr_url(
    *,
    relay_url: str,
    token: str,
    kind: str,
    psk: bytes,
    key_ver: int,
    binding_id: str | None = None,
) -> str:
    """Build the pairing QR URL with PSK placed strictly in the URL fragment.

    Format:
      https://relay/p/<token>#v=1&kind=new&psk=<base64url>&kv=<key_ver>
      https://relay/p/<token>#v=1&kind=attach&psk=<base64url>&kv=<key_ver>&b=<binding_id>
    """
    if kind not in ("new", "attach"):
        raise ValueError("kind must be 'new' or 'attach'")
    if kind == "attach" and not binding_id:
        raise ValueError("binding_id is required when kind='attach'")

    base = relay_url.rstrip("/")
    frag_params: list[tuple[str, str]] = [
        ("v", "1"),
        ("kind", kind),
        ("psk", encode_psk(psk)),
        ("kv", str(int(key_ver))),
    ]
    if kind == "attach" and binding_id:
        frag_params.append(("b", binding_id))
    return f"{base}/p/{token}#{urlencode(frag_params)}"


class RelayAPIClient:
    """Async HTTP client for node-side relay endpoints."""

    def __init__(
        self,
        *,
        relay_url: str,
        session: Any,
        device_token: str | None = None,
    ) -> None:
        self._base = relay_url.rstrip("/")
        self._session = session
        self._token = device_token

    def set_device_token(self, token: str) -> None:
        self._token = token

    def _headers(self, *, auth: bool = True) -> dict[str, str]:
        headers = {"Accept": "application/json"}
        if auth:
            if not self._token:
                raise RelayAPIError(401, "missing_token", "Node device token is not configured")
            headers["Authorization"] = f"Bearer {self._token}"
        return headers

    async def _request(
        self,
        method: str,
        path: str,
        *,
        json_body: dict[str, Any] | None = None,
        auth: bool = True,
    ) -> dict[str, Any]:
        url = f"{self._base}{path}"
        async with self._session.request(
            method,
            url,
            json=json_body,
            headers=self._headers(auth=auth),
        ) as resp:
            try:
                data = await resp.json(content_type=None)
            except Exception:
                data = {}
            if resp.status >= 400:
                code = str(data.get("code") or data.get("error") or "http_error")
                msg = str(data.get("message") or resp.reason or "request failed")
                raise RelayAPIError(resp.status, code, msg)
            return data if isinstance(data, dict) else {"result": data}

    async def register_node(self, label: str) -> dict[str, Any]:
        """POST /api/nodes -> {node_id, device_token}."""
        return await self._request("POST", "/api/nodes", json_body={"label": label}, auth=False)

    async def create_pairing_qr(
        self,
        *,
        kind: str,
        label: str,
        binding_id: str | None = None,
        key_ver: int | None = None,
    ) -> dict[str, Any]:
        """POST /api/bindings/qr -> {pairing_id, token, expires_at}."""
        body: dict[str, Any] = {"kind": kind, "label": label}
        if kind == "attach":
            body["binding_id"] = binding_id
            body["key_ver"] = key_ver
        return await self._request("POST", "/api/bindings/qr", json_body=body)

    async def list_bindings(self) -> list[dict[str, Any]]:
        """GET /api/bindings -> list of bindings belonging to this node."""
        data = await self._request("GET", "/api/bindings")
        items = data.get("bindings") if isinstance(data, dict) else None
        if isinstance(items, list):
            return items
        if isinstance(data.get("result"), list):
            return data["result"]
        return []

    async def revoke_binding(self, binding_id: str) -> dict[str, Any]:
        """DELETE /api/bindings/{id}."""
        return await self._request("DELETE", f"/api/bindings/{binding_id}")

    async def get_node_status(self) -> dict[str, Any]:
        """GET /api/nodes/self/status."""
        return await self._request("GET", "/api/nodes/self/status")

    async def create_checkout(self, binding_id: str) -> dict[str, Any]:
        """POST /api/billing/checkout -> {intent_id, custom_order_id, checkout_url, expires_at}."""
        return await self._request(
            "POST",
            "/api/billing/checkout",
            json_body={"binding_id": binding_id},
        )

    async def check_billing(
        self, intent_id: str, *, order_no: str | None = None
    ) -> dict[str, Any]:
        """POST /api/billing/check -> {status: paid|pending|not_found, ...}."""
        body: dict[str, Any] = {"intent_id": intent_id}
        if order_no:
            body["order_no"] = order_no
        return await self._request("POST", "/api/billing/check", json_body=body)
