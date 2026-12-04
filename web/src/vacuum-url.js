/** Accept HTTP(S) URLs and same-origin, root-relative paths. */
export function vacuumURL(value) {
  if (typeof value !== 'string') return null;
  const url = value.trim();
  if (/[\\\x00-\x1f\x7f]/.test(url)) return null;
  if (url.startsWith('/') && !url.startsWith('//')) return url;
  if (!/^https?:\/\//i.test(url)) return null;
  try {
    const parsed = new URL(url);
    return parsed.username || parsed.password ? null : parsed.href;
  } catch {
    return null;
  }
}

export function openVacuumURL(value) {
  const url = vacuumURL(value);
  if (url) window.open(url, '_blank', 'noopener,noreferrer');
}
