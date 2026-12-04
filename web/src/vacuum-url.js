/** Leave app link schemes and navigation to the browser, except executable content. */
export function vacuumURL(value) {
  if (typeof value !== 'string') return null;
  const url = value.trim();
  if (!url || /[\x00-\x1f\x7f]/.test(url) || /^(?:javascript|vbscript|data):/i.test(url)) return null;
  return url;
}

export function openVacuumURL(value) {
  const url = vacuumURL(value);
  if (url) window.open(url, '_blank', 'noopener,noreferrer');
}
