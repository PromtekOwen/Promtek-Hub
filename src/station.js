// The workshop station: the shared tablet account opened on the workshop PC. With nobody signed in
// to it, it shows the stock board and prints the labels anyone sends to the workshop printer: they
// go into a queue here, and the station picks them up and prints them through the PC's own printer.
import { getState, setState } from './sync.js';
import * as S from './stock.js';

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const nowIso = () => new Date().toISOString();
// The station counts as on while it's checked the queue in the last minute and a half.
const ONLINE_MS = 90_000;
// A job claimed but not reported back on within two minutes goes back in the queue.
const CLAIM_MS = 120_000;
export const DEFAULT_SIZE = { across: 44, length: 97 };

export const STATION_VIEWER = { accountId: 'station', email: 'station', employee: { name: 'Workshop station' }, isAdmin: false, can: {}, tiles: { stock: true } };

// The labels' size: across the roll and along it, in mm.
export async function labelSize(env) {
  try {
    const v = JSON.parse((await getState(env, 'stock_label_size')) || 'null');
    if (v && v.across > 0 && v.length > 0) return { across: Number(v.across), length: Number(v.length), shiftX: Number(v.shiftX) || 0, shiftY: Number(v.shiftY) || 0, scale: Number(v.scale) || 100 };
  } catch { /* the default */ }
  return { ...DEFAULT_SIZE };
}
export async function setLabelSize(env, { across, length, shiftX = 0, shiftY = 0, scale = 100 }) {
  const a = Number(across); const l = Number(length);
  if (!(a >= 15 && a <= 120) || !(l >= 15 && l <= 300)) throw bad('Give the label\'s width across the roll and its length, in mm.');
  const sx = Number(shiftX) || 0; const sy = Number(shiftY) || 0; const k = Number(scale) || 100;
  if (Math.abs(sx) > 30 || Math.abs(sy) > 30) throw bad('Move the print by no more than 30 mm.');
  if (!(k >= 50 && k <= 200)) throw bad('Give its size as 50 to 200%.');
  const r1 = (v) => Math.round(v * 10) / 10;
  await setState(env, 'stock_label_size', JSON.stringify({ across: r1(a), length: r1(l), shiftX: r1(sx), shiftY: r1(sy), scale: r1(k) }));
  return labelSize(env);
}

export async function stationSeen(env) {
  const at = Date.parse((await getState(env, 'stock_station_seen')) || '');
  return { at: Number.isFinite(at) ? new Date(at).toISOString() : null, online: Number.isFinite(at) && Date.now() - at < ONLINE_MS };
}

// ---------- sending labels to the printer ----------

// Labels into the queue, when the station is on; otherwise the sender gets the PDF.
export async function sendLabels(env, viewer, sel) {
  const seen = await stationSeen(env);
  const { labels } = await S.labels(env, viewer, sel);
  if (!labels.length) throw bad('Tick what to print first.');
  if (!seen.online) return { queued: false, station: false, labels, size: await labelSize(env) };
  const kind = [sel.locations && 'locations', sel.items && 'items', sel.units && 'stock'].filter(Boolean).join(', ') || null;
  const row = await env.DB.prepare('INSERT INTO stock_print_jobs (labels, count, kind, status, requested_by, requested_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id')
    .bind(JSON.stringify(labels), labels.length, kind, 'queued', viewer.accountId || viewer.email || null, viewer.employee?.name || viewer.email || null, nowIso()).first();
  return { queued: true, id: row.id, count: labels.length, station: true };
}

export async function jobStatus(env, viewer, id) {
  const j = await env.DB.prepare('SELECT id, status, count, error, created_at, done_at FROM stock_print_jobs WHERE id = ?').bind(Number(id)).first();
  if (!j) throw bad('That print has gone.', 404);
  const ahead = j.status === 'queued' ? (await env.DB.prepare("SELECT COUNT(*) AS n FROM stock_print_jobs WHERE status IN ('queued', 'printing') AND id < ?").bind(j.id).first())?.n || 0 : 0;
  return { ...j, ahead, station: await stationSeen(env) };
}

// ---------- the station itself ----------

