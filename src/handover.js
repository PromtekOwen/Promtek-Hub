// A customer's handover: what an engineer taking over the customer needs to know, from the
// Customer Handover pages that used to live in Confluence. Each section is rich text (headings,
// colour, lists, tables, pictures). What the hub already holds about the customer (their sites,
// contacts, what they do, when they started, their Condor sites) is shown from where it lives,
// in place of the sections that would repeat it.
import { sanitizeRich, toText } from './richtext.js';
import { mustSee } from './customers.js';

const STALE_DAYS = 183;
const MAX_IMAGE = 1800 * 1024;
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
const refuse = (message, status = 400) => Object.assign(new Error(message), { status });

const table = (heads, rows = 2, firsts = []) => `<table><thead><tr>${heads.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${
  (firsts.length ? firsts : Array(rows).fill('')).map((f) => `<tr>${heads.map((_, i) => `<td>${i === 0 && f ? `<strong>${f}</strong>` : '<br>'}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
const labels = (list) => list.map((l) => `<p><strong>${l}:</strong> </p>`).join('');

// The sections, in the order of the Confluence pages. hint: what goes in it, shown while it's empty.
export const GROUPS = [
  { id: 'glance', title: 'At a glance' },
  { id: 'notes', title: 'Additional notes for handover' },
  { id: 'comms', title: 'Communication' },
  { id: 'goals', title: 'Company goals' },
  { id: 'software', title: 'Software configuration' },
  { id: 'service', title: 'Commissioning and service history' },
  { id: 'workspace', title: 'Workspace preferences' },
  { id: 'resources', title: 'Resources and references' },
];
export const SECTIONS = [
  { id: 'about', group: 'glance', title: 'About them', hint: 'Who they are, what they make and where.', onlyWithoutAbout: true },
  { id: 'team', group: 'glance', title: 'Current team', hint: 'Who at Promtek works with them, and on what.', template: table(['Name', 'Role on this customer']) },
  { id: 'immediate', group: 'notes', title: 'Major things to know straight away', hint: 'What an engineer taking over needs to know on day one.' },
  { id: 'risks', group: 'notes', title: 'Potential risks during handover', hint: 'What could go wrong while the customer changes hands.' },
  { id: 'advice', group: 'notes', title: 'Final thoughts and advice' },
  { id: 'challenges-comms', group: 'comms', title: 'Contact preferences and communication challenges', hint: 'How each contact likes to be reached, and anything that makes talking to them harder.',
    template: table(['Contact', 'Preferred way to contact', 'Challenge', 'Solution or workaround']) },
  { id: 'objective', group: 'goals', title: 'What they want to achieve with Promtek', hint: 'Their business objectives, overall and with us.' },
  { id: 'challenges', group: 'goals', title: 'Unique challenges', template: table(['Type of challenge', 'Challenge', 'Current plan']) },
  { id: 'legacy', group: 'goals', title: 'Legacy considerations', template: table(['Legacy type', 'Items', 'Current plan'], 0, ['Hardware', 'Software', 'Migrations', 'Technical debt']) },
  { id: 'software', group: 'software', title: 'Installed software and versions', hint: 'Software and versions on site beyond what the Condor tile holds.' },
  { id: 'modules', group: 'software', title: 'Modules and configuration in use' },
  { id: 'unique', group: 'software', title: 'Unique build or features' },
  { id: 'integrations', group: 'software', title: 'Integration with other systems' },
  { id: 'approval', group: 'software', title: 'Change approval process', template: labels(['Approval contact', 'How easy the process is', 'Site downtime needed']) },
  { id: 'bugs', group: 'software', title: 'Known bugs and quirks', hint: 'Current issues and their workarounds.', template: table(['Bug or quirk', 'Current workaround', 'Root cause (if known)', 'Plan for a solution']) },
  { id: 'performance', group: 'software', title: 'Performance considerations' },
  { id: 'commissioning', group: 'service', title: 'Commissioning notes of significance', template: table(['Date', 'Commissioning goal', 'Issues encountered', 'Lesson learned']) },
  { id: 'hardware', group: 'service', title: 'Hardware dependencies', template: table(['Description', 'Dependency', 'Important notes']) },
  { id: 'recurring', group: 'service', title: 'Frequent support issues and recurring tickets', template: table(['Issue', 'Solution', 'Root cause (if known)']) },
  { id: 'sla', group: 'service', title: 'Maintenance and SLAs', template: labels(['Usual critical uptimes', 'Usual downtimes', 'Flexibility for servicing and maintenance']) },
  { id: 'platform', group: 'workspace', title: 'Workspace platform', template: table(['', ''], 0, ['Application', 'Access method', 'Who helps with access']) },
  { id: 'docprefs', group: 'workspace', title: 'Documentation preferences', template: table(['Document', 'File type needed', 'Naming convention needed']) },
  { id: 'meetings', group: 'workspace', title: 'Meeting preferences', template: table(['', ''], 0, ['Application', 'Preferred contact hours', 'Regular scheduled meetings']) },
  { id: 'tickets', group: 'resources', title: 'Key Jira tickets', hint: 'Links to the tickets worth reading first.' },
  { id: 'confluence', group: 'resources', title: 'Key Confluence pages', hint: 'Links to the Confluence pages worth reading first.' },
  { id: 'repos', group: 'resources', title: 'Code repositories and config files', template: table(['Item', 'Location']) },
  { id: 'diagrams', group: 'resources', title: 'System diagrams and network layouts', template: table(['Item', 'Location']) },
  { id: 'training', group: 'resources', title: 'Documentation and training resources', template: table(['Item', 'Location']) },
];
const byId = new Map(SECTIONS.map((s) => [s.id, s]));
// Progress counts the sections everyone has: "About them" only stands in where the hub has nothing.
const COUNTED = SECTIONS.filter((s) => !s.onlyWithoutAbout).map((s) => s.id);

const imageSrc = (id) => `/api/customers/handover/image?id=${id}`;
const imageOkFor = (ids) => (src) => { const m = /^\/api\/customers\/handover\/image\?id=(\d+)$/.exec(src); return Boolean(m && ids.has(Number(m[1]))); };
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
// Filled in: it says more than its starting table or labels, or it has a picture.
const filledOf = (html, s) => /<img\b/.test(html) || (norm(toText(html)) !== '' && norm(toText(html)) !== norm(toText(s.template || '')));

async function customerOf(env, viewer, raw) {
  mustSee(viewer);
  const C = await import('./customers.js');
  return C.detail(env, viewer, raw);
}

export async function view(env, viewer, raw) {
  const d = await customerOf(env, viewer, raw);
  const k = d.key;
  const { results: rows } = await env.DB.prepare('SELECT * FROM customer_handover WHERE project_key = ?').bind(k).all().catch(() => ({ results: [] }));
  const saved = new Map(rows.map((r) => [r.section, r]));
  const hasAbout = Boolean(d.about);
  const sections = SECTIONS.filter((s) => !(s.onlyWithoutAbout && hasAbout)).map((s) => {
    const r = saved.get(s.id);
    return { id: s.id, group: s.group, title: s.title, hint: s.hint || '', html: r ? r.html || '' : s.template || '', template: s.template || '',
      filled: Boolean(r?.filled), updatedBy: r?.updated_by || null, updatedAt: r?.updated_at || null };
  });
  const counted = sections.filter((s) => COUNTED.includes(s.id));
  const last = rows.reduce((m, r) => (r.updated_at > m ? r.updated_at : m), '');
  const since = await env.DB.prepare('SELECT MIN(created) AS first FROM customer_items WHERE project_key = ?').bind(k).first().catch(() => null);
  const { results: condor } = await env.DB.prepare('SELECT name, version, hosting, tier, addons, users, notes FROM condor_sites WHERE project_key = ? AND removed = 0 AND condor != 0 ORDER BY name').bind(k).all().catch(() => ({ results: [] }));
  const miles = await milesKnown(env, d.sites);
  return {
    key: k, name: d.name, region: d.region,
    groups: GROUPS, sections,
    progress: { filled: counted.filter((s) => s.filled).length, total: counted.length },
    lastUpdate: last || null, stale: Boolean(last) && Date.now() - Date.parse(last) > STALE_DAYS * 86400_000, staleDays: STALE_DAYS,
    pulled: {
      about: d.about, sites: d.sites.map((s) => ({ ...s, miles: miles.get(s.id) || null })), primaries: d.primaries, contacts: d.contacts,
      customerSince: since?.first || null, condor: condor.map((c) => ({ ...c, addons: parseList(c.addons) })),
    },
  };
}

const parseList = (v) => { try { const x = JSON.parse(v || '[]'); return Array.isArray(x) ? x : String(v || '').split(',').map((s) => s.trim()).filter(Boolean); } catch { return String(v || '').split(',').map((s) => s.trim()).filter(Boolean); } };

export async function save(env, viewer, { key, section, html }) {
  const d = await customerOf(env, viewer, key);
  const s = byId.get(String(section || ''));
  if (!s) throw refuse('That isn\'t a handover section.');
  const { results: imgs } = await env.DB.prepare('SELECT id FROM customer_handover_images WHERE project_key = ?').bind(d.key).all().catch(() => ({ results: [] }));
  const clean = sanitizeRich(html, { imageOk: imageOkFor(new Set(imgs.map((r) => r.id))) });
  const filled = filledOf(clean, s) ? 1 : 0;
  const now = new Date().toISOString();
  const by = viewer.employee?.name || viewer.email || 'Someone';
  await env.DB.prepare(`INSERT INTO customer_handover (project_key, section, html, filled, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_key, section) DO UPDATE SET html = excluded.html, filled = excluded.filled, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .bind(d.key, s.id, clean, filled, by, now).run();
  return { ok: true, html: clean, filled: Boolean(filled), updatedBy: by, updatedAt: now, label: d.name, title: s.title };
}

// ---------- pictures ----------

export async function addImage(env, viewer, key, request) {
  const d = await customerOf(env, viewer, key);
  const type = String(request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!IMAGE_TYPES.includes(type)) throw refuse('Only PNG, JPEG, GIF or WebP pictures can go in a handover.');
  const buf = await request.arrayBuffer();
  if (!buf.byteLength) throw refuse('That picture was empty.');
  if (buf.byteLength > MAX_IMAGE) throw refuse('That picture is too big even after shrinking. Try a smaller one.', 413);
  const r = await env.DB.prepare('INSERT INTO customer_handover_images (project_key, mime, size, data, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(d.key, type, buf.byteLength, buf, viewer.email || null, new Date().toISOString()).run();
  const id = r.meta?.last_row_id;
  return { ok: true, id, src: imageSrc(id) };
}

export async function image(env, viewer, id) {
  mustSee(viewer);
  const r = await env.DB.prepare('SELECT project_key, mime, data FROM customer_handover_images WHERE id = ?').bind(Number(id)).first();
  if (!r) return new Response('Not found', { status: 404 });
  await customerOf(env, viewer, r.project_key);
  const body = r.data instanceof ArrayBuffer ? r.data : new Uint8Array(r.data);
  return new Response(body, { headers: { 'content-type': r.mime, 'cache-control': 'private, max-age=86400' } });
}

// ---------- miles to each site ----------

async function milesKnown(env, sites) {
  const ids = sites.map((s) => s.id);
  const out = new Map();
  if (!ids.length) return out;
  const { results } = await env.DB.prepare(`SELECT * FROM customer_site_miles WHERE site_id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all().catch(() => ({ results: [] }));
  const addr = new Map(sites.map((s) => [s.id, s.address]));
  for (const r of results) if (r.address === addr.get(r.site_id)) out.set(r.site_id, { miles: r.miles, how: r.how, error: r.error, at: r.at });
  return out;
}

// Works out the miles to sites that don't have them yet (or whose address changed), a few at a time.
export async function workOutMiles(env, viewer, key) {
  const d = await customerOf(env, viewer, key);
  const known = await milesKnown(env, d.sites);
  const todo = d.sites.filter((s) => !known.has(s.id)).slice(0, 3);
  if (todo.length) {
    const st = await (await import('./quoter.js')).settings(env);
    const country = d.region === 'sa' ? 'sa' : 'uk';
    const M = await import('./miles.js');
    for (const s of todo) {
      let miles = null, how = null, error = null;
      try { const r = await M.milesTo(env, { from: st.origins?.[country], country, to: s.address }); miles = Math.round(r.miles); how = r.how; } catch (err) { error = String(err.message).slice(0, 200); }
      await env.DB.prepare(`INSERT INTO customer_site_miles (site_id, address, miles, how, error, at) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(site_id) DO UPDATE SET address = excluded.address, miles = excluded.miles, how = excluded.how, error = excluded.error, at = excluded.at`)
        .bind(s.id, s.address, miles, how, error, new Date().toISOString()).run();
    }
  }
  const now = await milesKnown(env, d.sites);
  return { sites: d.sites.map((s) => ({ id: s.id, miles: now.get(s.id) || null })), more: d.sites.some((s) => !now.has(s.id)) };
}

// ---------- for the customer list ----------

export async function progressAll(env) {
  const { results } = await env.DB.prepare(`SELECT project_key, SUM(CASE WHEN filled = 1 AND section IN (${COUNTED.map(() => '?').join(',')}) THEN 1 ELSE 0 END) AS filled, MAX(updated_at) AS last
      FROM customer_handover GROUP BY project_key`).bind(...COUNTED).all().catch(() => ({ results: [] }));
  const stale = Date.now() - STALE_DAYS * 86400_000;
  return new Map(results.map((r) => [r.project_key, { filled: r.filled || 0, total: COUNTED.length, last: r.last, stale: Boolean(r.last) && Date.parse(r.last) < stale }]));
}
export const COUNTED_TOTAL = COUNTED.length;
