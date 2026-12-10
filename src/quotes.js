// The quote builder. Each quote records what was known when it was priced,
// counts, conditions, novelty and estimates, so that once the job is done the
// hub can learn how those things relate to the hours and difficulty it took.
import { jira, searchJql } from './jira.js';
import { DISCIPLINES, disciplineOf, customerFilter, stageShares } from './jobs.js';
import { raiseAlert, sendAlerts, getState, setState, londonDate } from './sync.js';
import { quoteElo } from './progression.js';
import { forMe } from './permissions.js';
import { scopeFor } from './country.js';
import * as QP from './quoteplan.js';

export const DISCIPLINE_ORDER = ['software', 'hardware', 'engineering', 'condor'];
const QUOTE_NUMBER_FIELD = 'customfield_14259';
const TEAM_FIELD = 'customfield_14562';     // "Promtek Team"
export const QUOTE_TEAMS = ['Projecting', 'Service', 'Condor'];
// A suggestion only: anything with Condor in it is Condor, a site visit on its own is Service.
export const suggestTeam = (disciplines = []) => (disciplines.includes('condor') ? 'Condor'
  : disciplines.length && disciplines.every((d) => d === 'engineering') ? 'Service' : 'Projecting');
const MODEL_MIN_JOBS = 15;
const NOVELTY = { exact: 0, similar: 0.5, never: 1 };
const SPEC = { clear: 0, partly: 0.5, vague: 1 };
// This job against a finished one: easier than it takes a fifth less, harder a quarter more.
const REF_FACTOR = { easier: 0.8, same: 1, harder: 1.25 };

export const DEFAULT_CONFIG = {
  common: ['New customer', 'New site'],
  software: {
    counts: [['integrations', 'Systems to integrate with'], ['screens', 'Screens or workflows'], ['recipes', 'Recipes or products'], ['reports', 'Reports'], ['lines', 'Sites or lines']],
    chips: ['Customer IT involved', 'Legacy system to migrate from', 'Data migration', 'Reused design'],
  },
  hardware: {
    counts: [['panels', 'Panels'], ['io', 'I/O points'], ['weighpoints', 'Weigh points or load cells'], ['boughtout', 'Bought-out items']],
    chips: ['ATEX', 'Custom enclosure', 'Drawings supplied by the customer', 'Legacy or obsolete kit', 'Reused design'],
  },
  engineering: {
    jobTypes: ['Commissioning', 'Training', 'Calibration', 'Maintenance', 'Breakdown'],
    counts: [['devices', 'Devices'], ['weighpoints', 'Weigh points'], ['attendees', 'People to train']],
    chips: ['ATEX', 'Working at height', 'Permits needed', 'Out of hours', 'Customer staff available', 'Fault not yet known', 'Long travel'],
  },
  condor: {
    counts: [['stations', 'Weigh points or stations'], ['modules', 'Standard modules switched on'], ['custom', 'Custom features beyond standard'], ['integrations', 'Integrations']],
    chips: ['New install', 'Upgrade', 'Customer IT involved', 'Legacy or obsolete kit'],
  },
};

const parse = (v, fallback) => { try { return v ? JSON.parse(v) : fallback; } catch { return fallback; } };
const hoursText = (h) => `${Math.round((h || 0) * 10) / 10}h`;
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
// Blank lines start new paragraphs; single line breaks stay as line breaks.
const adf = (text) => ({
  type: 'doc', version: 1,
  content: String(text).replace(/\r\n/g, '\n').split(/\n{2,}/).map((p) => ({
    type: 'paragraph',
    content: p.split('\n').flatMap((line, i) => [...(i ? [{ type: 'hardBreak' }] : []), ...(line ? [{ type: 'text', text: line }] : [])]),
  })),
});
const MAX_DESCRIPTION = 20000;
const cleanDescription = (v) => String(v || '').replace(/\r\n/g, '\n').trim().slice(0, MAX_DESCRIPTION);

// Jira's description is what sales wrote, with the hub's estimates underneath
// once the quote is ready to send, so neither ever overwrites the other.
async function jiraDescription(env, q) {
  const parts = [];
  // A formatted Business Case goes to Jira with its formatting; the estimates follow as plain paragraphs.
  const R = q.business_case ? await import('./richtext.js') : null;
  if (q.description && !R) parts.push(q.description);
  if (q.status === 'ready') {
    const { results } = await env.DB.prepare(
      'SELECT s.*, e.name AS estimator FROM quote_sections s LEFT JOIN employees e ON e.account_id = s.estimator_id WHERE quote_id = ?'
    ).bind(q.id).all();
    const lines = results.sort((a, b) => DISCIPLINE_ORDER.indexOf(a.discipline) - DISCIPLINE_ORDER.indexOf(b.discipline))
      .map((s) => `${DISCIPLINE_LABELS[s.discipline]}: ${s.quoted_hours != null ? `${hoursText(s.quoted_hours)}${s.quoted_units != null ? ` (${Math.round(s.quoted_units * 10) / 10} Units)` : ''}` : 'hours not set'}`
        + `${s.job_elo ? `, job ELO ${Math.round(s.job_elo)}` : ''}${s.estimator ? `, estimated by ${s.estimator}` : ''}.`);
    parts.push(`Estimates from the Promtek Hub quote builder\n${lines.join('\n')}`);
  }
  if (R) {
    const doc = R.toAdf(q.business_case);
    if (parts.length) doc.content.push(...adf(parts.join('\n\n')).content);
    return doc.content.length ? doc : null;
  }
  return parts.length ? adf(parts.join('\n\n')) : null;
}

async function syncDescription(env, q) {
  if (!q.quote_key) return null;
  try {
    const description = await jiraDescription(env, q);
    await jira(env, `/rest/api/3/issue/${encodeURIComponent(q.quote_key)}`, { method: 'PUT', body: JSON.stringify({ fields: { description } }) });
    await env.DB.prepare('UPDATE quotes SET description_synced = 1 WHERE id = ?').bind(q.id).run();
    return true;
  } catch {
    await env.DB.prepare('UPDATE quotes SET description_synced = 0 WHERE id = ?').bind(q.id).run();
    return false;
  }
}

export async function config(env) {
  const c = parse(await getState(env, 'quote_config'), DEFAULT_CONFIG);
  // Site visits aren't builds, and repairs are breakdowns.
  if (c.engineering?.jobTypes) c.engineering.jobTypes = [...new Set(c.engineering.jobTypes.filter((t) => t !== 'Build').map((t) => (t === 'Repair' ? 'Breakdown' : t)))];
  if (c.engineering?.counts) c.engineering.counts = c.engineering.counts.filter(([k]) => k !== 'days');
  return c;
}

export async function saveConfig(env, input) {
  const clean = { common: (input.common || []).map(String).filter(Boolean).slice(0, 20) };
  for (const d of DISCIPLINE_ORDER) {
    const c = input[d] || {};
    clean[d] = {
      counts: (c.counts || []).filter((x) => Array.isArray(x) && x[0] && x[1]).map(([k, l]) => [String(k).slice(0, 40), String(l).slice(0, 80)]).slice(0, 12),
      chips: (c.chips || []).map(String).filter(Boolean).slice(0, 20),
    };
    if (d === 'engineering') clean[d].jobTypes = (c.jobTypes || []).map(String).filter(Boolean).slice(0, 15);
  }
  await setState(env, 'quote_config', JSON.stringify(clean));
  return clean;
}

// ---------- Who can do what ----------

const canCreate = (viewer) => Boolean(viewer.can?.quotes);

// A quote's country: its customer's, or for a new potential customer, whoever started it.
const quoteCountry = (country, q) => (q.project_key ? country.regionOf(q.project_key) : (q.created_sa == null ? null : Number(q.created_sa) ? 'sa' : 'uk'));

async function canView(env, viewer, quoteId) {
  if (!viewer.accountId && !canCreate(viewer)) return false;
  const asked = viewer.accountId ? await env.DB.prepare('SELECT 1 FROM quote_requests WHERE quote_id = ? AND account_id = ? LIMIT 1').bind(quoteId, viewer.accountId).first() : null;
  if (asked) return true;
  if (!canCreate(viewer)) return false;
  const q = await env.DB.prepare('SELECT q.project_key, e.chart_sa AS created_sa FROM quotes q LEFT JOIN employees e ON e.account_id = q.created_by WHERE q.id = ?').bind(quoteId).first();
  const country = await scopeFor(env, viewer, 'quotes');
  return !q || country.seesRegion(quoteCountry(country, q));
}

// ---------- Jira ----------

async function createInJira(env, quote, viewer) {
  const lists = await searchJql(env, `project = "${quote.project_key}" AND issuetype = "Quote List" ORDER BY created ASC`, ['summary'], { limit: 1 });
  const fields = { project: { key: quote.project_key }, issuetype: { name: 'Quote' }, summary: quote.title };
  const description = await jiraDescription(env, quote);
  if (description) fields.description = description;
  if (viewer?.accountId) fields.assignee = { id: viewer.accountId };
  if (lists[0]) fields.parent = { key: lists[0].key };
  if (quote.team) fields[TEAM_FIELD] = { value: quote.team };
  let created;
  try {
    created = await jira(env, '/rest/api/3/issue', { method: 'POST', body: JSON.stringify({ fields }) });
  } catch (err) {
    if (!fields.parent && !fields.assignee && !fields[TEAM_FIELD]) throw err;
    // Some projects refuse a parent, assignee or team on create; the quote matters more.
    // The team is tried again on its own straight after.
    delete fields.parent; delete fields.assignee; delete fields[TEAM_FIELD];
    created = await jira(env, '/rest/api/3/issue', { method: 'POST', body: JSON.stringify({ fields }) });
    if (quote.team) await syncTeam(env, { ...quote, quote_key: created.key }).catch(() => {});
  }
  return created.key;
}

async function syncTeam(env, q) {
  if (!q.quote_key || !q.team) return null;
  await jira(env, `/rest/api/3/issue/${encodeURIComponent(q.quote_key)}`, { method: 'PUT', body: JSON.stringify({ fields: { [TEAM_FIELD]: { value: q.team } } }) });
  await env.DB.prepare('UPDATE jira_quotes SET team = ? WHERE issue_key = ?').bind(q.team, q.quote_key).run();
  return true;
}

export async function setTeam(env, viewer, input) {
  if (!canCreate(viewer)) throw new Error('Only the sales team and team leads can change a quote.');
  if (!QUOTE_TEAMS.includes(input.team)) throw new Error('Choose Projecting, Service or Condor.');
  const q = await env.DB.prepare('SELECT * FROM quotes WHERE id = ?').bind(Number(input.id)).first();
  if (!q) throw new Error('That quote has gone.');
  await env.DB.prepare('UPDATE quotes SET team = ?, updated_at = ? WHERE id = ?').bind(input.team, new Date().toISOString(), q.id).run();
  // Critical Spares quotes are Service quotes.
  if (input.team !== 'Service' && q.spares) await env.DB.prepare('UPDATE quotes SET spares = NULL WHERE id = ?').bind(q.id).run();
  let jiraUpdated = null;
  try { jiraUpdated = await syncTeam(env, { ...q, team: input.team }); } catch { jiraUpdated = false; }
  return { ok: true, jiraUpdated };
}

// A category added to a quote after it was made, or taken off it with everything in it: its estimate, its
// lines and any estimates still waiting to be given. A quote keeps at least one.
export async function setCategory(env, viewer, input) {
  const q = await editableQuote(env, viewer, input.id);
  const d = String(input.discipline || '');
  if (!DISCIPLINE_ORDER.includes(d)) throw new Error('Choose Software, Hardware, Site visit or Condor.');
  const { results } = await env.DB.prepare('SELECT discipline FROM quote_sections WHERE quote_id = ?').bind(q.id).all();
  const has = results.some((r) => r.discipline === d);
  const now = new Date().toISOString();
  if (input.on) {
    if (has) return { ok: true, changed: false };
    await env.DB.prepare('INSERT INTO quote_sections (quote_id, discipline, counts, chips, updated_at) VALUES (?, ?, ?, ?, ?)').bind(q.id, d, '{}', '[]', now).run();
  } else {
    if (!has) return { ok: true, changed: false };
    if (results.length <= 1) throw new Error('A quote needs at least one category.');
    await env.DB.batch([
      env.DB.prepare('DELETE FROM quote_sections WHERE quote_id = ? AND discipline = ?').bind(q.id, d),
      env.DB.prepare('DELETE FROM quote_lines WHERE quote_id = ? AND grp = ?').bind(q.id, d),
      env.DB.prepare("DELETE FROM quote_requests WHERE quote_id = ? AND discipline = ? AND status = 'pending'").bind(q.id, d),
    ]);
  }
  await env.DB.prepare('UPDATE quotes SET updated_at = ? WHERE id = ?').bind(now, q.id).run();
  return { ok: true, changed: true, quoteKey: q.quote_key };
}

export async function retryJira(env, id) {
  const q = await env.DB.prepare('SELECT * FROM quotes WHERE id = ?').bind(Number(id)).first();
  // A new potential customer's quote waits for their project in Jira.
  if (!q || q.quote_key || !q.project_key) return q;
  try {
    const key = await createInJira(env, q, { accountId: q.created_by });
    await env.DB.prepare('UPDATE quotes SET quote_key = ?, jira_error = NULL, updated_at = ? WHERE id = ?').bind(key, new Date().toISOString(), q.id).run();
  } catch (err) {
    await env.DB.prepare('UPDATE quotes SET jira_error = ? WHERE id = ?').bind(err.message.slice(0, 300), q.id).run();
  }
  return env.DB.prepare('SELECT * FROM quotes WHERE id = ?').bind(q.id).first();
}

