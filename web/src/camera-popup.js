const FIRST_FRAME_TIMEOUT = 10_000;

export function createCameraPopupController({
  show, hide, canOpen = () => true, later = setTimeout, cancel = clearTimeout,
}) {
  const previous = new Map();
  let current = null;

  function stop(popup = current) {
    if (!popup || popup !== current) return;
    current = null;
    cancel(popup.timer);
    hide(popup.id);
  }

  return {
    // null is an unavailable sensor, not a clear state. Its recovery just sets a baseline.
    trigger(id, active, seconds) {
      const before = previous.get(id);
      previous.set(id, active);
      if (before !== false || active !== true || !(Number.isFinite(seconds) && seconds > 0) || !canOpen()) return;
      stop();
      const popup = { id, timer: later(() => stop(popup), FIRST_FRAME_TIMEOUT), ready: false };
      current = popup;
      show(id, seconds, () => stop(popup), () => {
        if (current !== popup || popup.ready) return false;
        popup.ready = true;
        cancel(popup.timer);
        popup.timer = later(() => stop(popup), seconds * 1000);
        return true;
      });
    },

    reset() {
      previous.clear();
      stop();
    },
  };
}
