// A customer's handover: what an engineer taking over the customer needs to know, from the
// Customer Handover pages that used to live in Confluence. Most sections are line items with their
// own fields; a few are rich text (headings, colour, lists, tables, pictures). What the hub already
// holds about the customer (sites, contacts, their team in Jira, Condor, obsolescence, visits, PSCs,
// their Drive folder) is shown from where it lives, with room to add what only people know.
import { sanitizeRich, toText } from './richtext.js';
import { mustSee } from './customers.js';
import { searchJql, getIssue, issueKeyOf } from './jira.js';
import { getState, setState } from './sync.js';

const STALE_DAYS = 183;
const LIVE_MINUTES = 15;
const MAX_IMAGE = 1800 * 1024;
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
const SURVEY_EVERY_DAYS = 365;
const refuse = (message, status = 400) => Object.assign(new Error(message), { status });

export const CONTACT_METHODS = ['Phone', 'Email', 'Microsoft Teams', 'Google Meet'];
const METHODS_KEY = 'handover_contact_methods';

const F = (id, label, type = 'text', extra = {}) => ({ id, label, type, ...extra });

export const GROUPS = [
  { id: 'glance', title: 'At a glance' },
  { id: 'notes', title: 'Immediate notes' },
  { id: 'comms', title: 'Communication' },
  { id: 'goals', title: 'Company goals' },
  { id: 'software', title: 'Software configuration' },
  { id: 'service', title: 'Commissioning and service history' },
  { id: 'workspace', title: 'Workspace preferences' },
  { id: 'resources', title: 'Resources and references' },
];

