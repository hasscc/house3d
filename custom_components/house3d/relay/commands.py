"""In-process Home Assistant command dispatcher with strict default-deny validation."""

from __future__ import annotations

import logging
import time
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

try:
    from homeassistant.core import callback as ha_callback
except ImportError:  # pragma: no cover - unit tests without HA installed
    def ha_callback(func: Callable[..., Any]) -> Callable[..., Any]:
        return func

from ..media import (
    DEFAULT_MAX_WIDTH,
    FEATURE_CAMERA_SNAPSHOT,
    FEATURE_MEDIA_PICTURE,
    MAX_WIDTH,
    MIN_WIDTH,
    async_fetch_camera_snapshot,
    async_fetch_media_picture,
)
from ..plan_store import get_ha_location_name

_LOGGER = logging.getLogger(__name__)

ALLOWED_DOMAINS = frozenset(
    {"light", "switch", "fan", "climate", "media_player", "vacuum", "scene", "cover", "camera"}
)
FORBIDDEN_SELECTOR_KEYS = frozenset({"area_id", "device_id", "floor_id", "label_id"})
READONLY_EXTRA_ENTITIES = frozenset({"sun.sun"})
_TEMPLATE_MARKERS = ("{{", "}}", "{%", "%}")


class CommandDeniedError(Exception):
    """Raised when a remote command violates security or schema policy."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def _contains_template(value: Any) -> bool:
    if isinstance(value, str):
        return any(m in value for m in _TEMPLATE_MARKERS)
    if isinstance(value, list):
        return any(_contains_template(item) for item in value)
    if isinstance(value, dict):
        return any(
            _contains_template(k) or _contains_template(v) for k, v in value.items()
        )
    return False


def _is_number(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def _check_num(v: Any, lo: float | None = None, hi: float | None = None) -> bool:
    if not _is_number(v):
        return False
    if lo is not None and v < lo:
        return False
    if hi is not None and v > hi:
        return False
    return True


def _check_int(v: Any, lo: int | None = None, hi: int | None = None) -> bool:
    if not isinstance(v, int) or isinstance(v, bool):
        return False
    if lo is not None and v < lo:
        return False
    if hi is not None and v > hi:
        return False
    return True


def _check_str(v: Any, max_len: int = 256) -> bool:
    return isinstance(v, str) and len(v) <= max_len and not _contains_template(v)


def _check_bool(v: Any) -> bool:
    return isinstance(v, bool)


def _check_rgb(v: Any) -> bool:
    return (
        isinstance(v, list)
        and len(v) == 3
        and all(_check_int(c, 0, 255) for c in v)
    )


def _check_hs(v: Any) -> bool:
    return (
        isinstance(v, list)
        and len(v) == 2
        and _check_num(v[0], 0, 360)
        and _check_num(v[1], 0, 100)
    )


def _check_json_no_template(v: Any, depth: int = 0) -> bool:
    if depth > 4:
        return False
    if v is None or isinstance(v, bool) or _is_number(v):
        return True
    if isinstance(v, str):
        return len(v) <= 512 and not _contains_template(v)
    if isinstance(v, list):
        return len(v) <= 64 and all(_check_json_no_template(x, depth + 1) for x in v)
    if isinstance(v, dict):
        return len(v) <= 32 and all(
            _check_str(k, 64) and _check_json_no_template(val, depth + 1)
            for k, val in v.items()
        )
    return False


# Explicit domain.service -> {param_name: validator} allowlist.
# Any unlisted domain.service or unlisted parameter is denied by default.
SERVICE_SCHEMAS: dict[str, dict[str, Callable[[Any], bool]]] = {
    "light.turn_on": {
        "brightness": lambda v: _check_int(v, 0, 255),
        "brightness_pct": lambda v: _check_num(v, 0, 100),
        "color_temp_kelvin": lambda v: _check_int(v, 1000, 12000),
        "rgb_color": _check_rgb,
        "hs_color": _check_hs,
        "transition": lambda v: _check_num(v, 0, 300),
        "effect": lambda v: _check_str(v, 64),
    },
    "light.turn_off": {
        "transition": lambda v: _check_num(v, 0, 300),
    },
    "light.toggle": {
        "transition": lambda v: _check_num(v, 0, 300),
    },
    "switch.turn_on": {},
    "switch.turn_off": {},
    "switch.toggle": {},
    "fan.turn_on": {
        "percentage": lambda v: _check_int(v, 0, 100),
        "preset_mode": lambda v: _check_str(v, 64),
    },
    "fan.turn_off": {},
    "fan.toggle": {},
    "fan.set_percentage": {
        "percentage": lambda v: _check_int(v, 0, 100),
    },
    "fan.set_preset_mode": {
        "preset_mode": lambda v: _check_str(v, 64),
    },
    "fan.oscillate": {
        "oscillating": _check_bool,
    },
    "climate.turn_on": {},
    "climate.turn_off": {},
    "climate.set_hvac_mode": {
        "hvac_mode": lambda v: _check_str(v, 32),
    },
    "climate.set_temperature": {
        "temperature": lambda v: _check_num(v, 5, 45),
        "target_temp_high": lambda v: _check_num(v, 5, 45),
        "target_temp_low": lambda v: _check_num(v, 5, 45),
        "hvac_mode": lambda v: _check_str(v, 32),
    },
    "climate.set_fan_mode": {
        "fan_mode": lambda v: _check_str(v, 32),
    },
    "climate.set_swing_mode": {
        "swing_mode": lambda v: _check_str(v, 32),
    },
    "climate.set_swing_horizontal_mode": {
        "swing_horizontal_mode": lambda v: _check_str(v, 32),
    },
    "climate.set_preset_mode": {
        "preset_mode": lambda v: _check_str(v, 32),
    },
    "media_player.turn_on": {},
    "media_player.turn_off": {},
    "media_player.toggle": {},
    "media_player.media_play": {},
    "media_player.media_pause": {},
    "media_player.media_play_pause": {},
    "media_player.media_stop": {},
    "media_player.media_next_track": {},
    "media_player.media_previous_track": {},
    "media_player.volume_up": {},
    "media_player.volume_down": {},
    "media_player.volume_mute": {
        "is_volume_muted": _check_bool,
    },
    "media_player.volume_set": {
        "volume_level": lambda v: _check_num(v, 0, 1),
    },
    "media_player.select_source": {
        "source": lambda v: _check_str(v, 128),
    },
    "media_player.select_sound_mode": {
        "sound_mode": lambda v: _check_str(v, 64),
    },
    "media_player.play_media": {
        "media_content_id": lambda v: _check_str(v, 1024),
        "media_content_type": lambda v: _check_str(v, 64),
    },
    "vacuum.start": {},
    "vacuum.pause": {},
    "vacuum.stop": {},
    "vacuum.return_to_base": {},
    "vacuum.locate": {},
    "vacuum.set_fan_speed": {
        "fan_speed": lambda v: _check_str(v, 64),
    },
    "vacuum.send_command": {
        "command": lambda v: _check_str(v, 128),
        "params": _check_json_no_template,
    },
    "scene.turn_on": {
        "transition": lambda v: _check_num(v, 0, 300),
    },
    "cover.open_cover": {},
    "cover.close_cover": {},
    "cover.stop_cover": {},
    "cover.toggle": {},
    "cover.set_cover_position": {
        "position": lambda v: _check_int(v, 0, 100),
    },
    "camera.turn_on": {},
    "camera.turn_off": {},
}


@dataclass(frozen=True, slots=True)
class ValidatedServiceCall:
    domain: str
    service: str
    entity_ids: list[str]
    service_data: dict[str, Any]


def _extract_entity_ids(raw: Any) -> list[str]:
    if isinstance(raw, str):
        items = [raw]
    elif isinstance(raw, list) and raw and all(isinstance(x, str) for x in raw):
        items = list(raw)
    else:
        raise CommandDeniedError("invalid_target", "entity_id must be a non-empty string or list of strings")

    cleaned: list[str] = []
    for eid in items:
        s = eid.strip()
        if (
            not s
            or s.lower() == "all"
            or "*" in s
            or "?" in s
            or _contains_template(s)
            or "." not in s
        ):
            raise CommandDeniedError("invalid_target", f"Disallowed entity_id: {eid!r}")
        cleaned.append(s)
    return cleaned


def validate_service_call(
    msg: dict[str, Any],
    allowed_entities: set[str] | frozenset[str],
) -> ValidatedServiceCall:
    """Apply all 5 default-deny checks to a call_service request."""
    domain = msg.get("domain")
    service = msg.get("service")
    if not isinstance(domain, str) or not isinstance(service, str):
        raise CommandDeniedError("invalid_format", "domain and service must be strings")

    # Rule 2a: domain allowlist & explicit domain.service allowlist
    if domain not in ALLOWED_DOMAINS:
        raise CommandDeniedError("forbidden_domain", f"Domain '{domain}' is not allowed")
    key = f"{domain}.{service}"
    schema = SERVICE_SCHEMAS.get(key)
    if schema is None:
        raise CommandDeniedError("forbidden_service", f"Service '{key}' is not allowed")

    target = msg.get("target")
    service_data = msg.get("service_data")
    if target is not None and not isinstance(target, dict):
        raise CommandDeniedError("invalid_target", "target must be an object")
    if service_data is not None and not isinstance(service_data, dict):
        raise CommandDeniedError("invalid_format", "service_data must be an object")

    target_dict = dict(target or {})
    data_dict = dict(service_data or {})

    # Rule 4: forbid non-entity selectors in both target and service_data
    for container in (target_dict, data_dict):
        for bad_key in FORBIDDEN_SELECTOR_KEYS:
            if bad_key in container:
                raise CommandDeniedError(
                    "forbidden_selector",
                    f"Selector '{bad_key}' is not allowed; only entity_id is permitted",
                )
    if set(target_dict.keys()) - {"entity_id"}:
        raise CommandDeniedError("forbidden_selector", "Unsupported keys in target")

    # Rule 3: entity_id is required (cannot be 'all', wildcard, or template)
    raw_target_eid = target_dict.get("entity_id")
    raw_data_eid = data_dict.pop("entity_id", None)
    if raw_target_eid is not None and raw_data_eid is not None:
        raise CommandDeniedError("invalid_target", "Specify entity_id in either target or service_data, not both")
    raw_eid = raw_target_eid if raw_target_eid is not None else raw_data_eid
    if raw_eid is None:
        raise CommandDeniedError("missing_target", "entity_id is required")
    entity_ids = _extract_entity_ids(raw_eid)

    # Rule 1 & Rule 2b: every target entity must be in plan entities AND match service domain
    for eid in entity_ids:
        if eid not in allowed_entities:
            raise CommandDeniedError("forbidden_entity", f"Entity '{eid}' is not in the authorized plan")
        eid_domain = eid.split(".", 1)[0]
        if eid_domain != domain:
            raise CommandDeniedError(
                "domain_mismatch",
                f"Service domain '{domain}' does not match target entity '{eid}'",
            )

    # Rule 5: strict parameter allowlist & schema validation
    validated_data: dict[str, Any] = {}
    for param, value in data_dict.items():
        validator = schema.get(param)
        if validator is None:
            raise CommandDeniedError(
                "forbidden_param", f"Parameter '{param}' is not allowed for '{key}'"
            )
        if not validator(value):
            raise CommandDeniedError(
                "invalid_param", f"Invalid value for parameter '{param}' in '{key}'"
            )
        validated_data[param] = value

    return ValidatedServiceCall(
        domain=domain,
        service=service,
        entity_ids=entity_ids,
        service_data=validated_data,
    )


class ContextAuditMap:
    """Bounded FIFO map of HA context.id -> binding_id for audit attribution."""

    def __init__(self, max_entries: int = 2048) -> None:
        self._max = max_entries
        self._map: OrderedDict[str, str] = OrderedDict()

    def record(self, context_id: str, binding_id: str) -> None:
        self._map[context_id] = binding_id
        self._map.move_to_end(context_id)
        while len(self._map) > self._max:
            self._map.popitem(last=False)

    def lookup(self, context_id: str) -> str | None:
        return self._map.get(context_id)


def _to_json_safe(value: Any) -> Any:
    if hasattr(value, "isoformat"):
        return value.isoformat()
    if isinstance(value, dict):
        return {k: _to_json_safe(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_to_json_safe(v) for v in value]
    if hasattr(value, "as_dict"):
        return _to_json_safe(value.as_dict())
    return value


def _serialize_state(state: Any) -> dict[str, Any]:
    if hasattr(state, "as_dict"):
        return _to_json_safe(state.as_dict())
    return _to_json_safe(dict(state))


class RelayCommandDispatcher:
    """Executes the allowed in-process HA commands over an E2EE tunnel stream."""

    def __init__(
        self,
        *,
        hass: Any,
        get_plan_entities: Callable[[str], set[str]],
        get_plan_payload: Callable[[str, str | None], dict[str, Any] | None],
        get_lovelace_payload: Callable[[str], dict[str, Any]],
        is_binding_active: Callable[[str], bool],
        get_binding_label: Callable[[str], str],
        send_response: Callable[[int, dict[str, Any]], bool],
        attach_unsubscriber: Callable[[int, Callable[[], None]], None],
        list_plans: Callable[[str], list[dict[str, Any]]] | None = None,
        get_stream_features: Callable[[int], frozenset[str]] | None = None,
    ) -> None:
        self._hass = hass
        self._get_plan_entities = get_plan_entities
        self._get_plan_payload = get_plan_payload
        self._get_lovelace_payload = get_lovelace_payload
        self._list_plans = list_plans
        self._is_binding_active = is_binding_active
        self._get_binding_label = get_binding_label
        self._send = send_response
        self._attach_unsub = attach_unsubscriber
        self._get_stream_features = get_stream_features
        self._media_requests: dict[int, list[float]] = {}
        self._camera_requests: dict[int, list[float]] = {}
        self.audit = ContextAuditMap()

    def _result(self, stream_id: int, msg_id: Any, result: Any) -> None:
        self._send(stream_id, {"id": msg_id, "type": "result", "success": True, "result": result})

    def _error(self, stream_id: int, msg_id: Any, code: str, message: str) -> None:
        self._send(
            stream_id,
            {
                "id": msg_id,
                "type": "result",
                "success": False,
                "error": {"code": code, "message": message},
            },
        )

    async def handle_message(self, stream_id: int, binding_id: str, msg: dict[str, Any]) -> None:
        """Dispatch one decrypted HA WebSocket JSON message."""
        msg_type = msg.get("type")
        msg_id = msg.get("id")

        if msg_type == "ping":
            self._send(stream_id, {"id": msg_id, "type": "pong"})
            return

        # Re-verify binding authorization before executing any business command.
        if not self._is_binding_active(binding_id):
            self._error(stream_id, msg_id, "unauthorized", "Binding is no longer active")
            return

        if msg_type == "auth/current_user":
            self._result(
                stream_id,
                msg_id,
                {
                    "id": binding_id,
                    "name": self._get_binding_label(binding_id) or "House 3D Remote",
                    "is_owner": False,
                    "is_admin": False,
                },
            )
            return

        if msg_type == "get_states":
            allowed = self._get_plan_entities(binding_id) | READONLY_EXTRA_ENTITIES
            states = [
                _serialize_state(st)
                for st in self._hass.states.async_all()
                if getattr(st, "entity_id", None) in allowed
            ]
            self._result(stream_id, msg_id, states)
            return

        if msg_type == "lovelace/config":
            url_path = msg.get("url_path")
            if url_path != "house3d-data":
                self._error(stream_id, msg_id, "forbidden", "Only house3d-data is accessible")
                return
            self._result(stream_id, msg_id, self._get_lovelace_payload(binding_id))
            return

        if msg_type == "house3d/plan/list":
            plans = self._list_plans(binding_id) if self._list_plans is not None else []
            self._result(
                stream_id,
                msg_id,
                {"plans": plans, "ha_name": get_ha_location_name(self._hass)},
            )
            return

        if msg_type == "house3d/plan/get":
            raw_pid = msg.get("plan_id")
            plan_id = raw_pid if isinstance(raw_pid, str) and raw_pid.strip() else None
            payload = self._get_plan_payload(binding_id, plan_id)
            if payload is None:
                self._error(stream_id, msg_id, "forbidden", "Requested plan is not authorized")
                return
            self._result(stream_id, msg_id, payload)
            return

        if msg_type == "house3d/media/picture":
            await self._handle_media_picture(stream_id, binding_id, msg_id, msg)
            return

        if msg_type == "house3d/camera/snapshot":
            await self._handle_camera_snapshot(stream_id, binding_id, msg_id, msg)
            return

        if msg_type == "subscribe_events":
            event_type = msg.get("event_type")
            if event_type != "state_changed":
                self._error(
                    stream_id,
                    msg_id,
                    "forbidden",
                    "Only state_changed event subscriptions are supported",
                )
                return
            self._handle_subscribe_state_changed(stream_id, binding_id, msg_id)
            return

        if msg_type == "call_service":
            await self._handle_call_service(stream_id, binding_id, msg_id, msg)
            return

        self._error(stream_id, msg_id, "unknown_command", f"Command '{msg_type}' is not supported")

    def _consume_rate_limit(
        self,
        bucket: dict[int, list[float]],
        stream_id: int,
        *,
        window: float = 5.0,
        limit: int = 10,
    ) -> bool:
        """Sliding-window per-stream rate limit with automatic cleanup on stream close."""
        now = time.monotonic()
        if stream_id not in bucket:
            self._attach_unsub(stream_id, lambda sid=stream_id: bucket.pop(sid, None))
        recent = [ts for ts in bucket.get(stream_id, []) if now - ts < window]
        if len(recent) >= limit:
            bucket[stream_id] = recent
            return False
        recent.append(now)
        bucket[stream_id] = recent
        return True

    async def _handle_media_picture(
        self, stream_id: int, binding_id: str, msg_id: Any, msg: dict[str, Any]
    ) -> None:
        features = (
            self._get_stream_features(stream_id)
            if self._get_stream_features is not None
            else frozenset()
        )
        if FEATURE_MEDIA_PICTURE not in features:
            self._error(
                stream_id,
                msg_id,
                "subscription_required",
                "TV picture sync over relay requires an active subscription",
            )
            return

        entity_id = msg.get("entity_id")
        if not isinstance(entity_id, str) or not entity_id.startswith("media_player."):
            self._error(stream_id, msg_id, "invalid_entity", "entity_id must be a media_player")
            return

        allowed = self._get_plan_entities(binding_id)
        if entity_id not in allowed:
            self._error(stream_id, msg_id, "forbidden", "Requested entity is not authorized")
            return

        raw_etag = msg.get("if_none_match")
        if raw_etag is not None and not _check_str(raw_etag, 64):
            self._error(stream_id, msg_id, "invalid_params", "Invalid if_none_match parameter")
            return

        raw_width = msg.get("max_width", DEFAULT_MAX_WIDTH)
        if not _check_int(raw_width, MIN_WIDTH, MAX_WIDTH):
            self._error(stream_id, msg_id, "invalid_params", "Invalid max_width parameter")
            return

        if not self._consume_rate_limit(self._media_requests, stream_id):
            self._error(stream_id, msg_id, "rate_limited", "Too many media picture requests")
            return

        try:
            result = await async_fetch_media_picture(
                self._hass,
                entity_id,
                max_width=raw_width,
                if_none_match=raw_etag,
            )
        except Exception as err:
            _LOGGER.debug("Relay media picture fetch failed for %s: %s", entity_id, err)
            self._error(stream_id, msg_id, "fetch_failed", "Failed to fetch media picture")
            return

        self._result(stream_id, msg_id, result)

    async def _handle_camera_snapshot(
        self, stream_id: int, binding_id: str, msg_id: Any, msg: dict[str, Any]
    ) -> None:
        features = (
            self._get_stream_features(stream_id)
            if self._get_stream_features is not None
            else frozenset()
        )
        if FEATURE_CAMERA_SNAPSHOT not in features:
            self._error(
                stream_id,
                msg_id,
                "subscription_required",
                "Camera snapshots over relay require an active subscription",
            )
            return

        entity_id = msg.get("entity_id")
        if not isinstance(entity_id, str) or not entity_id.startswith("camera."):
            self._error(stream_id, msg_id, "invalid_entity", "entity_id must be a camera")
            return

        allowed = self._get_plan_entities(binding_id)
        if entity_id not in allowed:
            self._error(stream_id, msg_id, "forbidden", "Requested entity is not authorized")
            return

        raw_width = msg.get("max_width", DEFAULT_MAX_WIDTH)
        if not _check_int(raw_width, MIN_WIDTH, MAX_WIDTH):
            self._error(stream_id, msg_id, "invalid_params", "Invalid max_width parameter")
            return

        if not self._consume_rate_limit(self._camera_requests, stream_id):
            self._error(stream_id, msg_id, "rate_limited", "Too many camera snapshot requests")
            return

        try:
            result = await async_fetch_camera_snapshot(
                self._hass, entity_id, max_width=raw_width
            )
        except Exception as err:
            _LOGGER.debug("Relay camera snapshot fetch failed for %s: %s", entity_id, err)
            self._error(stream_id, msg_id, "fetch_failed", "Failed to fetch camera snapshot")
            return

        self._result(stream_id, msg_id, result)

    def _handle_subscribe_state_changed(
        self, stream_id: int, binding_id: str, msg_id: Any
    ) -> None:
        @ha_callback
        def _on_state_event(event: Any) -> None:
            if not self._is_binding_active(binding_id):
                return
            data = getattr(event, "data", {}) or {}
            entity_id = data.get("entity_id")
            allowed = self._get_plan_entities(binding_id) | READONLY_EXTRA_ENTITIES
            if entity_id not in allowed:
                return
            old_state = data.get("old_state")
            new_state = data.get("new_state")
            payload = {
                "id": msg_id,
                "type": "event",
                "event": {
                    "event_type": "state_changed",
                    "data": {
                        "entity_id": entity_id,
                        "old_state": _serialize_state(old_state) if old_state is not None else None,
                        "new_state": _serialize_state(new_state) if new_state is not None else None,
                    },
                },
            }
            self._send(stream_id, payload)

        unsub = self._hass.bus.async_listen("state_changed", _on_state_event)
        self._attach_unsub(stream_id, unsub)
        self._result(stream_id, msg_id, None)

    async def _handle_call_service(
        self, stream_id: int, binding_id: str, msg_id: Any, msg: dict[str, Any]
    ) -> None:
        allowed = self._get_plan_entities(binding_id)
        try:
            call = validate_service_call(msg, allowed)
        except CommandDeniedError as err:
            self._error(stream_id, msg_id, err.code, err.message)
            return

        context = self._make_audit_context(binding_id)
        if context is not None and getattr(context, "id", None):
            self.audit.record(context.id, binding_id)

        service_data = dict(call.service_data)
        service_data["entity_id"] = (
            call.entity_ids[0] if len(call.entity_ids) == 1 else call.entity_ids
        )

        try:
            await self._hass.services.async_call(
                call.domain,
                call.service,
                service_data,
                blocking=True,
                context=context,
            )
        except Exception as err:
            self._error(stream_id, msg_id, "service_error", str(err))
            return

        self._result(stream_id, msg_id, {"context": {"id": getattr(context, "id", None)}})

    def _make_audit_context(self, binding_id: str) -> Any:
        try:
            from homeassistant.core import Context

            return Context(parent_id=binding_id)
        except ImportError:
            return None
