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