// kind: rich (rich text), bullets, items (line items with fields), fields (set fields), or one of the
// sections built round what the hub already holds (team, comms, legacy, software, bugs, visits, recurring,
// tickets, training). counted: whether it counts towards how much of the handover is filled in.
export const SECTIONS = [
  { id: 'team', group: 'glance', title: 'Current team', kind: 'team', counted: false, hint: 'Everyone assigned to open items in their Jira project, apart from invoices and documentation. Click someone to see their items.' },
  { id: 'about', group: 'glance', title: 'About them', kind: 'rich', hint: 'Who they are, what they make and where.', onlyWithoutAbout: true },
  { id: 'immediate', group: 'notes', title: 'Major things to know straight away', kind: 'bullets', hint: 'What an engineer taking over needs to know on day one.' },
  { id: 'risks', group: 'notes', title: 'Potential risks during handover', kind: 'bullets', hint: 'What could go wrong while the customer changes hands.' },
  { id: 'advice', group: 'notes', title: 'Final thoughts and advice', kind: 'rich' },
  { id: 'comms', group: 'comms', title: 'Contact preferences and communication challenges', kind: 'comms', hint: 'How each of their contacts likes to be reached, and anything that makes talking to them harder.' },
  { id: 'objective', group: 'goals', title: 'What they want to achieve with Promtek', kind: 'rich', hint: 'Their business objectives, overall and with us.' },
  { id: 'challenges', group: 'goals', title: 'Unique challenges', kind: 'items', add: 'Add a challenge',
    fields: [F('type', 'Type of challenge'), F('challenge', 'Challenge', 'area'), F('plan', 'Current plan', 'area')] },
  { id: 'legacy', group: 'goals', title: 'Legacy considerations', kind: 'legacy', add: 'Add a legacy item',
    fields: [F('type', 'Legacy type', 'select', { options: ['Hardware', 'Software', 'Migrations', 'Technical debt'] }), F('items', 'Items', 'area'), F('plan', 'Current plan', 'area')] },
  { id: 'software', group: 'software', title: 'Installed software', kind: 'software', add: 'Add other software',
    fields: [F('name', 'Software'), F('version', 'Installed version'), F('modules', 'Modules or configuration in use', 'area'), F('unique', 'Unique build or features', 'area'), F('integrations', 'Integration with other systems', 'area')],
    condorFields: [F('modules', 'Modules or configuration in use', 'area'), F('unique', 'Unique build or features', 'area'), F('integrations', 'Integration with other systems', 'area')] },
  { id: 'approval', group: 'software', title: 'Change approval process', kind: 'fields',
    fields: [F('contact', 'Approval contact', 'contact'), F('ease', 'How easy the process is', 'area'), F('downtime', 'Site downtime needed', 'area')] },
  { id: 'bugs', group: 'software', title: 'Known bugs and quirks', kind: 'bugs', add: 'Add a bug or quirk', hint: 'Current issues and their workarounds.',
    fields: [F('bug', 'Bug or quirk', 'area'), F('workaround', 'Current workaround', 'area'), F('cause', 'Root cause (if known)', 'area'), F('plan', 'Plan for a solution', 'area')] },
  { id: 'performance', group: 'software', title: 'Performance considerations', kind: 'rich' },
  { id: 'commissioning', group: 'service', title: 'Commissioning, service and calibration visits', kind: 'visits', add: 'Add a visit not in Jira',
    hint: 'Their commissioning, service and calibration visits from Jira. Add what each one set out to do, what went wrong and what was learned.',
    fields: [F('goal', 'Goal of the visit', 'area'), F('issues', 'Issues encountered', 'area'), F('lesson', 'Lesson learned', 'area')],
    manualFields: [F('date', 'Date', 'date'), F('what', 'Visit'), F('goal', 'Goal of the visit', 'area'), F('issues', 'Issues encountered', 'area'), F('lesson', 'Lesson learned', 'area')] },
  { id: 'hardware', group: 'service', title: 'Hardware dependencies', kind: 'items', add: 'Add a dependency',
    fields: [F('description', 'Description'), F('dependency', 'Dependency', 'area'), F('notes', 'Important notes', 'area')] },
  { id: 'recurring', group: 'service', title: 'Frequent support issues and recurring tickets', kind: 'recurring', add: 'Add a recurring issue',
    fields: [F('issue', 'Issue', 'area'), F('solution', 'Solution', 'area'), F('cause', 'Root cause (if known)', 'area')] },
  { id: 'sla', group: 'service', title: 'Maintenance and SLAs', kind: 'fields',
    fields: [F('uptimes', 'Usual critical uptimes', 'area'), F('downtimes', 'Usual downtimes', 'area'), F('flexibility', 'Flexibility for servicing and maintenance', 'area')] },
  { id: 'platform', group: 'workspace', title: 'Workspace platform', kind: 'items', add: 'Add a platform',
    fields: [F('application', 'Application'), F('access', 'Access method', 'area'), F('helper', 'Who helps with access')] },
  { id: 'docprefs', group: 'workspace', title: 'Documentation preferences', kind: 'items', add: 'Add a document',
    fields: [F('document', 'Document', 'doctype'), F('filetype', 'File type needed'), F('naming', 'Naming convention needed')] },
  { id: 'meetings', group: 'workspace', title: 'Meeting preferences', kind: 'items', add: 'Add a meeting preference',
    fields: [F('application', 'Application'), F('hours', 'Preferred contact hours'), F('regular', 'Regular scheduled meetings', 'area')] },
  { id: 'tickets', group: 'resources', title: 'Key Jira tickets', kind: 'tickets', add: 'Add a Jira ticket', fields: [F('why', 'Why it matters', 'area')] },
  { id: 'confluence', group: 'resources', title: 'Key Confluence pages', kind: 'items', add: 'Add a Confluence page',
    fields: [F('link', 'Link to the page', 'url'), F('why', 'Why it matters', 'area')] },
  { id: 'repos', group: 'resources', title: 'Code repositories and config files', kind: 'items', add: 'Add a repository or file', fields: [F('item', 'Item'), F('location', 'Location', 'area')] },
  { id: 'diagrams', group: 'resources', title: 'System diagrams and network layouts', kind: 'items', add: 'Add a diagram', fields: [F('item', 'Item'), F('location', 'Location', 'area')] },
  { id: 'training', group: 'resources', title: 'Documentation and training resources', kind: 'training', add: 'Add a resource', fields: [F('item', 'Item'), F('location', 'Location', 'area')] },
];
const byId = new Map(SECTIONS.map((s) => [s.id, s]));
// Sections from before the line items, and the one each now lives in: what was written there shows under it.
const MOVED = { 'challenges-comms': 'comms', modules: 'software', unique: 'software', integrations: 'software' };
const MOVED_TITLES = { modules: 'Modules and configuration in use', unique: 'Unique build or features', integrations: 'Integration with other systems' };
const sectionOfRow = (id) => MOVED[id] || id;
const COUNTED = SECTIONS.filter((s) => s.counted !== false).map((s) => s.id);
const RICH = (s) => s.kind === 'rich';

