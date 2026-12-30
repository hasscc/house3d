"""Config flow, options flow, and dual subentry flows (floor plans & WeChat bindings)."""

from __future__ import annotations

import logging
import re
import secrets
from typing import Any

import voluptuous as vol
from homeassistant.config_entries import (
    SOURCE_USER,
    ConfigEntry,
    ConfigFlow,
    ConfigFlowResult,
    ConfigSubentry,
    ConfigSubentryData,
    ConfigSubentryFlow,
    FlowType,
    SubentryFlowResult,
)
from homeassistant.core import callback
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers import selector

from .const import (
    CONF_BINDING_ID,
    CONF_BINDING_LABEL,
    CONF_KEY_VER,
    CONF_PANEL_ICON,
    CONF_PANEL_PATH,
    CONF_PANEL_TITLE,
    CONF_PLAN_ID,
    CONF_PLAN_IDS,
    CONF_PSK,
    CONF_SET_AS_DEFAULT,
    CONF_SHOW_IN_SIDEBAR,
    DEFAULT_PANEL_ICON,
    DEFAULT_PANEL_PATH,
    DEFAULT_PANEL_TITLE,
    DEFAULT_PLAN_ID,
    DOMAIN,
    SUBENTRY_TYPE_PLAN,
    SUBENTRY_TYPE_WECHAT,
)
from .frontend import (
    async_get_system_default_panel,
    async_set_system_default_panel,
    collect_plan_subentries,
    get_external_panel_paths,
    get_owned_panel_paths,
)
from .qrcode import render_qr_data_uri
from .relay.api import RelayAPIError
from .relay.e2ee import decode_psk
from .sensor import bytes_to_mb_floor, format_expiry_date

_LOGGER = logging.getLogger(__name__)
_PANEL_PATH_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")


def _normalize_path(raw: str) -> str:
    return raw.strip().strip("/").lower()


def _plan_form_schema(defaults: dict[str, Any]) -> vol.Schema:
    return vol.Schema(
        {
            vol.Required(
                CONF_PANEL_TITLE,
                default=str(defaults.get(CONF_PANEL_TITLE, DEFAULT_PANEL_TITLE)),
            ): str,
            vol.Required(
                CONF_SHOW_IN_SIDEBAR,
                default=bool(defaults.get(CONF_SHOW_IN_SIDEBAR, True)),
            ): bool,
            vol.Required(
                CONF_PANEL_ICON,
                default=str(defaults.get(CONF_PANEL_ICON, DEFAULT_PANEL_ICON)),
            ): str,
            vol.Required(
                CONF_PANEL_PATH,
                default=str(defaults.get(CONF_PANEL_PATH, DEFAULT_PANEL_PATH)),
            ): str,
            vol.Required(
                CONF_SET_AS_DEFAULT,
                default=bool(defaults.get(CONF_SET_AS_DEFAULT, False)),
            ): bool,
        }
    )


def _validate_plan_input(
    user_input: dict[str, Any],
    *,
    used_paths: set[str],
) -> tuple[dict[str, Any], dict[str, str], bool]:
    errors: dict[str, str] = {}
    title = str(user_input.get(CONF_PANEL_TITLE, "")).strip()
    if not title:
        errors[CONF_PANEL_TITLE] = "title_required"
    path = _normalize_path(str(user_input.get(CONF_PANEL_PATH, "")))
    if not _PANEL_PATH_RE.match(path):
        errors[CONF_PANEL_PATH] = "invalid_panel_path"
    elif path in used_paths:
        errors[CONF_PANEL_PATH] = "duplicate_panel_path"

    show_in_sidebar = bool(user_input.get(CONF_SHOW_IN_SIDEBAR, True))
    set_as_default = bool(user_input.get(CONF_SET_AS_DEFAULT, False))
    if set_as_default and not show_in_sidebar:
        errors[CONF_SET_AS_DEFAULT] = "default_requires_sidebar"

    cleaned = {
        CONF_PANEL_TITLE: title or DEFAULT_PANEL_TITLE,
        CONF_SHOW_IN_SIDEBAR: show_in_sidebar,
        CONF_PANEL_ICON: str(user_input.get(CONF_PANEL_ICON, DEFAULT_PANEL_ICON)).strip()
        or DEFAULT_PANEL_ICON,
        CONF_PANEL_PATH: path,
    }
    return cleaned, errors, set_as_default


