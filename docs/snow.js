/* Home page snow you can play with.
   - drag on any snow to scoop a snowball; roll it through snow to make it bigger
   - let go to drop or throw it; throw it hard and it bursts
   - set a ball on top of another and it sticks. Three in a stack = snowman
   - double-click a ball to smash it
   - let go of a ball inside the portable box and it stays there, travelling with the box to every page */
(() => {
  const canvas = document.createElement('canvas'); canvas.id = 'snow'; canvas.setAttribute('aria-hidden', 'true');
  const behind = document.createElement('canvas'); behind.id = 'snow-behind'; behind.setAttribute('aria-hidden', 'true');   // under the box: its glass and frame cover this
  document.body.append(behind, canvas);
  const front = canvas.getContext('2d'), back = behind.getContext('2d');
  let ctx = front;                                    // whichever layer is being drawn on
  const hint = document.createElement('div'); hint.className = 'snow-hint'; hint.textContent = '❄ drag the snow to make snowballs'; hint.hidden = true;
  document.body.append(hint);

  const STEP = 6, GRAVITY = 1500, MAX_R = 46, MAX_BALLS = 30;
  // where snow lies: an element, how far down its picture the box really starts, side inset, snow depth
  const PLACES = [
    { sel: 'header.sticky', top: 0, inset: .005, depth: 11 },
    { sel: '#v-home .hm-greet', top: 0, inset: .005, depth: 13 },
    { sel: '#no-snow-on-the-search-bar', top: 0, inset: 0, depth: 9 },   // (kept so shared snowballs still know which box is which)
    { sel: '#v-home .hm-stats', top: 0, inset: .03, depth: 9 },
    { floor: true, depth: 26 },
    // the side shelves hold snowballs but gather no snow of their own (added last so shared balls keep their numbering)
    ...[1, 2, 3].map((n) => ({ sel: '#v-home .hm-shelf-' + n, top: 0, inset: 0, depth: 0, shelf: true })),
  ];
  const surfaces = PLACES.map((p) => ({ ...p, h: [], x0: 0, x1: 0, y: -999 }));
  let balls = [], bits = [], held = null, on = false, last = 0;
  const session = Math.random().toString(36).slice(2), shared = new Set();   // shared = balls the other person knows about

  const lump = (s, i) => s.depth * (.75 + .25 * Math.sin(i * .37 + s.depth) + .12 * Math.sin(i * 1.13));   // how deep column i wants to be

  function measure() {
    for (const s of surfaces) {
      if (s.floor) { s.x0 = 0; s.x1 = innerWidth; s.y = innerHeight; }
      else {
        const el = document.querySelector(s.sel), r = el?.getBoundingClientRect();
        if (!r || !r.width) { s.y = -999; s.x1 = s.x0 = 0; continue; }
        s.x0 = r.left + r.width * s.inset; s.x1 = r.right - r.width * (s.right ?? s.inset); s.y = r.top + r.height * s.top;
      }
      const n = Math.max(0, Math.ceil((s.x1 - s.x0) / STEP) + 1);
      while (s.h.length < n) s.h.push(0);
      s.h.length = n;
    }
  }
  function resize() {
    const k = Math.min(devicePixelRatio || 1, 2);
    for (const c of [canvas, behind]) {
      c.width = innerWidth * k; c.height = innerHeight * k; c.style.width = innerWidth + 'px'; c.style.height = innerHeight + 'px';
      c.getContext('2d').setTransform(k, 0, 0, k, 0, 0);
    }
    balls.forEach((b) => { b.x = Math.min(b.x, innerWidth - b.r); b.rest = false; if (b.net && !b.dirty) b.place = true; });
  }

  const depthAt = (s, x) => (x < s.x0 || x > s.x1 ? 0 : s.h[Math.round((x - s.x0) / STEP)] || 0);
  const snowUnder = (x, y) => surfaces.find((s) => { const d = depthAt(s, x); return d > 2 && y > s.y - d - 10 && y < s.y + 6; });
  const ballAt = (x, y) => [...balls].reverse().find((b) => Math.hypot(b.x - x, b.y - y) < b.r + 5);

  // a ball touching snow picks it up and grows
  function gather(b) {
    for (const s of surfaces) {
      if (b.y + b.r < s.y - s.depth - 4 || b.y - b.r > s.y + 6) continue;
      const from = Math.max(0, Math.floor((b.x - b.r * .8 - s.x0) / STEP)), to = Math.min(s.h.length - 1, Math.ceil((b.x + b.r * .8 - s.x0) / STEP));
      for (let i = from; i <= to; i++) {
        const take = Math.min(s.h[i], 1.6);
        if (take <= 0 || b.r >= MAX_R) continue;
        s.h[i] -= take; b.r = Math.min(MAX_R, b.r + take * .09 * (14 / b.r));
      }
    }
  }
  function burst(x, y, r) {
    for (let i = 0; i < Math.min(40, r * 1.4); i++) {
      const a = Math.random() * Math.PI * 2, v = 60 + Math.random() * 260;
      bits.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 120, r: 1.5 + Math.random() * r * .16, life: .5 + Math.random() * .5 });
    }
  }
  /* ---------- the portable box: a caught ball is remembered by where it sits inside the box ---------- */
  const boxEl = document.getElementById('pbox');
  const rootOf = (b) => { while (b.on) b = b.on; return b; };
  const inBox = (b) => !!rootOf(b).boxed;
  function boxRect() {
    const r = boxEl && !boxEl.hidden && boxEl.getBoundingClientRect();
    return r && r.width ? { x: r.left, y: r.top, w: r.width, l: r.left + r.width * .075, rt: r.right - r.width * .075, t: r.top, b: r.bottom - r.height * .12, sink: r.height * .07   /* inner edges of the frame, and how far snow may tuck behind it */ } : null;
  }
  const shown = (b, R) => (inBox(b) ? !!R : on && !b.place);
  function carry(R) {                              // the box moved or changed size: everything inside goes with it
    if (!R) return;
    for (const b of balls) {
      if (!inBox(b)) continue;
      const k = R.w / (b.boxW || R.w);
      if (k !== 1) { b.r *= k; if (b.on) { b.dx *= k; b.dy *= k; } }
      b.boxW = R.w;
      if (b.boxed && b !== held) { b.x = R.x + b.boxed.x * R.w; b.y = R.y + b.boxed.y * R.w; }
    }
    for (const b of [...balls].sort((p, q) => height(p) - height(q))) if (b.on && b !== held && inBox(b)) { b.x = b.on.x + b.dx; b.y = b.on.y + b.dy; }
  }
  const keepInside = (b, R) => {
    const tuck = Math.min(b.r * .4, R.sink), side = b.r - tuck;        // each ball sits a little behind the frame, never all of it
    b.x = side * 2 > R.rt - R.l ? (R.l + R.rt) / 2 : Math.max(R.l + side, Math.min(R.rt - side, b.x));
    if (b.y + side > R.b) { b.y = R.b - side; b.vy = b.vy > 220 ? -b.vy * .2 : 0; }
    b.boxed = { x: (b.x - R.x) / R.w, y: (b.y - R.y) / R.w };
  };
  let savedBox = '';
  function saveBox() {
    const round = (v) => Math.round(v * 1000) / 1000;
    const list = balls.filter((b) => b !== held && inBox(b) && b.boxW).sort((p, q) => height(p) - height(q)).map((b) => (b.on
      ? { id: b.id, r: round(b.r / b.boxW), on: b.on.id, dx: round(b.dx / b.boxW), dy: round(b.dy / b.boxW), hair: b.hair }
      : { id: b.id, r: round(b.r / b.boxW), x: round(b.boxed.x), y: round(b.boxed.y), hair: b.hair }));
    const text = JSON.stringify(list);
    if (text === savedBox || balls.some((b) => b.boxW === 1)) return;
    savedBox = text; try { localStorage.setItem('pp-boxsnow', text); } catch {}
  }
  function loadBox() {                             // sizes are kept in box widths (boxW = 1) until the box is on screen
    let list = []; try { list = JSON.parse(localStorage.getItem('pp-boxsnow')) || []; } catch {}
    for (const n of list) {
      const p = n.on && balls.find((o) => o.id === n.on);
      if (n.on && !p) continue;
      balls.push({ id: n.id, x: -999, y: -999, r: n.r, vx: 0, vy: 0, on: p || null, dx: n.dx, dy: n.dy, boxed: p ? null : { x: n.x, y: n.y }, boxW: 1, hair: n.hair, wasBoxed: true, rest: false, dirty: false, quiet: 0 });
    }
  }

  function drop(b) {
    balls = balls.filter((o) => o !== b);
    balls.forEach((o) => { if (o.on === b) o.on = null; if (o.net?.on === b.id) o.place = false; });
  }
  function smash(b) {
    drop(b); burst(b.x, b.y, b.r);
    if (shared.delete(b.id)) window.snowSend?.({ id: b.id, by: session, del: 1 });
  }
  function add(x, y, r) {
    const b = { id: session + Math.random().toString(36).slice(2, 8), x, y, r, vx: 0, vy: 0, on: null, rest: false, dirty: true, quiet: 0 };
    balls.push(b);
    if (balls.length > MAX_BALLS) smash(balls.find((o) => !inBox(o)) || balls[0]);
    return b;
  }

  /* ---------- sharing: a ball is sent once it comes to rest. Places are stored relative to the boxes, so any screen size works ---------- */
  const unit = () => (surfaces[0].x1 - surfaces[0].x0) || innerWidth;
  const ground = (s, x) => s.y - (s.floor ? depthAt(s, x) * .45 : 2);
  function pack(b) {
    if (isHead(b)) pickHair(b);                 // decided before sending, so both screens show the same one
    const u = unit(), m = { id: b.id, by: session, r: b.r / u, hair: b.hair };
    if (b.on) return { ...m, on: b.on.id, dx: b.dx / u, dy: b.dy / u };
    const k = surfaces.findIndex((s) => b.x >= s.x0 && b.x <= s.x1 && Math.abs(b.y + b.r - ground(s, b.x)) < 14);
    if (k < 0) return { ...m, x: b.x / innerWidth, y: b.y / innerHeight };
    const s = surfaces[k]; return { ...m, s: k, x: (b.x - s.x0) / (s.x1 - s.x0) };
  }
  function unpack(b) {                       // put a ball that came from the other screen where it belongs on this one
    const n = b.net, u = unit();
    b.r = Math.min(MAX_R, Math.max(5, n.r * u));
    if (n.on) {
      const p = balls.find((o) => o.id === n.on);
      if (!p || p.place) return;
      b.on = p; b.dx = n.dx * u; b.dy = n.dy * u; b.x = p.x + b.dx; b.y = p.y + b.dy;
    } else if (n.s != null) {
      const s = surfaces[n.s];
      if (!s || s.y < -900) return;
      b.on = null; b.x = s.x0 + n.x * (s.x1 - s.x0); b.y = ground(s, b.x) - b.r;
    } else { b.on = null; b.x = n.x * innerWidth; b.y = n.y * innerHeight; }
    b.vx = b.vy = 0; b.place = false;
  }
  window.snowApply = (m) => {
    if (m.by === session) return;                                      // my own echo
    let b = balls.find((o) => o.id === m.id);
    if (held && b === held) return;
    if (b && inBox(b)) return;                                         // it is in my box now
    if (m.del) { shared.delete(m.id); if (b) { drop(b); if (b.seen && on) burst(b.x, b.y, b.r); } return; }
    if (!b) { b = { id: m.id, x: 0, y: -999, r: 8, vx: 0, vy: 0, on: null, rest: false }; balls.push(b); if (balls.length > MAX_BALLS) drop(balls.find((o) => !inBox(o)) || balls[0]); }
    b.net = m; b.hair = m.hair || b.hair; b.place = true; b.dirty = false; shared.add(m.id);
  };
  function share(dt) {
    for (const b of balls) {
      if (inBox(b)) {                          // carried snow is yours alone: it leaves the other screen until you take it out
        if (shared.delete(b.id)) window.snowSend?.({ id: b.id, by: session, del: 1 });
        b.wasBoxed = true; b.dirty = false; b.place = false; b.net = null; continue;
      }
      if (b.wasBoxed) { b.wasBoxed = false; b.dirty = true; b.boxW = 0; b.quiet = b.age = 0; }
      if (!on || !b.dirty || b === held || b.place) continue;
      let root = b; while (root.on) root = root.on;
      b.age = (b.age || 0) + dt;
      b.quiet = root !== held && Math.hypot(root.vx, root.vy) < 30 ? b.quiet + dt : 0;
      if (b.quiet < .4 && b.age < 5) continue;
      if (b.on?.dirty) continue;                                       // the ball underneath goes first
      b.dirty = false; b.age = b.quiet = 0; b.net = pack(b); shared.add(b.id); window.snowSend?.(b.net);
    }
  }

  function step(dt, R) {
    if (on) balls.forEach((b) => { if (b.place) unpack(b); });
    carry(R);
    const scooping = boxEl?.classList.contains('held');       // the box itself is being moved
    if (on && R) for (const b of balls) {      // caught only when you let go of it inside, or move the box over it: never just by falling past
      const wanted = b.catchNow || scooping; b.catchNow = false;
      if (!wanted || b.boxed || b.on || b === held || b.place || b.x < R.l || b.x > R.rt || b.y < R.t || b.y > R.b) continue;
      b.boxed = { x: 0, y: 0 }; b.boxW = R.w; b.vx = 0; b.vy = Math.min(b.vy, 200); keepInside(b, R);
    }
    if (on) for (const s of surfaces) for (let i = 0; i < s.h.length; i++) {   // fresh snow settles back slowly
      const want = lump(s, i) * Math.min(1, Math.min(i, s.h.length - 1 - i) / 3 + .25);
      if (s.h[i] < want) s.h[i] = Math.min(want, s.h[i] + dt * (s.h[i] < want * .5 ? 2.2 : .8));
    }
    for (const b of balls) {
      if (b === held || b.place) continue;
      if (b.on) {                                             // stuck on another ball
        if (!balls.includes(b.on) || b.on === held) { b.on = null; b.rest = false; }
        else { b.x = b.on.x + b.dx; b.y = b.on.y + b.dy; b.vx = b.vy = 0; continue; }
      }
      if (b.boxed) {
        if (!R) continue;
        b.vy += GRAVITY * dt; b.x += b.vx * dt; b.y += b.vy * dt; b.vx *= Math.pow(.01, dt); keepInside(b, R); continue;
      }
      if (!on) continue;
      const wasBottom = b.y + b.r;
      b.vy += GRAVITY * dt; b.x += b.vx * dt; b.y += b.vy * dt;
      const speed = Math.hypot(b.vx, b.vy);
      if (b.x < b.r || b.x > innerWidth - b.r) { if (Math.abs(b.vx) > 1300) { smash(b); continue; } b.x = Math.max(b.r, Math.min(innerWidth - b.r, b.x)); b.vx *= -.4; }
      for (const s of surfaces) {                             // lands on boxes only when coming from above
        if (b.x < s.x0 || b.x > s.x1 || b.vy < 0) continue;
        const ground = s.y - (s.floor ? depthAt(s, b.x) * .45 : 2);
        if (b.y + b.r >= ground && wasBottom <= ground + (s.shelf ? b.r : 8)) {   // on a shelf: let go with the middle above it and it sits
          if (b.vy > 1500) { smash(b); break; }
          b.y = ground - b.r; b.vy = b.vy > 220 ? -b.vy * .22 : 0; b.vx *= Math.pow(.02, dt);
          if (speed > 60) gather(b);
        }
      }
    }
    for (let i = 0; i < balls.length; i++) for (let j = i + 1; j < balls.length; j++) {
      const a = balls[i], b = balls[j];
      if (a === held || b === held || a.on === b || b.on === a || a.place || b.place) continue;
      if (inBox(a) !== inBox(b) ? !on : inBox(a) ? !R : !on) continue;
      const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || .01, gap = a.r + b.r - d;
      if (gap <= 0) continue;
      if (a.dirty || b.dirty) a.dirty = b.dirty = true;                  // a ball I moved bumped into this one
      const top = a.y < b.y ? a : b, low = top === a ? b : a;
      if (!top.on && Math.abs(top.x - low.x) < low.r * .75 && Math.hypot(top.vx, top.vy) < 420) {   // snow sticks to snow
        top.on = low; top.boxed = null; if (inBox(low)) top.boxW = low.boxW; top.dx = (top.x - low.x) * .5; top.dy = -(top.r + low.r) * .86; continue;
      }
      const nx = dx / d, ny = dy / d, move = (o, k) => { if (!o.on) { o.x += nx * gap * k; o.y += ny * gap * k; o.vx += nx * gap * k * 8; o.vy += ny * gap * k * 4; } };
      move(a, -.5); move(b, .5);
      if (R) for (const o of [a, b]) if (o.boxed) keepInside(o, R);
    }
    bits = bits.filter((p) => (p.life -= dt) > 0);
    bits.forEach((p) => { p.vy += GRAVITY * .6 * dt; p.x += p.vx * dt; p.y += p.vy * dt; });
  }

  function drawSnow(s) {
    let i = 0;
    while (i < s.h.length) {
      if (s.h[i] <= 1) { i++; continue; }
      let j = i; while (j + 1 < s.h.length && s.h[j + 1] > 1) j++;
      const at = (k) => [Math.min(s.x1, s.x0 + k * STEP), s.y - s.h[k]];
      ctx.beginPath(); ctx.moveTo(at(i)[0] - 3, s.y + 3); ctx.lineTo(at(i)[0], at(i)[1]);
      for (let k = i; k < j; k++) { const [x, y] = at(k), [x2, y2] = at(k + 1); ctx.quadraticCurveTo(x, y, (x + x2) / 2, (y + y2) / 2); }
      ctx.lineTo(...at(j)); ctx.quadraticCurveTo(at(j)[0] + 5, s.y, at(j)[0] + 2, s.y + 3); ctx.closePath();
      ctx.fillStyle = '#fbfcff'; ctx.shadowColor = 'rgba(60,50,120,.4)'; ctx.shadowBlur = 4; ctx.shadowOffsetY = 2; ctx.fill(); ctx.shadowColor = 'transparent';
      i = j + 1;
    }
  }
  // hair pictures come from content/details; sizes are in head radii (centre of the picture across, top of the picture up from the middle of the head)
  const HAIR = { teto: { w: 3.75, top: -1.85 }, miku: { w: 5.3, top: -1.15 } }, hairImg = {};
  // snowmen take turns: whichever of the two there is less of, otherwise the other one from last time
  function pickHair(b) {
    const all = Object.keys(HAIR).filter((k) => window.snowHair?.[k]);
    if (!all.length) return null;
    if (b.hair) return all.includes(b.hair) ? b.hair : null;
    const count = (k) => balls.filter((o) => o !== b && o.hair === k && isHead(o)).length;
    let last = null; try { last = localStorage.getItem('pp-hair'); } catch {}
    b.hair = [...all].sort((x, y) => count(x) - count(y) || (x === last) - (y === last))[0];
    try { localStorage.setItem('pp-hair', b.hair); } catch {}
    return b.hair;
  }
  function drawHair(b) {
    const name = pickHair(b);
    if (!name) return;
    const im = (hairImg[name] ||= Object.assign(new Image(), { src: window.snowHair[name] }));
    if (!im.naturalWidth) return;
    const w = b.r * HAIR[name].w;
    ctx.drawImage(im, b.x - w / 2, b.y + b.r * HAIR[name].top, w, w * im.naturalHeight / im.naturalWidth);
  }
  const oval = (x, y, rx, ry, colour) => { ctx.beginPath(); ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2); ctx.fillStyle = colour; ctx.fill(); };
  function face(x, y, r) {                    // tall black eyes, pink cheeks, big happy mouth
    for (const side of [-1, 1]) {
      oval(x + side * r * .46, y + r * .08, r * .095, r * .2, '#141214');
      oval(x + side * r * .62, y + r * .39, r * .15, r * .08, 'rgba(214,128,143,.6)');
    }
    ctx.beginPath(); ctx.moveTo(x - r * .34, y + r * .43);
    ctx.quadraticCurveTo(x - r * .35, y + r * .37, x - r * .27, y + r * .37); ctx.lineTo(x + r * .27, y + r * .37);
    ctx.quadraticCurveTo(x + r * .35, y + r * .37, x + r * .34, y + r * .43);
    ctx.bezierCurveTo(x + r * .31, y + r * .85, x - r * .31, y + r * .85, x - r * .34, y + r * .43);
    ctx.fillStyle = '#ad757c'; ctx.fill();
  }
  const isHead = (b) => height(b) >= 3 && !balls.some((o) => o.on === b);
  const dot = (x, y, r, colour) => { ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fillStyle = colour; ctx.fill(); };
  const height = (b) => (b.on ? 1 + height(b.on) : 1);
  function drawBall(b) {
    const g = ctx.createRadialGradient(b.x - b.r * .35, b.y - b.r * .4, b.r * .1, b.x, b.y, b.r);
    g.addColorStop(0, '#ffffff'); g.addColorStop(.65, '#f6f8ff'); g.addColorStop(1, '#cdd4f0');
    ctx.shadowColor = 'rgba(60,50,120,.35)'; ctx.shadowBlur = 6; ctx.shadowOffsetY = 3; dot(b.x, b.y, b.r, g); ctx.shadowColor = 'transparent';
    const level = height(b), topmost = !balls.some((o) => o.on === b), r = b.r;
    if (level >= 3 && topmost) {                              // snowman face (the hair goes on after every ball is drawn)
      face(b.x, b.y, r);
    } else if (level === 2 && balls.some((o) => o.on === b && height(o) >= 3)) {
      for (const k of [-.3, .1, .5]) dot(b.x, b.y + r * k, r * .09, '#6a4dd4');
    }
  }
  let running = false;
  function wake() { if (running) return; running = true; canvas.hidden = behind.hidden = false; last = performance.now(); requestAnimationFrame(frame); }
  function frame(now) {
    if (!on && !balls.some(inBox)) { running = false; canvas.hidden = behind.hidden = true; return; }
    const dt = Math.max(0, Math.min(.033, (now - last) / 1000 || .016)); last = now;
    const R = boxRect();
    if (on) measure();
    step(dt, R); share(dt); saveBox();
    for (const layer of [back, front]) {             // all snow lies behind the box; only what is in your hand goes over it
      ctx = layer; ctx.clearRect(0, 0, innerWidth, innerHeight);
      const here = balls.filter((b) => shown(b, R) && (!!held && rootOf(b) === held) === (layer === front));
      if (layer === back && on) surfaces.forEach(drawSnow);
      here.forEach((b) => { b.seen = true; drawBall(b); });
      here.forEach((b) => { if (isHead(b)) drawHair(b); });
    }
    if (on) bits.forEach((p) => dot(p.x, p.y, p.r, `rgba(255,255,255,${Math.min(1, p.life * 2)})`));
    requestAnimationFrame(frame);
  }

  /* ---------- hands ---------- */
  const blocked = (t) => t.closest?.('[role="dialog"], .fixed.z-\\[90\\], #mcPanel, #mcBook, #mcStrip, .giftview, #trayBox, #paint, #music');
  const control = (t) => t.closest?.('button, input, textarea, select, a, summary, label, canvas, .mc-sign');
  const hit = (e) => {
    if (!on || blocked(e.target)) return null;          // Home only: elsewhere a drag moves the box and everything in it
    const b = ballAt(e.clientX, e.clientY);
    if (b && !inBox(b) && e.target.closest?.('#pbox')) return null;   // that ball is behind the box: you are grabbing the box
    if (b) return { ball: b };
    return !control(e.target) && snowUnder(e.clientX, e.clientY) ? { snow: true } : null;
  };
  let trail = [], swallow = false, lastTap = { b: null, t: 0 }, pressed = -1e9;
  addEventListener('dblclick', (e) => { if (e.timeStamp - pressed < 500) e.stopPropagation(); }, true);   // smashing a ball doesn't park the box
  addEventListener('pointerdown', (e) => {
    const h = hit(e);
    if (!h || e.button > 0) return;
    e.preventDefault(); e.stopPropagation(); pressed = e.timeStamp;      // the snow is picked up, not the box under it
    held = h.ball || add(e.clientX, e.clientY, 8);
    if (h.ball && lastTap.b === held && e.timeStamp - lastTap.t < 350) { smash(held); held = null; return; }
    lastTap = { b: held, t: e.timeStamp };
    held.on = null; held.boxed = null; held.vx = held.vy = 0; held.rest = false; held.dirty = true; held.place = false; held.quiet = held.age = 0;
    balls.forEach((o) => { if (o.on === held) o.dirty = true; });
    balls = [...balls.filter((b) => b !== held), held];       // draw it in front
    if (h.snow) gather(held);
    trail = [[e.clientX, e.clientY, e.timeStamp]]; swallow = true;
    document.body.classList.add('snow-held'); hint.hidden = true;
  }, true);
  addEventListener('pointermove', (e) => {
    if (!on) return;
    if (!held) { document.body.classList.toggle('snow-over', !!hit(e)); return; }
    const moved = Math.hypot(e.clientX - held.x, e.clientY - held.y);
    held.x = e.clientX; held.y = e.clientY;
    if (moved > 1) gather(held);
    trail.push([e.clientX, e.clientY, e.timeStamp]); trail = trail.filter((p) => e.timeStamp - p[2] < 90);
  }, true);
  const letGo = (e) => {
    if (!held) return;
    const first = trail[0], dt = Math.max(16, e.timeStamp - (first?.[2] ?? 0)) / 1000;
    held.vx = Math.max(-2400, Math.min(2400, (e.clientX - first[0]) / dt)); held.vy = Math.max(-2400, Math.min(2400, (e.clientY - first[1]) / dt));
    if (e.timeStamp - (trail.at(-1)?.[2] ?? 0) > 100) held.vx = held.vy = 0;   // your hand had stopped: set it down, don't throw it
    held.catchNow = true;
    held = null; document.body.classList.remove('snow-held');
    setTimeout(() => { swallow = false; }, 0);
  };
  addEventListener('pointerup', letGo, true); addEventListener('pointercancel', letGo, true);
  addEventListener('click', (e) => { if (swallow) { e.preventDefault(); e.stopPropagation(); } }, true);   // letting go of a ball never presses a button
  addEventListener('touchstart', (e) => { const t = e.touches[0]; if (hit({ target: e.target, clientX: t.clientX, clientY: t.clientY })) e.preventDefault(); }, { passive: false });
  addEventListener('resize', () => { if (on || running) resize(); });

  /* ---------- only on Home ---------- */
  let started = false;
  function theme() {
    const now = document.body.dataset.theme === 'home';
    if (now === on) return;
    on = now; held = null; document.body.classList.remove('snow-held', 'snow-over');
    hint.hidden = !on || started;
    if (!on) { if (balls.some(inBox)) wake(); return; }
    resize(); measure(); last = performance.now();
    balls.forEach((b) => { if (b.net && !b.dirty) b.place = true; });
    if (!started) surfaces.forEach((s) => { s.h = s.h.map((_, i) => lump(s, i) * .7); });
    wake();
    setTimeout(() => { hint.hidden = true; started = true; }, 7000);
  }
  loadBox();
  (window.snowInbox || []).splice(0).forEach(window.snowApply);
  new MutationObserver(theme).observe(document.body, { attributes: true, attributeFilter: ['data-theme'] });
  theme();
  if (balls.length) { resize(); wake(); }
})();
