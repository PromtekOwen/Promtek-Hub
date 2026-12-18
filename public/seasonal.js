// The home page's coloured area through the holidays: snow falling onto a shelf of snow along its bottom edge
// from 15 to 29 December, then fireworks from 30 December to 3 January. Every year, by the date in the UK.
// Nothing moves for people who've asked their device for less motion (the snow shelf still shows in December).

const londonToday = () => {
  const [m, d] = new Date().toLocaleDateString('en-GB', { timeZone: 'Europe/London', month: 'numeric', day: 'numeric' }).split('/').map(Number).reverse();
  return { m, d };
};

// ?season=snow or ?season=fireworks in the address shows either at any time of year.
export function seasonNow(date) {
  const ask = new URLSearchParams(location.search).get('season');
  if (!date && (ask === 'snow' || ask === 'fireworks')) return ask;
  const { m, d } = date || londonToday();
  if (m === 12 && d >= 15 && d <= 29) return 'snow';
  if ((m === 12 && d >= 30) || (m === 1 && d <= 3)) return 'fireworks';
  return null;
}

const calm = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

let state = null;

function stop() {
  if (!state) return;
  cancelAnimationFrame(state.frame);
  state.ro?.disconnect();
  document.removeEventListener('visibilitychange', state.onVis);
  state.canvas?.remove();
  state.shelf?.remove();
  state.top.classList.remove('season-on', 'season-snow', 'season-fireworks');
  state = null;
}

// A wavy drift of snow, drawn once to the width of the area, with a few lumps and a soft shadow.
function shelfSvg(width) {
  const h = 22, step = 38;
  let path = `M0 ${h} L0 10`;
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let x = 0; x <= width + step; x += step) {
    const peak = 3 + rnd() * 6;
    path += ` Q${x + step / 2} ${peak} ${x + step} ${8 + rnd() * 4}`;
  }
  path += ` L${width + step} ${h} Z`;
  return `<svg viewBox="0 0 ${width} ${h}" preserveAspectRatio="none" aria-hidden="true" focusable="false">
    <path d="${path}" fill="rgba(0,0,0,.12)" transform="translate(0 2)"/>
    <path d="${path}" fill="#fff"/>
    <path d="${path}" fill="url(#season-shade)"/>
    <defs><linearGradient id="season-shade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#cfe3f2" stop-opacity=".9"/></linearGradient></defs>
  </svg>`;
}

function sizeCanvas(s) {
  const r = s.top.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  s.w = Math.max(1, r.width); s.h = Math.max(1, r.height);
  s.canvas.width = Math.round(s.w * dpr); s.canvas.height = Math.round(s.h * dpr);
  s.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (s.shelf) s.shelf.innerHTML = shelfSvg(Math.round(s.w));
}

