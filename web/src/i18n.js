// The web UI's text in the app's language. The English text is the key, as in the native
// String Catalogs: t('All on') looks it up in the language's dictionary (web/src/locales/*.json)
// and falls back to the English. `{name}` placeholders are filled from `vars`:
//   t('{count} of {total} on', { count: 2, total: 5 })
// A text that changes with a number takes its forms: tn(n, '{n} light', '{n} lights'). The
// dictionary keeps every form the language has (one, few, many, other), keyed by the English
// "other" form.
//
// One English word can mean two things ("Off" as a state and as an airflow position, "Fan" as a
// mode and as the fan-speed control): tc(context, text) looks up "context|text" instead, so each
// gets its own translation, and falls back to the English text: tc('ac mode', 'Auto').
// Translate built-in UI only, not names supplied by a plan or Home Assistant.
//
// The keys in use are listed by tools/l10n/web-keys.mjs (web/src/locales/en.keys.json);
// `--check` reports what each dictionary is missing. Keys are literal strings: never build one
// with + or ${}; pass numbers and names as {placeholders}.
//
// Adapted from House Control (MIT; see web/LICENSE.house-control).
import zhHans from './locales/zh-Hans.json' with { type: 'json' };
import { getHass } from './ha.js';

const DICTIONARIES = { 'zh-Hans': zhHans };
export const LANGUAGES = ['en', 'zh-Hans'];
const KEY = 'house3d:language';

export function matchLanguage(tag) {
  const value = String(tag || '').toLowerCase().replaceAll('_', '-');
  if (/^en(?:-|$)/.test(value)) return 'en';
  if (/^zh(?:$|-(?:hans|cn|sg)(?:-|$))/.test(value)) return 'zh-Hans';
  return null;
}

export function languageChoice() {
  const query = new URLSearchParams(location.search).get('lang');
  if (query) return matchLanguage(query) || 'en';
  try {
    const chosen = localStorage.getItem(KEY);
    if (LANGUAGES.includes(chosen)) return chosen;
  } catch { /* storage unavailable */ }
  return 'auto';
}

export function setLanguageChoice(choice) {
  if (choice !== 'auto' && !LANGUAGES.includes(choice)) return;
  const url = new URL(location.href);
  url.searchParams.delete('lang');
  try {
    if (choice === 'auto') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, choice);
  } catch {
    if (choice !== 'auto') url.searchParams.set('lang', choice);
  }
  history.replaceState(history.state, '', url);
  location.reload();
}

function pickLanguage() {
  if (typeof window === 'undefined') return 'en';
  const chosen = languageChoice();
  if (chosen !== 'auto') return chosen;
  const hass = getHass();
  const preferred = window.__HOUSE_BOOT__?.lang || hass?.locale?.language || hass?.language;
  if (preferred) return matchLanguage(preferred) || 'en';
  for (const tag of navigator.languages || []) {
    const found = matchLanguage(tag);
    if (found) return found;
  }
  return 'en';
}

export const lang = pickLanguage();
const dict = DICTIONARIES[lang] || {};
export const locale = lang;
const plurals = new Intl.PluralRules(locale);

if (typeof document !== 'undefined') document.documentElement.lang = lang;

const fill = (text, vars) => (vars ? text.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : text);

/** `text` in the app's language. */
export function t(text, vars) {
  const found = dict[text];
  return fill(typeof found === 'string' && found ? found : text, vars);
}

/** `text` as meant in `context` (the dictionary's "context|text"), else the English `text`. */
export function tc(context, text, vars) {
  const found = dict[`${context}|${text}`];
  return fill(typeof found === 'string' && found ? found : text, vars);
}

/** The form of `other` that goes with `n` ({n} is filled in, with `vars`). */
export function tn(n, one, other, vars) {
  const all = { n: formatNumber(n), ...vars };
  const found = dict[other];
  // A language without plural forms (Japanese, Chinese) may keep a single string.
  if (typeof found === 'string' && found) return fill(found, all);
  if (found && typeof found === 'object') {
    const form = found[plurals.select(n)] ?? found.other;
    if (form) return fill(form, all);
  }
  return fill(n === 1 ? one : other, all);
}

const numberFormats = new Map();
/** `n` as the language writes it ("23,5" in German); `digits` fixes the decimals shown. */
export function formatNumber(n, digits) {
  let f = numberFormats.get(digits);
  if (!f) {
    f = new Intl.NumberFormat(locale, digits == null ? {} : { minimumFractionDigits: digits, maximumFractionDigits: digits });
    numberFormats.set(digits, f);
  }
  return f.format(n);
}

/** A time span for a countdown: "45 min", "1 h 30 min" in the app's language. */
export function formatDuration(minutes) {
  const m = Math.max(0, Math.round(minutes));
  const h = Math.floor(m / 60);
  const rest = m % 60;
  try {
    const parts = h ? { hours: h, ...(rest ? { minutes: rest } : {}) } : { minutes: m };
    // Intl.DurationFormat is in Safari 16.4+ and Chrome 129+; older views get the plain form below.
    if (Intl.DurationFormat) return new Intl.DurationFormat(locale, { style: 'short' }).format(parts);
  } catch { /* fall through */ }
  if (!h) return t('{n} min', { n: m });
  return rest ? t('{h} h {m} min', { h, m: rest }) : t('{h} h', { h });
}