class House3DConfigFlow(ConfigFlow, domain=DOMAIN):
    """Handle the initial setup flow for House 3D (creates default floor plan automatically)."""

    VERSION = 1

    def __init__(self) -> None:
        super().__init__()
        self._bind_wechat: bool = False

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        await self.async_set_unique_id(DOMAIN)
        self._abort_if_unique_id_configured()

        if user_input is not None:
            self._bind_wechat = bool(user_input.get("bind_wechat", True))
            default_plan_subentry = ConfigSubentryData(
                data={
                    CONF_PLAN_ID: DEFAULT_PLAN_ID,
                    CONF_PANEL_TITLE: DEFAULT_PANEL_TITLE,
                    CONF_SHOW_IN_SIDEBAR: True,
                    CONF_PANEL_ICON: DEFAULT_PANEL_ICON,
                    CONF_PANEL_PATH: DEFAULT_PANEL_PATH,
                },
                subentry_type=SUBENTRY_TYPE_PLAN,
                title=DEFAULT_PANEL_TITLE,
                unique_id=DEFAULT_PLAN_ID,
            )
            return self.async_create_entry(
                title=DEFAULT_PANEL_TITLE,
                data={},
                subentries=[default_plan_subentry],
            )

        return self.async_show_form(
            step_id="user",
            data_schema=vol.Schema(
                {
                    vol.Optional("bind_wechat", default=True): bool,
                }
            ),
        )

    async def async_on_create_entry(self, result: ConfigFlowResult) -> ConfigFlowResult:
        """Optionally chain directly into the WeChat binding subentry flow after setup."""
        if not self._bind_wechat:
            return result
        entry = result.get("result")
        entry_id = getattr(entry, "entry_id", None)
        if not entry_id:
            return result
        try:
            subflow = await self.hass.config_entries.subentries.async_init(
                (entry_id, SUBENTRY_TYPE_WECHAT),
                context={"source": SOURCE_USER},
            )
        except Exception as err:
            _LOGGER.warning("Could not launch WeChat binding flow after setup: %s", err)
            return result

        flow_id = subflow.get("flow_id")
        if flow_id and subflow.get("type") not in (
            FlowResultType.ABORT,
            FlowResultType.CREATE_ENTRY,
        ):
            result["next_flow"] = (FlowType.CONFIG_SUBENTRIES_FLOW, flow_id)
        return result

    @classmethod
    @callback
    def async_get_supported_subentry_types(
        cls, config_entry: ConfigEntry
    ) -> dict[str, type[ConfigSubentryFlow]]:
        return {
            SUBENTRY_TYPE_PLAN: FloorPlanSubentryFlow,
            SUBENTRY_TYPE_WECHAT: WeChatBindingSubentryFlow,
        }


