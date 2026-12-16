// The only host for the layered artwork. Task scenes are set by Swift.
// Hover, dragging and accessibility preferences can pause walking without
// changing the task scene or restarting its animation.
(function () {
  'use strict';
  const pet = document.getElementById('pet');
  const layer = pet.querySelector('.flip');
  const bubble = document.getElementById('bub');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let x = 140, direction = 1, scale = 1, anchor = 'top';
  let scene = 'idle', greeting = '', large = false;
  let paused = false, quiet = false, last = 0, lastPush = 0;
  let frame = 0, dismiss = 0, width = 0, height = 0, headOffset = 0;
  const breaks = ['coffee', 'watering', 'drink', 'dozing'];
  let breakIndex = 0, restore = 0;

  function rect() {
    const box = layer.getBoundingClientRect();
    return { x: box.left, y: box.top, w: box.width, h: box.height };
  }

  function publish() {
    const handler = window.webkit?.messageHandlers?.petPos;
    if (handler) handler.postMessage(rect());
  }

  function bounds(size) {
    const margin = Math.min(18, Math.max(0, (innerWidth - size) / 2));
    return [margin, Math.max(margin, innerWidth - margin - size)];
  }

  function place() {
    const [left, right] = bounds(width);
    x = Math.max(left, Math.min(x, right));
    pet.style.transform = 'translate3d(' + x.toFixed(2) + 'px,0,0)';
    if (bubble.classList.contains('on')) {
      const w = bubble.offsetWidth;
      const [min, max] = bounds(w);
      bubble.style.left = Math.max(min, Math.min(x + (width - w) / 2, max)) + 'px';
      bubble.style[anchor] = Math.min(innerHeight - bubble.offsetHeight - 4, height + 12) + 'px';
    }
  }

  function measure() {
    const current = rect();
    // Anchor the character, not the outer edge of the newly added desk.
    // Account for SVG's xMidYMid letterboxing in short overlay windows.
    const svg = layer.querySelector('svg');
    const box = svg.viewBox.baseVal;
    const ratio = Math.min(current.w / box.width, current.h / box.height);
    const nextOffset = current.w / 2 + (Number(svg.dataset.headX) - box.width / 2) * ratio;
    if (headOffset) x += headOffset - nextOffset;
    headOffset = nextOffset;
    width = current.w;
    height = current.h;
    place();
    publish();
  }

  function face(value) {
    direction = value;
    pet.dataset.facing = value < 0 ? 'left' : 'right';
  }

  function tick(now) {
    const dt = last ? Math.min(48, now - last) : 0;
    last = now;
    x += direction * dt * .035;
    const [left, right] = bounds(width);
    if (x <= left) face(1);
    else if (x >= right) face(-1);
    place();
    if (now - lastPush >= 50) {
      publish();
      lastPush = now;
    }
    frame = requestAnimationFrame(tick);
  }

  function motion() {
    const still = quiet || reduced.matches || document.hidden;
    document.documentElement.classList.toggle('still', still);
    if (still || paused || scene !== 'idle' || greeting) {
      cancelAnimationFrame(frame);
      frame = last = 0;
    } else if (!frame) {
      frame = requestAnimationFrame(tick);
    }
  }

  function render() {
    const action = greeting || scene;
    const [key, tier] = action.split(':');
    const base = ['suckUp','dropIn','teleport'].includes(key) || (key === 'idle' && !large);
    pet.dataset.scene = action;
    const art = document.createElement('div');
    art.className = 'arrival';
    // PixelBao emits only local shapes and fixed paths. Never put incoming
    // file names, progress text or user-controlled markup into this element.
    art.innerHTML = window.PixelBao.build({ scene: key, tier: Number(tier || 0), h: Math.round((base ? 64 : 92) * scale) });
    layer.replaceChildren(art);
    motion();
    measure();
  }

  function clearBubble() {
    clearTimeout(dismiss);
    bubble.classList.remove('on');
  }

  function finishGesture() {
    clearTimeout(restore);
    if (!greeting) return;
    greeting = '';
    render();
  }

  window.ctyunPet = {
    rect,
    petWidth: () => width,
    faceLeft: () => face(-1),
    faceRight: () => face(1),
    setScene(value, big) {
      const next = value || 'idle';
      const nextLarge = next === 'idle' && !!big;
      if (next === scene && nextLarge === large && !greeting) return;
      scene = next;
      large = nextLarge;
      clearTimeout(restore);
      greeting = '';
      clearBubble();
      render();
    },
    greet() {
      if (scene !== 'idle' || greeting === 'hello' || reduced.matches || quiet) return;
      clearTimeout(restore);
      greeting = 'hello';
      render();
    },
    relax() {
      // The companion may take a break only while the host is idle. A real
      // status change cancels the gesture and its return timer atomically.
      if (scene !== 'idle' || greeting || paused || reduced.matches || quiet || document.hidden) return;
      greeting = breaks[breakIndex++ % breaks.length];
      render();
      restore = setTimeout(finishGesture, 5300);
    },
    bubble(text, ms) {
      clearBubble();
      bubble.textContent = text || '';
      if (!bubble.textContent) return;
      bubble.classList.add('on');
      place();
      dismiss = setTimeout(clearBubble, ms || 3200);
    },
    pause(value) {
      paused = !!value;
      if (!paused && greeting) finishGesture();
      else motion();
    },
    setQuiet(value) {
      quiet = !!value;
      if (quiet) finishGesture();
      motion();
    },
    setAnchor(value) {
      anchor = value === 'bottom' ? 'bottom' : 'top';
      const opposite = anchor === 'top' ? 'bottom' : 'top';
      pet.style[opposite] = bubble.style[opposite] = 'auto';
      pet.style[anchor] = '6px';
      measure();
    },
    setScale(value) {
      const next = Number(value);
      if (Number.isFinite(next) && next > 0 && scale !== next) {
        scale = next;
        render();
      }
    },
  };
  window.addEventListener('resize', measure);
  document.addEventListener('visibilitychange', motion);
  reduced.addEventListener('change', () => {
    if (reduced.matches) finishGesture();
    motion();
  });
  render();
})();