// What's waiting to print, claimed so it prints once; and the station marked as on.
export async function claim(env) {
  await setState(env, 'stock_station_seen', nowIso());
  const stale = new Date(Date.now() - CLAIM_MS).toISOString();
  await env.DB.prepare("UPDATE stock_print_jobs SET status = 'queued', claimed_at = NULL WHERE status = 'printing' AND claimed_at < ?").bind(stale).run();
  const jobs = (await env.DB.prepare("SELECT * FROM stock_print_jobs WHERE status = 'queued' ORDER BY id LIMIT 5").all()).results || [];
  if (!jobs.length) return { jobs: [], size: await labelSize(env) };
  const at = nowIso();
  await env.DB.batch(jobs.map((j) => env.DB.prepare("UPDATE stock_print_jobs SET status = 'printing', claimed_at = ? WHERE id = ? AND status = 'queued'").bind(at, j.id)));
  return { jobs: jobs.map((j) => ({ id: j.id, labels: JSON.parse(j.labels || '[]'), count: j.count, kind: j.kind, from: j.requested_name })), size: await labelSize(env) };
}

export async function done(env, { id, ok = true, error = null }) {
  await env.DB.prepare('UPDATE stock_print_jobs SET status = ?, done_at = ?, error = ? WHERE id = ?').bind(ok ? 'printed' : 'failed', nowIso(), ok ? null : String(error || 'It didn\'t print.').slice(0, 300), Number(id)).run();
  return { ok: true };
}

// A test label, from the station or from settings.
export async function testLabel(env, viewer) {
  const z = await labelSize(env);
  const labels = [{ code: 'TEST-1', title: 'Test label: the frame sits 1 mm inside the edge', frame: true, lines: [`${z.across} × ${z.length} mm`, z.shiftX || z.shiftY || z.scale !== 100 ? `moved ${z.shiftX} right, ${z.shiftY} down, ${z.scale}%` : '', new Date().toLocaleDateString('en-GB')] }];
  const row = await env.DB.prepare('INSERT INTO stock_print_jobs (labels, count, kind, status, requested_by, requested_name, created_at) VALUES (?, 1, ?, ?, ?, ?, ?) RETURNING id')
    .bind(JSON.stringify(labels), 'test', 'queued', viewer.accountId || viewer.email || null, viewer.employee?.name || viewer.email || null, nowIso()).first();
  return { queued: true, id: row.id, station: await stationSeen(env) };
}

// The board: the stock dashboard, recent movements and the printer's queue.
export async function board(env) {
  const dash = await S.dashboard(env, STATION_VIEWER);
  const moves = (await env.DB.prepare(`SELECT m.at, m.action, m.qty, m.order_key, m.name AS person, i.name AS item, l.code AS location FROM stock_moves m LEFT JOIN stock_items i ON i.id = m.item_id
    LEFT JOIN stock_locations l ON l.id = COALESCE(m.to_location, m.from_location) ORDER BY m.at DESC LIMIT 12`).all().catch(() => ({ results: [] }))).results || [];
  const queue = (await env.DB.prepare("SELECT id, status, count, kind, requested_name, created_at, done_at, error FROM stock_print_jobs WHERE status IN ('queued', 'printing') OR created_at > ? ORDER BY id DESC LIMIT 8")
    .bind(new Date(Date.now() - 8 * 3600_000).toISOString()).all()).results || [];
  return { ...S.forViewer(STATION_VIEWER, dash), moves, queue, size: await labelSize(env), at: nowIso(), jiraBaseUrl: env.JIRA_BASE_URL || null };
}

export async function lookup(env, code) {
  return S.forViewer(STATION_VIEWER, await S.lookup(env, STATION_VIEWER, code));
}

// The station's own requests: no person signed in, nothing but these.
export async function route(env, request, url) {
  const p = url.pathname;
  const body = request.method === 'POST' ? await request.json().catch(() => ({})) : {};
  if (p === '/api/station/board' && request.method === 'GET') return board(env);
  if (p === '/api/station/claim' && request.method === 'POST') return claim(env);
  if (p === '/api/station/done' && request.method === 'POST') return done(env, body);
  if (p === '/api/station/lookup' && request.method === 'GET') return lookup(env, url.searchParams.get('code'));
  if (p === '/api/station/test' && request.method === 'POST') return testLabel(env, STATION_VIEWER);
  // Who's using the station's Stock: everyone who works here, as on the tablet.
  if (p === '/api/station/people' && request.method === 'GET') return { people: (await (await import('./tablet.js')).people(env)).people.map(({ id, name, avatar }) => ({ id, name, avatar })) };
  throw bad('Not found.', 404);
}
