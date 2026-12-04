// The coordinate calibration is independent of the dock's model rotation.
function attribute(attributes, path) {
  if (!path) return undefined;
  if (attributes && Object.hasOwn(attributes, path)) return attributes[path];
  let value = attributes;
  for (const key of path.split('.')) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined;
    value = value[key];
  }
  return value;
}

function coordinate(value) {
  if (typeof value === 'string' && value.trim()) value = Number(value);
  return Number.isFinite(value) ? value : NaN;
}

export function trackVacuum(config) {
  const { xAttribute, yAttribute, mapAttribute, mapId, invertY } = config;
  const coordinateScale = config.coordinateScale ?? 1;
  const angle = ((config.coordinateRotation ?? 0) % 360) * Math.PI / 180;
  const c = Math.cos(angle), s = Math.sin(angle);
  const checkMap = mapAttribute && mapId != null;
  let last = null;
  return (entity) => {
    const state = entity?.state;
    const attributes = entity?.attributes;
    const map = attribute(attributes, mapAttribute);
    const mapped = typeof map === 'string' || Number.isFinite(map);
    if (!state || state === 'unknown' || state === 'unavailable' || state === 'offline' ||
        (checkMap && (mapped ? String(map) !== String(mapId) : state !== 'docked'))) {
      last = null;
      return null;
    }
    if (mapped && last && last.map !== String(map)) last = null;
    if (state === 'docked') {
      last = null;
      return [0, 0];
    }
    const x = coordinate(attribute(attributes, xAttribute)) * coordinateScale;
    const z = coordinate(attribute(attributes, yAttribute)) * coordinateScale * (invertY ? -1 : 1);
    const dx = x * c + z * s, dz = z * c - x * s;
    if (Number.isFinite(dx) && Number.isFinite(dz)) {
      const mapKey = mapped ? String(map) : null;
      if (last?.map === mapKey && last.offset[0] === dx && last.offset[1] === dz) return last.offset;
      last = { map: mapKey, offset: [dx, dz] };
      return last.offset;
    }
    if (state === 'paused') return last?.offset ?? null;
    return null;
  };
}