class FloorPlanSubentryFlow(ConfigSubentryFlow):
    """Subentry flow for managing individual floor plans and their sidebar entries."""

    async def async_step_user(
        self, user_input: dict[str, Any] | None = None
    ) -> SubentryFlowResult:
        entry = self._get_entry()
        existing = collect_plan_subentries(entry)
        used_paths = {meta["path"] for meta in existing.values()} | get_external_panel_paths(
            self.hass
        )
        next_idx = len(existing) + 1

        defaults: dict[str, Any] = {
            CONF_PANEL_TITLE: f"{DEFAULT_PANEL_TITLE} {next_idx}",
            CONF_SHOW_IN_SIDEBAR: True,
            CONF_PANEL_ICON: DEFAULT_PANEL_ICON,
            CONF_PANEL_PATH: f"{DEFAULT_PANEL_PATH}_{next_idx}",
            CONF_SET_AS_DEFAULT: False,
        }
        errors: dict[str, str] = {}

        if user_input is not None:
            cleaned, errors, set_as_default = _validate_plan_input(
                user_input, used_paths=used_paths
            )
            defaults = {**cleaned, CONF_SET_AS_DEFAULT: set_as_default}
            if not errors:
                plan_id = f"plan_{secrets.token_hex(4)}"
                if set_as_default:
                    try:
                        await async_set_system_default_panel(
                            self.hass, cleaned[CONF_PANEL_PATH]
                        )
                    except Exception as err:
                        _LOGGER.warning("Failed to set default dashboard: %s", err)
                        errors["base"] = "set_default_failed"
                if not errors:
                    return self.async_create_entry(
                        title=cleaned[CONF_PANEL_TITLE],
                        data={CONF_PLAN_ID: plan_id, **cleaned},
                        unique_id=plan_id,
                    )

        return self.async_show_form(
            step_id="user",
            data_schema=_plan_form_schema(defaults),
            errors=errors,
        )

    async def async_step_reconfigure(
        self, user_input: dict[str, Any] | None = None
    ) -> SubentryFlowResult:
        entry = self._get_entry()
        subentry = self._get_reconfigure_subentry()
        plan_id = str(subentry.data.get(CONF_PLAN_ID, DEFAULT_PLAN_ID))

        existing = collect_plan_subentries(entry)
        old_path = _normalize_path(str(subentry.data.get(CONF_PANEL_PATH, "")))
        owns_old_path = bool(old_path and old_path in get_owned_panel_paths(self.hass))
        used_paths = {
            meta["path"] for pid, meta in existing.items() if pid != plan_id
        } | get_external_panel_paths(
            self.hass, own_paths={old_path} if owns_old_path else set()
        )
        current_default = await async_get_system_default_panel(self.hass)
        defaults = {
            **dict(subentry.data),
            CONF_SET_AS_DEFAULT: bool(owns_old_path and current_default == old_path),
        }
        errors: dict[str, str] = {}

        if user_input is not None:
            cleaned, errors, set_as_default = _validate_plan_input(
                user_input, used_paths=used_paths
            )
            defaults = {**defaults, **cleaned, CONF_SET_AS_DEFAULT: set_as_default}
            if not errors:
                try:
                    if set_as_default:
                        await async_set_system_default_panel(
                            self.hass, cleaned[CONF_PANEL_PATH]
                        )
                    elif owns_old_path and current_default == old_path:
                        await async_set_system_default_panel(self.hass, None)
                except Exception as err:
                    _LOGGER.warning("Failed to update default dashboard: %s", err)
                    errors["base"] = "set_default_failed"
                if not errors:
                    return self.async_update_and_abort(
                        entry,
                        subentry,
                        title=cleaned[CONF_PANEL_TITLE],
                        data={CONF_PLAN_ID: plan_id, **cleaned},
                    )

        return self.async_show_form(
            step_id="reconfigure",
            data_schema=_plan_form_schema(defaults),
            errors=errors,
        )