// ---------- Quotes ----------

export async function create(env, viewer, input) {
  if (!canCreate(viewer)) throw new Error('Only the sales team and team leads can start a quote.');
  return createFor(env, viewer, input);
}

// A quote for a customer with a project in Jira, or for a new potential customer, who has
// none yet: theirs is kept in the hub and goes into Jira once their project exists.
// Also used by the PSC tile, which turns a PSC into a quote (holdJira: it sees to Jira itself).
export async function createFor(env, viewer, input) {
  const title = String(input.title || '').trim().slice(0, 200);
  if (!title) throw new Error('Give the quote a title.');
  const prospect = input.projectKey ? null : String(input.prospect || '').trim().slice(0, 120);
  if (!input.projectKey && !prospect) throw new Error('Choose the customer, or give the new potential customer\'s name.');
  if (input.projectKey && !/^[A-Z][A-Z0-9_]+$/.test(input.projectKey)) throw new Error('Choose the customer.');
  const disciplines = DISCIPLINE_ORDER.filter((d) => (input.disciplines || []).includes(d));
  if (!disciplines.length) throw new Error('Choose at least one category.');
  const team = input.team || suggestTeam(disciplines);
  if (!QUOTE_TEAMS.includes(team)) throw new Error('Choose the Promtek team: Projecting, Service or Condor.');
  const now = new Date().toISOString();
  const res = await env.DB.prepare(
    `INSERT INTO quotes (project_key, customer, title, description, status, team, created_by, created_email, created_at, updated_at, prospect, psc_key) VALUES (?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?)`
  ).bind(input.projectKey || '', String(prospect || input.customer || '').slice(0, 120), title, cleanDescription(input.description) || null, team, viewer.accountId, viewer.email, now, now,
    prospect, input.pscKey || null).run();
  const id = res.meta.last_row_id;
  await env.DB.batch(disciplines.map((d) => env.DB.prepare(
    'INSERT INTO quote_sections (quote_id, discipline, counts, chips, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).bind(id, d, '{}', '[]', now)));
  if (input.holdJira) return { id };
  // The hub keeps the quote even if Jira can't take it yet.
  const q = await retryJira(env, id);
  return { id, quoteKey: q.quote_key, jiraError: q.jira_error };
}

export async function syncDescriptionFor(env, id) {
  const q = await env.DB.prepare('SELECT * FROM quotes WHERE id = ?').bind(Number(id)).first();
  return q ? syncDescription(env, q) : null;
}

// ---------- new potential customers ----------

const plainName = (s) => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/\b(ltd|limited|plc|llp|inc|uk|group|the)\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();

// Once the new customer has a project in Jira, their quote is put there: chosen by hand,
// or found by name when exactly one project matches.
export async function linkProject(env, viewer, { id, projectKey }) {
  if (viewer && !canCreate(viewer)) throw new Error('Only the sales team and team leads can change a quote.');
  const q = await env.DB.prepare('SELECT * FROM quotes WHERE id = ?').bind(Number(id)).first();
  if (!q) throw new Error('That quote has gone.');
  if (q.project_key) throw new Error(`This quote is already in ${q.project_key}.`);
  const { customerProjects } = await import('./jira.js');
  const p = (await customerProjects(env)).find((x) => x.key === String(projectKey || '').toUpperCase());
  if (!p) throw new Error('Choose the customer\'s project from the list.');
  await env.DB.prepare('UPDATE quotes SET project_key = ?, customer = ?, updated_at = ? WHERE id = ?').bind(p.key, p.name, new Date().toISOString(), q.id).run();
  const after = await retryJira(env, q.id);
  // What was known about them as a prospect goes into the Customers tile.
  await (await import('./prospects.js')).becameCustomer(env, q.id, p.key).catch((err) => console.warn('Prospect to customer:', err.message));
  return { ok: true, project: p.key, customer: p.name, quoteKey: after?.quote_key || null, jiraError: after?.jira_error || null, was: q.prospect };
}

export async function matchProspects(env) {
  const { results } = await env.DB.prepare("SELECT id, prospect FROM quotes WHERE (project_key = '' OR project_key IS NULL) AND prospect IS NOT NULL AND status NOT IN ('lost', 'prospect') LIMIT 50").all();
  if (!results.length) return { matched: 0 };
  const { customerProjects } = await import('./jira.js');
  // Read fresh, so a project made since the last read is found.
  const projects = (await customerProjects(env, { fresh: true }).catch(() => [])).map((p) => ({ ...p, plain: plainName(p.name) }));
  let matched = 0;
  for (const q of results) {
    const want = plainName(q.prospect);
    if (want.length < 3) continue;
    const hits = projects.filter((p) => p.plain === want || (want.length >= 5 && p.plain.length >= 5 && (p.plain.startsWith(want) || want.startsWith(p.plain))));
    if (hits.length !== 1) continue;
    await linkProject(env, null, { id: q.id, projectKey: hits[0].key });
    matched++;
  }
  return { matched };
}

export async function list(env, viewer, { scope = 'open' } = {}) {
  let rows;
  if (canCreate(viewer)) {
    const where = scope === 'mine' ? "WHERE q.created_by = ? AND q.status != 'prospect'" : scope === 'open' ? "WHERE q.status IN ('open', 'ready') OR (q.status = 'accepted' AND q.epic_key IS NULL)" : "WHERE q.status != 'prospect'";
    const stmt = env.DB.prepare(`SELECT q.*, COALESCE(q.team, j.team) AS team, e.name AS created_name, e.chart_sa AS created_sa FROM quotes q LEFT JOIN employees e ON e.account_id = q.created_by
      LEFT JOIN jira_quotes j ON j.issue_key = q.quote_key ${where} ORDER BY q.id DESC LIMIT 200`);
    rows = (scope === 'mine' ? await stmt.bind(viewer.accountId).all() : await stmt.all()).results;
    const country = await scopeFor(env, viewer, 'quotes');
    if (country.only) rows = rows.filter((q) => q.created_by === viewer.accountId || country.seesRegion(quoteCountry(country, q)));
  } else {
    rows = (await env.DB.prepare(
      `SELECT DISTINCT q.*, COALESCE(q.team, (SELECT j.team FROM jira_quotes j WHERE j.issue_key = q.quote_key)) AS team, e.name AS created_name FROM quotes q JOIN quote_requests r ON r.quote_id = q.id
         LEFT JOIN employees e ON e.account_id = q.created_by WHERE r.account_id = ? ORDER BY q.id DESC LIMIT 100`
    ).bind(viewer.accountId).all()).results;
  }
  const requests = viewer.accountId ? (await env.DB.prepare(
    `SELECT r.*, q.title, q.quote_key, q.customer, e.name AS requested_name FROM quote_requests r JOIN quotes q ON q.id = r.quote_id
       LEFT JOIN employees e ON e.account_id = r.requested_by WHERE r.account_id = ? AND r.status = 'pending' ORDER BY r.id`
  ).bind(viewer.accountId).all()).results : [];
  return { quotes: rows, requests, canCreate: canCreate(viewer), teams: QUOTE_TEAMS };
}

export async function get(env, viewer, id) {
  const q = await env.DB.prepare('SELECT q.*, COALESCE(q.team, (SELECT j.team FROM jira_quotes j WHERE j.issue_key = q.quote_key)) AS team FROM quotes q WHERE id = ?').bind(Number(id)).first();
  if (!q) throw new Error('That quote has gone.');
  if (!(await canView(env, viewer, q.id))) throw new Error('This quote hasn\'t been shared with you.');
  const { results: sections } = await env.DB.prepare('SELECT s.*, e.name AS estimator FROM quote_sections s LEFT JOIN employees e ON e.account_id = s.estimator_id WHERE quote_id = ?').bind(q.id).all();
  const { results: requests } = await env.DB.prepare(
    'SELECT r.*, e.name AS name FROM quote_requests r LEFT JOIN employees e ON e.account_id = r.account_id WHERE quote_id = ? ORDER BY id'
  ).bind(q.id).all();
  const out = sections.sort((a, b) => DISCIPLINE_ORDER.indexOf(a.discipline) - DISCIPLINE_ORDER.indexOf(b.discipline))
    .map((s) => ({ ...s, counts: parse(s.counts, {}), chips: parse(s.chips, []) }));
  const withHelp = [];
  const seesVelocity = Boolean(viewer.isAdmin || viewer.tiles?.performance);
  for (const s of out) {
    const help = await suggest(env, s, { quote: q, seesVelocity });
    s.extra = await rememberSuggestion(env, q.id, s, help.suggestedHours);
    withHelp.push({ ...s, help });
  }
  const priced = withHelp.map((s) => s.help?.units).filter((u) => u?.quoted != null);
  const totals = priced.length ? { units: priced.reduce((t, u) => t + u.quoted, 0),
    price: priced.reduce((t, u) => t + (u.sitePrice ?? u.price ?? 0), 0), symbol: priced[0].symbol, unpriced: priced.some((u) => (u.sitePrice ?? u.price) == null) } : null;
  const Qr = await import('./quoter.js');
  const { plan: planned, country, items, lines, settings: qs, tokensLeft } = await planFor(env, q, { store: !q.quoter_built_at && !q.quoter_pending && !q.epic_key });
  for (const s of withHelp) if (s.help?.units) s.help.units.quotedLines = planned.quoted[s.discipline] || null;
  planned.problems.push(...await priceProblems(env, lines));
  const bought = lines.length ? await Qr.lastBought(env, lines.filter((l) => l.grp !== 'invoicing').map((l) => ({ id: l.id, code: l.part_number, supplier_sku: l.supplier_sku, name: l.name }))) : new Map();
  const SP = await import('./supplierprices.js');
  const sup = await SP.known(env, lines);
  const sites = SP.parseSites(qs.supplierSites);
  for (const g of planned.groups) for (const l of g.lines) if (l.stored) {
    l.bought = bought.get(l.id) || null;
    const c = sup.checks.get(SP.keyOf(l));
    l.priceCheck = SP.needsCheck(l) ? { checkedAt: c?.checked_at || null, cost: c?.cost ?? null, due: SP.isDue(c?.checked_at) } : null;
    l.link = SP.linkFor(l, sites, sup.pages);
    const it = l.item_id ? [...items.values()].find((x) => x.id === l.item_id) : null;
    l.itemCost = it ? (country === 'sa' ? it.cost_zar : it.cost_gbp) : null;
  }
  const locked = Boolean(q.quoter_built_at || q.quoter_pending);
  return {
    quote: { ...q, contact: parse(q.contact, null), businessCaseHtml: (await import('./richtext.js')).toHtml(q.business_case || q.description || '') }, sections: withHelp, config: await config(env), totals,
    country, symbol: country === 'sa' ? 'R' : '£',
    lines: lines.map((l) => ({ ...l, bought: bought.get(l.id) || null })),
    plan: planned, tokensLeft,
    condor: withHelp.some((s) => s.discipline === 'condor') ? condorChecklist(items, lines, country, qs) : null,
    spares: q.spares ? sparesChecklist(items, lines, country, { ...qs, parsedOptions: Qr.parseItemOptions(qs.itemOptions) }) : null,
    hardwareCounts: withHelp.some((s) => s.discipline === 'hardware') ? QP.hardwareCounts(lines) : null,
    visitTypes: (await config(env)).engineering?.jobTypes || [], rates: QP.RATES,
    supplierPrices: true,
    siteAddresses: withHelp.some((s) => s.discipline === 'engineering') ? await siteAddresses(env, q) : [],
    products: QP.PRODUCTS,
    contacts: canCreate(viewer) ? await knownContacts(env, q) : [],
    itemCategories: await Qr.categories(env), itemCount: await Qr.itemCount(env),
    quoter: { enabled: qs.enabled && Qr.configured(env), built: Boolean(q.quoter_built_at), pending: Boolean(q.quoter_pending), error: q.quoter_error || null, canRemake: Boolean(viewer.can?.developer),
      number: q.quoter_number || null, id: q.quoter_id || null, template: qs.templates[`${country}:${q.team || 'Projecting'}`] || null },
    locked, lockedMessage: locked ? LOCKED : null,
    requests: requests.map((r) => ({ ...r, answer: parse(r.answer, null) })),
    canEdit: canCreate(viewer) && !locked, teams: QUOTE_TEAMS, jiraUrl: q.quote_key ? `${env.JIRA_BASE_URL}/browse/${q.quote_key}` : null,
  };
}

const num = (v, lo, hi) => {
  if (v === '' || v == null) return null;
  const x = Number(v);
  return Number.isFinite(x) && x >= lo && x <= hi ? x : null;
};

function cleanSection(input, cfg, discipline) {
  const c = cfg[discipline] || { counts: [], chips: [] };
  const counts = {};
  for (const [k] of c.counts) { const v = num(input.counts?.[k], 0, 100000); if (v != null) counts[k] = v; }
  const allowed = new Set([...(cfg.common || []), ...c.chips]);
  return {
    job_type: discipline === 'engineering' && (c.jobTypes || []).includes(input.job_type) ? input.job_type : null,
    counts: JSON.stringify(counts),
    chips: JSON.stringify((input.chips || []).filter((x) => allowed.has(x))),
    novelty: input.novelty in NOVELTY ? input.novelty : null,
    spec: input.spec in SPEC ? input.spec : null,
    best_hours: num(input.best_hours, 0, 100000), likely_hours: num(input.likely_hours, 0, 100000), worst_hours: num(input.worst_hours, 0, 100000),
    tech: num(input.tech, 1, 5), risk: num(input.risk, 1, 5), dep: num(input.dep, 1, 5),
    reference_id: input.reference_id ? String(input.reference_id).slice(0, 40) : null,
    reference_compare: ['harder', 'same', 'easier'].includes(input.reference_compare) ? input.reference_compare : null,
    quoted_hours: num(input.quoted_hours, 0, 100000),
    line_description: input.line_description == null ? null : String(input.line_description).slice(0, 4000),
  };
}

async function writeSection(env, quoteId, discipline, data, estimatorId) {
  const elo = quoteElo(data);
  await env.DB.prepare(
    `UPDATE quote_sections SET counts = ?, chips = ?, novelty = ?, spec = ?, best_hours = ?, likely_hours = ?, worst_hours = ?,
       tech = ?, risk = ?, dep = ?, reference_id = ?, reference_compare = ?, job_elo = ?,
       estimator_id = COALESCE(?, estimator_id), updated_at = ? WHERE quote_id = ? AND discipline = ?`
  ).bind(data.counts, data.chips, data.novelty, data.spec, data.best_hours, data.likely_hours, data.worst_hours,
    data.tech, data.risk, data.dep, data.reference_id, data.reference_compare, elo,
    estimatorId, new Date().toISOString(), quoteId, discipline).run();
  if (data.line_description !== undefined && data.line_description !== null) {
    await env.DB.prepare('UPDATE quote_sections SET line_description = ? WHERE quote_id = ? AND discipline = ?').bind(data.line_description, quoteId, discipline).run().catch(() => null);
  }
}

export async function saveSection(env, viewer, input) {
  if (!canCreate(viewer)) throw new Error('Only the sales team and team leads can change a quote.');
  const q = await env.DB.prepare('SELECT * FROM quotes WHERE id = ?').bind(Number(input.quoteId)).first();
  if (!q) throw new Error('That quote has gone.');
  if (q.epic_key) throw new Error('This quote has become an order, so it can no longer change.');
  if (q.quoter_built_at || q.quoter_pending) throw new Error(LOCKED);
  const data = cleanSection(input.data || {}, await config(env), input.discipline);
  // Whoever gives the hours is the estimator, so their bias can be learned.
  const estimator = data.likely_hours != null ? (input.estimatorId || viewer.accountId) : null;
  await writeSection(env, q.id, input.discipline, data, estimator);
  await env.DB.prepare('UPDATE quotes SET updated_at = ? WHERE id = ?').bind(new Date().toISOString(), q.id).run();
  const s = await env.DB.prepare('SELECT * FROM quote_sections WHERE quote_id = ? AND discipline = ?').bind(q.id, input.discipline).first();
  const quote = await env.DB.prepare('SELECT q.*, COALESCE(q.team, (SELECT j.team FROM jira_quotes j WHERE j.issue_key = q.quote_key)) AS team FROM quotes q WHERE id = ?').bind(q.id).first();
  if (Array.isArray(input.data?.countsTyped)) {
    const ex = QP.extraOf(s);
    ex.countsTyped = [...new Set(input.data.countsTyped.map(String))].slice(0, 20);
    await setExtra(env, q.id, input.discipline, ex);
    s.extra = JSON.stringify(ex);
  }
  const help = await suggest(env, { ...s, counts: parse(s.counts, {}), chips: parse(s.chips, []) }, { quote, seesVelocity: Boolean(viewer.isAdmin || viewer.tiles?.performance) });
  await rememberSuggestion(env, q.id, s, help.suggestedHours);
  return { help, plan: await planOf(env, q.id) };
}

export async function setStatus(env, viewer, input) {
  if (!canCreate(viewer)) throw new Error('Only the sales team and team leads can change a quote.');
  if (!['open', 'ready', 'lost', 'accepted'].includes(input.status)) throw new Error('Unknown status.');
  const q = await env.DB.prepare('SELECT * FROM quotes WHERE id = ?').bind(Number(input.id)).first();
  if (!q) throw new Error('That quote has gone.');
  // A customer with a project says yes by their order arriving; a new potential customer's yes is marked here.
  if (input.status === 'accepted' && !q.prospect) throw new Error('A customer\'s quote is accepted when its order is made in Jira.');
  await env.DB.prepare('UPDATE quotes SET status = ?, updated_at = ? WHERE id = ?').bind(input.status, new Date().toISOString(), q.id).run();
  // Ready adds the estimates under the description; going back takes them off again.
  const changesJira = input.status === 'ready' || q.status === 'ready';
  const jiraUpdated = changesJira ? await syncDescription(env, { ...q, status: input.status }) : null;
  return { ok: true, jiraUpdated };
}

export async function saveDescription(env, viewer, input) {
  if (!canCreate(viewer)) throw new Error('Only the sales team and team leads can change a quote.');
  const q = await env.DB.prepare('SELECT * FROM quotes WHERE id = ?').bind(Number(input.id)).first();
  if (!q) throw new Error('That quote has gone.');
  if (q.epic_key) throw new Error('This quote has become an order, so it can no longer change.');
  if (q.quoter_built_at || q.quoter_pending) throw new Error(LOCKED);
  // Formatted text keeps its formatting; plain text is kept for everything that can't show it.
  const R = await import('./richtext.js');
  const html = input.html != null ? R.sanitize(input.html) || null : null;
  const description = html ? cleanDescription(R.toText(html)) || null : cleanDescription(input.description) || null;
  await env.DB.prepare('UPDATE quotes SET description = ?, business_case = ?, updated_at = ? WHERE id = ?').bind(description, html, new Date().toISOString(), q.id).run().catch(async (err) => {
    // Before schema-092, just the plain text.
    if (!/business_case/.test(err.message)) throw err;
    await env.DB.prepare('UPDATE quotes SET description = ?, updated_at = ? WHERE id = ?').bind(description, new Date().toISOString(), q.id).run();
  });
  return { ok: true, html, jiraUpdated: await syncDescription(env, { ...q, description, business_case: html }) };
}

export const DISCIPLINE_LABELS = { software: 'Software', hardware: 'Hardware', engineering: 'Site visit', condor: 'Condor' };
export const LOCKED = 'For further edits to this Quote please edit the Quote in Quoter.';

// ---------- Asking an engineer ----------

export async function ask(env, viewer, input) {
  if (!canCreate(viewer)) throw new Error('Only the sales team and team leads can ask for an estimate.');
  const q = await env.DB.prepare('SELECT * FROM quotes WHERE id = ?').bind(Number(input.quoteId)).first();
  if (!q) throw new Error('That quote has gone.');
  const who = await env.DB.prepare('SELECT account_id, name, email FROM employees WHERE account_id = ? AND active = 1').bind(input.accountId).first();
  if (!who) throw new Error('Choose who to ask.');
  if (!DISCIPLINE_ORDER.includes(input.discipline)) throw new Error('Which category?');
  const note = String(input.note || '').trim().slice(0, 1000) || null;
  const res = await env.DB.prepare(
    'INSERT INTO quote_requests (quote_id, discipline, account_id, requested_by, note, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).bind(q.id, input.discipline, who.account_id, viewer.accountId, note, new Date().toISOString()).run();
  const asker = viewer.employee?.name || viewer.email;
  await raiseAlert(env, {
    kind: 'quote-request', dedupe: `quote-request:${res.meta.last_row_id}`, recipient: who.email,
    subject: `${asker} would like your estimate for ${q.customer || 'a quote'}`,
    body: `${asker} is quoting ${q.title}${q.quote_key ? ` (${q.quote_key})` : ''} for ${q.customer || 'a customer'} and would like your view on the ${DISCIPLINE_LABELS[input.discipline]} side.\n\n`
      + (note ? `${note}\n\n` : '') + 'Open Quotes in the hub to answer. It takes a couple of minutes.',
  });
  await sendAlerts(env).catch(() => {});
  return { ok: true };
}

export async function answer(env, viewer, input) {
  const r = await env.DB.prepare('SELECT * FROM quote_requests WHERE id = ?').bind(Number(input.requestId)).first();
  if (!r || r.account_id !== viewer.accountId) throw new Error('That request isn\'t yours to answer.');
  if (r.status !== 'pending') throw new Error('That has already been answered.');
  const q = await env.DB.prepare('SELECT * FROM quotes WHERE id = ?').bind(r.quote_id).first();
  const data = cleanSection(input.data || {}, await config(env), r.discipline);
  if (data.likely_hours == null) throw new Error('Give at least your likely hours.');
  const comment = String(input.comment || '').trim().slice(0, 2000) || null;
  const now = new Date().toISOString();
  await env.DB.prepare("UPDATE quote_requests SET status = 'answered', answer = ?, comment = ?, answered_at = ? WHERE id = ?")
    .bind(JSON.stringify({ ...data, counts: parse(data.counts, {}), chips: parse(data.chips, []) }), comment, now, r.id).run();

  // An empty section takes the answer as it stands; otherwise sales chooses.
  const s = await env.DB.prepare('SELECT likely_hours FROM quote_sections WHERE quote_id = ? AND discipline = ?').bind(r.quote_id, r.discipline).first();
  let applied = false;
  if (s && s.likely_hours == null && !q.epic_key) { await writeSection(env, r.quote_id, r.discipline, data, viewer.accountId); applied = true; }

  let commented = false;
  if (q.quote_key) {
    const name = viewer.employee?.name || viewer.email;
    const text = `${name}'s estimate for ${DISCIPLINE_LABELS[r.discipline]}: best ${hoursText(data.best_hours)}, likely ${hoursText(data.likely_hours)}, worst ${hoursText(data.worst_hours)}.`
      + `${data.novelty ? ` Done before: ${{ exact: 'this exact thing', similar: 'something similar', never: 'never' }[data.novelty]}.` : ''}`
      + `${comment ? `\n\n${comment}` : ''}`;
    try {
      await jira(env, `/rest/api/3/issue/${encodeURIComponent(q.quote_key)}/comment`, { method: 'POST', body: JSON.stringify({ body: adf(text) }) });
      await env.DB.prepare('UPDATE quote_requests SET jira_commented = 1 WHERE id = ?').bind(r.id).run();
      commented = true;
    } catch { /* kept in the hub and shown on the quote */ }
  }
  return { ok: true, applied, commented };
}

export async function useAnswer(env, viewer, requestId) {
  if (!canCreate(viewer)) throw new Error('Only the sales team and team leads can change a quote.');
  const r = await env.DB.prepare('SELECT * FROM quote_requests WHERE id = ?').bind(Number(requestId)).first();
  if (!r?.answer) throw new Error('There is no answer to use.');
  const a = JSON.parse(r.answer);
  await writeSection(env, r.quote_id, r.discipline, { ...a, counts: JSON.stringify(a.counts || {}), chips: JSON.stringify(a.chips || []) }, r.account_id);
  return { ok: true };
}

// ---------- Reference jobs, suggestions and the learning model ----------

// Finished categories with whatever was known when they were quoted.
async function history(env, discipline) {
  const { results } = await env.DB.prepare(
    `SELECT c.issue_id, c.issue_key, c.epic_key, c.project_name, c.summary, c.done_date, c.estimate_seconds, c.actual_seconds,
            c.score_tech, c.score_risk, c.score_dep, m.job_elo_after AS learned_elo, m.job_elo AS rated_elo,
            s.quote_id, s.job_type, s.counts, s.chips, s.novelty, s.spec, s.likely_hours, s.estimator_id, s.tech, s.risk, s.dep,
            k.actual AS checked_counts
       FROM completed_jobs c
       LEFT JOIN elo_matches m ON m.category_id = c.issue_id AND m.status = 'rated'
       LEFT JOIN quotes q ON q.epic_key = c.epic_key
       LEFT JOIN quote_sections s ON s.quote_id = q.id AND s.discipline = c.discipline
       LEFT JOIN count_checks k ON k.category_id = c.issue_id AND k.status = 'done'
      WHERE c.kind = 'category' AND c.discipline = ? AND c.actual_seconds > 0
      ORDER BY c.done_date DESC LIMIT 500`
  ).bind(discipline).all();
  return results.map((r) => ({
    ...r,
    counts: parse(r.checked_counts, null) || parse(r.counts, null),
    chips: parse(r.chips, null),
    tech: r.tech ?? r.score_tech, risk: r.risk ?? r.score_risk, dep: r.dep ?? r.score_dep,
  }));
}

export function similarity(s, h) {
  let total = 0, weight = 0;
  const add = (score, w) => { total += score * w; weight += w; };
  if (s.chips?.length || (h.chips && h.chips.length)) {
    if (h.chips) {
      const a = new Set(s.chips || []), b = new Set(h.chips);
      const union = new Set([...a, ...b]);
      add(union.size ? [...a].filter((x) => b.has(x)).length / union.size : 1, 2);
    }
  }
  if (h.counts && s.counts && Object.keys({ ...s.counts, ...h.counts }).length) {
    const keys = Object.keys({ ...s.counts, ...h.counts });
    add(keys.reduce((a, k) => {
      const x = s.counts[k] || 0, y = h.counts[k] || 0;
      return a + (x === y ? 1 : Math.min(x, y) / Math.max(x, y));
    }, 0) / keys.length, 2);
  }
  if (s.job_type && h.job_type) add(s.job_type === h.job_type ? 1 : 0, 1);
  if (s.novelty && h.novelty) add(1 - Math.abs(NOVELTY[s.novelty] - NOVELTY[h.novelty]), 0.5);
  const scores = ['tech', 'risk', 'dep'].filter((k) => s[k] != null && h[k] != null);
  if (scores.length) add(scores.reduce((a, k) => a + 1 - Math.abs(s[k] - h[k]) / 4, 0) / scores.length, 1);
  const hours = s.likely_hours, est = h.estimate_seconds ? h.estimate_seconds / 3600 : h.actual_seconds / 3600;
  if (hours && est) add(1 - Math.min(1, Math.abs(Math.log(hours / est)) / Math.log(4)), 1);
  return weight ? total / weight : 0;
}

function features(row, cfg, discipline) {
  const c = cfg[discipline] || { counts: [], chips: [] };
  const counts = row.counts || {};
  const chips = new Set(row.chips || []);
  const f = [1];
  for (const [k] of c.counts) f.push(Math.log1p(counts[k] || 0));
  for (const chip of [...(cfg.common || []), ...c.chips]) f.push(chips.has(chip) ? 1 : 0);
  if (discipline === 'engineering') for (const t of c.jobTypes || []) f.push(row.job_type === t ? 1 : 0);
  f.push(row.novelty ? NOVELTY[row.novelty] : 0.5, row.spec ? SPEC[row.spec] : 0.5);
  return f;
}

// Ridge regression by the normal equations; small data, so plain arrays do.
export function ridge(X, y, lambda = 1) {
  const p = X[0].length;
  const A = Array.from({ length: p }, (_, i) => Array.from({ length: p }, (_, j) => X.reduce((a, r) => a + r[i] * r[j], 0) + (i === j && i > 0 ? lambda : 0)));
  const b = Array.from({ length: p }, (_, i) => X.reduce((a, r, n) => a + r[i] * y[n], 0));
  for (let col = 0; col < p; col++) {
    let pivot = col;
    for (let r = col + 1; r < p; r++) if (Math.abs(A[r][col]) > Math.abs(A[pivot][col])) pivot = r;
    [A[col], A[pivot]] = [A[pivot], A[col]]; [b[col], b[pivot]] = [b[pivot], b[col]];
    if (Math.abs(A[col][col]) < 1e-12) continue;
    for (let r = 0; r < p; r++) {
      if (r === col) continue;
      const f = A[r][col] / A[col][col];
      for (let k = col; k < p; k++) A[r][k] -= f * A[col][k];
      b[r] -= f * b[col];
    }
  }
  return b.map((v, i) => (Math.abs(A[i][i]) < 1e-12 ? 0 : v / A[i][i]));
}
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);

export async function suggest(env, section, { quote = null, seesVelocity = false } = {}) {
  const cfg = await config(env);
  const past = await history(env, section.discipline);
  const references = past
    .map((h) => ({ h, sim: similarity(section, h) }))
    .filter((x) => x.sim > 0.35)
    .sort((a, b) => b.sim - a.sim)
    .slice(0, 5)
    .map(({ h, sim }) => ({
      id: h.issue_id, key: h.issue_key, customer: h.project_name, summary: h.summary, doneDate: h.done_date, similarity: Math.round(sim * 100) / 100,
      estimateHours: h.estimate_seconds ? h.estimate_seconds / 3600 : null, actualHours: h.actual_seconds / 3600,
      learnedElo: h.learned_elo, quoted: Boolean(h.quote_id),
    }));

  const { best_hours: b, likely_hours: l, worst_hours: w } = section;
  const pert = l != null ? (b != null && w != null ? (b + 4 * l + w) / 6 : l) : null;
  const ratios = references.filter((r) => r.estimateHours).map((r) => r.actualHours / r.estimateHours);
  const refFactor = ratios.length >= 3 ? Math.min(3, Math.max(0.5, median(ratios))) : null;

  // How this estimator's likely hours have compared with what happened.
  let bias = null;
  if (section.estimator_id) {
    const theirs = past.filter((h) => h.estimator_id === section.estimator_id && h.likely_hours).map((h) => (h.actual_seconds / 3600) / h.likely_hours);
    if (theirs.length >= 3) bias = { ratio: median(theirs), jobs: theirs.length };
  }

  // The model only speaks once there's enough quoted, finished work behind it.
  const trained = past.filter((h) => h.quote_id && h.counts);
  let model = null;
  if (trained.length >= MODEL_MIN_JOBS) {
    const X = trained.map((h) => features(h, cfg, section.discipline));
    const beta = ridge(X, trained.map((h) => Math.log(h.actual_seconds / 3600)));
    const x = features(section, cfg, section.discipline);
    const eloRows = trained.filter((h) => h.learned_elo != null);
    let elo = null;
    if (eloRows.length >= MODEL_MIN_JOBS) {
      const XE = eloRows.map((h) => [...features(h, cfg, section.discipline), h.tech ?? 3, h.risk ?? 3, h.dep ?? 3]);
      const betaE = ridge(XE, eloRows.map((h) => h.learned_elo), 5);
      elo = dot([...x, section.tech ?? 3, section.risk ?? 3, section.dep ?? 3], betaE);
    }
    model = { hours: Math.exp(dot(x, beta)), elo, jobs: trained.length };
  }

  // Units: the hours at the estimator's Velocity, and what similar jobs took in Units.
  let units = null;
  // A finished job picked as easier, about the same or harder than this one.
  let picked = null;
  if (section.reference_id && REF_FACTOR[section.reference_compare]) {
    const h = past.find((x) => String(x.issue_id) === String(section.reference_id));
    if (h?.actual_seconds) picked = { key: h.issue_key, compare: section.reference_compare, actualHours: h.actual_seconds / 3600, hours: (h.actual_seconds / 3600) * REF_FACTOR[section.reference_compare] };
  }
  const fromEstimate = pert != null ? pert * (refFactor ?? 1) : null;
  const suggestedHours = fromEstimate != null ? (picked ? (fromEstimate + picked.hours) / 2 : fromEstimate) : picked ? picked.hours : (model?.hours ?? null);
  try {
    units = await unitsFor(env, quote, section, suggestedHours);
    if (!seesVelocity) delete units.velocity;
    const P = await import('./performance.js');
    const taken = await P.unitsOn(env, references.map((r) => r.id), units.unitHours);
    const { results: qv } = references.length ? await env.DB.prepare(`SELECT q.epic_key, s.unit_velocity FROM quote_sections s JOIN quotes q ON q.id = s.quote_id
       WHERE s.discipline = ? AND s.unit_velocity IS NOT NULL AND q.epic_key IS NOT NULL`).bind(section.discipline).all() : { results: [] };
    const vOf = new Map(qv.map((r) => [r.epic_key, r.unit_velocity]));
    const epicOf = new Map(past.map((h) => [h.issue_id, h.epic_key]));
    for (const r of references) {
      const t = taken.get(String(r.id));
      r.unitsTaken = t && t.hours ? t.units : r.actualHours / units.unitHours;
      r.people = t?.people || 0;
      r.unitsQuoted = r.estimateHours ? (r.estimateHours * (vOf.get(epicOf.get(r.id)) || 1)) / units.unitHours : null;
    }
  } catch (err) { console.warn('Units for the quote:', err.message); }

  return {
    units,
    references,
    pert,
    refFactor,
    picked,
    suggestedHours,
    bias,
    model,
    modelNeeds: Math.max(0, MODEL_MIN_JOBS - trained.length),
    jobElo: quoteElo(section),
  };
}

// ---------- When the quote becomes an order ----------

const quoteNumberOf = (issue) => {
  const v = issue.fields?.[QUOTE_NUMBER_FIELD];
  return String(typeof v === 'object' && v ? v.value ?? '' : v ?? '').trim().toUpperCase() || null;
};

async function alertAdmin(env, dedupe, subject, body) {
  await raiseAlert(env, { kind: 'quote-handoff', dedupe, subject, body });
}

// Puts each quoted category's difficulty and hours on the new order in Jira.
export async function handOff(env) {
  const { results: waiting } = await env.DB.prepare('SELECT * FROM quotes WHERE quote_key IS NOT NULL AND epic_key IS NULL').all();
  if (!waiting.length) return { linked: 0 };
  const byKey = new Map(waiting.map((q) => [q.quote_key.toUpperCase(), q]));
  const epics = await searchJql(env, `${customerFilter} AND issuetype = Epic AND cf[${QUOTE_NUMBER_FIELD.split('_')[1]}] is not EMPTY AND created >= -60d`,
    ['summary', 'created', QUOTE_NUMBER_FIELD], { limit: 300 });
  let linked = 0;
  for (const epic of epics) {
    const q = byKey.get(quoteNumberOf(epic));
    if (!q) continue;
    const cats = await searchJql(env, `parent = ${epic.key} AND issuetype not in subTaskIssueTypes()`, ['summary', 'issuetype']);
    const byDiscipline = new Map(cats.filter(disciplineOf).map((c) => [disciplineOf(c), c]));
    const { results: sections } = await env.DB.prepare('SELECT * FROM quote_sections WHERE quote_id = ?').bind(q.id).all();
    const missing = sections.filter((s) => !byDiscipline.has(s.discipline));
    const ageDays = (Date.now() - Date.parse(epic.fields?.created || Date.now())) / 86_400_000;
    // Categories can arrive after the order; give them a week before saying so.
    if (missing.length && ageDays < 7) continue;
    try {
      const epicFields = {};
      for (const s of sections) {
        const cat = byDiscipline.get(s.discipline);
        if (!cat) continue;
        const map = DISCIPLINES[s.discipline];
        const hours = s.quoted_hours ?? s.likely_hours;
        const fields = {};
        if (s.job_elo != null) fields[env.FIELD_ELO] = Math.round(s.job_elo);
        if (hours) fields.timetracking = { originalEstimate: `${Math.round(hours * 10) / 10}h` };
        if (Object.keys(fields).length) {
          await jira(env, `/rest/api/3/issue/${encodeURIComponent(cat.key)}`, { method: 'PUT', body: JSON.stringify({ fields }) });
        }
        if (hours) {
          await env.DB.prepare(
            `INSERT INTO quote_splits (category_id, category_key, quote_id, seconds, status, handed_off_at) VALUES (?, ?, ?, ?, 'pending', ?)
             ON CONFLICT(category_id) DO UPDATE SET seconds = excluded.seconds, status = 'pending', handed_off_at = excluded.handed_off_at`
          ).bind(String(cat.id), cat.key, q.id, Math.round(hours * 36) * 100, new Date().toISOString()).run();
        }
        if (s.tech != null) epicFields[map.tech] = s.tech;
        if (s.risk != null) epicFields[map.risk] = s.risk;
        if (s.dep != null) epicFields[map.dep] = s.dep;
        await env.DB.prepare('UPDATE quote_sections SET category_id = ? WHERE quote_id = ? AND discipline = ?').bind(String(cat.id), q.id, s.discipline).run();
      }
      if (Object.keys(epicFields).length) {
        await jira(env, `/rest/api/3/issue/${encodeURIComponent(epic.key)}`, { method: 'PUT', body: JSON.stringify({ fields: epicFields }) });
      }
      await env.DB.prepare("UPDATE quotes SET epic_key = ?, epic_id = ?, status = 'won', handed_off_at = ?, handoff_error = NULL, updated_at = ? WHERE id = ?")
        .bind(epic.key, String(epic.id), new Date().toISOString(), new Date().toISOString(), q.id).run();
      linked++;
      if (missing.length) {
        await alertAdmin(env, `quote-missing:${q.id}`, `${epic.key} has no category for part of quote ${q.quote_key}`,
          `${q.quote_key} was quoted with ${missing.map((s) => DISCIPLINE_LABELS[s.discipline]).join(', ')}, but ${epic.key} still has no matching category after a week. The rest has been filled in.`);
      }
    } catch (err) {
      // Nothing is marked as done, so the whole hand-off is tried again next hour.
      await env.DB.prepare('UPDATE quotes SET handoff_error = ? WHERE id = ?').bind(err.message.slice(0, 300), q.id).run();
      await alertAdmin(env, `quote-handoff:${q.id}:${londonDate()}`, `Jira couldn't take the quoted figures for ${epic.key}`,
        `The hub tried to put the figures from ${q.quote_key} onto ${epic.key} and Jira refused: ${err.message.slice(0, 200)}\nIt tries again every hour, and the figures are safe in the hub.`);
    }
  }
  return { linked };
}

// ---------- Sharing a category's hours across its subtasks ----------

// The weights agreed with the teams, until finished jobs show how the time
// really divides. A subtask type not listed counts as 1.
export const STAGE_WEIGHTS = {
  hardware: { 'New Design': 2, 'New Purchase Order': 1, 'New Build': 2, 'New Configuration & Testing': 2, 'New Dispatch': 1 },
  software: { 'New Software Development': 3, 'New Download Phase': 1 },
  engineering: { 'New Order Site Visit': 1 },
  condor: { 'New Condor Development': 3, 'New Download Phase': 1 },
};
const LEARNED_MIN_JOBS = 10;       // finished categories needed per subtask type before data takes over
const SPLIT_WAIT_DAYS = 7;         // subtasks can arrive after the order
const SPLIT_RECHECK_DAYS = 14;     // late subtasks get a share for this long
const SPLIT_WRITES_PER_RUN = 15;        // with one search per category, a turn stays well inside 50 calls

// From finished jobs, older orders included: the typical share of a category's time each subtask type takes.
export const learnedShares = (env, discipline) => stageShares(env, discipline);

// Shares out whole minutes so the subtasks add up to the category exactly.
export function splitMinutes(totalMinutes, weights) {
  const sum = weights.reduce((a, w) => a + w, 0);
  if (!sum) return weights.map(() => 0);
  const raw = weights.map((w) => (totalMinutes * w) / sum);
  const out = raw.map(Math.floor);
  let left = totalMinutes - out.reduce((a, m) => a + m, 0);
  const order = raw.map((r, i) => [r - Math.floor(r), i]).sort((a, b) => b[0] - a[0]);
  for (let k = 0; left > 0; k = (k + 1) % order.length, left--) out[order[k][1]]++;
  return out;
}

export function planSplit(discipline, subtasks, seconds, learned) {
  const types = subtasks.map((t) => t.type);
  const useData = types.length > 0 && types.every((t) => (learned.get(t)?.jobs || 0) >= LEARNED_MIN_JOBS);
  const fixed = STAGE_WEIGHTS[discipline] || {};
  const weights = types.map((t) => (useData ? learned.get(t).share : fixed[t] ?? 1));
  const minutes = splitMinutes(Math.round(seconds / 60), weights);
  return { method: useData ? 'data' : 'weights', subtasks: subtasks.map((t, i) => ({ ...t, minutes: minutes[i] })) };
}

async function subtasksOf(env, categoryKey) {
  const issues = await searchJql(env, `parent = ${categoryKey} ORDER BY created ASC`, ['issuetype', 'timeoriginalestimate', 'summary']);
  return issues.map((i) => ({ id: String(i.id), key: i.key, type: i.fields?.issuetype?.name || '', current: i.fields?.timeoriginalestimate ?? null }));
}

// Pending splits are written a few at a time; categories already split are
// rechecked once a day for a fortnight in case more subtasks have arrived.
export async function splitStep(env, { maxWrites = SPLIT_WRITES_PER_RUN } = {}) {
  const now = Date.now();
  const recheckFrom = new Date(now - SPLIT_RECHECK_DAYS * 86_400_000).toISOString();
  const dayAgo = new Date(now - 86_400_000).toISOString();
  const { results: due } = await env.DB.prepare(
    `SELECT * FROM quote_splits WHERE status = 'pending'
        OR (status = 'done' AND handed_off_at >= ? AND (checked_at IS NULL OR checked_at < ?)) ORDER BY handed_off_at LIMIT 6`
  ).bind(recheckFrom, dayAgo).all();
  if (!due.length) return { idle: true };
  let writes = 0;
  for (const row of due) {
    if (writes >= maxWrites) break;
    const subs = await subtasksOf(env, row.category_key);
    const stamp = new Date().toISOString();
    if (!subs.length) {
      const waited = now - Date.parse(row.handed_off_at) > SPLIT_WAIT_DAYS * 86_400_000;
      await env.DB.prepare('UPDATE quote_splits SET checked_at = ?, status = ? WHERE category_id = ?')
        .bind(stamp, waited ? 'done' : row.status, row.category_id).run();
      continue;
    }
    const previous = JSON.parse(row.subtasks || '[]');
    if (row.status === 'done') {
      const sameSet = previous.length === subs.length && subs.every((s) => previous.some((p) => p.id === s.id));
      // Someone has set their own figures: leave them be.
      const untouched = subs.every((s) => { const p = previous.find((x) => x.id === s.id); return !p || s.current === p.minutes * 60; });
      if (sameSet || !untouched) {
        await env.DB.prepare('UPDATE quote_splits SET checked_at = ? WHERE category_id = ?').bind(stamp, row.category_id).run();
        continue;
      }
    }
    const cat = await env.DB.prepare('SELECT discipline FROM quote_sections WHERE category_id = ?').bind(row.category_id).first();
    const plan = planSplit(cat?.discipline, subs, row.seconds, await learnedShares(env, cat?.discipline));
    let failed = null;
    for (const s of plan.subtasks) {
      if (s.current === s.minutes * 60) continue;
      if (writes >= maxWrites) { failed = 'carry on'; break; }
      try {
        await jira(env, `/rest/api/3/issue/${encodeURIComponent(s.key)}`, { method: 'PUT', body: JSON.stringify({ fields: { timetracking: { originalEstimate: `${s.minutes}m` } } }) });
        writes++;
      } catch (err) { failed = err.message.slice(0, 300); break; }
    }
    const finished = !failed;
    await env.DB.prepare('UPDATE quote_splits SET status = ?, method = ?, subtasks = ?, checked_at = ?, error = ? WHERE category_id = ?')
      .bind(finished ? 'done' : 'pending', plan.method, JSON.stringify(plan.subtasks.map(({ current, ...s }) => s)), stamp,
        failed === 'carry on' ? null : failed, row.category_id).run();
  }
  return { writes };
}

// After a quoted category finishes, its team lead is asked whether the counts were right.
export async function queueCountChecks(env) {
  const { results } = await env.DB.prepare(
    `SELECT c.issue_id, c.issue_key, c.team, s.quote_id, s.discipline, s.counts FROM completed_jobs c
       JOIN quotes q ON q.epic_key = c.epic_key
       JOIN quote_sections s ON s.quote_id = q.id AND s.discipline = c.discipline
       LEFT JOIN count_checks k ON k.category_id = c.issue_id
      WHERE c.kind = 'category' AND k.category_id IS NULL`
  ).all();
  const now = new Date().toISOString();
  for (const r of results) {
    await env.DB.prepare(
      'INSERT INTO count_checks (category_id, category_key, quote_id, discipline, team, quoted, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING'
    ).bind(r.issue_id, r.issue_key, r.quote_id, r.discipline, r.team, r.counts || '{}', now).run();
  }
  return { queued: results.length };
}

export async function pendingCountChecks(env, viewer) {
  if (!viewer.isLead) return [];
  const { results } = await env.DB.prepare(
    `SELECT k.*, q.title, q.customer, q.quote_key FROM count_checks k JOIN quotes q ON q.id = k.quote_id WHERE k.status = 'pending' ORDER BY k.created_at`
  ).all();
  const cfg = await config(env);
  return results
    .filter((k) => forMe(viewer, k.team))
    .filter((k) => Object.keys(parse(k.quoted, {})).length)
    .map((k) => ({ ...k, quoted: parse(k.quoted, {}), labels: Object.fromEntries((cfg[k.discipline]?.counts || [])) }));
}

export async function checkCounts(env, viewer, input) {
  if (!viewer.isLead) throw new Error('Only team leads can check counts.');
  const k = await env.DB.prepare('SELECT * FROM count_checks WHERE category_id = ?').bind(String(input.categoryId)).first();
  if (!k || k.status !== 'pending') throw new Error('That has already been checked.');
  const quoted = parse(k.quoted, {});
  let actual = quoted;
  if (input.counts) {
    actual = {};
    for (const key of Object.keys(quoted)) { const v = num(input.counts[key], 0, 100000); actual[key] = v ?? quoted[key]; }
  }
  const status = input.skip ? 'skipped' : 'done';
  await env.DB.prepare('UPDATE count_checks SET actual = ?, status = ?, checked_by = ?, checked_at = ? WHERE category_id = ?')
    .bind(status === 'done' ? JSON.stringify(actual) : null, status, viewer.email, new Date().toISOString(), k.category_id).run();
  return { ok: true };
}

export async function hourly(env) {
  const { results } = await env.DB.prepare('SELECT id FROM quotes WHERE quote_key IS NULL LIMIT 10').all();
  for (const q of results) await retryJira(env, q.id);
  const { results: unsynced } = await env.DB.prepare('SELECT * FROM quotes WHERE description_synced = 0 AND quote_key IS NOT NULL LIMIT 10').all();
  for (const q of unsynced) await syncDescription(env, q);
  await (await import('./prospects.js')).adoptOldQuotes(env).catch(() => {});
  const prospects = await matchProspects(env).catch(() => ({ matched: 0 }));
  const handed = await handOff(env);
  const checks = await queueCountChecks(env);
  await (await import('./quoter.js')).flushCosts(env).catch((err) => console.warn('Item costs to Quoter:', err.message));
  return { ...handed, ...checks, ...prospects };
}

// ---------- The customer contact, items and building in Quoter ----------

// Contacts known for the customer: the Customers tile's, those used on earlier quotes (the hub's and Quoter's), and the prospect's.
async function knownContacts(env, q) {
  const out = [];
  const split = (name) => { const parts = String(name || '').trim().split(/\s+/); return { firstName: parts.shift() || '', lastName: parts.join(' ') }; };
  if (q.project_key) {
    const { results } = await env.DB.prepare('SELECT * FROM customer_contacts WHERE project_key = ? AND hidden = 0 AND email IS NOT NULL ORDER BY is_primary DESC, name')
      .bind(q.project_key).all().catch(() => ({ results: [] }));
    for (const c of results) out.push({ ...split(c.name), email: c.email, phone: c.phone || '', title: c.job_title || '', organization: q.customer || '', from: c.is_primary ? `Primary contact${c.primary_for ? ` for ${c.primary_for}` : ''}` : 'Customers tile' });
    const { results: past } = await env.DB.prepare("SELECT contact FROM quotes WHERE project_key = ? AND contact IS NOT NULL AND id != ? ORDER BY id DESC LIMIT 10").bind(q.project_key, q.id).all().catch(() => ({ results: [] }));
    for (const r of past) { const c = parse(r.contact, null); if (c?.email) out.push({ ...c, from: 'An earlier quote' }); }
  }
  // The people the customer's quotes have gone to in Quoter, with their details as Quoter has them.
  if (q.customer) {
    const fromQuoter = await (await import('./quotercontacts.js')).forCustomer(env, q.customer);
    // A contact already listed from the hub gets Quoter's fuller details (phone, address) where the hub had none.
    for (const c of fromQuoter) {
      const same = out.find((x) => String(x.email).toLowerCase() === c.email);
      if (same) for (const k of Object.keys(c)) { if (k !== 'from' && !same[k] && c[k]) same[k] = c[k]; }
      else out.push(c);
    }
  }
  const p = await env.DB.prepare('SELECT * FROM prospects WHERE quote_id = ? OR held_quote_id = ? LIMIT 1').bind(q.id, q.id).first().catch(() => null);
  if (p?.contact_email) out.push({ ...split(p.contact_name), email: p.contact_email, phone: p.contact_phone || '', title: p.contact_title || '', organization: p.name || q.customer || '', address: p.billing_address || p.site_address || '', from: 'Prospect' });
  const seen = new Set();
  return out.filter((c) => { const k = String(c.email).toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
}

async function editableQuote(env, viewer, id) {
  if (!canCreate(viewer)) throw new Error('Only the sales team and team leads can change a quote.');
  const q = await env.DB.prepare('SELECT * FROM quotes WHERE id = ?').bind(Number(id)).first();
  if (!q) throw new Error('That quote has gone.');
  if (q.epic_key) throw new Error('This quote has become an order, so it can no longer change.');
  if (q.quoter_built_at || q.quoter_pending) throw new Error(LOCKED);
  return q;
}

const CONTACT_FIELDS = ['firstName', 'lastName', 'email', 'phone', 'mobile', 'title', 'organization', 'address', 'address2', 'city', 'postcode', 'country'];
export async function saveContact(env, viewer, input) {
  const q = await editableQuote(env, viewer, input.id);
  const c = Object.fromEntries(CONTACT_FIELDS.map((k) => [k, String(input.contact?.[k] ?? '').trim().slice(0, k === 'address' ? 300 : 160)]));
  // The country is kept as the code Quoter knows ("UK" is GB), or left blank to follow the quote's country.
  if (c.country) c.country = (await import('./quoter.js')).countryCode(c.country, /^(sa|za|rsa|south africa)$/i.test(c.country) ? 'sa' : 'uk');
  if (c.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email)) throw new Error('That email address doesn\'t look right.');
  if (c.country) c.country = c.country.toUpperCase().slice(0, 2);
  await env.DB.prepare('UPDATE quotes SET contact = ?, updated_at = ? WHERE id = ?').bind(JSON.stringify(c), new Date().toISOString(), q.id).run();
  return { ok: true, contact: c };
}

const LINE_GROUPS = ['invoicing', ...DISCIPLINE_ORDER, 'general'];
// The Quoter categories each section takes. Everything else takes whatever the others don't.
export const GROUP_CATEGORIES = { hardware: ['Hardware'], software: ['Software'], condor: ['Condor Platform'], engineering: ['Engineering', 'Maintenance'], invoicing: ['Invoicing', 'Token Allocation'] };
const GROUP_TITLES = { hardware: 'Hardware', software: 'Software', condor: 'Condor', engineering: 'Site visit', invoicing: 'Invoicing terms', general: 'Everything else' };
const OWNED = ['Hardware', 'Software', 'Condor Platform'];
export function fitsGroup(grp, category) {
  const c = String(category || '').trim().toLowerCase();
  if (grp === 'general') return !OWNED.some((x) => x.toLowerCase() === c);
  const allowed = GROUP_CATEGORIES[grp];
  return !allowed || allowed.some((x) => x.toLowerCase() === c);
}
export async function saveLine(env, viewer, input) {
  const q = await editableQuote(env, viewer, input.quoteId);
  const n = (v, lo = -1e9, hi = 1e9) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Math.min(hi, Math.max(lo, Number(v))));
  const clip = (v, k) => (v == null ? null : String(v).trim().slice(0, k) || null);
  let base = {};
  if (input.itemId) {
    const it = await env.DB.prepare('SELECT * FROM quoter_items WHERE id = ?').bind(String(input.itemId)).first();
    if (!it) throw new Error('That item isn\'t in the item list any more.');
    const sa = (await countryOfQuote(env, q)) === 'sa';
    base = { item_id: it.id, name: it.name, category: it.category, description: it.description, manufacturer: it.manufacturer, part_number: it.code, supplier: it.supplier,
      supplier_sku: it.supplier_sku, unit_price: sa ? it.price_zar : it.price_gbp, unit_cost: sa ? it.cost_zar : it.cost_gbp, recurring: it.recurring && it.recurring !== 'No' ? 1 : 0, taxable: it.taxable };
  }
  const id = Number(input.id) || null;
  const before = id ? await env.DB.prepare('SELECT * FROM quote_lines WHERE id = ? AND quote_id = ?').bind(id, q.id).first() : null;
  if (id && !before) throw new Error('That line has gone.');
  const v = { ...(before || {}), ...base };
  const set = (k, val) => { if (val !== undefined) v[k] = val; };
  set('name', input.name === undefined ? undefined : clip(input.name, 300));
  set('category', input.category === undefined ? undefined : clip(input.category, 120));
  set('description', input.description === undefined ? undefined : clip(input.description, 4000));
  for (const k of ['manufacturer', 'supplier']) set(k, input[k] === undefined ? undefined : clip(input[k], 160));
  set('part_number', input.partNumber === undefined ? undefined : clip(input.partNumber, 160));
  set('supplier_sku', input.supplierSku === undefined ? undefined : clip(input.supplierSku, 160));
  set('quantity', input.quantity === undefined ? undefined : n(input.quantity, 0, 1e6) ?? 1);
  set('unit_price', input.unitPrice === undefined ? undefined : n(input.unitPrice, -1e9, 1e9));
  set('unit_cost', input.unitCost === undefined ? undefined : n(input.unitCost, 0, 1e9));
  set('recurring', input.recurring === undefined ? undefined : input.recurring ? 1 : 0);
  set('add_to_catalogue', input.addToCatalogue === undefined ? undefined : input.addToCatalogue && !v.item_id ? 1 : 0);
  set('grp', input.group === undefined ? undefined : LINE_GROUPS.includes(input.group) ? input.group : 'general');
  if (!v.name) throw new Error('Give the item a name.');
  let itemCost = null;
  if (input.updateItem && v.item_id && input.unitCost !== undefined && v.unit_cost != null) {
    const Qr = await import('./quoter.js');
    itemCost = await Qr.setItemCost(env, { itemId: v.item_id, cost: v.unit_cost, country: await countryOfQuote(env, q) });
    await (await import('./supplierprices.js')).recordCheck(env, v, { by: viewer.accountId || null, cost: v.unit_cost });
  }
  if (!input.anySection && (input.itemId || !before) && !fitsGroup(v.grp, v.category)) {
    throw new Error(`${v.name} is ${v.category || 'uncategorised'}, so it can't go under ${GROUP_TITLES[v.grp] || 'this section'}.`);
  }
  v.grp ||= /invoic|token allocation/i.test(v.category || '') ? 'invoicing' : /hardware/i.test(v.category || '') ? 'hardware' : /condor/i.test(v.category || '') ? 'condor' : 'general';
  v.quantity ??= 1;
  const now = new Date().toISOString();
  if (before) {
    await env.DB.prepare(`UPDATE quote_lines SET grp = ?, item_id = ?, name = ?, category = ?, description = ?, manufacturer = ?, part_number = ?, supplier = ?, supplier_sku = ?,
      quantity = ?, unit_price = ?, unit_cost = ?, recurring = ?, taxable = ?, add_to_catalogue = ?, updated_at = ? WHERE id = ?`)
      .bind(v.grp, v.item_id || null, v.name, v.category || null, v.description || null, v.manufacturer || null, v.part_number || null, v.supplier || null, v.supplier_sku || null,
        v.quantity, v.unit_price ?? null, v.unit_cost ?? null, v.recurring ? 1 : 0, v.taxable === 0 ? 0 : 1, v.add_to_catalogue ? 1 : 0, now, id).run();
  } else {
    const last = await env.DB.prepare('SELECT MAX(position) AS p FROM quote_lines WHERE quote_id = ? AND grp = ?').bind(q.id, v.grp).first();
    await env.DB.prepare(`INSERT INTO quote_lines (quote_id, grp, position, item_id, name, category, description, manufacturer, part_number, supplier, supplier_sku, quantity, unit_price, unit_cost,
      recurring, taxable, add_to_catalogue, created_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(q.id, v.grp, (last?.p || 0) + 1, v.item_id || null, v.name, v.category || null, v.description || null, v.manufacturer || null, v.part_number || null, v.supplier || null,
        v.supplier_sku || null, v.quantity, v.unit_price ?? null, v.unit_cost ?? null, v.recurring ? 1 : 0, v.taxable === 0 ? 0 : 1, v.add_to_catalogue ? 1 : 0, viewer.accountId || null, now).run();
  }
  await env.DB.prepare('UPDATE quotes SET updated_at = ? WHERE id = ?').bind(now, q.id).run();
  if (v.grp === 'hardware' || before?.grp === 'hardware') await followHardware(env, q);
  return { ok: true, itemCost };
}

export async function removeLine(env, viewer, input) {
  const q = await editableQuote(env, viewer, input.quoteId);
  await env.DB.prepare('DELETE FROM quote_lines WHERE id = ? AND quote_id = ?').bind(Number(input.id), q.id).run();
  await followHardware(env, q);
  return { ok: true };
}

export async function moveLine(env, viewer, input) {
  const q = await editableQuote(env, viewer, input.quoteId);
  const l = await env.DB.prepare('SELECT * FROM quote_lines WHERE id = ? AND quote_id = ?').bind(Number(input.id), q.id).first();
  if (!l) throw new Error('That line has gone.');
  const { results } = await env.DB.prepare('SELECT id, position FROM quote_lines WHERE quote_id = ? AND grp = ? ORDER BY position, id').bind(q.id, l.grp).all();
  const i = results.findIndex((r) => r.id === l.id), j = i + (input.dir === 'up' ? -1 : 1);
  if (j < 0 || j >= results.length) return { ok: true };
  [results[i], results[j]] = [results[j], results[i]];
  await env.DB.batch(results.map((r, k) => env.DB.prepare('UPDATE quote_lines SET position = ? WHERE id = ?').bind(k + 1, r.id)));
  return { ok: true };
}

export async function searchItems(env, viewer, { q, quoteId, grp = null }) {
  if (!canCreate(viewer)) throw new Error('Only the sales team and team leads can add items to a quote.');
  const quote = quoteId ? await env.DB.prepare('SELECT * FROM quotes WHERE id = ?').bind(Number(quoteId)).first() : null;
  const Qr = await import('./quoter.js');
  const items = await Qr.searchItems(env, { q, country: quote ? await countryOfQuote(env, quote) : 'uk', limit: grp ? 50 : 20 });
  return { items: (grp && LINE_GROUPS.includes(grp) ? items.filter((i) => fitsGroup(grp, i.category)) : items).slice(0, 20) };
}

// "Build Quote": the hub quote as a draft in Quoter, after which it's edited there.
export async function buildInQuoter(env, viewer, input) {
  if (!canCreate(viewer)) throw new Error('Only the sales team and team leads can build a quote.');
  const q = await env.DB.prepare('SELECT q.*, COALESCE(q.team, (SELECT j.team FROM jira_quotes j WHERE j.issue_key = q.quote_key)) AS team FROM quotes q WHERE id = ?').bind(Number(input.id)).first();
  if (!q) throw new Error('That quote has gone.');
  if (q.quoter_built_at) throw new Error('This quote is already in Quoter.');
  if (q.epic_key) throw new Error('This quote has become an order.');
  if (!q.quote_key) throw new Error('The quote needs its Jira key first, for the quote number.');
  const Qr = await import('./quoter.js');
  const { plan: planned, country, lines, settings: qs } = await planFor(env, q);
  if (!qs.enabled || !Qr.configured(env)) throw Object.assign(new Error('Building quotes in Quoter isn\'t switched on yet.'), { status: 400 });
  planned.problems.push(...await priceProblems(env, lines));
  if (!q.quoter_pending && planned.problems.length) throw Object.assign(new Error(planned.problems.join(' ')), { status: 400 });
  const r = await Qr.build(env, viewer, { quote: q, all: planned.sendable, lines, country, templateTitle: qs.templates[`${country}:${q.team || 'Projecting'}`], origin: input.origin || '' });
  return { ...r, quoteKey: q.quote_key };
}

// For developers testing or fixing the build: the hub forgets the quote it made in Quoter (which stays there,
// to be deleted by hand), so Build Quote makes it again from scratch.
export async function remakeInQuoter(env, viewer, input) {
  if (!viewer.can?.developer) throw Object.assign(new Error('Only developers can make a quote again in Quoter.'), { status: 403 });
  const q = await env.DB.prepare('SELECT id, quote_key, epic_key, quoter_id, quoter_number FROM quotes WHERE id = ?').bind(Number(input.id)).first();
  if (!q) throw new Error('That quote has gone.');
  if (q.epic_key) throw new Error('This quote has become an order.');
  await env.DB.prepare('UPDATE quotes SET quoter_id = NULL, quoter_number = NULL, quoter_pending = NULL, quoter_built_at = NULL, quoter_built_by = NULL, quoter_error = NULL, updated_at = ? WHERE id = ?')
    .bind(new Date().toISOString(), q.id).run();
  return { ok: true, quoteKey: q.quote_key, was: q.quoter_number || q.quoter_id || null };
}

// ---------- The quote line by line ----------

// Quoter's item list by name. Where two items share a name, the one-off one is used.
async function itemsByName(env) {
  const { results } = await env.DB.prepare('SELECT * FROM quoter_items').all().catch(() => ({ results: [] }));
  const out = new Map();
  for (const i of results.sort((a, b) => Number(a.recurring && a.recurring !== 'No') - Number(b.recurring && b.recurring !== 'No'))) {
    const k = String(i.name).toLowerCase();
    if (!out.has(k)) out.set(k, i);
  }
  return out;
}

// The quote as it'll go to Quoter, each category's Units from its suggestion and what's on its lines.
async function planFor(env, q, { store = false } = {}) {
  const Qr = await import('./quoter.js');
  const { results: secs } = await env.DB.prepare('SELECT * FROM quote_sections WHERE quote_id = ?').bind(q.id).all();
  const sections = [];
  for (const s of secs.sort((a, b) => DISCIPLINE_ORDER.indexOf(a.discipline) - DISCIPLINE_ORDER.indexOf(b.discipline))) {
    const sec = { ...s, counts: parse(s.counts, {}), chips: parse(s.chips, []) };
    const hours = QP.extraOf(sec).suggestedHours ?? null;
    sections.push({ ...sec, units: await unitsFor(env, q, sec, hours, { others: false }) });
  }
  const country = await countryOfQuote(env, q);
  const { results: lines } = await env.DB.prepare('SELECT * FROM quote_lines WHERE quote_id = ? ORDER BY grp, position, id').bind(q.id).all().catch(() => ({ results: [] }));
  const settings = await Qr.settings(env);
  const items = await itemsByName(env);
  const tokensLeft = q.team === 'Service' && q.project_key ? await (await import('./contracts.js')).tokensLeftFor(env, q.project_key).catch(() => null) : null;
  const planned = QP.plan({ quote: q, sections, lines, settings, items, country, tokensLeft });
  if (store) await storeQuoted(env, q, sections, planned);
  return { plan: planned, country, items, lines, settings, tokensLeft, sections };
}

// What each category is quoted at, from its lines, kept with it: the hours, Units, Velocity and price per
// Unit then, so later pay or price changes don't move a quote already given, and the hours go to Jira with the order.
async function storeQuoted(env, q, sections, planned) {
  for (const s of sections) {
    const v = planned.quoted[s.discipline];
    const u = s.units || {};
    const has = v && (v.units > 1e-9 || v.hours > 1e-9);
    const first = QP.visitsOf(s)[0]?.type || null;
    await env.DB.prepare(`UPDATE quote_sections SET quoted_hours = ?, quoted_units = ?, unit_velocity = ?, unit_price = ?, unit_country = ?, unit_department = ?${s.discipline === 'engineering' ? ', job_type = ?' : ''}
      WHERE quote_id = ? AND discipline = ?`).bind(has ? v.hours : null, has ? v.units : null, has ? u.velocity ?? null : null, u.pricePerUnit ?? null, u.country ?? null, u.department ?? null,
      ...(s.discipline === 'engineering' ? [first] : []), q.id, s.discipline).run().catch((err) => console.warn('Quoted figures not kept:', err.message));
  }
}

async function setExtra(env, quoteId, discipline, ex) {
  await env.DB.prepare('UPDATE quote_sections SET extra = ?, updated_at = ? WHERE quote_id = ? AND discipline = ?').bind(JSON.stringify(ex), new Date().toISOString(), quoteId, discipline).run();
}

// The suggested hours are kept with the category, so its lines can start from them.
async function rememberSuggestion(env, quoteId, s, hours) {
  const ex = QP.extraOf(s);
  const h = hours == null ? null : Math.round(hours * 1000) / 1000;
  if ((ex.suggestedHours ?? null) === h) return s.extra;
  ex.suggestedHours = h;
  await setExtra(env, quoteId, s.discipline, ex).catch(() => null);
  return JSON.stringify(ex);
}

// The hardware "How much" counts follow the hardware on the quote, except those typed in.
async function followHardware(env, q) {
  const s = await env.DB.prepare("SELECT * FROM quote_sections WHERE quote_id = ? AND discipline = 'hardware'").bind(q.id).first();
  if (!s) return;
  const { results: lines } = await env.DB.prepare("SELECT name, quantity, grp FROM quote_lines WHERE quote_id = ? AND grp = 'hardware'").bind(q.id).all();
  const typed = new Set(QP.extraOf(s).countsTyped || []);
  const counts = parse(s.counts, {});
  for (const [k, v] of Object.entries(QP.hardwareCounts(lines))) if (!typed.has(k)) { if (v) counts[k] = v; else delete counts[k]; }
  await env.DB.prepare("UPDATE quote_sections SET counts = ? WHERE quote_id = ? AND discipline = 'hardware'").bind(JSON.stringify(counts), q.id).run();
}

// The Condor modules and additions to tick: the list in the quote settings, or the item list's Condor items.
const CONDOR_HEADINGS = [['Professional Services', 'Set-up'], ['Module', 'Modules'], ['', 'Additions'], ['Platform', 'Platform'], ['Sub-Modules', 'Sub-modules'],
  ['Support', 'Continuous improvement']];
const CONDOR_FIRST = /^condor module set up: manufacturing execution system/i;
function condorChecklist(items, lines, country, st) {
  const sa = country === 'sa';
  const on = new Map(lines.filter((l) => l.grp === 'condor' && l.item_id).map((l) => [l.item_id, l.id]));
  const out = (i) => ({ id: i.id, name: i.name, price: sa ? i.price_zar : i.price_gbp, recurring: Boolean(i.recurring && i.recurring !== 'No'), line: on.get(i.id) || null });
  const groups = [];
  if (String(st.condorList || '').trim()) {
    let g = null;
    for (const raw of st.condorList.split('\n')) {
      const t = raw.trim();
      if (!t) continue;
      if (t.startsWith('#')) { g = { title: t.replace(/^#+\s*/, ''), items: [] }; groups.push(g); continue; }
      const i = items.get(t.toLowerCase());
      if (!i) continue;
      if (!g) { g = { title: 'Condor', items: [] }; groups.push(g); }
      g.items.push(out(i));
    }
    return groups.filter((x) => x.items.length);
  }
  const labour = String(st.labour.condor?.item || '').toLowerCase();
  const all = [...items.values()].filter((i) => i.name.toLowerCase() !== labour && /^condor platform$/i.test(i.category || '') && !/sprint allocation/i.test(i.name));
  for (const [sub, title] of CONDOR_HEADINGS) {
    const list = all.filter((i) => (i.subcategory || '') === sub).sort((a, b) => Number(CONDOR_FIRST.test(b.name)) - Number(CONDOR_FIRST.test(a.name)) || a.name.localeCompare(b.name)).map(out);
    if (list.length) groups.push({ title, items: list });
  }
  return groups;
}

// Where the site might be: the customer's sites, the potential customer's site and the contact's address.
async function siteAddresses(env, q) {
  const out = [];
  if (q.project_key) {
    const { results } = await env.DB.prepare('SELECT address, label FROM customer_sites WHERE project_key = ? AND hidden = 0 ORDER BY id').bind(q.project_key).all().catch(() => ({ results: [] }));
    for (const r of results) out.push({ address: r.address, from: r.label || 'Customer site' });
  }
  const p = await env.DB.prepare('SELECT site_address, billing_address FROM prospects WHERE quote_id = ? OR held_quote_id = ? LIMIT 1').bind(q.id, q.id).first().catch(() => null);
  if (p?.site_address) out.push({ address: p.site_address, from: 'Their site' });
  const c = parse(q.contact, null);
  const contactAddress = c ? [c.address, c.address2, c.city, c.postcode].filter(Boolean).join(', ') : '';
  if (contactAddress) out.push({ address: contactAddress, from: 'The contact\'s address' });
  const seen = new Set();
  return out.filter((a) => { const k = a.address.toLowerCase().replace(/\W+/g, ''); if (!k || seen.has(k)) return false; seen.add(k); return true; });
}

const planOf = async (env, id) => (await planFor(env, await quoteRow(env, id), { store: true })).plan;
const quoteRow = (env, id) => env.DB.prepare('SELECT q.*, COALESCE(q.team, (SELECT j.team FROM jira_quotes j WHERE j.issue_key = q.quote_key)) AS team FROM quotes q WHERE id = ?').bind(Number(id)).first();

// Invoicing milestones (each a percentage of the price), and on Service quotes how it's paid and with how many tokens.
export async function saveInvoicing(env, viewer, input) {
  const q = await editableQuote(env, viewer, input.quoteId);
  const now = QP.invoicingOf(q);
  const milestones = Array.isArray(input.milestones) ? input.milestones.slice(0, 20).map((m) => {
    const pct = m.pct === '' || m.pct == null ? null : Number(m.pct);
    if (pct != null && (!Number.isFinite(pct) || pct < 0 || pct > 100)) throw new Error('A milestone\'s percentage has to be between 0 and 100.');
    return { text: String(m.text ?? '').replace(/^%\s*/, '').slice(0, 200), pct };
  }) : now.milestones;
  if (!milestones.length) throw new Error('Keep at least one invoicing milestone.');
  const pay = input.pay === undefined ? now.pay : QP.PAY[input.pay] ? input.pay : now.pay;
  let tokens = input.tokens === undefined ? now.tokens : input.tokens === '' || input.tokens == null ? null : Number(input.tokens);
  if (tokens != null && (!Number.isFinite(tokens) || tokens < 0)) throw new Error('Tokens can\'t be less than nothing.');
  const v = JSON.stringify({ milestones, pay, tokens });
  await env.DB.prepare('UPDATE quotes SET invoicing = ?, updated_at = ? WHERE id = ?').bind(v, new Date().toISOString(), q.id).run();
  return { ok: true, plan: await planOf(env, q.id) };
}

// A category's own choices: the software products and their Units, a site visit's travel, and edits to its lines.
export async function saveExtra(env, viewer, input) {
  const q = await editableQuote(env, viewer, input.quoteId);
  const s = await env.DB.prepare('SELECT * FROM quote_sections WHERE quote_id = ? AND discipline = ?').bind(q.id, String(input.discipline)).first();
  if (!s) throw new Error('That category isn\'t on the quote.');
  const ex = QP.extraOf(s);
  const patch = input.patch || {};
  const n = (v) => (v === '' || v == null ? null : Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : undefined);
  if (s.discipline === 'software' && patch.products !== undefined) {
    ex.products = [...new Set((Array.isArray(patch.products) ? patch.products : []).filter((p) => QP.PRODUCTS[p]))];
    ex.units = Object.fromEntries(Object.entries(ex.units || {}).filter(([k]) => ex.products.includes(k)));
  }
  // Units typed on a labour line: a product's, or the category's.
  if (patch.units && typeof patch.units === 'object') {
    ex.units ||= {};
    for (const [k, v] of Object.entries(patch.units)) {
      if (!(QP.PRODUCTS[k] || k === 'labour')) continue;
      const x = n(v);
      if (x === undefined) throw new Error('Units have to be a number.');
      if (x == null) delete ex.units[k]; else ex.units[k] = x;
    }
  }
  if (s.discipline === 'engineering') {
    const visits = QP.visitsOf(s);
    const types = (await config(env)).engineering?.jobTypes || [];
    if (patch.visitType !== undefined) {
      const t = String(patch.visitType);
      if (!types.includes(t)) throw new Error('That isn\'t a kind of visit.');
      ex.visits = visits.some((v) => v.type === t) ? visits.filter((v) => v.type !== t) : [...visits, { type: t, rate: 'weekday', days: null }];
    }
    if (patch.visit && typeof patch.visit === 'object') {
      const i = Number(patch.visit.index);
      const v = visits[i];
      if (!v) throw new Error('That visit has gone.');
      if (patch.visit.remove) visits.splice(i, 1);
      else {
        if (patch.visit.rate !== undefined) v.rate = QP.RATES[patch.visit.rate] ? patch.visit.rate : 'weekday';
        if (patch.visit.days !== undefined) { const x = n(patch.visit.days); if (x === undefined) throw new Error('Days have to be a number.'); v.days = x; }
        if (patch.visit.another) visits.splice(i + 1, 0, { type: v.type, rate: v.rate === 'weekday' ? 'weekend' : 'weekday', days: 1 });
      }
      ex.visits = visits;
    }
  }
  if (s.discipline === 'engineering') {
    for (const k of ['trips', 'milesEachWay']) if (patch[k] !== undefined) { const v = n(patch[k]); if (v === undefined) throw new Error('That has to be a number.'); ex[k] = v; if (k === 'milesEachWay') ex.milesHow = v == null ? null : 'typed'; }
    if (patch.address !== undefined) ex.address = String(patch.address || '').trim().slice(0, 300);
  }
  if (patch.lines && typeof patch.lines === 'object') {
    ex.lines ||= {};
    for (const [key, v] of Object.entries(patch.lines).slice(0, 20)) {
      if (!/^[a-z:]{3,40}$/.test(key)) continue;
      const cur = { ...(ex.lines[key] || {}) };
      for (const f of ['qty', 'price']) if (v?.[f] !== undefined) { const x = v[f] === '' || v[f] == null ? null : Number(v[f]); if (x != null && !Number.isFinite(x)) throw new Error('That has to be a number.'); if (x == null) delete cur[f]; else cur[f] = x; }
      if (v?.description !== undefined) { if (v.description == null) delete cur.description; else cur.description = String(v.description).slice(0, 4000); }
      if (Object.keys(cur).length) ex.lines[key] = cur; else delete ex.lines[key];
    }
  }
  await setExtra(env, q.id, s.discipline, ex);
  return { ok: true, extra: ex, plan: await planOf(env, q.id) };
}

// Ticking a Condor module or addition puts it on the quote; unticking takes it off.
export async function condorItem(env, viewer, input) {
  const q = await editableQuote(env, viewer, input.quoteId);
  if (input.on) {
    const have = await env.DB.prepare("SELECT id FROM quote_lines WHERE quote_id = ? AND grp = 'condor' AND item_id = ?").bind(q.id, String(input.itemId)).first();
    if (!have) await saveLine(env, viewer, { quoteId: q.id, itemId: input.itemId, group: 'condor', anySection: true });
  } else {
    await env.DB.prepare("DELETE FROM quote_lines WHERE quote_id = ? AND grp = 'condor' AND item_id = ?").bind(q.id, String(input.itemId)).run();
  }
  return { ok: true };
}

// Miles each way from the office to the site address, kept with the site visit.
export async function miles(env, viewer, input) {
  const q = await editableQuote(env, viewer, input.quoteId);
  const s = await env.DB.prepare("SELECT * FROM quote_sections WHERE quote_id = ? AND discipline = 'engineering'").bind(q.id).first();
  if (!s) throw new Error('The quote has no site visit.');
  const Qr = await import('./quoter.js');
  const st = await Qr.settings(env);
  const country = await countryOfQuote(env, q);
  const address = String(input.address || '').trim().slice(0, 300);
  const M = await import('./miles.js');
  const r = await M.milesTo(env, { from: st.origins[country], country, to: address });
  const ex = { ...QP.extraOf(s), address, milesEachWay: Math.round(r.miles * 10) / 10, milesHow: r.how };
  // A typed-in mileage on the line gives way to the new one.
  if (ex.lines?.['site:miles']?.qty != null) { delete ex.lines['site:miles'].qty; if (!Object.keys(ex.lines['site:miles']).length) delete ex.lines['site:miles']; }
  await env.DB.prepare('UPDATE quote_sections SET extra = ?, updated_at = ? WHERE quote_id = ? AND discipline = ?').bind(JSON.stringify(ex), new Date().toISOString(), q.id, s.discipline).run();
  return { ok: true, extra: ex, miles: ex.milesEachWay, how: r.how, plan: await planOf(env, q.id) };
}

// ---------- Critical Spares ----------

// The spares to tick, by section, with any options each item is configured with.
function sparesChecklist(items, lines, country, st) {
  const sa = country === 'sa';
  const opts = st.parsedOptions || new Map();
  const mine = new Map(lines.filter((l) => l.grp === 'hardware' && l.item_id).map((l) => [l.item_id, l]));
  const groups = [];
  let g = null;
  for (const raw of String(st.sparesList || '').split('\n')) {
    const t = raw.trim();
    if (!t) continue;
    if (t.startsWith('#')) { g = { title: t.replace(/^#+\s*/, ''), items: [] }; groups.push(g); continue; }
    const i = items.get(t.toLowerCase());
    if (!i) continue;
    if (!g) { g = { title: 'Critical Spares', items: [] }; groups.push(g); }
    const l = mine.get(i.id);
    g.items.push({ id: i.id, name: i.name, code: i.code, price: sa ? i.price_zar : i.price_gbp, cost: sa ? i.cost_zar : i.cost_gbp,
      line: l?.id || null, qty: l?.quantity ?? null, chosen: parse(l?.options, null),
      options: (opts.get(i.name.toLowerCase()) || null)?.map((g2) => ({ group: g2.group, options: g2.options.map((o) => ({ name: o.name, sku: o.sku, price: sa ? optionZar(i, o).price : o.price })) })) || null });
  }
  return groups.filter((x) => x.items.length);
}

async function spareSettings(env) {
  const Qr = await import('./quoter.js');
  const st = await Qr.settings(env);
  return { ...st, parsedOptions: Qr.parseItemOptions(st.itemOptions) };
}

// Turning a Service quote into a Critical Spares quote, or back. It needs a hardware category for the spares.
export async function setSpares(env, viewer, input) {
  const q = await editableQuote(env, viewer, input.quoteId);
  const on = Boolean(input.on);
  if (on && (await quoteRow(env, q.id)).team !== 'Service') throw new Error('Critical Spares quotes are Service quotes: choose Service first.');
  await env.DB.prepare('UPDATE quotes SET spares = ?, updated_at = ? WHERE id = ?').bind(on ? 1 : null, new Date().toISOString(), q.id).run();
  if (on) await env.DB.prepare("INSERT OR IGNORE INTO quote_sections (quote_id, discipline, updated_at) VALUES (?, 'hardware', ?)").bind(q.id, new Date().toISOString()).run();
  return { ok: true };
}

// An item with its options: the options' costs and prices are added to the item's, and listed in its description.
// Rand for an option: its own rand figure if given, or its pound figure at the item's rand-to-pound ratio.
export function optionZar(item, o) {
  const ratio = (zar, gbp) => (zar > 0 && gbp > 0 ? zar / gbp : null);
  const pr = ratio(item.price_zar, item.price_gbp), cr = ratio(item.cost_zar, item.cost_gbp) ?? pr;
  return { price: o.zarPrice ?? (pr != null ? o.price * pr : null), cost: o.zarCost ?? (cr != null ? o.cost * cr : null) };
}
function withOptions(item, groups, chosen, sa) {
  const picked = {};
  let cost = sa ? item.cost_zar : item.cost_gbp, price = sa ? item.price_zar : item.price_gbp;
  const said = [];
  for (const g of groups) {
    const o = g.options.find((x) => x.name === chosen?.[g.group]) || g.options[0];
    picked[g.group] = o.name;
    const z = sa ? optionZar(item, o) : null;
    cost = (cost || 0) + (sa ? z.cost ?? 0 : o.cost); price = (price || 0) + (sa ? z.price ?? 0 : o.price);
    said.push(`${g.group}: ${o.name}${o.sku ? ` (${o.sku})` : ''}`);
  }
  return { options: picked, unit_cost: cost, unit_price: price, description: said.join('\n') };
}

// Ticking a spare puts it on the quote (with its options, if it has them); unticking takes it off.
export async function spareItem(env, viewer, input) {
  const q = await editableQuote(env, viewer, input.quoteId);
  const item = await env.DB.prepare('SELECT * FROM quoter_items WHERE id = ?').bind(String(input.itemId)).first();
  if (!item) throw new Error('That item isn\'t in the item list any more.');
  await putSpare(env, viewer, q, item, input, await spareSettings(env), (await countryOfQuote(env, q)) === 'sa');
  await followHardware(env, q);
  return { ok: true };
}
async function putSpare(env, viewer, q, item, input, st, sa) {
  const have = await env.DB.prepare("SELECT * FROM quote_lines WHERE quote_id = ? AND grp = 'hardware' AND item_id = ?").bind(q.id, item.id).first();
  if (input.on === false) { if (have) await env.DB.prepare('DELETE FROM quote_lines WHERE id = ?').bind(have.id).run(); return; }
  const qty = input.qty === undefined || input.qty === '' || input.qty == null ? have?.quantity ?? 1 : Math.max(0, Number(input.qty) || 0);
  const groups = st.parsedOptions.get(item.name.toLowerCase());
  const extra = groups ? withOptions(item, groups, input.options ?? parse(have?.options, {}), sa) : null;
  if (!have) {
    await saveLine(env, viewer, { quoteId: q.id, itemId: item.id, group: 'hardware', quantity: qty, anySection: true });
    const made = await env.DB.prepare("SELECT id FROM quote_lines WHERE quote_id = ? AND grp = 'hardware' AND item_id = ? ORDER BY id DESC").bind(q.id, item.id).first();
    if (extra) await env.DB.prepare('UPDATE quote_lines SET options = ?, unit_cost = ?, unit_price = ?, description = ? WHERE id = ?').bind(JSON.stringify(extra.options), extra.unit_cost, extra.unit_price, extra.description, made.id).run();
    return;
  }
  await env.DB.prepare('UPDATE quote_lines SET quantity = ?, options = COALESCE(?, options), unit_cost = COALESCE(?, unit_cost), unit_price = COALESCE(?, unit_price), description = COALESCE(?, description), updated_at = ? WHERE id = ?')
    .bind(qty, extra ? JSON.stringify(extra.options) : null, extra?.unit_cost ?? null, extra?.unit_price ?? null, extra?.description ?? null, new Date().toISOString(), have.id).run();
}

// A whole section of spares ticked or unticked, or its quantity set for everything ticked in it.
export async function spareSection(env, viewer, input) {
  const q = await editableQuote(env, viewer, input.quoteId);
  const st = await spareSettings(env);
  const sa = (await countryOfQuote(env, q)) === 'sa';
  const items = await itemsByName(env);
  const { results: lines } = await env.DB.prepare("SELECT * FROM quote_lines WHERE quote_id = ? AND grp = 'hardware'").bind(q.id).all();
  const g = sparesChecklist(items, lines, sa ? 'sa' : 'uk', st).find((x) => x.title === input.title);
  if (!g) throw new Error('That section of spares has gone.');
  for (const it of g.items) {
    const item = await env.DB.prepare('SELECT * FROM quoter_items WHERE id = ?').bind(it.id).first();
    if (input.on === false) await putSpare(env, viewer, q, item, { on: false }, st, sa);
    else if (input.on === true || it.line) await putSpare(env, viewer, q, item, { qty: input.qty }, st, sa);
  }
  await followHardware(env, q);
  return { ok: true };
}

// ---------- Supplier prices ----------

// Parts on the quote whose price hasn't been checked in the last month.
async function priceProblems(env, lines) {
  const SP = await import('./supplierprices.js');
  const parts = lines.filter((l) => SP.needsCheck(l));
  if (!parts.length) return [];
  const { checks } = await SP.known(env, parts);
  const due = parts.filter((l) => SP.isDue(checks.get(SP.keyOf(l))?.checked_at));
  return due.length ? [`${due.length === 1 ? `${due[0].name} needs` : `${due.length} items need`} a Price Check: ${due.length === 1 ? 'its' : 'their'} price hasn't been checked in the last month.`] : [];
}

// A Price Check: the cost is right, or here's the new one (which goes into the item list and Quoter too).
export async function priceCheck(env, viewer, input) {
  const q = await editableQuote(env, viewer, input.quoteId);
  const l = await env.DB.prepare('SELECT * FROM quote_lines WHERE id = ? AND quote_id = ?').bind(Number(input.lineId), q.id).first();
  if (!l) throw new Error('That line has gone.');
  const SP = await import('./supplierprices.js');
  let itemCost = null;
  let cost = l.unit_cost;
  if (input.cost !== undefined && input.cost !== '' && input.cost != null) {
    cost = Number(input.cost);
    if (!Number.isFinite(cost) || cost < 0) throw new Error('The cost has to be a number.');
    const r = await saveLine(env, viewer, { quoteId: q.id, id: l.id, unitCost: cost, updateItem: true });
    itemCost = r.itemCost;
  } else {
    await SP.recordCheck(env, l, { by: viewer.accountId || null, cost });
  }
  return { ok: true, itemCost };
}

// The link a part's Price Check opens, for when the supplier's search doesn't find it.
export async function supplierPage(env, viewer, input) {
  if (!canCreate(viewer)) throw new Error('Only the sales team and team leads can change this.');
  const SP = await import('./supplierprices.js');
  let key = input.key ? SP.norm(input.key) : null;
  if (!key) {
    const l = await env.DB.prepare('SELECT * FROM quote_lines WHERE id = ? AND quote_id = ?').bind(Number(input.lineId), Number(input.quoteId)).first();
    if (!l) throw new Error('That line has gone.');
    key = SP.keyOf(l);
  }
  await SP.setPage(env, key, input.url, viewer.accountId || null);
  return { ok: true };
}

// For the quote settings: hardware with no supplier, or a supplier with no website set, and their links.
export async function itemLinks(env) {
  const SP = await import('./supplierprices.js');
  const Qr = await import('./quoter.js');
  const sites = SP.parseSites((await Qr.settings(env)).supplierSites);
  const { results } = await env.DB.prepare("SELECT id, name, code, supplier, supplier_sku FROM quoter_items WHERE category = 'Hardware' ORDER BY name").all().catch(() => ({ results: [] }));
  const list = results.filter((i) => !String(i.supplier || '').trim() || !SP.siteFor(sites, i.supplier));
  const { pages } = await SP.known(env, list);
  return list.map((i) => ({ key: SP.keyOf(i), name: i.name, code: i.code, supplier: i.supplier || null, url: pages.get(SP.keyOf(i)) || '' }));
}

// Whether a link leads anywhere, so a missing page can be replaced.
export async function linkStatus(env, viewer, input) {
  if (!canCreate(viewer)) throw new Error('Only the sales team and team leads can check links.');
  if (!/^https?:\/\/\S+$/i.test(String(input.url || ''))) return { notFound: false };
  return (await import('./supplierprices.js')).pageStatus(String(input.url));
}

// ---------- Units ----------

// The Performance department a quote is priced from: its team, or what its categories suggest.
const DEPT_OF_TEAM = { Projecting: 'projecting', Service: 'service', Condor: 'condor' };
const deptOf = (q, discipline) => DEPT_OF_TEAM[q?.team] || DEPT_OF_TEAM[suggestTeam([discipline])] || 'projecting';
async function countryOfQuote(env, q) {
  try {
    if (q?.project_key) {
      const { customerProjects } = await import('./jira.js');
      const p = (await customerProjects(env)).find((x) => x.key.toUpperCase() === String(q.project_key).toUpperCase());
      if (p?.region) return p.region;
    }
    const who = q?.created_by ? await env.DB.prepare('SELECT chart_sa FROM employees WHERE account_id = ?').bind(q.created_by).first() : null;
    return Number(who?.chart_sa) ? 'sa' : 'uk';
  } catch { return 'uk'; }
}

// The suggested hours as Units at the Velocity of whoever gave the estimate, priced from the Performance tile.
// Site visits are in days. others: how long each person in the department would take for the same Units.
async function unitsFor(env, q, section, hours, { others: withOthers = true } = {}) {
  const P = await import('./performance.js');
  const country = await countryOfQuote(env, q);
  const dept = deptOf(q, section.discipline);
  const book = await P.priceBook(env, country);
  const est = section.estimator_id ? await P.velocityNow(env, section.estimator_id) : { velocity: 1, known: false };
  const d = book.departments[dept] || {};
  const site = section.discipline === 'engineering';
  const suggested = hours == null ? null : (hours * est.velocity) / book.unitHours;
  const base = section.quoted_units ?? suggested;
  let others = [];
  if (withOthers && base != null && !site) {
    const ids = Object.entries(book.people).filter(([, p]) => p.department === dept).map(([id]) => id);
    if (section.estimator_id && !ids.includes(section.estimator_id)) ids.unshift(section.estimator_id);
    const names = new Map();
    for (let i = 0; i < ids.length; i += 80) {
      const part = ids.slice(i, i + 80);
      const { results } = await env.DB.prepare(`SELECT account_id, name FROM employees WHERE account_id IN (${part.map(() => '?').join(', ')})`).bind(...part).all();
      for (const r of results) names.set(r.account_id, r.name);
    }
    others = ids.filter((id) => names.has(id)).map((id) => ({ id, name: names.get(id), estimator: id === section.estimator_id,
      hours: (base * book.unitHours) / (id === section.estimator_id ? est.velocity : book.people[id]?.velocity || 1) }))
      .sort((a, b) => Number(b.estimator) - Number(a.estimator) || a.name.localeCompare(b.name));
  }
  return {
    others, othersFrom: section.quoted_units != null ? 'quoted' : 'suggested',
    country, department: dept, symbol: book.symbol, unitHours: book.unitHours, siteDayHours: book.siteDayHours,
    velocity: est.velocity, velocityKnown: est.known,
    suggestedHours: hours, suggested, quoted: section.quoted_units ?? null,
    likely: section.likely_hours == null ? null : (section.likely_hours * est.velocity) / book.unitHours,
    suggestedDays: site && hours != null ? hours / book.siteDayHours : null,
    pricePerUnit: d.pricePerUnit, pricePerSiteDay: d.pricePerSiteDay,
  };
}

export async function people(env) {
  const { results } = await env.DB.prepare("SELECT account_id, name, team FROM employees WHERE active = 1 ORDER BY name").all();
  return results;
}