const imageSrc = (id) => `/api/customers/handover/image?id=${id}`;
const imageOkFor = (ids) => (src) => { const m = /^\/api\/customers\/handover\/image\?id=(\d+)$/.exec(src); return Boolean(m && ids.has(Number(m[1]))); };
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const parse = (v, d) => { try { return v ? JSON.parse(v) : d; } catch { return d; } };
const clip = (v, n = 2000) => String(v ?? '').replace(/\r\n/g, '\n').slice(0, n);

// ---------- what's saved, cleaned ----------

const cleanRow = (fields, r) => {
  const out = { id: String(r?.id || '').slice(0, 40) || Math.random().toString(36).slice(2, 10) };
  for (const f of fields) out[f.id] = f.type === 'date' ? (/^\d{4}-\d{2}-\d{2}$/.test(r?.[f.id] || '') ? r[f.id] : '') : clip(r?.[f.id], f.type === 'area' ? 4000 : 400).trim();
  return out;
};
const rowFilled = (fields, r) => fields.some((f) => norm(r[f.id]));
const cleanRows = (fields, list) => (Array.isArray(list) ? list : []).slice(0, 200).map((r) => cleanRow(fields, r));
const cleanMap = (fields, obj) => Object.fromEntries(Object.entries(obj && typeof obj === 'object' ? obj : {}).slice(0, 300)
  .map(([k, v]) => [String(k).slice(0, 40), cleanRow(fields, v)]).filter(([, v]) => rowFilled(fields, v)));

const COMMS_FIELDS = [F('method', 'Preferred way to contact'), F('challenge', 'Challenge', 'area'), F('workaround', 'Solution or workaround', 'area')];
const TICKET_FIELDS = [F('key', 'Key'), F('summary', 'Summary'), F('status', 'Status'), F('type', 'Type'), F('why', 'Why it matters', 'area')];

function cleanData(s, data) {
  const d = data && typeof data === 'object' ? data : {};
  switch (s.kind) {
    case 'bullets': return { list: (Array.isArray(d.list) ? d.list : []).slice(0, 100).map((x) => clip(x, 1000).trim()).filter(Boolean) };
    case 'fields': return Object.fromEntries(s.fields.map((f) => [f.id, clip(d[f.id], 4000).trim()]));
    case 'comms': return { contacts: cleanMap(COMMS_FIELDS, d.contacts) };
    case 'software': return { condor: cleanMap(s.condorFields, d.condor), rows: cleanRows(s.fields, d.rows) };
    case 'visits': return { visits: cleanMap(s.fields, d.visits), rows: cleanRows(s.manualFields, d.rows) };
    case 'tickets': return { rows: cleanRows(TICKET_FIELDS, d.rows).filter((r) => /^[A-Z][A-Z0-9_]+-\d+$/.test(r.key)) };
    case 'items': case 'legacy': case 'bugs': case 'recurring': case 'training': return { rows: cleanRows(s.fields, d.rows) };
    default: return {};
  }
}

function filledOf(s, { html, data }) {
  if (RICH(s)) return /<img\b/.test(html || '') || norm(toText(html || '')) !== '';
  switch (s.kind) {
    case 'bullets': return data.list.length > 0;
    case 'fields': return s.fields.some((f) => norm(data[f.id]));
    case 'comms': return Object.keys(data.contacts).length > 0;
    case 'software': return Object.keys(data.condor).length > 0 || data.rows.some((r) => rowFilled(s.fields, r));
    case 'visits': return Object.keys(data.visits).length > 0 || data.rows.some((r) => rowFilled(s.manualFields, r));
    case 'tickets': return data.rows.length > 0;
    default: return (data.rows || []).some((r) => rowFilled(s.fields, r));
  }
}