// Snow: flakes of a few sizes drift down and sway, settling into the shelf at the bottom.
function snowFrame(s, dt) {
  const { ctx, w, h } = s;
  const target = Math.round(Math.min(140, w / 9));
  while (s.flakes.length < target) s.flakes.push(newFlake(w, h, s.flakes.length < target / 2));
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#fff';
  const ground = h - 12;
  for (const f of s.flakes) {
    f.t += dt;
    f.y += f.vy * dt;
    f.x += (f.vx + Math.sin(f.t * f.sway + f.phase) * 14) * dt;
    if (f.x < -5) f.x = w + 5; else if (f.x > w + 5) f.x = -5;
    if (f.y > ground + f.r) Object.assign(f, newFlake(w, h, false));
    ctx.globalAlpha = f.a;
    ctx.beginPath();
    ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}
function newFlake(w, h, anywhere) {
  const r = 0.8 + Math.random() * Math.random() * 2.8;
  return { x: Math.random() * w, y: anywhere ? Math.random() * h : -5 - Math.random() * 40, r, vy: 14 + r * 11 + Math.random() * 8,
    vx: -4 + Math.random() * 8, sway: 0.6 + Math.random() * 1.2, phase: Math.random() * 6.3, t: 0, a: 0.55 + Math.random() * 0.45 };
}

// Fireworks: now and then a rocket climbs from the bottom and bursts into a ring of sparks that fall and fade.
const COLOURS = ['#ffd166', '#ff6b6b', '#7bdff2', '#b8f2a2', '#f4a6ff', '#ffb347', '#9ab8ff'];
function fireworksFrame(s, dt) {
  const { ctx, w, h } = s;
  s.next -= dt;
  if (s.next <= 0 && s.rockets.length < 4) {
    s.next = 0.55 + Math.random() * 1.1;
    s.rockets.push({ x: w * (0.1 + Math.random() * 0.8), y: h + 4, vx: (Math.random() - 0.5) * 40, vy: -(h * 1.25 + Math.random() * h * 0.35),
      top: h * (0.16 + Math.random() * 0.34), colour: COLOURS[Math.floor(Math.random() * COLOURS.length)], trail: [] });
  }
  ctx.clearRect(0, 0, w, h);
  ctx.lineCap = 'round';
  s.rockets = s.rockets.filter((r) => {
    r.trail.push([r.x, r.y]); if (r.trail.length > 8) r.trail.shift();
    r.x += r.vx * dt; r.y += r.vy * dt; r.vy *= 1 - dt * 0.9;
    for (let i = 1; i < r.trail.length; i++) {
      ctx.strokeStyle = `rgba(255,236,190,${(i / r.trail.length) * 0.6})`; ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.moveTo(...r.trail[i - 1]); ctx.lineTo(...r.trail[i]); ctx.stroke();
    }
    ctx.fillStyle = '#fff6dc'; ctx.beginPath(); ctx.arc(r.x, r.y, 1.8, 0, Math.PI * 2); ctx.fill();
    if (r.y > r.top && r.vy < -40) return true;
    const n = 56 + Math.floor(Math.random() * 28);
    const speed = Math.min(w * 0.45, h * 1.2) * (0.42 + Math.random() * 0.2);
    const second = Math.random() < 0.35 ? COLOURS[Math.floor(Math.random() * COLOURS.length)] : null;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + Math.random() * 0.15;
      const v = speed * (0.8 + Math.random() * 0.25);
      s.sparks.push({ x: r.x, y: r.y, px: r.x, py: r.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 1, fade: 0.5 + Math.random() * 0.3,
        colour: second && i % 2 ? second : r.colour, twinkle: Math.random() < 0.3 });
    }
    s.flashes.push({ x: r.x, y: r.y, r: speed * 0.5, life: 1, colour: r.colour });
    return false;
  });
  s.flashes = s.flashes.filter((f) => {
    f.life -= dt * 4;
    if (f.life <= 0) return false;
    const g = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, f.r);
    g.addColorStop(0, `rgba(255,255,255,${0.35 * f.life})`); g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2); ctx.fill();
    return true;
  });
  s.sparks = s.sparks.filter((p) => {
    p.px = p.x; p.py = p.y;
    p.vx *= 1 - dt * 1.25; p.vy = p.vy * (1 - dt * 1.25) + 55 * dt;
    p.x += p.vx * dt; p.y += p.vy * dt; p.life -= dt * p.fade;
    if (p.life <= 0) return false;
    const a = Math.max(0, p.life) * (p.twinkle && Math.random() < 0.35 ? 0.3 : 1);
    ctx.globalAlpha = a;
    ctx.strokeStyle = p.colour; ctx.lineWidth = 2.4;
    ctx.beginPath(); ctx.moveTo(p.px - (p.x - p.px) * 2.5, p.py - (p.y - p.py) * 2.5); ctx.lineTo(p.x, p.y); ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.globalAlpha = a * 0.8; ctx.beginPath(); ctx.arc(p.x, p.y, 1.1, 0, Math.PI * 2); ctx.fill();
    return true;
  });
  ctx.globalAlpha = 1;
}

export function season(onHome) {
  const kind = onHome ? seasonNow() : null;
  if (state && state.kind === kind) return;
  stop();
  if (!kind) return;
  const top = document.querySelector('.top');
  if (!top) return;
  const s = state = { kind, top, flakes: [], rockets: [], sparks: [], flashes: [], next: 0.3, last: 0, frame: 0 };
  top.classList.add('season-on', `season-${kind}`);
  if (kind === 'snow') {
    s.shelf = document.createElement('div');
    s.shelf.className = 'season-shelf';
    top.appendChild(s.shelf);
  }
  if (calm()) {
    if (s.shelf) s.shelf.innerHTML = shelfSvg(Math.round(top.getBoundingClientRect().width || 1200));
    return;
  }
  s.canvas = document.createElement('canvas');
  s.canvas.className = 'season-canvas';
  s.canvas.setAttribute('aria-hidden', 'true');
  top.insertBefore(s.canvas, top.firstChild);
  s.ctx = s.canvas.getContext('2d');
  sizeCanvas(s);
  s.ro = new ResizeObserver(() => sizeCanvas(s));
  s.ro.observe(top);
  const tick = (now) => {
    if (state !== s) return;
    const dt = Math.min(0.05, s.last ? (now - s.last) / 1000 : 0.016);
    s.last = now;
    if (kind === 'snow') snowFrame(s, dt); else fireworksFrame(s, dt);
    s.frame = requestAnimationFrame(tick);
  };
  s.onVis = () => {
    cancelAnimationFrame(s.frame);
    s.last = 0;
    if (!document.hidden && state === s) s.frame = requestAnimationFrame(tick);
  };
  document.addEventListener('visibilitychange', s.onVis);
  s.frame = requestAnimationFrame(tick);
}
