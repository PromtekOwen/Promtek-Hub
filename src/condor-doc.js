// The Condor Products document as the Condor team keep it in the Condor tile: their changes to the hub's
// copy of the document (public/condor/condor-products.docx) — sections moved, added or taken out, text,
// lists, tables and pictures changed — and the product range in its Condor Ecosystem table. The document
// itself is put together in the browser (public/condor-doc.js); the hub keeps the changes and the pictures.
import * as Audit from './audit.js';
import { canTile } from './permissions.js';
import { MARKS, DEFAULT_TIERS } from '../public/condor-products.js';

const refuse = (message, status = 400) => Object.assign(new Error(message), { status });
const mustEdit = (viewer) => { if (!canTile(viewer, 'condor')) throw refuse('Only the Condor team can change the Condor Products document.', 403); };
const MAX_MODEL = 600_000;
const MAX_PICTURE = 1_400_000;      // bytes, as kept (D1 keeps a row to 2 MB)
const TYPES = { 'image/png': 'png', 'image/jpeg': 'jpeg' };

async function row(env) {
  try { return await env.DB.prepare('SELECT * FROM condor_doc WHERE id = 1').first(); }
  catch (err) { if (/no such table/i.test(err.message)) return null; throw err; }
}
const parse = (v) => { try { return JSON.parse(v || 'null'); } catch { return null; } };

// The product range kept with the document, for the customers' columns ({ tiers, rows } or null).
export async function productsConfig(env) {
  const r = await row(env);
  return parse(r?.model)?.products || null;
}

export async function get(env) {
  const r = await row(env);
  let media = [];
  try { media = (await env.DB.prepare('SELECT id, name, mime, width, height, added_at FROM condor_doc_media ORDER BY added_at').all()).results; } catch { /* none yet */ }
  return { model: parse(r?.model), version: r?.version || 0, updated_at: r?.updated_at || null, updated_by: r?.updated_by || null, media };
}

export async function media(env, id) {
  const m = await env.DB.prepare('SELECT mime, data FROM condor_doc_media WHERE id = ?').bind(String(id || '')).first().catch(() => null);
  if (!m) throw refuse('That picture isn\'t here.', 404);
  const bin = Uint8Array.from(atob(m.data), (c) => c.charCodeAt(0));
  return new Response(bin, { headers: { 'content-type': m.mime, 'cache-control': 'private, max-age=31536000, immutable' } });
}

// The product range, checked: the four tiers keep their ids (their names can change); each row has an
// id, a label and a mark for each tier (or users for each).
function cleanProducts(p) {
  if (!p) return null;
  const tiers = DEFAULT_TIERS.map((d) => {
    const t = (Array.isArray(p.tiers) ? p.tiers : []).find((x) => x?.id === d.id) || d;
    return { id: d.id, name: String(t.name || d.name).trim().slice(0, 60) || d.name, short: String(t.short || d.short).trim().slice(0, 30) || d.short };
  });
  const seen = new Set();
  const rows = (Array.isArray(p.rows) ? p.rows : []).slice(0, 60).map((r) => {
    const id = String(r?.id || '').replace(/[^a-z0-9_]/gi, '').slice(0, 40);
    if (!id || seen.has(id)) throw refuse('Each row of the Condor Ecosystem table needs its own id.');
    seen.add(id);
    const label = String(r.label || '').trim().slice(0, 300);
    if (!label) throw refuse('Each row of the Condor Ecosystem table needs a name.');
    const out = { id, label };
    if (Number.isInteger(r.src)) out.src = r.src;
    if (r.users) out.users = Object.fromEntries(tiers.map((t) => [t.id, Math.max(0, Math.round(Number(r.users[t.id]) || 0))]));
    else {
      out.marks = Object.fromEntries(tiers.map((t) => [t.id, MARKS[r.marks?.[t.id]] ? r.marks[t.id] : 'n']));
      if (r.addon) out.addon = true;
      if (r.hosting === 'cloud' || r.hosting === 'onprem') out.hosting = r.hosting;
    }
    return out;
  });
  if (!rows.length) throw refuse('Keep at least one row in the Condor Ecosystem table.');
  return { tiers, rows };
}

export async function save(env, viewer, input) {
  mustEdit(viewer);
  const model = input?.model;
  if (!model || typeof model !== 'object' || !Array.isArray(model.blocks)) throw refuse('That isn\'t a Condor Products document the hub can keep.');
  model.products = cleanProducts(model.products);
  const text = JSON.stringify(model);
  if (text.length > MAX_MODEL) throw refuse('The document has grown too big for the hub to keep. Take something out and save again.');
  const now = await row(env);
  const base = Number(input.base) || 0;
  if ((now?.version || 0) !== base) throw refuse(`${now?.updated_by || 'Someone'} saved the document while you were changing it. Open it again to see their changes, then make yours.`, 409);
  const at = new Date().toISOString(), who = viewer?.employee?.name || viewer?.email || null;
  await env.DB.prepare(`INSERT INTO condor_doc (id, model, version, updated_at, updated_by) VALUES (1, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET model = excluded.model, version = excluded.version, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
    .bind(text, base + 1, at, who).run();
  await Audit.record(env, viewer, { area: 'Condor', action: 'Changed the Condor Products document', note: input.note ? String(input.note).slice(0, 300) : null });
  return { version: base + 1, updated_at: at, updated_by: who, products: model.products };
}

// Back to the document as the hub has it, with the product range as it started.
export async function reset(env, viewer) {
  mustEdit(viewer);
  await env.DB.prepare('DELETE FROM condor_doc WHERE id = 1').run();
  await Audit.record(env, viewer, { area: 'Condor', action: 'Put the Condor Products document back as it started' });
  return { version: 0 };
}

export async function addMedia(env, viewer, input) {
  mustEdit(viewer);
  const mime = String(input?.mime || '');
  if (!TYPES[mime]) throw refuse('Pictures need to be PNG or JPEG.');
  const data = String(input.data || '').replace(/^data:[^,]*,/, '');
  if (!data || !/^[A-Za-z0-9+/=]+$/.test(data)) throw refuse('That picture couldn\'t be read.');
  if (data.length * 0.75 > MAX_PICTURE) throw refuse('That picture is too big. Use one under 1.4 MB.');
  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  await env.DB.prepare('INSERT INTO condor_doc_media (id, name, mime, data, width, height, added_by, added_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, String(input.name || 'Picture').slice(0, 120), mime, data, Math.round(Number(input.width)) || null, Math.round(Number(input.height)) || null,
      viewer?.employee?.name || viewer?.email || null, new Date().toISOString()).run();
  return { id, mime, ext: TYPES[mime] };
}