async function customerOf(env, viewer, raw) {
  mustSee(viewer);
  const C = await import('./customers.js');
  return C.detail(env, viewer, raw);
}

async function methodsList(env) {
  const saved = parse(await getState(env, METHODS_KEY).catch(() => null), []);
  return [...CONTACT_METHODS, ...saved.filter((m) => !CONTACT_METHODS.includes(m))];
}

export async function view(env, viewer, raw) {
  const d = await customerOf(env, viewer, raw);
  const k = d.key;
  const { results: rows } = await env.DB.prepare('SELECT * FROM customer_handover WHERE project_key = ?').bind(k).all().catch(() => ({ results: [] }));
  const saved = new Map(rows.map((r) => [r.section, r]));
  const hasAbout = Boolean(d.about);
  const sections = SECTIONS.filter((s) => !(s.onlyWithoutAbout && hasAbout)).map((s) => {
    const r = saved.get(s.id);
    const data = cleanData(s, parse(r?.data, {}));
    // Written as rich text before this section had its own fields (here, or in a section since folded
    // into this one): kept to read, until it's cleared.
    const old = [r, ...Object.entries(MOVED).filter(([, to]) => to === s.id).map(([from]) => saved.get(from) && { ...saved.get(from), from })]
      .filter((x) => x?.html && norm(toText(x.html)));
    const earlier = RICH(s) || !old.length ? null : old.map((x) => (x.from && MOVED_TITLES[x.from] ? `<h4>${MOVED_TITLES[x.from]}</h4>${x.html}` : x.html)).join('');
    const movedFrom = old.filter((x) => x.from).map((x) => x.from);
    return { id: s.id, group: s.group, title: s.title, kind: s.kind, hint: s.hint || '', add: s.add || '', fields: s.fields || [], condorFields: s.condorFields || [], manualFields: s.manualFields || [],
      html: RICH(s) ? (r?.html || '') : '', data, earlier, movedFrom, counted: COUNTED.includes(s.id),
      filled: Boolean(r?.filled) || Boolean(earlier), updatedBy: r?.updated_by || old.find((x) => x.from)?.updated_by || null, updatedAt: r?.updated_at || old.find((x) => x.from)?.updated_at || null };
  });
  const counted = sections.filter((s) => s.counted);
  // Their About them from Prospects stands in for the section, so it counts as filled in.
  const aboutPulled = hasAbout ? 1 : 0;
  const last = rows.reduce((m, r) => (r.updated_at > m ? r.updated_at : m), '');
  const since = await env.DB.prepare('SELECT MIN(created) AS first FROM customer_items WHERE project_key = ?').bind(k).first().catch(() => null);
  const { results: condor } = await env.DB.prepare('SELECT id, name, version, hosting, tier, addons, users FROM condor_sites WHERE project_key = ? AND removed = 0 AND condor != 0 ORDER BY name').bind(k).all().catch(() => ({ results: [] }));
  const { results: pscHistory } = await env.DB.prepare('SELECT issue_key, summary, status, done, created_at, resolved_at FROM psc_items WHERE project_key = ? ORDER BY created_at DESC LIMIT 600').bind(k).all().catch(() => ({ results: [] }));
  const types = await (await import('./docs.js')).library(env).catch(() => []);
  const { canEdit: condorEdit, versions: condorVersions } = await import('./condor-sites.js');
  const miles = await milesKnown(env, d.sites);
  const lg = await env.DB.prepare('SELECT updated_at, updated_by FROM customer_logos WHERE project_key = ?').bind(k).first().catch(() => null);
  return {
    key: k, name: d.name, region: d.region, logo: lg ? { src: logoUrl(k, lg.updated_at), by: lg.updated_by, at: lg.updated_at } : null,
    groups: GROUPS, sections,
    progress: { filled: counted.filter((s) => s.filled).length + aboutPulled, total: counted.length + aboutPulled },
    lastUpdate: last || null, stale: Boolean(last) && Date.now() - Date.parse(last) > STALE_DAYS * 86400_000, staleDays: STALE_DAYS,
    methods: await methodsList(env),
    docTypes: [...new Set(types.map((t) => t.name))].sort((a, b) => a.localeCompare(b)),
    canEditCondor: condorEdit(viewer), condorVersions: condor.length && condorEdit(viewer) ? (await condorVersions(env).catch(() => [])) : [],
    pulled: {
      about: d.about, sites: d.sites.map((s) => ({ ...s, miles: miles.get(s.id) || null })), primaries: d.primaries, contacts: d.contacts,
      customerSince: since?.first || null, condor: condor.map((c) => ({ ...c, addons: parseList(c.addons) })),
      openPscs: d.pscs, recurring: clusters(pscHistory, d.name),
    },
  };
}

