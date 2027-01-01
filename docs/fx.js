/* Little extras that need code: drifting particles per page, click sparkles, gift/letter counts. */
(() => {
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const LOOK = {
    home: { name: 'fx-snow', count: 60, marks: [''], colours: ['#ffffff'], size: [3, 8] },
    drawings: { name: 'fx-sunset', count: 20, marks: ['✦', '♡', '✧'], colours: ['#fff4c2', '#ffc2de', '#ffffff'] },
  };
  const sky = document.createElement('div');
  sky.id = 'fx-sky'; sky.setAttribute('aria-hidden', 'true'); document.body.append(sky);
  const pick = (a) => a[Math.floor(Math.random() * a.length)], between = (a, b) => a + Math.random() * (b - a);
  let current;
  function paint() {
    const theme = document.body.dataset.theme;
    if (theme === current) return;
    current = theme; sky.innerHTML = '';
    const look = LOOK[theme];
    sky.className = look ? look.name : '';
    if (!look || calm) return;
    for (let n = 0; n < look.count; n++) {
      const p = document.createElement('i'), time = between(9, 19);
      p.textContent = pick(look.marks);
      p.style.cssText = `--x:${between(0, 98)}vw;--y:${between(10, 95)}vh;--s:${between(...(look.size || [10, 21]))}px;--c:${pick(look.colours)};--d:${time}s;--w:-${between(0, time)}s`;
      sky.append(p);
    }
  }
  new MutationObserver(paint).observe(document.body, { attributes: true, attributeFilter: ['data-theme'] });
  paint();

  addEventListener('pointerdown', (e) => {
    const look = LOOK[current];
    if (calm || !look || e.defaultPrevented || !e.target.closest('button, summary, .slot, .tile')) return;
    for (let n = 0; n < 8; n++) {
      const s = document.createElement('span'), angle = (n / 8) * Math.PI * 2;
      s.className = 'fx-burst'; s.textContent = '✦';
      s.style.cssText = `left:${e.clientX}px;top:${e.clientY}px;color:${pick(look.colours)};text-shadow:0 0 6px #6a4dd4`;
      document.body.append(s);
      s.animate([{ transform: 'translate(0,0) scale(1)', opacity: 1 }, { transform: `translate(${Math.cos(angle) * 46}px,${Math.sin(angle) * 46}px) scale(.3)`, opacity: 0 }], { duration: 600, easing: 'ease-out', fill: 'forwards' });
      setTimeout(() => s.remove(), 620);
    }
  });

  // numbers each tile (so they pop in one after another) and counts gifts + letters
  const number = (list) => list.forEach((el, i) => el.style.setProperty('--i', Math.min(i, 14)));
  const watch = (id, run) => { const el = document.getElementById(id); if (el) { new MutationObserver(run).observe(el, { childList: true, subtree: true }); run(); } };
  watch('inv', () => {
    const all = document.querySelectorAll('#inv .slot'), letters = document.querySelectorAll('#inv .slot.letter').length, gifts = all.length - letters;
    number(all);
    const line = document.querySelector('.lt-titlebar p');
    if (line && all.length) line.textContent = `✦ ${gifts} gift${gifts === 1 ? '' : 's'} · ${letters} letter${letters === 1 ? '' : 's'} ♡`;
  });
  watch('g-gallery', () => number(document.querySelectorAll('#g-gallery .tile')));
})();

// the new fonts are a bit wider: let the Home boxes re-fit their text once they arrive
document.fonts?.addEventListener('loadingdone', () => dispatchEvent(new Event('resize')));

/* The portable box. It starts in its spot on Home; once dragged out it stays with you on every page.
   Dropping it near its spot on Home parks it again (only that: clicks never send it back). The place is remembered on this computer. */
(() => {
  const box = document.getElementById('pbox'), app = document.getElementById('app');
  if (!box || !app) return;
  const read = () => { try { const p = JSON.parse(localStorage.getItem('pp-box')); return p && isFinite(p.x) && isFinite(p.y) ? p : null; } catch { return null; } };
  let place = read(), held = null;                              // place: null = parked, else 0..1 across the window
  const keep = () => { try { localStorage.setItem('pp-box', JSON.stringify(place)); } catch { /* private window */ } };
  const unit = () => Math.min(innerWidth / 480, innerHeight / 338);
  const size = () => ({ w: unit() * 126.8, h: unit() * 81.2 });
  const dock = () => { const u = unit(), left = (innerWidth - u * 480) / 2; return { x: left + u * 305.4, y: u * 230.3 }; };
  const home = () => document.body.dataset.theme === 'home';
  const put = (x, y) => { box.style.left = x + 'px'; box.style.top = y + 'px'; };
  function show() {
    const { w, h } = size();
    box.style.width = w + 'px'; box.style.height = h + 'px';
    box.hidden = !place && !home() && !held;
    if (held) return;
    if (place) put(place.x * Math.max(0, innerWidth - w), place.y * Math.max(0, innerHeight - h));
    else { const d = dock(); put(d.x, d.y); }
  }
  box.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return;
    const r = box.getBoundingClientRect();
    held = { dx: e.clientX - r.left, dy: e.clientY - r.top, x: e.clientX, y: e.clientY, moved: false };
    box.setPointerCapture(e.pointerId); e.preventDefault();
  });
  box.addEventListener('pointermove', (e) => {
    if (!held) return;
    if (!held.moved && Math.hypot(e.clientX - held.x, e.clientY - held.y) < 4) return;
    held.moved = true; box.classList.add('held');
    const { w, h } = size();
    put(Math.max(0, Math.min(innerWidth - w, e.clientX - held.dx)), Math.max(0, Math.min(innerHeight - h, e.clientY - held.dy)));
  });
  const drop = () => {
    if (!held) return;
    if (held.moved) {
      const { w, h } = size(), x = parseFloat(box.style.left), y = parseFloat(box.style.top), d = dock();
      place = home() && Math.hypot(x - d.x, y - d.y) < w * .3 ? null : { x: x / Math.max(1, innerWidth - w), y: y / Math.max(1, innerHeight - h) };
      keep();
    }
    held = null; box.classList.remove('held'); show();
  };
  box.addEventListener('pointerup', drop); box.addEventListener('pointercancel', drop);
  addEventListener('resize', show);
  new MutationObserver(show).observe(document.body, { attributes: true, attributeFilter: ['data-theme'] });
  new MutationObserver(show).observe(app, { attributes: true, attributeFilter: ['hidden'] });
  show();
})();
