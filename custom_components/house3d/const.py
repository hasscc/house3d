"""Constants for the House 3D integration."""

DOMAIN = "house3d"

MIN_HA_VERSION = "2026.12.2"
RELAY_URL = "https://ha-relay.anan.pro"

STATIC_URL_PATH = "/house3d_static"
STATIC_ASSETS_URL_PATH = f"{STATIC_URL_PATH}/assets"

DEFAULT_PANEL_PATH = "house3d"
DEFAULT_PANEL_TITLE = "House 3D"
DEFAULT_PANEL_ICON = "mdi:home-floor-3"

CONF_SHOW_IN_SIDEBAR = "show_in_sidebar"
CONF_PANEL_TITLE = "panel_title"
CONF_PANEL_ICON = "panel_icon"
CONF_PANEL_PATH = "panel_path"
CONF_RELAY_ENABLED = "relay_enabled"

PLAN_STORAGE_KEY = "house3d.plan"
PLAN_STORAGE_VERSION = 2
LEGACY_PLAN_STORAGE_FILE = "lovelace.house3d_data"
DEFAULT_PLAN_ID = "default"

SUBENTRY_TYPE_WECHAT = "wechat_binding"
SUBENTRY_TYPE_PLAN = "floor_plan"

CONF_NODE_ID = "node_id"
CONF_DEVICE_TOKEN = "device_token"
CONF_BINDING_ID = "binding_id"
CONF_BINDING_LABEL = "label"
CONF_PSK = "psk"
CONF_KEY_VER = "key_ver"
CONF_PLAN_ID = "plan_id"
CONF_PLAN_IDS = "plan_ids"

RELAY_STORAGE_KEY_PREFIX = f"{DOMAIN}.relay_state"
RELAY_STORAGE_VERSION = 1

STATUS_POLL_INTERVAL_SECONDS = 60
REVOKE_RETRY_INTERVAL_SECONDS = 30
ROTATION_WAIT_TIMEOUT_SECONDS = 15.0
