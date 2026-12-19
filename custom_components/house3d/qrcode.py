"""QR code SVG data-URI renderer for Home Assistant config/subentry flows."""

from __future__ import annotations

import base64
import io

import segno


def render_qr_data_uri(content: str, *, scale: int = 5, border: int = 2) -> str:
    """Render content into an inline SVG data URI suitable for Markdown display."""
    qr = segno.make(content, error="m")
    buf = io.BytesIO()
    qr.save(buf, kind="svg", scale=scale, border=border, xmldecl=False)
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/svg+xml;base64,{b64}"