const parseList = (v) => { const x = parse(v, null); return Array.isArray(x) ? x : String(v || '').split(',').map((s) => s.trim()).filter(Boolean); };

export async function save(env, viewer, { key, section, html, data }) {
  const d = await customerOf(env, viewer, key);
  const s = byId.get(String(section || ''));
  if (!s || s.kind === 'team') throw refuse('That isn\'t a handover section that can be written in.');
  const before = await env.DB.prepare('SELECT * FROM customer_handover WHERE project_key = ? AND section = ?').bind(d.key, s.id).first().catch(() => null);
  let cleanHtml = before?.html || null;
  if (RICH(s)) {
    const { results: imgs } = await env.DB.prepare('SELECT id FROM customer_handover_images WHERE project_key = ?').bind(d.key).all().catch(() => ({ results: [] }));
    cleanHtml = sanitizeRich(html, { imageOk: imageOkFor(new Set(imgs.map((r) => r.id))) });
  } else if (html === null) {    // the earlier rich text, cleared, with any from sections folded into this one
    cleanHtml = null;
    const from = Object.entries(MOVED).filter(([, to]) => to === s.id).map(([f]) => f);
    if (from.length) await env.DB.prepare(`DELETE FROM customer_handover WHERE project_key = ? AND section IN (${from.map(() => '?').join(',')})`).bind(d.key, ...from).run();
  }
  const clean = RICH(s) ? {} : cleanData(s, data);
  if (s.kind === 'comms') await rememberMethods(env, Object.values(clean.contacts).map((c) => c.method));
  const filled = filledOf(s, { html: cleanHtml, data: clean }) || (!RICH(s) && Boolean(cleanHtml && norm(toText(cleanHtml))));
  const now = new Date().toISOString();
  const by = viewer.employee?.name || viewer.email || 'Someone';
  await env.DB.prepare(`INSERT INTO customer_handover (project_key, section, html, data, filled, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_key, section) DO UPDATE SET html = excluded.html, data = excluded.data, filled = excluded.filled, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .bind(d.key, s.id, cleanHtml, JSON.stringify(clean), filled ? 1 : 0, by, now).run();
  return { ok: true, html: RICH(s) ? cleanHtml : undefined, data: clean, filled, updatedBy: by, updatedAt: now, label: d.name, title: s.title, methods: s.kind === 'comms' ? await methodsList(env) : undefined };
}

// A preferred way to contact typed in under "Other" joins the list for next time.
async function rememberMethods(env, list) {
  const known = await methodsList(env);
  const lower = new Set(known.map((m) => m.toLowerCase()));
  const add = [...new Set(list.map((m) => norm(m)).filter((m) => m && m.length <= 60 && !lower.has(m.toLowerCase())))];
  if (!add.length) return;
  const saved = parse(await getState(env, METHODS_KEY).catch(() => null), []);
  await setState(env, METHODS_KEY, JSON.stringify([...saved, ...add].slice(0, 60)));
}

// ---------- from Jira, Drive and the rest, read after the page shows ----------

export async function live(env, viewer, raw, { fresh = false } = {}) {
  const d = await customerOf(env, viewer, raw);
  const k = d.key;
  const cacheKey = `handover_live3:${k}`;
  if (!fresh) {
    const c = parse(await getState(env, cacheKey).catch(() => null), null);
    if (c && c.at > Date.now() - LIVE_MINUTES * 60_000) return c.data;
  }
  const q = (jql, fields, limit) => searchJql(env, jql, fields, { limit }).catch((err) => { errors.push(err.message); return []; });
  const errors = [];
  // Everyone assigned to open items in the project (invoices, sub-invoices and documentation aside), with the items.
  const open = await q(`project = "${k}" AND statusCategory != Done AND assignee is not EMPTY ORDER BY updated DESC`, ['assignee', 'summary', 'status', 'issuetype', 'updated'], 500);
  const team = new Map();
  for (const i of open) {
    const a = i.fields?.assignee;
    if (!a?.accountId || /invoice|^documentation/i.test(i.fields?.issuetype?.name || '')) continue;
    const t = team.get(a.accountId) || { id: a.accountId, name: a.displayName || 'Someone', count: 0, items: [] };
    t.count++;
    if (t.items.length < 60) t.items.push({ key: i.key, summary: i.fields?.summary || '', status: i.fields?.status?.name || '', type: i.fields?.issuetype?.name || '' });
    team.set(a.accountId, t);
  }
  const ids = [...team.keys()];
  if (ids.length) {
    const { results: emps } = await env.DB.prepare(`SELECT account_id, name, avatar FROM employees WHERE account_id IN (${ids.slice(0, 90).map(() => '?').join(',')})`).bind(...ids.slice(0, 90)).all().catch(() => ({ results: [] }));
    for (const e of emps) { const t = team.get(e.account_id); if (t) { t.avatar = e.avatar || null; if (e.name) t.name = e.name; } }
  }
  // Commissioning, service and calibration visits.
  let visits = await q(`project = "${k}" AND (issuetype in ("Service Visit", "Calibration Visit", "New Order Site Visit") OR summary ~ "commissioning") ORDER BY created DESC`,
    ['summary', 'status', 'issuetype', 'created', 'duedate', 'resolutiondate'], 60);
  if (!visits.length && errors.length) {
    errors.length = 0;
    visits = await q(`project = "${k}" AND (summary ~ "commissioning" OR summary ~ "service visit" OR summary ~ "calibration") ORDER BY created DESC`, ['summary', 'status', 'issuetype', 'created', 'duedate', 'resolutiondate'], 60);
  }
  // Their newest obsolescence report, their last survey, and whether the contract has one to do.
  const report = (await q(`project = "${k}" AND issuetype = "Obsolescence Reports" ORDER BY updated DESC`, ['summary', 'status', 'updated', 'customfield_14455'], 1))[0] || null;
  const survey = await env.DB.prepare("SELECT survey_date, status, drive_link, report_key FROM obs_surveys WHERE project_key = ? AND status != 'draft' ORDER BY survey_date DESC LIMIT 1").bind(k).first().catch(() => null);
  const contractSurvey = await env.DB.prepare(`SELECT i.issue_key, i.done FROM contract_items i JOIN contracts c ON c.issue_key = i.contract_key
      WHERE c.project_key = ? AND i.kind = 'obsolescence' AND lower(c.status) IN ('in contract', 'requires renewal') ORDER BY i.done, i.issue_key LIMIT 1`).bind(k).first().catch(() => null);
  const lastSurvey = survey?.survey_date || null;
  const old = !lastSurvey || Date.now() - Date.parse(lastSurvey) > SURVEY_EVERY_DAYS * 86400_000;
  const obs = {
    report: report ? { key: report.key, summary: report.fields?.summary || '', status: report.fields?.status?.name || '', updated: report.fields?.updated || null, link: report.fields?.customfield_14455 || null } : null,
    lastSurvey, surveyLink: survey?.drive_link || null,
    contractSurvey: contractSurvey ? { key: contractSurvey.issue_key, done: Boolean(contractSurvey.done) } : null,
    due: Boolean(old || (contractSurvey && !contractSurvey.done)),
    why: !lastSurvey ? 'No survey has been done in the hub yet.' : old ? `The last survey was over a year ago.` : contractSurvey && !contractSurvey.done ? 'Their service contract has a survey still to do.' : 'Surveyed in the last year.',
  };
  // Their folder in the shared Drive, where the order folders are made.
  let drive = null;
  try {
    const st = await (await import('./order-setup.js')).loadSettings(env);
    if (env.GOOGLE_SERVICE_ACCOUNT && st.driveRoot) {
      const id = await (await import('./drive-filing.js')).customerFolder(env, st.driveRoot, d.name);
      drive = id ? { link: `https://drive.google.com/drive/folders/${id}` } : { missing: true };
    }
  } catch (err) { drive = { error: String(err.message).slice(0, 160) }; }
  const data = {
    team: [...team.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    visits: visits.map((i) => ({ key: i.key, summary: i.fields?.summary || '', type: i.fields?.issuetype?.name || '', status: i.fields?.status?.name || '',
      date: (i.fields?.resolutiondate || i.fields?.duedate || i.fields?.created || '').slice(0, 10) })),
    obsolescence: obs, drive, errors, at: new Date().toISOString(),
  };
  if (!errors.length) await setState(env, cacheKey, JSON.stringify({ at: Date.now(), data })).catch(() => {});
  return data;
}

