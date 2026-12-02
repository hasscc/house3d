// house3d: pull-up controls for the stacked layout (3D above, controls below), like a phone's
// bottom sheet. A grip sits on top of the controls:
//   - swipe it up (or tap it): the controls take the whole height, under the header, and stay there;
//   - swipe it down (or tap it again): back to half, the 3D above.
// While full, the list scrolls as usual. A scroll that brings the list to its top stops there (it
// "sticks"); a second pull down, one that starts with the list already at its top, takes the
// controls back to half. A mouse wheel does the same: a fresh turn upwards with the list at its top.
// Two minutes without a touch, the controls go back to half (a wall tablet shows its 3D again).

const IDLE = 2 * 60 * 1000;
const FLICK = 0.45;   // px per ms: a swipe this fast decides by its direction alone
const SLOP = 8;       // px a pull travels before it moves the controls
const WHEEL_GAP = 350; // ms between wheel events that start a new turn of the wheel

export function createPullUp({ root, card, header, stage, panel, sheet }) {
  const grip = document.createElement('div');
  grip.className = 'pull-grip';
  grip.setAttribute('role', 'button');
  grip.setAttribute('aria-label', 'Controls: full height or half');
  card.querySelector('.card-clip').append(grip);

  let enabled = false;
  let full = false;
  let lastTouch = Date.now();

  // Where the controls start: half (under the 3D) and full (under the header), in px from the top.
  const halfTop = () => stage.getBoundingClientRect().height - 34;
  const fullTop = () => Math.round(header.getBoundingClientRect().bottom - card.getBoundingClientRect().top + 6);

  function place(px) {
    if (px == null) card.style.removeProperty('--pull-top');
    else card.style.setProperty('--pull-top', `${Math.round(px)}px`);
  }
  function setFull(on) {
    full = Boolean(on) && enabled;
    root.classList.toggle('pull-full', full);
    root.classList.toggle('pull-up', full);
    place(full ? fullTop() : null);
    grip.setAttribute('aria-expanded', String(full));
  }

  /* ---------- the grip: drag it (finger or mouse), or tap it ---------- */

  let drag = null;
  grip.addEventListener('pointerdown', (ev) => {
    if (!enabled || (ev.pointerType === 'mouse' && ev.button !== 0)) return;
    ev.preventDefault();
    grip.setPointerCapture(ev.pointerId);
    const top0 = full ? fullTop() : halfTop();
    drag = { id: ev.pointerId, y0: ev.clientY, top0, top: top0, moved: false, hist: [[ev.timeStamp, ev.clientY]] };
    root.classList.add('pulling', 'pull-up');
  });
  grip.addEventListener('pointermove', (ev) => {
    if (!drag || ev.pointerId !== drag.id) return;
    const dy = ev.clientY - drag.y0;
    if (Math.abs(dy) > 4) drag.moved = true;
    drag.top = bound(drag.top0 + dy);
    place(drag.top);
    drag.hist.push([ev.timeStamp, ev.clientY]);
    if (drag.hist.length > 6) drag.hist.shift();
  });
  const endDrag = (ev) => {
    if (!drag || ev.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    root.classList.remove('pulling');
    if (!d.moved) { setFull(!full); return; }
    settle(d.top, speed(d.hist));
  };
  grip.addEventListener('pointerup', endDrag);
  grip.addEventListener('pointercancel', endDrag);

  // Past either end the controls follow at a third of the finger's pace.
  function bound(top) {
    const lo = fullTop();
    const hi = halfTop();
    if (top < lo) return lo - (lo - top) / 3;
    if (top > hi) return hi + (top - hi) / 3;
    return top;
  }
  // px per ms over the last few moves; up is negative.
  function speed(hist) {
    if (hist.length < 2) return 0;
    const [t0, y0] = hist[0];
    const [t1, y1] = hist[hist.length - 1];
    return t1 - t0 > 0 ? (y1 - y0) / (t1 - t0) : 0;
  }
  function settle(top, v) {
    if (v < -FLICK) return setFull(true);
    if (v > FLICK) return setFull(false);
    setFull(top < (fullTop() + halfTop()) / 2);
  }

  /* ---------- while full: a second pull down at the top of the list unsticks it ---------- */

  // The scroller under a touch: the device list, or the open sheet (it scrolls itself).
  const scrollerOf = (el) => el.closest('.devices') || el.closest('.sheet');
  // Sliders, the colour pad, the remote's volume: they use the finger themselves.
  function ownsFinger(el, stop) {
    for (let n = el; n && n !== stop; n = n.parentElement) {
      const ta = getComputedStyle(n).touchAction;
      if (ta === 'none' || ta === 'pan-x' || ta === 'pinch-zoom') return true;
      if (n.matches('input, textarea, select, .slider, .pad, .vol-pill')) return true;
    }
    return false;
  }

  let pull = null;
  let down = null;     // the finger's pointerdown: what it pressed, told when a pull takes the finger over
  let pulledAt = -1e9; // when a pull ended: the click a press might still make is swallowed
  function onPointerDown(ev) { down = ev.pointerType === 'touch' ? { id: ev.pointerId, target: ev.target } : null; }
  // A tile toggles on pointerup unless it was cancelled, as a browser cancels it when the list
  // scrolls. A pull stops that scroll, so it does the cancelling itself.
  function cancelPress() {
    if (!down) return;
    const { id, target } = down;
    down = null;
    target.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: id, pointerType: 'touch', isPrimary: true }));
  }
  function onClick(ev) {
    if (performance.now() - pulledAt < 450) { ev.stopPropagation(); ev.preventDefault(); }
  }
  function onTouchStart(ev) {
    pull = null;
    if (!enabled || !full || drag || ev.touches.length !== 1) return;
    const box = ev.currentTarget;
    const el = ev.target;
    if (!(el instanceof Element) || ownsFinger(el, box)) return;
    const sc = scrollerOf(el);
    if (sc && sc.scrollTop > 1) return; // somewhere down the list: this one only scrolls
    const t = ev.touches[0];
    pull = { x0: t.clientX, y0: t.clientY, engaged: false, top: fullTop(), hist: [[ev.timeStamp, t.clientY]] };
  }
  function onTouchMove(ev) {
    if (!pull) return;
    const t = ev.touches[0];
    const dx = t.clientX - pull.x0;
    const dy = t.clientY - pull.y0;
    if (!pull.engaged) {
      // Up, or sideways (the room chips scroll sideways): an ordinary gesture, left alone.
      if (dy < -2 || Math.abs(dx) > Math.max(SLOP, dy)) { pull = null; return; }
      if (ev.cancelable) ev.preventDefault(); // the list is at its top: nothing to scroll down to
      if (dy < SLOP) return;
      pull.engaged = true;
      root.classList.add('pulling');
      cancelPress();
    }
    if (ev.cancelable) ev.preventDefault();
    pull.top = bound(fullTop() + dy - SLOP);
    place(pull.top);
    pull.hist.push([ev.timeStamp, t.clientY]);
    if (pull.hist.length > 6) pull.hist.shift();
  }
  function onTouchEnd() {
    if (!pull) return;
    const p = pull;
    pull = null;
    if (!p.engaged) return;
    pulledAt = performance.now();
    root.classList.remove('pulling');
    const v = speed(p.hist);
    // A short pull springs back; a longer or quicker one goes back to half.
    if (v > 0.25 || p.top - fullTop() > 70) setFull(false);
    else setFull(true);
  }

  // Wheel: a turn of a mouse wheel, or a touchpad swipe plus the coasting after it, is one run (events
  // closer than WHEEL_GAP). A run that brought the list to its top keeps the controls full: it sticks.
  // A new run at the top takes them to half: after a pause, or, while a touchpad is still coasting at
  // the top, once the deltas that were dying away grow again (fingers swiping anew).
  const wheel = { t: -1e9, sticky: false, prev: 0, falling: 0, acc: 0 };
  function onWheel(ev) {
    if (!enabled || !full || !(ev.target instanceof Element)) return;
    const sc = scrollerOf(ev.target);
    const atTop = !sc || sc.scrollTop <= 1;
    const dy = ev.deltaY * (ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? 400 : 1);
    const mag = Math.abs(dy);
    const w = wheel;
    if (ev.timeStamp - w.t > WHEEL_GAP) Object.assign(w, { sticky: !atTop, prev: 0, falling: 0, acc: 0 });
    w.t = ev.timeStamp;
    if (!atTop || dy >= 0) {
      if (!atTop) w.sticky = true;
      Object.assign(w, { prev: mag, falling: 0, acc: 0 });
      return;
    }
    if (w.sticky) {
      if (w.falling >= 3 && mag > w.prev * 1.5 + 2) w.sticky = false; // the coasting died away; a new swipe
      else { w.falling = mag <= w.prev ? w.falling + 1 : 0; w.prev = mag; return; }
    }
    w.prev = mag;
    w.acc += mag;
    if (w.acc >= 40) setFull(false);
  }

  for (const box of [panel, sheet]) {
    box.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true });
    box.addEventListener('click', onClick, { capture: true });
    box.addEventListener('touchstart', onTouchStart, { passive: true });
    box.addEventListener('touchmove', onTouchMove, { passive: false });
    box.addEventListener('touchend', onTouchEnd);
    box.addEventListener('touchcancel', onTouchEnd);
    // Not passive: it must see where the list was before this step of the wheel scrolls it.
    box.addEventListener('wheel', onWheel, { passive: false });
  }

  for (const t of ['pointerdown', 'keydown', 'wheel']) root.addEventListener(t, () => { lastTouch = Date.now(); }, { capture: true, passive: true });
  setInterval(() => { if (full && Date.now() - lastTouch > IDLE) setFull(false); }, 15000);
  // The header can change height (a rotated screen): keep full exactly under it.
  window.addEventListener('resize', () => { if (full) place(fullTop()); });

  return {
    /** On in the stacked layout only; side by side, the controls already have the full height. */
    setEnabled(on) {
      enabled = Boolean(on);
      root.classList.toggle('pullable', enabled);
      if (!enabled) setFull(false);
    },
    get full() { return full; },
    setFull,
  };
}