class WeChatBindingSubentryFlow(ConfigSubentryFlow):
    """Subentry flow for WeChat remote bindings (user + reconfigure menu only)."""

    def __init__(self) -> None:
        super().__init__()
        self._pairing_id: str | None = None
        self._qr_data_uri: str = ""
        self._label: str = ""
        self._created_binding_id: str | None = None
        self._intent_id: str | None = None
        self._pay_url: str = ""
        self._pay_qr_image: str = ""

    def _get_runtime(self) -> Any:
        entry = self._get_entry()
        entry_data = self.hass.data.get(DOMAIN, {}).get(entry.entry_id) or {}
        return entry_data.get("relay_runtime")

    def _get_coordinator(self) -> Any:
        entry = self._get_entry()
        entry_data = self.hass.data.get(DOMAIN, {}).get(entry.entry_id) or {}
        return entry_data.get("coordinator")

    # ---- Entry 1: Add WeChat binding (user) ----

    async def async_step_user(
        self, user_input: dict[str, Any] | None = None
    ) -> SubentryFlowResult:
        runtime = self._get_runtime()
        if runtime is None:
            return self.async_abort(reason="relay_not_enabled")

        errors: dict[str, str] = {}
        if user_input is not None:
            label = str(user_input.get(CONF_BINDING_LABEL, "")).strip()
            if not label:
                errors[CONF_BINDING_LABEL] = "label_required"
            else:
                try:
                    if not runtime.is_running:
                        await runtime.async_start()
                    pairing = await runtime.async_create_pairing(kind="new", label=label)
                except (RelayAPIError, Exception) as err:
                    _LOGGER.warning("Failed to create pairing QR: %s", err)
                    errors["base"] = "relay_request_failed"
                else:
                    self._pairing_id = pairing["pairing_id"]
                    self._label = label
                    self._qr_data_uri = await self.hass.async_add_executor_job(
                        render_qr_data_uri, pairing["qr_url"]
                    )
                    return await self.async_step_scan_qr()

        return self.async_show_form(
            step_id="user",
            data_schema=vol.Schema({vol.Required(CONF_BINDING_LABEL): str}),
            errors=errors,
        )

    async def async_step_scan_qr(
        self, user_input: dict[str, Any] | None = None
    ) -> SubentryFlowResult:
        runtime = self._get_runtime()
        if runtime is None or not self._pairing_id:
            return self.async_abort(reason="relay_not_enabled")

        errors: dict[str, str] = {}
        if user_input is not None:
            try:
                claimed = await runtime.async_find_claimed_binding(self._pairing_id)
            except (RelayAPIError, Exception) as err:
                _LOGGER.warning("Failed to check pairing claim: %s", err)
                errors["base"] = "relay_request_failed"
            else:
                if claimed is None:
                    errors["base"] = "pairing_pending"
                else:
                    bid = claimed["binding_id"]
                    label = claimed["label"]
                    entry = self._get_entry()
                    existing = any(
                        getattr(sub, "subentry_type", None) == SUBENTRY_TYPE_WECHAT
                        and (
                            getattr(sub, "unique_id", None) == bid
                            or (getattr(sub, "data", None) or {}).get(CONF_BINDING_ID) == bid
                        )
                        for sub in (getattr(entry, "subentries", None) or {}).values()
                    )
                    if not claimed.get("already_created") and not existing:
                        subentry = ConfigSubentry(
                            data={
                                CONF_BINDING_ID: bid,
                                CONF_BINDING_LABEL: label,
                                CONF_PSK: claimed["psk"],
                                CONF_KEY_VER: int(claimed["key_ver"]),
                            },
                            subentry_type=SUBENTRY_TYPE_WECHAT,
                            title=label,
                            unique_id=bid,
                        )
                        self.hass.config_entries.async_add_subentry(entry, subentry)
                        await runtime.async_notify_new_binding(label, bid)
                    self._created_binding_id = bid
                    self._label = label
                    status = runtime.status_by_binding.get(bid) or {}
                    raw_plan = claimed.get("plan") or status.get("plan")
                    if not raw_plan:
                        coord = self._get_coordinator()
                        if coord is not None:
                            try:
                                await coord.async_request_refresh()
                            except Exception as err:
                                _LOGGER.debug("Post-bind status refresh skipped: %s", err)
                            status = runtime.status_by_binding.get(bid) or {}
                            raw_plan = status.get("plan")
                    plan = str(raw_plan or "").strip().lower()
                    if plan != "free":
                        return self.async_abort(reason="binding_created")
                    return await self.async_step_post_bind()

        return self.async_show_form(
            step_id="scan_qr",
            data_schema=vol.Schema({}),
            description_placeholders={
                "label": self._label,
                "qr_image": f"![QR]({self._qr_data_uri})",
            },
            errors=errors,
        )

    async def async_step_post_bind(
        self, user_input: dict[str, Any] | None = None
    ) -> SubentryFlowResult:
        """Show subscription benefits and optional upgrade entry right after binding."""
        return self.async_show_menu(
            step_id="post_bind",
            menu_options=["post_bind_upgrade", "post_bind_done"],
            description_placeholders={"label": self._label},
        )

    async def async_step_post_bind_done(
        self, user_input: dict[str, Any] | None = None
    ) -> SubentryFlowResult:
        return self.async_abort(reason="binding_created")

    async def async_step_post_bind_upgrade(
        self, user_input: dict[str, Any] | None = None
    ) -> SubentryFlowResult:
        runtime = self._get_runtime()
        if runtime is None or not self._created_binding_id:
            return self.async_abort(reason="binding_created")

        try:
            checkout = await runtime.api.create_checkout(self._created_binding_id)
            intent_id = str(checkout.get("intent_id") or "")
            pay_url = str(checkout.get("checkout_url") or checkout.get("pay_url") or "")
            if not intent_id or not pay_url:
                raise RelayAPIError(502, "invalid_checkout", "Missing checkout_url in response")
        except (RelayAPIError, Exception) as err:
            _LOGGER.warning("Failed to create checkout link after binding: %s", err)
            return self.async_abort(reason="binding_created_checkout_failed")

        self._intent_id = intent_id
        self._pay_url = pay_url
        pay_qr_uri = await self.hass.async_add_executor_job(
            render_qr_data_uri, pay_url
        )
        self._pay_qr_image = f"![QR]({pay_qr_uri})"
        return await self.async_step_renew_pay()

    # ---- Entry 2: Reconfigure menu (attach device / renew / select plans / rotate key) ----

    async def async_step_reconfigure(
        self, user_input: dict[str, Any] | None = None
    ) -> SubentryFlowResult:
        runtime = self._get_runtime()
        if runtime is None:
            return self.async_abort(reason="relay_not_enabled")
        if not runtime.is_running:
            try:
                await runtime.async_start()
            except Exception as err:
                _LOGGER.warning("Failed to start relay on reconfigure: %s", err)
                return self.async_abort(reason="relay_request_failed")

        return self.async_show_menu(
            step_id="reconfigure",
            menu_options=["attach_device", "renew", "select_plans", "rotate_key"],
        )

    async def async_step_select_plans(
        self, user_input: dict[str, Any] | None = None
    ) -> SubentryFlowResult:
        entry = self._get_entry()
        subentry = self._get_reconfigure_subentry()
        plans = collect_plan_subentries(entry)
        options = [
            selector.SelectOptionDict(value=pid, label=meta["title"])
            for pid, meta in plans.items()
        ]
        current = [
            pid
            for pid in (subentry.data.get(CONF_PLAN_IDS) or [])
            if isinstance(pid, str) and pid in plans
        ]

        if user_input is not None:
            selected = [
                str(pid)
                for pid in (user_input.get(CONF_PLAN_IDS) or [])
                if str(pid) in plans
            ]
            return self.async_update_and_abort(
                entry,
                subentry,
                data={**subentry.data, CONF_PLAN_IDS: selected},
            )

        return self.async_show_form(
            step_id="select_plans",
            data_schema=vol.Schema(
                {
                    vol.Optional(CONF_PLAN_IDS, default=current): selector.SelectSelector(
                        selector.SelectSelectorConfig(
                            options=options,
                            multiple=True,
                            mode=selector.SelectSelectorMode.LIST,
                        )
                    )
                }
            ),
        )

    async def async_step_attach_device(
        self, user_input: dict[str, Any] | None = None
    ) -> SubentryFlowResult:
        runtime = self._get_runtime()
        if runtime is None or not runtime.is_running:
            return self.async_abort(reason="relay_not_enabled")

        if user_input is not None:
            return self.async_abort(reason="device_attached")

        subentry = self._get_reconfigure_subentry()
        binding_id = str(subentry.data[CONF_BINDING_ID])
        label = str(subentry.data.get(CONF_BINDING_LABEL) or subentry.title)
        key_ver = int(subentry.data.get(CONF_KEY_VER, 1))
        psk = decode_psk(str(subentry.data[CONF_PSK]))

        try:
            pairing = await runtime.async_create_pairing(
                kind="attach",
                label=label,
                binding_id=binding_id,
                key_ver=key_ver,
                existing_psk=psk,
            )
        except (RelayAPIError, Exception) as err:
            _LOGGER.warning("Failed to create attach QR: %s", err)
            return self.async_abort(reason="relay_request_failed")

        qr_uri = await self.hass.async_add_executor_job(render_qr_data_uri, pairing["qr_url"])
        return self.async_show_form(
            step_id="attach_device",
            data_schema=vol.Schema({}),
            description_placeholders={
                "label": label,
                "qr_image": f"![QR]({qr_uri})",
            },
        )

    async def async_step_renew(
        self, user_input: dict[str, Any] | None = None
    ) -> SubentryFlowResult:
        runtime = self._get_runtime()
        if runtime is None or not runtime.is_running:
            return self.async_abort(reason="relay_not_enabled")

        subentry = self._get_reconfigure_subentry()
        binding_id = str(subentry.data[CONF_BINDING_ID])
        status = runtime.status_by_binding.get(binding_id) or {}
        plan = str(status.get("plan") or "free")
        raw_used = status.get("used_bytes")
        if raw_used is None:
            raw_used = int(status.get("quota_used_up", 0) or 0) + int(
                status.get("quota_used_down", 0) or 0
            )
        used_mb = bytes_to_mb_floor(int(raw_used or 0))
        expiry = format_expiry_date(status.get("expiry_exclusive")) or "-"

        errors: dict[str, str] = {}
        if user_input is not None:
            try:
                checkout = await runtime.api.create_checkout(binding_id)
                intent_id = str(checkout.get("intent_id") or "")
                pay_url = str(checkout.get("checkout_url") or checkout.get("pay_url") or "")
                if not intent_id or not pay_url:
                    raise RelayAPIError(502, "invalid_checkout", "Missing checkout_url in response")
            except (RelayAPIError, Exception) as err:
                _LOGGER.warning("Failed to create checkout link: %s", err)
                errors["base"] = "relay_request_failed"
            else:
                self._intent_id = intent_id
                self._pay_url = pay_url
                pay_qr_uri = await self.hass.async_add_executor_job(
                    render_qr_data_uri, pay_url
                )
                self._pay_qr_image = f"![QR]({pay_qr_uri})"
                return await self.async_step_renew_pay()

        return self.async_show_form(
            step_id="renew",
            data_schema=vol.Schema({}),
            description_placeholders={
                "plan": plan,
                "used_mb": f"{used_mb:.2f}",
                "expiry": expiry,
            },
            errors=errors,
        )

    async def async_step_renew_pay(
        self, user_input: dict[str, Any] | None = None
    ) -> SubentryFlowResult:
        runtime = self._get_runtime()
        if runtime is None or not self._intent_id:
            return self.async_abort(reason="relay_not_enabled")

        errors: dict[str, str] = {}
        if user_input is not None:
            try:
                res = await runtime.api.check_billing(self._intent_id)
            except (RelayAPIError, Exception) as err:
                _LOGGER.warning("Billing check failed: %s", err)
                errors["base"] = "relay_request_failed"
            else:
                state = str(res.get("status") or "")
                if state == "paid":
                    coord = self._get_coordinator()
                    if coord is not None:
                        await coord.async_request_refresh()
                    return self.async_abort(reason="renew_success")
                if state == "not_found":
                    return await self.async_step_renew_order_no()
                errors["base"] = "payment_pending"

        return self.async_show_form(
            step_id="renew_pay",
            data_schema=vol.Schema({}),
            description_placeholders={"pay_url": self._pay_url, "qr_image": self._pay_qr_image},
            errors=errors,
        )

    async def async_step_renew_order_no(
        self, user_input: dict[str, Any] | None = None
    ) -> SubentryFlowResult:
        runtime = self._get_runtime()
        if runtime is None or not self._intent_id:
            return self.async_abort(reason="relay_not_enabled")

        errors: dict[str, str] = {}
        if user_input is not None:
            order_no = str(user_input.get("order_no", "")).strip()
            if not order_no:
                errors["order_no"] = "order_no_required"
            else:
                try:
                    res = await runtime.api.check_billing(self._intent_id, order_no=order_no)
                except (RelayAPIError, Exception) as err:
                    _LOGGER.warning("Manual order check failed: %s", err)
                    errors["base"] = "relay_request_failed"
                else:
                    if str(res.get("status") or "") == "paid":
                        coord = self._get_coordinator()
                        if coord is not None:
                            await coord.async_request_refresh()
                        return self.async_abort(reason="renew_success")
                    errors["base"] = "payment_not_found"

        return self.async_show_form(
            step_id="renew_order_no",
            data_schema=vol.Schema({vol.Required("order_no"): str}),
            errors=errors,
        )

    async def async_step_rotate_key(
        self, user_input: dict[str, Any] | None = None
    ) -> SubentryFlowResult:
        runtime = self._get_runtime()
        if runtime is None or not runtime.is_running:
            return self.async_abort(reason="relay_not_enabled")

        subentry = self._get_reconfigure_subentry()
        binding_id = str(subentry.data[CONF_BINDING_ID])
        label = str(subentry.data.get(CONF_BINDING_LABEL) or subentry.title)
        local_kv = int(subentry.data.get(CONF_KEY_VER, 1))

        errors: dict[str, str] = {}
        if user_input is not None:
            repair_remote_kv: int | None = None
            if runtime.state.repairs.get(binding_id) == "key_ver_rollback":
                try:
                    remote_list = await runtime.api.list_bindings()
                    for item in remote_list:
                        if (item.get("binding_id") or item.get("id")) == binding_id:
                            repair_remote_kv = int(item.get("key_ver", local_kv))
                            break
                except (RelayAPIError, Exception) as err:
                    _LOGGER.warning("Failed to fetch trusted remote key_ver: %s", err)
                    errors["base"] = "relay_request_failed"

            if not errors:
                try:
                    new_psk_b64, new_kv = await runtime.async_rotate_binding_key(
                        binding_id,
                        expected_key_ver=local_kv,
                        repair_remote_key_ver=repair_remote_kv,
                    )
                except (RelayAPIError, Exception) as err:
                    _LOGGER.warning("Key rotation failed for %s: %s", binding_id, err)
                    errors["base"] = "rotation_failed"
                else:
                    return self.async_update_and_abort(
                        self._get_entry(),
                        subentry,
                        data={
                            **subentry.data,
                            CONF_PSK: new_psk_b64,
                            CONF_KEY_VER: new_kv,
                        },
                    )

        return self.async_show_form(
            step_id="rotate_key",
            data_schema=vol.Schema({}),
            description_placeholders={"label": label},
            errors=errors,
        )