// A Jira ticket to add as a key ticket: by its key, or searched for by words in the customer's project.
export async function findIssue(env, viewer, { key, q }) {
  const d = await customerOf(env, viewer, key);
  const text = String(q || '').trim().slice(0, 120);
  if (!text) return { issues: [] };
  const asKey = issueKeyOf(text.toUpperCase());
  const shape = (i) => ({ key: i.key, summary: i.fields?.summary || '', status: i.fields?.status?.name || '', type: i.fields?.issuetype?.name || '' });
  if (asKey && /^[A-Z][A-Z0-9_]+-\d+$/.test(asKey)) {
    const i = await getIssue(env, asKey, ['summary', 'status', 'issuetype']).catch(() => null);
    return { issues: i ? [shape(i)] : [], notFound: !i };
  }
  const safe = text.replace(/["\\]/g, ' ');
  const list = await searchJql(env, `project = "${d.key}" AND text ~ "${safe}" ORDER BY updated DESC`, ['summary', 'status', 'issuetype'], { limit: 8 }).catch(() => []);
  return { issues: list.map(shape) };
}

// ---------- PSCs with the same kind of problem ----------

const STOP = new Set(('a an and are as at be been but by can cannot cant could did do does doesnt dont down for from get gets getting has have having help her his how i if in into is isnt it its just '
  + 'me my need needs no not now of off on one or our out over please re same so some still that the their them then there these they this to too up us was wasnt we were what when where which '
  + 'while who why will with wont work working works would you your issue issues problem problems error errors request query asap urgent fw fwd reply new site customer support ticket '
  + 'again today yesterday morning afternoon able unable cant showing shows see seen').split(' '));
const stem = (w) => w.replace(/(ings|ing|ed|es|s)$/, '') || w;

// Their PSCs grouped by the words their titles share: each group a word or pair that comes up in
// several, with how many there are. Words in the customer's own name are left out.
export function clusters(pscs, customerName = '') {
  const own = new Set(String(customerName).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map(stem));
  const words = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w)).map(stem).filter((w) => !own.has(w));
  const items = pscs.map((p) => ({ ...p, w: [...new Set(words(p.summary))] }));
  const shown = new Map();
  for (const it of items) {
    const raw = String(it.summary || '').toLowerCase();
    for (const w of it.w) if (!shown.has(w)) { const m = raw.match(new RegExp(`\\b(${w}[a-z]*)`)); shown.set(w, m ? m[1] : w); }
  }
  const terms = new Map();
  const add = (t, it) => { const x = terms.get(t) || []; x.push(it); terms.set(t, x); };
  for (const it of items) {
    for (const w of it.w) add(w, it);
    const seq = words(it.summary);
    for (let i = 0; i + 1 < seq.length; i++) add(`${seq[i]} ${seq[i + 1]}`, it);
  }
  const used = new Set();
  const out = [];
  const ranked = [...terms.entries()].map(([t, list]) => [t, [...new Map(list.map((x) => [x.issue_key, x])).values()]])
    .filter(([, list]) => list.length >= 2)
    .sort((a, b) => (b[1].length + (b[0].includes(' ') ? 0.5 : 0)) - (a[1].length + (a[0].includes(' ') ? 0.5 : 0)));
  for (const [t, list] of ranked) {
    const fresh = list.filter((x) => !used.has(x.issue_key));
    if (fresh.length < 2) continue;
    for (const x of fresh) used.add(x.issue_key);
    out.push({ term: t.split(' ').map((w) => shown.get(w) || w).join(' '), count: fresh.length, open: fresh.filter((x) => !x.done).length,
      latest: fresh[0]?.created_at || null, tickets: fresh.slice(0, 25).map((x) => ({ key: x.issue_key, summary: x.summary, status: x.status, done: Boolean(x.done), created: x.created_at })) });
    if (out.length >= 12) break;
  }
  return { groups: out, total: pscs.length };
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

// ---------- the company's logo ----------

const MAX_LOGO = 600 * 1024;
export async function setLogo(env, viewer, key, request) {
  const d = await customerOf(env, viewer, key);
  const type = String(request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!IMAGE_TYPES.includes(type)) throw refuse('A logo has to be a PNG, JPEG, GIF or WebP picture.');
  const buf = await request.arrayBuffer();
  if (!buf.byteLength) throw refuse('That picture was empty.');
  if (buf.byteLength > MAX_LOGO) throw refuse('That logo is too big even after shrinking. Try a smaller one.', 413);
  const now = new Date().toISOString();
  await env.DB.prepare(`INSERT INTO customer_logos (project_key, mime, size, data, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_key) DO UPDATE SET mime = excluded.mime, size = excluded.size, data = excluded.data, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .bind(d.key, type, buf.byteLength, buf, viewer.employee?.name || viewer.email || null, now).run();
  return { ok: true, logo: logoUrl(d.key, now), label: d.name };
}
export async function removeLogo(env, viewer, key) {
  const d = await customerOf(env, viewer, key);
  await env.DB.prepare('DELETE FROM customer_logos WHERE project_key = ?').bind(d.key).run();
  return { ok: true, label: d.name };
}
export async function logo(env, viewer, key) {
  mustSee(viewer);
  const r = await env.DB.prepare('SELECT mime, data FROM customer_logos WHERE project_key = ?').bind(String(key || '').toUpperCase()).first().catch(() => null);
  if (!r) return new Response('Not found', { status: 404 });
  const body = r.data instanceof ArrayBuffer ? r.data : new Uint8Array(r.data);
  return new Response(body, { headers: { 'content-type': r.mime, 'cache-control': 'private, max-age=604800' } });
}
export const logoUrl = (key, at) => `/api/customers/logo?key=${encodeURIComponent(key)}&v=${encodeURIComponent(String(at || '').replace(/\D/g, '').slice(0, 14))}`;
export async function logosAll(env) {
  const { results } = await env.DB.prepare('SELECT project_key, updated_at FROM customer_logos').all().catch(() => ({ results: [] }));
  return new Map(results.map((r) => [r.project_key, logoUrl(r.project_key, r.updated_at)]));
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
  const { results } = await env.DB.prepare('SELECT project_key, section, filled, updated_at FROM customer_handover').all().catch(() => ({ results: [] }));
  const { results: won } = await env.DB.prepare("SELECT DISTINCT project_key FROM prospects WHERE status = 'won' AND project_key IS NOT NULL").all().catch(() => ({ results: [] }));
  const withAbout = new Set(won.map((r) => r.project_key));
  const stale = Date.now() - STALE_DAYS * 86400_000;
  const by = new Map();
  for (const r of results) {
    const id = sectionOfRow(r.section);
    const x = by.get(r.project_key) || { filled: new Set(), last: '' };
    if (r.filled && COUNTED.includes(id) && !(id === 'about' && withAbout.has(r.project_key))) x.filled.add(id);
    if (r.updated_at > x.last) x.last = r.updated_at;
    by.set(r.project_key, x);
  }
  const out = new Map();
  for (const [k, x] of by) {
    const about = withAbout.has(k) ? 1 : 0;
    out.set(k, { filled: x.filled.size + about, total: COUNTED.length, last: x.last || null, stale: Boolean(x.last) && Date.parse(x.last) < stale });
  }
  for (const k of withAbout) if (!out.has(k)) out.set(k, { filled: 1, total: COUNTED.length, last: null, stale: false });
  return out;
}
export const COUNTED_TOTAL = COUNTED.length;
