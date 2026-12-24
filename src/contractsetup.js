// Service contracts from quote to Jira. The builder keeps contracts being put together; when Quoter says
// a contract quote has been accepted, the hub creates the Service Contract item in the customer's project
// with everything under it (every invoice, visit and token), attaches the Order Acknowledgement and the
// quote, and moves it to Contract Confirmed. Each step is recorded, so a retry carries on where it stopped.
import { jira, jiraFetch, customerProjects } from './jira.js';
import { getState, setState, raiseAlert, londonDate } from './sync.js';
import { canTile, onlyCountry, loadAccessConfig } from './permissions.js';
import * as P from '../public/contract-plan.js';
import { orderAcknowledgement, split } from './oa-pdf.js';

export const TYPES = { contract: '11866', invoice: '11904', calibration: '11905', visit: '11906', token: '11885' };
export const F = {
  address: 'customfield_11300', total: 'customfield_12003', po: 'customfield_14126', email: 'customfield_14239', phone: 'customfield_14260',
  contact: 'customfield_14261', region: 'customfield_14321', tier: 'customfield_12700', scon: 'customfield_14262', serviceVisit: 'customfield_14263',
  calibrationVisit: 'customfield_14264', start: 'customfield_14268', end: 'customfield_14269', chase: 'customfield_14267', rate: 'customfield_14270',
  tokens: 'customfield_14882', quoteRef: 'customfield_15785', bankHoliday: 'customfield_16764',
};
export const OPTIONS = {
  region: { uk: '12537', sa: '12538' },
  tier: { Platinum: '12473', Gold: '12472', Silver: '12471', Bronze: '12470' },
  rate: { Platinum: '12476', Gold: '12475', Silver: '12474', Bronze: '12570' },
  serviceVisit: { yes: '12463', no: '12464' },
  calibrationVisit: { yes: '12465', no: '12466' },
  bankHoliday: '14292',
};
const WON = ['accepted', 'ordered', 'won', 'fulfilled'];
const ROLES = ['contract', 'invoice', 'visit', 'calibration', 'token', 'obsolescence'];
const MAX_ATTEMPTS = 6;
const RUN_CALLS = 30;
const now = () => new Date().toISOString();
const json = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

// ---------- who can do what ----------

export const canBuild = (viewer) => canTile(viewer, 'contracts');
export const canSet = (viewer) => Boolean(viewer?.isAdmin || viewer?.tileAdmin?.includes('contracts'));
const mustBuild = (viewer) => { if (!canBuild(viewer)) throw bad('Service contracts are for the service team and management.', 403); };
const countriesOf = (viewer) => { const only = onlyCountry(viewer, 'contracts'); return only ? [only] : ['uk', 'sa']; };

// ---------- settings ----------

export async function loadSettings(env) {
  const saved = json(await getState(env, 'contract_builder'), {});
  const out = {};
  for (const c of ['uk', 'sa']) {
    const s = saved[c] || {};
    out[c] = { prices: P.pricesFrom(s.prices, c), assignees: Object.fromEntries(ROLES.map((r) => [r, s.assignees?.[r] || ''])), signature: s.signature || '', tiersImage: s.tiersImage || '' };
  }
  return out;
}

export async function saveSettings(env, viewer, { country, prices, assignees, signature, tiersImage }) {
  if (!canSet(viewer)) throw bad('Only admins of the Service contracts tile can change these.', 403);
  if (!['uk', 'sa'].includes(country)) throw bad('Choose the UK or South Africa.');
  const saved = json(await getState(env, 'contract_builder'), {});
  const before = saved[country] || {};
  const next = { ...before };
  if (prices) {
    const n = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? undefined : Number(v));
    const clean = { tiers: {} };
    for (const k of ['bankHoliday', 'obsolescence', 'sundries', 'expenses', 'hotel', 'weightHire', 'apprentice', 'hoursPerDay']) if (n(prices[k]) != null) clean[k] = n(prices[k]);
    for (const t of P.TIERS) {
      const src = prices.tiers?.[t] || {};
      const tier = {};
      for (const k of ['token', 'hourly', 'mileage', 'phone', 'tokens', 'serviceVisits', 'calibrationVisits', 'serviceEngineers', 'calibrationEngineers']) if (n(src[k]) != null) tier[k] = n(src[k]);
      for (const k of ['response', 'terms', 'cover']) if (typeof src[k] === 'string') tier[k] = src[k].slice(0, 80);
      for (const k of ['serviceLine', 'portal', 'rollover', 'serviceItems']) if (typeof src[k] === 'boolean') tier[k] = src[k];
      clean.tiers[t] = tier;
    }
    next.prices = clean;
  }
  if (assignees) next.assignees = Object.fromEntries(ROLES.map((r) => [r, /^[A-Za-z0-9:_-]{0,80}$/.test(assignees[r] || '') ? (assignees[r] || '') : (before.assignees?.[r] || '')]));
  if (typeof signature === 'string') next.signature = signature.trim().slice(0, 80);
  if (typeof tiersImage === 'string') next.tiersImage = /^https:\/\/\S+$/i.test(tiersImage.trim()) ? tiersImage.trim().slice(0, 500) : '';
  saved[country] = next;
  await setState(env, 'contract_builder', JSON.stringify(saved));
  return { before, after: next };
}

// ---------- the builder ----------

async function projects(env, viewer) {
  const list = await customerProjects(env).catch(() => []);
  const mine = countriesOf(viewer);
  return list.filter((p) => mine.includes(p.region === 'sa' ? 'sa' : 'uk')).map((p) => ({ key: p.key, name: p.name, country: p.region === 'sa' ? 'sa' : 'uk' }));
}

export async function builder(env, viewer) {
  mustBuild(viewer);
  const [settings, list, { results: drafts }, { results: setups }] = await Promise.all([
    loadSettings(env), projects(env, viewer),
    env.DB.prepare("SELECT * FROM contract_drafts WHERE status != 'done' OR updated_at > ? ORDER BY updated_at DESC LIMIT 200").bind(new Date(Date.now() - 30 * 86_400_000).toISOString()).all(),
    env.DB.prepare("SELECT * FROM contract_setups WHERE json_extract(steps, '$.resolved') IS NULL ORDER BY id DESC LIMIT 60").all(),
  ]);
  const mine = countriesOf(viewer);
  // Hub admins and the Service contracts tile's admins can be given items in either country.
  const people = canSet(viewer) ? await (async () => {
    const rows = (await env.DB.prepare("SELECT account_id, name, email, chart_sa FROM employees WHERE active = 1 AND account_id NOT LIKE 'pending%' ORDER BY name").all()).results;
    const hubAdmins = new Set((env.ADMIN_EMAILS || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean));
    const tileAdmins = await (async () => { const { loadAccessConfig } = await import('./permissions.js'); const c = await loadAccessConfig(env); return new Set(Array.isArray(c?.tileAdmins?.contracts) ? c.tileAdmins.contracts : []); })().catch(() => new Set());
    return rows.map((e) => ({ accountId: e.account_id, name: e.name, country: e.chart_sa ? 'sa' : 'uk', admin: hubAdmins.has(String(e.email || '').toLowerCase()) || tileAdmins.has(e.account_id) }));
  })() : [];
  return {
    canSet: canSet(viewer), canRemake: Boolean(viewer.can?.developer), people, quoterOn: await (async () => { const Q = await import('./quoter.js'); return Q.configured(env) && Boolean((await Q.settings(env)).enabled); })().catch(() => false), today: londonDate(), tiers: P.TIERS, invoicing: Object.entries(P.INVOICING).map(([k, v]) => [k, v.label]),
    prices: Object.fromEntries(mine.map((c) => [c, settings[c].prices])),
    settings: canSet(viewer) ? Object.fromEntries(mine.map((c) => [c, settings[c]])) : null,
    projects: list,
    past: await pastCovered(env, mine).catch(() => []),
    drafts: await (async () => { const jobs = json(await getState(env, JOBS), {}); return drafts.filter((d) => mine.includes(d.country)).map((d) => ({ ...draftOut(d), quoterBusy: Boolean(jobs[d.id]) })); })(),
    setups: setups.filter((s) => mine.includes(s.country)).map(setupOut),
  };
}

// The equipment and weighers on every contract made in the builder, for the editor's drop-downs.
async function pastCovered(env, countries) {
  const [{ results: d }, { results: st }] = await Promise.all([
    env.DB.prepare('SELECT id, country, project_key, spec FROM contract_drafts ORDER BY updated_at DESC LIMIT 1000').all(),
    env.DB.prepare('SELECT draft_id, country, project_key, spec FROM contract_setups ORDER BY id DESC LIMIT 1000').all(),
  ]);
  const out = [];
  const clean = (rows, keys) => (Array.isArray(rows) ? rows : []).map((r) => Object.fromEntries(keys.map((k) => [k, String(r?.[k] ?? '').trim().slice(0, 200)]))).filter((r) => keys.some((k) => r[k]));
  for (const [row, draftId] of [...d.map((x) => [x, x.id]), ...st.map((x) => [x, x.draft_id])]) {
    if (!countries.includes(row.country)) continue;
    const sp = json(row.spec, {});
    const equipment = clean(sp.equipment, ['name', 'location']);
    const weighers = clean(sp.weighers, ['ref', 'size', 'amplifier']);
    if (equipment.length || weighers.length) out.push({ draftId: draftId || null, projectKey: sp.projectKey || row.project_key || null, equipment, weighers });
  }
  return out;
}

const draftOut = (d) => ({ quoterId: d.quoter_id || null, quoterError: d.quoter_error || null, id: d.id, country: d.country, projectKey: d.project_key, customer: d.customer, renewalOf: d.renewal_of, quoteNumber: d.quote_number,
  status: d.status, total: d.total, spec: json(d.spec, {}), updatedAt: d.updated_at, updatedBy: d.updated_by, setupId: d.setup_id });
const setupOut = (s) => ({ id: s.id, quoteNumber: s.quote_number, country: s.country, projectKey: s.project_key, customer: s.customer, contractKey: s.contract_key,
  status: s.status, error: s.error, attempts: s.attempts, steps: json(s.steps, {}), acceptedOn: s.accepted_on, draftId: s.draft_id, updatedAt: s.updated_at,
  spec: json(s.spec, {}) });

function cleanSpec(input, prices) {
  const s = { ...P.blankSpec({ tier: input.tier, country: input.country, prices }), ...input };
  const n = (v, lo = 0, hi = 999) => Math.min(hi, Math.max(lo, Math.round(Number(v) || 0)));
  s.tier = P.TIERS.includes(s.tier) ? s.tier : 'Gold';
  s.tokens = n(s.tokens, 0, 500);
  for (const k of ['service', 'calibration']) s[k] = { visits: n(s[k]?.visits, 0, 52), engineers: n(s[k]?.engineers || 1, 1, 6), days: n(s[k]?.days || 1, 1, 10) };
  s.milesEachWay = Math.min(2000, Math.max(0, Number(s.milesEachWay) || 0));
  for (const k of ['phone', 'bankHoliday', 'obsolescence', 'hotel']) s[k] = Boolean(s[k]);
  s.invoicing = P.INVOICING[s.invoicing] ? s.invoicing : 'monthly';
  for (const k of ['start', 'end', 'chase']) s[k] = P.isDate(s[k]) ? s[k] : null;
  s.contact = { name: String(s.contact?.name || '').slice(0, 120), email: String(s.contact?.email || '').slice(0, 160), phone: String(s.contact?.phone || '').slice(0, 60) };
  for (const k of ['address', 'notes']) s[k] = String(s[k] || '').slice(0, 1000);
  s.po = String(s.po || '').slice(0, 80);
  s.equipment = (Array.isArray(s.equipment) ? s.equipment : []).slice(0, 40).map((e) => ({ name: String(e?.name || '').slice(0, 120), location: String(e?.location || '').slice(0, 120) })).filter((e) => e.name);
  s.weighers = (Array.isArray(s.weighers) ? s.weighers : []).slice(0, 80).map((w) => ({ ref: String(w?.ref || '').slice(0, 60), size: String(w?.size || '').slice(0, 60), amplifier: String(w?.amplifier || '').slice(0, 60) })).filter((w) => w.ref);
  const sched = {};
  for (const [m, tags] of Object.entries(s.schedule || {})) if (Number(m) >= 1 && Number(m) <= 12) sched[Number(m)] = (Array.isArray(tags) ? tags : []).filter((t) => ['SER', 'CAL'].includes(t));
  s.schedule = sched;
  return s;
}

export async function saveDraft(env, viewer, { id, spec: input = {}, quoteNumber, status }) {
  mustBuild(viewer);
  const list = await projects(env, viewer);
  const project = list.find((p) => p.key === input.projectKey);
  if (input.projectKey && !project) throw bad('That customer isn\'t one you can make contracts for.', 403);
  const country = project?.country || (countriesOf(viewer).includes(input.country) ? input.country : countriesOf(viewer)[0]);
  const settings = await loadSettings(env);
  const spec = cleanSpec({ ...input, country, customer: project?.name || input.customer || '' }, settings[country].prices);
  const total = P.price(spec, settings[country].prices).total;
  const qn = typeof quoteNumber === 'string' ? quoteNumber.trim().slice(0, 40) || null : undefined;
  const st = ['draft', 'sent'].includes(status) ? status : undefined;
  const at = now(), by = viewer.name || viewer.email || '';
  if (id) {
    const d = await env.DB.prepare('SELECT * FROM contract_drafts WHERE id = ?').bind(Number(id)).first();
    if (!d || !countriesOf(viewer).includes(d.country)) throw bad('That draft is no longer here.', 404);
    if (d.status === 'done') throw bad('That contract has already been set up in Jira.');
    await env.DB.prepare('UPDATE contract_drafts SET country = ?, project_key = ?, customer = ?, spec = ?, total = ?, quote_number = COALESCE(?, quote_number), status = COALESCE(?, status), updated_by = ?, updated_at = ? WHERE id = ?')
      .bind(country, spec.projectKey || null, spec.customer, JSON.stringify(spec), total, qn === undefined ? null : qn, st || null, by, at, d.id).run();
    // Quoter's own number, for a quote made from here, isn't cleared by a blank box.
    if (qn === null && !d.quoter_id) await env.DB.prepare('UPDATE contract_drafts SET quote_number = NULL WHERE id = ?').bind(d.id).run();
    return { id: d.id, total };
  }
  const r = await env.DB.prepare('INSERT INTO contract_drafts (country, project_key, customer, renewal_of, quote_number, status, spec, total, created_by, created_at, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(country, spec.projectKey || null, spec.customer, input.renewalOf || null, qn || null, st || 'draft', JSON.stringify(spec), total, by, at, by, at).run();
  return { id: r.meta.last_row_id, total };
}

export async function deleteDraft(env, viewer, id) {
  mustBuild(viewer);
  const d = await env.DB.prepare('SELECT * FROM contract_drafts WHERE id = ?').bind(Number(id)).first();
  if (!d || !countriesOf(viewer).includes(d.country)) throw bad('That draft is no longer here.', 404);
  if (d.status === 'done') throw bad('That contract has already been set up, so it stays as a record.');
  await env.DB.prepare('DELETE FROM contract_drafts WHERE id = ?').bind(d.id).run();
  return { deleted: d };
}

// A renewal: the contract as it was, running on from the day after it ends.
export async function renewal(env, viewer, contractKey) {
  mustBuild(viewer);
  const c = await env.DB.prepare('SELECT * FROM contracts WHERE issue_key = ?').bind(String(contractKey)).first();
  if (!c) throw bad('That contract isn\'t in the list.', 404);
  const list = await projects(env, viewer);
  const project = list.find((p) => p.key === c.project_key);
  if (!project) throw bad('That customer isn\'t one you can make contracts for.', 403);
  const settings = await loadSettings(env);
  const prices = settings[project.country].prices;
  // What it was set up with by the hub, if it was; otherwise read from the contract and its items.
  const setup = await env.DB.prepare('SELECT spec FROM contract_setups WHERE contract_key = ? ORDER BY id DESC').bind(c.issue_key).first();
  const { results: items } = await env.DB.prepare('SELECT kind FROM contract_items WHERE contract_key = ?').bind(c.issue_key).all();
  const count = (k) => items.filter((i) => i.kind === k).length;
  const tier = P.TIERS.find((t) => new RegExp(t, 'i').test(c.tier || '')) || 'Gold';
  const prev = setup ? json(setup.spec, {}) : null;
  const base = P.blankSpec({ tier, country: project.country, prices });
  const start = c.end_date ? P.addDays(c.end_date, 1) : null;
  // Whole years, as contracts run: a contract of a year (or one whose dates are a little out) renews for a year.
  const length = c.start_date && c.end_date ? Math.max(1, Math.round(P.monthsOf(c.start_date, c.end_date) / 12)) * 12 : 12;
  const end = start ? P.addDays(P.addMonths(start, length), -1) : null;
  const spec = {
    ...base, ...(prev || {}),
    tier: prev?.tier || tier, country: project.country, projectKey: project.key, customer: project.name,
    tokens: prev?.tokens ?? (c.f_available != null ? Number(c.f_available) : base.tokens),
    bankHoliday: prev ? prev.bankHoliday : Boolean(c.bank_holiday),
    service: prev?.service || { ...base.service, visits: count('visit') || base.service.visits },
    calibration: prev?.calibration || { ...base.calibration, visits: count('calibration') },
    obsolescence: prev ? prev.obsolescence : count('obsolescence') > 0 || base.obsolescence,
    start, end, chase: end ? P.chaseDate(end) : null, po: '',
  };
  spec.schedule = Object.keys(prev?.schedule || {}).length ? prev.schedule : P.suggestSchedule(spec);
  return { spec, renewalOf: c.issue_key, from: { key: c.issue_key, start: c.start_date, end: c.end_date, tier: c.tier } };
}

// ---------- Quoter's side ----------

// Which Jira project a quote is for: the draft's, the quote number's own key (contract quotes were
// numbered with the customer's key), the contracts' organisation matches, then the project's name.
export async function projectFor(env, quote, draft) {
  if (draft?.project_key) return draft.project_key;
  const list = await customerProjects(env).catch(() => []);
  const prefix = String(quote.number || '').toUpperCase().match(/^([A-Z][A-Z0-9]*)-\d+/)?.[1];
  if (prefix && list.some((p) => p.key === prefix)) return prefix;
  const org = String(quote.customer || '').trim();
  if (org) {
    const m = await env.DB.prepare('SELECT project_key FROM contract_org_map WHERE lower(org) = lower(?)').bind(org).first().catch(() => null);
    if (m?.project_key) return m.project_key;
    const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const exact = list.filter((p) => norm(p.name) === norm(org));
    if (exact.length === 1) return exact[0].key;
  }
  return null;
}

async function draftFor(env, quote, quoterId) {
  // Made in Quoter from the builder: tied by Quoter's own id, whatever the number is changed to.
  const byId = await env.DB.prepare("SELECT * FROM contract_drafts WHERE status != 'done' AND quoter_id = ?").bind(String(quoterId)).first().catch(() => null);
  if (byId) {
    if (quote.number && byId.quote_number !== quote.number) await env.DB.prepare('UPDATE contract_drafts SET quote_number = ? WHERE id = ?').bind(quote.number, byId.id).run();
    return { ...byId, quote_number: quote.number || byId.quote_number };
  }
  const byNumber = quote.number ? await env.DB.prepare("SELECT * FROM contract_drafts WHERE status != 'done' AND upper(quote_number) = upper(?) ORDER BY id DESC").bind(quote.number).first() : null;
  if (byNumber) return byNumber;
  // A draft for the same customer at the same price, not yet tied to a quote.
  const { results } = await env.DB.prepare("SELECT * FROM contract_drafts WHERE status != 'done' AND quote_number IS NULL AND country = ?").bind(quote.country).all();
  const project = await projectFor(env, quote, null);
  const near = results.filter((d) => Math.abs((d.total || 0) - (quote.total || 0)) < 1 && (!project || d.project_key === project));
  return near.length === 1 ? near[0] : null;
}

// The counts on the accepted quote, where it has them, over the draft's. What changed is kept, to show.
const COUNTS = [['tokens', 'tokens', (s) => s.tokens], ['service', 'service visits', (s) => s.service?.visits], ['calibration', 'calibration visits', (s) => s.calibration?.visits]];
export function fromQuoteCounts(spec, quote) {
  const changed = [];
  for (const [k, label, get] of COUNTS) {
    const q = Number(get(quote) || 0);
    const d = Number(get(spec) || 0);
    if (q > 0 && q !== d) {
      if (k === 'tokens') spec.tokens = q; else spec[k] = { ...(spec[k] || {}), visits: q };
      changed.push(`${label}: ${d} in the draft, ${q} on the quote`);
    }
  }
  return changed;
}

// Called for every quote Quoter sends: ties a contract quote to its draft, and queues one that's been accepted.
// The quote PDF's link ("Data Pdf Link" in Zapier): kept from every delivery, as Quoter may only send it in a later one.
const PDF_LINKS = 'contract_quote_pdfs';
async function rememberPdf(env, quoterId, link) {
  const all = json(await getState(env, PDF_LINKS), {});
  if (link) { all[quoterId] = link; const keys = Object.keys(all); for (const k of keys.slice(0, Math.max(0, keys.length - 300))) delete all[k]; await setState(env, PDF_LINKS, JSON.stringify(all)); }
  return all[quoterId] || null;
}

export async function fromQuoter(env, data) {
  if (!data || !P.isContractQuote(data)) return null;
  const quote = P.readQuote(data);
  const quoterId = String(data.id);
  quote.pdf = await rememberPdf(env, quoterId, quote.pdf).catch(() => quote.pdf) || quote.pdf;
  const draft = await draftFor(env, quote, quoterId);
  if (draft && !draft.quote_number && quote.number) await env.DB.prepare("UPDATE contract_drafts SET quote_number = ?, status = 'sent', updated_at = ? WHERE id = ?").bind(quote.number, now(), draft.id).run();
  if (!WON.includes(String(data.status || '').toLowerCase())) return { linked: draft?.id || null };
  const existing = await env.DB.prepare('SELECT id, quote, steps, status, contract_key FROM contract_setups WHERE quoter_id = ?').bind(quoterId).first();
  if (existing) {
    // Set up already, without the quote PDF: a later delivery that has its link puts it on.
    const had = json(existing.quote, {});
    const steps = json(existing.steps, {});
    const wantsPdf = quote.pdf && (!had.pdf || !steps.quotePdf || String(steps.quotePdf).startsWith('skipped'));
    if (!wantsPdf) return { setup: existing.id, already: true };
    if (String(steps.quotePdf || '').startsWith('skipped')) delete steps.quotePdf;
    await env.DB.prepare(`UPDATE contract_setups SET quote = ?, steps = ?, status = CASE WHEN status = 'done' THEN 'queued' ELSE status END, updated_at = ? WHERE id = ?`)
      .bind(JSON.stringify({ ...had, pdf: quote.pdf }), JSON.stringify(steps), now(), existing.id).run();
    return { setup: existing.id, already: true, rerun: Boolean(existing.contract_key) && !steps.quotePdf };
  }

  // The draft's contract, with what only the acceptance knows (the PO, and contact details if the draft had none).
  let spec;
  if (draft) {
    spec = json(draft.spec, {});
    // What the customer accepted is the quote as it is in Quoter: its tokens and visits win over the draft's,
    // which may have been changed in Quoter after it was sent.
    spec.fromQuote = fromQuoteCounts(spec, quote);
    spec.po = quote.po || spec.po || '';
    if (!spec.contact?.name && quote.contact.name) spec.contact = quote.contact;
    if (!spec.address && quote.address) spec.address = quote.address;
  } else {
    const settings = await loadSettings(env);
    spec = { ...P.blankSpec({ tier: quote.tier || 'Gold', country: quote.country, prices: settings[quote.country].prices }), ...quote,
      service: { visits: quote.service.visits, engineers: 1, days: 1 }, calibration: { visits: quote.calibration.visits, engineers: 2, days: 1 } };
  }
  const projectKey = await projectFor(env, quote, draft);
  const list = await customerProjects(env).catch(() => []);
  const proj = list.find((p) => p.key === projectKey);
  const country = proj ? (proj.region === 'sa' ? 'sa' : 'uk') : quote.country;
  spec.projectKey = projectKey || spec.projectKey || '';
  spec.customer = proj?.name || spec.customer || quote.customer;
  spec.country = country;
  const accepted = String(data.won_date || '').slice(0, 10) || londonDate();
  const r = await env.DB.prepare(`INSERT INTO contract_setups (quoter_id, quote_number, draft_id, country, project_key, customer, spec, quote, accepted_on, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(quoter_id) DO NOTHING`)
    .bind(quoterId, quote.number || null, draft?.id || null, country, spec.projectKey || null, spec.customer, JSON.stringify(spec),
      JSON.stringify({ ...quote, total: quote.total }), P.isDate(accepted) ? accepted : londonDate(), spec.projectKey ? 'queued' : 'needs-project', now(), now()).run();
  const id = r.meta.last_row_id;
  if (draft) await env.DB.prepare('UPDATE contract_drafts SET setup_id = ?, updated_at = ? WHERE id = ?').bind(id, now(), draft.id).run();
  return { setup: id, queued: Boolean(spec.projectKey) };
}

// ---------- setting it up in Jira ----------

function budget(env, max) {
  let calls = 0;
  return {
    env,
    get calls() { return calls; },
    async call(path, init) {
      if (++calls > max) throw Object.assign(new Error('Stopped for now: it carries on at the next sync.'), { outOfCalls: true });
      return jira(env, path, init);
    },
    async raw(path, init) {
      if (++calls > max) throw Object.assign(new Error('Stopped for now: it carries on at the next sync.'), { outOfCalls: true });
      return jiraFetch(env, path, init);
    },
  };
}

const adf = (text) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: String(text || '').split('\n').flatMap((l, i) => [...(i ? [{ type: 'hardBreak' }] : []), ...(l ? [{ type: 'text', text: l }] : [])]) }] });
const opt = (id) => (id ? { id } : undefined);

export function contractFields(spec, quote, settings) {
  const s = spec;
  const fields = {
    project: { key: s.projectKey }, issuetype: { id: TYPES.contract },
    summary: `${s.projectKey} - ${quote?.title && /contract/i.test(quote.title) ? quote.title : `${s.tier} Maintenance Contract`}`,
    [F.region]: opt(OPTIONS.region[s.country]), [F.tier]: opt(OPTIONS.tier[s.tier]), [F.rate]: opt(OPTIONS.rate[s.tier]),
    [F.serviceVisit]: opt(OPTIONS.serviceVisit[(s.service?.visits || 0) > 0 ? 'yes' : 'no']),
    [F.calibrationVisit]: opt(OPTIONS.calibrationVisit[(s.calibration?.visits || 0) > 0 ? 'yes' : 'no']),
    [F.start]: s.start, [F.end]: s.end, [F.chase]: s.chase || (s.end ? P.chaseDate(s.end) : null),
    [F.tokens]: Number(s.tokens || 0), [F.total]: Number(quote?.total || s.total || 0),
    [F.quoteRef]: `${quote?.title || `${s.tier} Maintenance Contract`} Quote ${quote?.number || ''}`.trim(),
    [F.scon]: 'TBC',
  };
  if (s.bankHoliday) fields[F.bankHoliday] = [{ id: OPTIONS.bankHoliday }];
  if (s.address) fields[F.address] = adf(s.address);
  if (s.po) fields[F.po] = s.po;
  if (s.contact?.email) fields[F.email] = s.contact.email;
  if (s.contact?.phone) fields[F.phone] = s.contact.phone;
  if (s.contact?.name) fields[F.contact] = s.contact.name;
  if (settings?.assignees?.contract) fields.assignee = { accountId: settings.assignees.contract };
  for (const k of Object.keys(fields)) if (fields[k] === undefined || fields[k] === null) delete fields[k];
  return fields;
}

// What's not under the contract yet, kind by kind: an item counts as there by its name or, once the hub has
// renamed it (a token used becomes "Token used for…"), by how many of its kind there are. So nothing is made twice.
export function missingItems(want, have) {
  const names = new Set(have.map((h) => h.summary));
  const out = [];
  const byType = new Map();
  for (const w of want) { const t = w.fields.issuetype.id; if (!byType.has(t)) byType.set(t, []); byType.get(t).push(w); }
  for (const [type, list] of byType) {
    const there = have.filter((h) => String(h.type) === String(type)).length;
    const short = list.length - there;
    if (short <= 0) continue;
    const unnamed = list.filter((w) => !names.has(w.summary));
    // Tokens are used lowest first, so the ones renamed are the early ones: the later ones are those missing.
    out.push(...unnamed.slice(Math.max(0, unnamed.length - short)));
  }
  return out;
}

// Everything under the contract, in the order it's made.
export function childItems(spec, accepted, settings) {
  const a = settings?.assignees || {};
  const out = [];
  const item = (role, type, summary, extra = {}) => out.push({ role, summary, fields: { issuetype: { id: type }, summary, ...(a[role] ? { assignee: { accountId: a[role] } } : {}), ...extra } });
  for (const inv of P.invoices({ invoicing: spec.invoicing, start: spec.start, end: spec.end, accepted })) item('invoice', TYPES.invoice, inv.summary, { duedate: inv.due });
  const sv = Number(spec.service?.visits || 0), cv = Number(spec.calibration?.visits || 0);
  for (let i = 1; i <= sv; i++) item('visit', TYPES.visit, `Service Visit ${i} of ${sv}`);
  for (let i = 1; i <= cv; i++) item('calibration', TYPES.calibration, `Calibration Visit ${i} of ${cv}`);
  for (let i = 1; i <= Number(spec.tokens || 0); i++) item('token', TYPES.token, `Service Token ${i}`);
  if (spec.obsolescence) item('obsolescence', TYPES.visit, 'Obsolescence Report');
  return out;
}

async function firstInvoiceOf(b, key) {
  const r = await b.call(`/rest/api/3/search/jql?${new URLSearchParams({ jql: `parent = ${key} AND issuetype = ${TYPES.invoice} ORDER BY duedate ASC, key ASC`, fields: 'summary', maxResults: '1' })}`);
  return r?.issues?.[0]?.key || null;
}

async function attach(b, key, bytes, name, type = 'application/pdf') {
  const form = new FormData();
  form.append('file', new Blob([bytes], { type }), name);
  const res = await b.raw(`/rest/api/3/issue/${key}/attachments`, { method: 'POST', headers: { 'X-Atlassian-Token': 'no-check', Accept: 'application/json' }, body: form });
  if (!res.ok) throw new Error(`Jira didn't take the ${name} attachment (${res.status}).`);
}

export async function oaFor(setup, spec, quote, settings, items) {
  const invoices = P.invoices({ invoicing: spec.invoicing, start: spec.start, end: spec.end, accepted: setup.accepted_on });
  const total = Number(quote?.total || 0) || null;
  const amounts = total != null ? split(total, invoices.length) : [];
  const fmt = (d) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '');
  return orderAcknowledgement({
    country: spec.country, date: setup.accepted_on, jiraKey: setup.contract_key, customer: spec.customer, salesContact: quote?.owner || '',
    contact: spec.contact?.name || '', address: spec.address || '', phone: spec.contact?.phone || '', email: spec.contact?.email || '', po: spec.po || '',
    quoteNumber: quote?.number || setup.quote_number || '', description: quote?.title || `${spec.tier} Maintenance Contract`, total: total ?? 0,
    terms: [P.invoicingText(spec.invoicing, spec.start, spec.end), `Contract Start Date: ${fmt(spec.start)}`, `Contract End Date: ${fmt(spec.end)}`],
    invoices: invoices.map((x, i) => ({ ...x, amount: amounts[i] ?? null })), signature: settings?.signature || '',
  });
}

export async function runSetup(env, id, { calls = RUN_CALLS } = {}) {
  const setup = await env.DB.prepare('SELECT * FROM contract_setups WHERE id = ?').bind(Number(id)).first();
  if (!setup || ['done', 'needs-project'].includes(setup.status)) return setup;
  const spec = json(setup.spec, {});
  const quote = json(setup.quote, {});
  const steps = json(setup.steps, {});
  const settings = (await loadSettings(env))[setup.country] || {};
  const b = budget(env, calls);
  const save = async (fields) => {
    const sets = Object.keys(fields).map((k) => `${k} = ?, `).join('');
    await env.DB.prepare(`UPDATE contract_setups SET ${sets}steps = ?, updated_at = ? WHERE id = ?`).bind(...Object.values(fields), JSON.stringify(steps), now(), setup.id).run();
    Object.assign(setup, fields);
  };
  const problems = P.problems(spec);
  if (problems.length) {
    await save({ status: 'failed', error: `Missing: ${problems.join(', ')}.` });
    return setup;
  }
  try {
    await save({ status: 'working', error: null });
    // 1. The contract item. If an earlier try was cut off mid-way, look for it before making another.
    if (!setup.contract_key) {
      if (steps.creating) {
        const ref = `Quote ${quote.number || ''}`.trim();
        const found = await b.call(`/rest/api/3/search/jql?${new URLSearchParams({ jql: `project = "${spec.projectKey}" AND issuetype = "Service Contract" AND created >= -2d ORDER BY created DESC`, fields: `summary,${F.quoteRef}`, maxResults: '20' })}`);
        const hit = (found.issues || []).find((i) => String(i.fields?.[F.quoteRef] || '').endsWith(ref));
        if (hit) await save({ contract_key: hit.key });
      }
      if (!setup.contract_key) {
        steps.creating = now();
        await save({});
        const made = await b.call('/rest/api/3/issue', { method: 'POST', body: JSON.stringify({ fields: contractFields(spec, quote, settings) }) });
        steps.contract = { at: now(), key: made.key };
        await save({ contract_key: made.key });
        await env.DB.prepare('INSERT INTO contract_events (contract_key, at, text) VALUES (?, ?, ?)').bind(made.key, now(), `Set up by the hub from quote ${quote.number || setup.quoter_id}, accepted ${setup.accepted_on}`).run().catch(() => {});
      }
    }
    const key = setup.contract_key;
    // 2. Its number on itself, as the SCON number.
    if (!steps.scon) {
      await b.call(`/rest/api/3/issue/${key}`, { method: 'PUT', body: JSON.stringify({ fields: { [F.scon]: key } }) });
      steps.scon = now(); await save({});
    }
    // 3. Everything under it: only what isn't there yet, in as few calls as Jira allows.
    if (!steps.items?.done) {
      const want = childItems(spec, setup.accepted_on, settings);
      const have = await b.call(`/rest/api/3/search/jql?${new URLSearchParams({ jql: `parent = ${key}`, fields: 'summary,issuetype', maxResults: '200' })}`);
      const got = new Map((have.issues || []).map((i) => [i.fields?.summary, i.key]));
      const missing = missingItems(want, (have.issues || []).map((i) => ({ summary: i.fields?.summary, type: i.fields?.issuetype?.id })));
      for (let i = 0; i < missing.length; i += 50) {
        const part = missing.slice(i, i + 50);
        // Bulk creation isn't a single item's path, so it goes straight to Jira rather than through the item check.
        const sent = await b.raw('/rest/api/3/issue/bulk', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ issueUpdates: part.map((w) => ({ fields: { project: { key: spec.projectKey }, parent: { key }, ...w.fields } })) }) });
        const res = await sent.json().catch(() => ({}));
        if (!sent.ok && !res.issues?.length && !res.errors?.length) throw new Error(`Jira didn't take the items under ${key} (${sent.status}).`);
        (res.issues || []).forEach((made, j) => got.set(part[j]?.summary, made.key));
        if (res.errors?.length) {
          const e = res.errors[0];
          const why = Object.entries(e.elementErrors?.errors || {}).map(([f, m]) => `${f}: ${m}`).join(' ') || (e.elementErrors?.errorMessages || []).join(' ') || 'Jira refused some items';
          throw new Error(`${res.errors.length} of the items under ${key} weren't made: ${why}`);
        }
      }
      steps.items = { done: now(), count: want.length, firstInvoice: got.get(want.find((w) => w.role === 'invoice')?.summary) || null };
      await save({});
    }
    // 4. The Order Acknowledgement, on the first invoice milestone (the contract itself only if it has none).
    if (!steps.oa) {
      const bytes = await oaFor(setup, spec, quote, settings);
      const name = `${quote.number || key} Order Acknowledgement.pdf`;
      const on = steps.items?.firstInvoice || await firstInvoiceOf(b, key) || key;
      await attach(b, on, bytes, name);
      steps.oa = now(); steps.oaOn = on; await save({});
    }
    // 5. The quote itself, as Quoter made it, on the contract. Not worth stopping for if Quoter's link has gone:
    // it can be attached by hand from the set-ups in the tile's settings.
    if (!steps.quotePdf && !quote.pdf) { steps.quotePdf = 'skipped: Quoter sent no link to the quote PDF'; await save({}); }
    if (!steps.quotePdf && quote.pdf) {
      try {
        const res = await fetch(quote.pdf, { redirect: 'follow' });
        if (!res.ok) throw new Error(`Quoter's link gave ${res.status}`);
        const bytes = new Uint8Array(await res.arrayBuffer());
        // A sign-in page instead of the PDF isn't attached.
        if (!(bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46)) throw new Error('Quoter\'s link didn\'t give a PDF');
        await attach(b, key, bytes, `${quote.number || 'Quote'}.pdf`);
        steps.quotePdf = now();
      } catch (err) {
        if (err.outOfCalls) throw err;
        steps.quotePdf = `skipped: ${err.message}`;
      }
      await save({});
    }
    // 6. Contract Confirmed: from here the hub moves it on by its dates.
    if (!steps.confirmed) {
      const { moveTo } = await import('./contracts.js');
      await moveTo(b, key, 'Contract Confirmed', ['Admin', 'Contract Sent']);
      steps.confirmed = now(); await save({});
    }
    await save({ status: 'done', error: null });
    if (setup.draft_id) await env.DB.prepare("UPDATE contract_drafts SET status = 'done', updated_at = ? WHERE id = ?").bind(now(), setup.draft_id).run();
    return setup;
  } catch (err) {
    if (err.outOfCalls) { await save({ status: 'queued', error: null }); return setup; }
    const attempts = (setup.attempts || 0) + 1;
    const wait = Math.min(6 * 3600, 600 * 2 ** (attempts - 1));
    await save({ status: 'failed', error: String(err.message || err).slice(0, 600), attempts, next_at: new Date(Date.now() + wait * 1000).toISOString() });
    if (attempts === 3) {
      await raiseAlert(env, { kind: 'contract-setup', dedupe: `contract-setup:${setup.id}`, subject: `A service contract couldn't be set up in Jira: ${setup.customer || setup.quote_number}`,
        body: `Quote ${setup.quote_number || setup.quoter_id} was accepted, but setting the contract up in Jira has failed three times:\n\n${err.message}\n\nService contracts, Contract builder, shows where it stopped, with a Retry button.` }).catch(() => {});
    }
    return setup;
  }
}

// From the background sync: anything queued, or failed and due another try.
export async function processPending(env) {
  let results;
  try {
    ({ results } = await env.DB.prepare(`SELECT id FROM contract_setups WHERE status IN ('queued', 'working') OR (status = 'failed' AND attempts < ? AND (next_at IS NULL OR next_at <= ?)) ORDER BY id LIMIT 3`)
      .bind(MAX_ATTEMPTS, now()).all());
  } catch (err) {
    if (/no such table/i.test(err.message)) return { idle: true };    // schema-098.sql not run yet
    throw err;
  }
  const out = [];
  for (const r of results) out.push((await runSetup(env, r.id))?.status);
  return { setups: out };
}

export async function retry(env, viewer, id) {
  mustBuild(viewer);
  const s = await env.DB.prepare('SELECT * FROM contract_setups WHERE id = ?').bind(Number(id)).first();
  if (!s || !countriesOf(viewer).includes(s.country)) throw bad('That set-up is no longer here.', 404);
  if (s.status === 'done') return setupOut(s);
  await env.DB.prepare("UPDATE contract_setups SET status = 'queued', attempts = 0, next_at = NULL WHERE id = ?").bind(s.id).run();
  return setupOut(await runSetup(env, s.id));
}

export async function chooseProject(env, viewer, { id, projectKey }) {
  mustBuild(viewer);
  const s = await env.DB.prepare('SELECT * FROM contract_setups WHERE id = ?').bind(Number(id)).first();
  if (!s) throw bad('That set-up is no longer here.', 404);
  if (s.contract_key) throw bad('The contract is already in Jira, so its customer can\'t change here.');
  const p = (await projects(env, viewer)).find((x) => x.key === projectKey);
  if (!p) throw bad('Choose a customer you can make contracts for.');
  const spec = { ...json(s.spec, {}), projectKey: p.key, customer: p.name, country: p.country };
  await env.DB.prepare("UPDATE contract_setups SET project_key = ?, customer = ?, country = ?, spec = ?, status = 'queued', attempts = 0, next_at = NULL, error = NULL WHERE id = ?")
    .bind(p.key, p.name, p.country, JSON.stringify(spec), s.id).run();
  // Remember the organisation for next time, as the contracts tile does.
  const org = json(s.quote, {}).customer;
  if (org) await env.DB.prepare('INSERT INTO contract_org_map (org, project_key) VALUES (?, ?) ON CONFLICT(org) DO UPDATE SET project_key = excluded.project_key').bind(org, p.key).run().catch(() => {});
  return setupOut(await runSetup(env, s.id));
}

// The acknowledgement as it would be made, to look at before or after.
export async function previewOa(env, viewer, { id, draftId }) {
  mustBuild(viewer);
  const settings = await loadSettings(env);
  if (id) {
    const s = await env.DB.prepare('SELECT * FROM contract_setups WHERE id = ?').bind(Number(id)).first();
    if (!s || !countriesOf(viewer).includes(s.country)) throw bad('That set-up is no longer here.', 404);
    return oaFor(s, json(s.spec, {}), json(s.quote, {}), settings[s.country]);
  }
  const d = await env.DB.prepare('SELECT * FROM contract_drafts WHERE id = ?').bind(Number(draftId)).first();
  if (!d || !countriesOf(viewer).includes(d.country)) throw bad('That draft is no longer here.', 404);
  const spec = json(d.spec, {});
  return oaFor({ accepted_on: londonDate(), contract_key: `${spec.projectKey || 'KEY'}-…`, quote_number: d.quote_number },
    spec, { number: d.quote_number || '', total: d.total, title: `${spec.tier} Maintenance Contract`, owner: '' }, settings[d.country]);
}

// The people the renewal alert should also go to: the tile's admins.
export async function tileAdminEmails(env) {
  const config = await loadAccessConfig(env);
  const ids = Array.isArray(config?.tileAdmins?.contracts) ? config.tileAdmins.contracts : [];
  if (!ids.length) return [];
  const { results } = await env.DB.prepare(`SELECT email FROM employees WHERE active = 1 AND account_id IN (${ids.map(() => '?').join(',')})`).bind(...ids.slice(0, 80)).all();
  return results.map((r) => String(r.email || '').toLowerCase()).filter(Boolean);
}

// Miles from the office to the customer's address, as the quote builder works them out.
export async function milesFor(env, viewer, { address, country }) {
  mustBuild(viewer);
  const to = String(address || '').trim().slice(0, 300);
  if (!to) throw bad('Type the customer\'s address or postcode first.');
  const st = await (await import('./quoter.js')).settings(env);
  const c = country === 'sa' ? 'sa' : 'uk';
  const r = await (await import('./miles.js')).milesTo(env, { from: st.origins?.[c], country: c, to });
  return { milesEachWay: Math.round(r.miles * 10) / 10, how: r.how };
}

// ---------- sending a draft to Quoter ----------

// Makes the contract's quote in Quoter from the tier's template: the cover letter (the tier comparison, the
// configuration chosen, equipment, weighers and schedule), the customer contact, and every line priced as
// the builder prices it, with the item list's description, in a Contract Pricing Breakdown section, and the
// invoicing schedule in a section of its own. It's done in steps, each within a run's allowance of calls, so
// the builder sends it again until it's finished; where it stopped is kept in the state 'contract_quoter_jobs'.
// Quoter numbers the quote when it's published, and the hub picks that number up by itself.
const JOBS = 'contract_quoter_jobs';
const ITEM_HTML = 'quoter_item_html';
const TIERS_IMAGE_PATH = '/quote/promtek-contract-tiers.jpg';
// The UK tier comparison as uploaded to Quoter (in the Maintenance Contract Configuration blocks), used unless the settings give another.
const UK_TIERS_IMAGE = 'https://api.quoter.com/v1/public/files/images/ecb96ad3-f749-4ad4-ab4e-5828c58c7567';
// Fields a line can go without if Quoter won't take them (the name, category, quantity and price it must have).
const DROPPABLE = ['description', 'code'];

async function jobs(env) { return json(await getState(env, JOBS), {}); }
async function saveJob(env, id, job) { const all = await jobs(env); if (job) all[id] = job; else delete all[id]; await setState(env, JOBS, JSON.stringify(all)); }

// The item list's description (with its pictures) for each line, kept a week.
async function itemDescriptions(env, Q, names, budget) {
  const cache = json(await getState(env, ITEM_HTML), {});
  const fresh = (k) => cache[k] && Date.now() - Date.parse(cache[k].at) < 7 * 86_400_000;
  const SP = await import('./scalepad.js');
  try {
    for (const name of names) {
      const k = name.toLowerCase();
      if (fresh(k)) continue;
      const row = await env.DB.prepare('SELECT id, source FROM quoter_items WHERE lower(name) = ? ORDER BY (source = \'api\') DESC LIMIT 1').bind(k).first().catch(() => null);
      let item = null;
      if (row?.id && row.source === 'api') item = await Q.call(env, `/items/${encodeURIComponent(row.id)}`, { budget }).catch((err) => { if (err.outOfCalls) throw err; return null; });
      if (!item) item = SP.page(await Q.call(env, `/items?filter[name]=${encodeURIComponent(`eq:${name}`)}&page_size=5`, { budget }).catch((err) => { if (err.outOfCalls) throw err; return null; })).rows
        .find((x) => String(x.name || '').trim().toLowerCase() === k) || null;
      item = item?.data || item;
      const cat = item?.category && typeof item.category === 'object' ? item.category : null;
      cache[k] = { html: String(item?.description ?? item?.description_html ?? '').slice(0, 20000), category: String(cat?.id ?? item?.category_id ?? '') || null, at: new Date().toISOString() };
    }
  } finally { await setState(env, ITEM_HTML, JSON.stringify(cache)); }
  return Object.fromEntries(names.map((n) => [n, cache[n.toLowerCase()] || {}]));
}

// The fields named in a refusal from Quoter (line_items[0].category, line_items/0/category).
const fieldsIn = (msg) => [...String(msg).matchAll(/line_items[\[/.]\d+[\]/.]+([a-z_]+)/gi)].map((m) => m[1]);

export async function sendToQuoter(env, viewer, { id, origin = '' }) {
  mustBuild(viewer);
  const Q = await import('./quoter.js');
  const st = await Q.settings(env);
  if (!st.enabled || !Q.configured(env)) throw bad('Building quotes in Quoter is switched off in the Sales tile\'s Quoter settings.');
  const d = await env.DB.prepare('SELECT * FROM contract_drafts WHERE id = ?').bind(Number(id)).first();
  if (!d || !countriesOf(viewer).includes(d.country)) throw bad('That draft is no longer here.', 404);
  let job = (await jobs(env))[d.id] || null;
  if (d.quoter_id && !job) throw bad(`It's already in Quoter${d.quote_number ? ` as ${d.quote_number}` : ''}.`);
  const spec = json(d.spec, {});
  const settings = (await loadSettings(env))[d.country];
  if (!job) {
    const missing = P.problems(spec);
    if (missing.length) throw bad(`First add: ${missing.join(', ').toLowerCase()}.`);
    if (!spec.contact?.email || !spec.contact?.name) throw bad('Add the customer contact\'s name and email first.');
    const p = P.price(spec, settings.prices);
    // Quoter's own items, for each line's category and code.
    const names = [...new Set(p.lines.map((l) => l.item))];
    const { results: items } = await env.DB.prepare(`SELECT id, name, category, code FROM quoter_items WHERE lower(name) IN (${names.map(() => '?').join(',')})`).bind(...names.map((n) => n.toLowerCase())).all();
    const item = (n) => items.find((x) => x.name.toLowerCase() === n.toLowerCase()) || {};
    // A visit's own line (its description says what a visit covers) leads its parts; Quoter's bundles can't be made through the API.
    const main = p.lines.filter((l) => l.qty > 0).map((l) => ({ name: l.item, category: item(l.item).category || (l.cat === 'Engineering' ? 'Engineering' : 'Maintenance'), part_number: item(l.item).code || null,
      quantity: l.qty, unit_price: l.bundle ? 0 : l.unit || 0, taxable: 1 }));
    const invoice = [{ name: 'Service Contract Invoicing Schedule', category: 'Invoicing', quantity: 1, unit_price: 0, taxable: 1,
      description: `<p>Contract Invoicing Schedule: ${P.invoicingText(spec.invoicing, spec.start, spec.end)}</p>` }];
    job = { stage: 'quote', main, invoice, sent: { main: 0, invoice: 0 }, drop: [], legacy: false, sections: null, patches: null, notes: [], started: new Date().toISOString() };
  }
  const budget = { left: 40 };
  const save = () => saveJob(env, d.id, job);
  try {
    if (job.stage === 'quote') {
      const c = spec.contact;
      const title = `${spec.tier} Maintenance Contract`;
      const tpl = Q.findTemplate(await Q.templates(env), title, d.country);
      if (!tpl) throw bad(`There's no Quoter template called "${d.country === 'sa' ? 'Africa' : 'UK'} ${title}" (or "${title}").`);
      const [first, ...rest] = c.name.trim().split(/\s+/);
      // The address as written: a country on its own last line is left off (the country goes separately),
      // so the postcode and town are the lines before it.
      const addr = String(spec.address || '').split('\n').map((x) => x.trim().replace(/,$/, '')).filter(Boolean)
        .filter((x, i, all) => !(i === all.length - 1 && all.length > 1 && /^(united kingdom|uk|u\.k\.|great britain|gb|england|scotland|wales|northern ireland|south africa|rsa|za)$/i.test(x)));
      const imageUrl = settings.tiersImage || (d.country === 'uk' && origin ? `${origin}${TIERS_IMAGE_PATH}` : '');
      const made = await Q.createQuote(env, { contact: { firstName: first, lastName: rest.join(' '), email: c.email, phone: c.phone, organization: spec.customer, address: addr[0],
        city: addr.length > 2 ? addr[addr.length - 2] : '', postcode: addr.length > 1 ? addr[addr.length - 1] : '', country: d.country === 'sa' ? 'ZA' : 'GB' },
        templateId: tpl.id, templateName: tpl.title, name: `${spec.customer} ${title}`, currency: d.country === 'sa' ? 'ZAR' : 'GBP', country: d.country, owner: viewer.email || null,
        // Through ScalePad the template's cover page is kept, and the configuration goes on with the quote as its
        // introductory content block (the tier's library block), so the template's closing blocks (the terms) stay.
        letter: Q.viaScalePad(env) ? null : P.letterHtml(spec, settings.prices, { imageUrl }),
        blocks: Q.viaScalePad(env) ? { introductory: [{ name: `${d.country === 'sa' ? '' : 'UK '}${spec.tier} Maintenance Contract Cover`, html: P.letterHtml(spec, settings.prices, { imageUrl: settings.tiersImage || (d.country === 'uk' ? UK_TIERS_IMAGE : '') }) }] } : null }, budget);
      job.quoterId = String(made.id);
      if (made.letterNote) job.notes.push(made.letterNote);
      const dropped = Q.droppedPictures(budget);
      if (dropped) job.notes.push(`The configuration went on without its tier comparison picture: ScalePad's filter turned away every version with the picture in (${dropped}), whichever address it has. The rest of it is there.`);
      if (made.blocksRefused) job.notes.push(`Quoter wouldn't take the configuration with the quote (${made.blocksRefused}), so it's tried again now the quote's made.`);
      job.stage = Q.viaScalePad(env) ? (made.blocksPlaced ? 'descriptions' : 'letter') : 'lines';
      if (!Q.viaScalePad(env)) job.legacy = true;
      await env.DB.prepare('UPDATE contract_drafts SET quoter_id = ?, quote_number = COALESCE(?, quote_number), status = ?, quoter_error = NULL, updated_at = ? WHERE id = ?')
        .bind(job.quoterId, made.number || null, 'sent', now(), d.id).run();
      await save();
    }
    const qid = job.quoterId;
    // The tier comparison (uploaded to ScalePad, so Quoter shows it from its own address), the configuration,
    // equipment, weighers and schedule, as a content block before the line items.
    if (job.stage === 'letter') {
      // The block is Quoter's library block of that name ("Gold Maintenance Contract Configuration"), which the
      // hub's text replaces each time. Quoter can't hand the hub the block as it is, so the tier picture comes
      // from the settings: the address of the picture as uploaded to Quoter, which Quoter's PDFs can show.
      // Without one the block goes without a picture, rather than with one the PDF can't show.
      const imageUrl = settings.tiersImage || (d.country === 'uk' ? UK_TIERS_IMAGE : '');
      if (!imageUrl) job.notes.push('No tier comparison picture is set in the Contract builder settings, so the configuration went without one.');
      // It fills in the tier's block the template put on the quote ("UK Gold Maintenance Contract Cover"); with
      // none there, it goes on under that library name, as Quoter only takes blocks named in its library.
      const tierWord = String(spec.tier || '').replace(/[^A-Za-z ]/g, '');
      const r = await Q.putContentBlock(env, qid, {
        name: `${d.country === 'sa' ? '' : 'UK '}${spec.tier} Maintenance Contract Cover`,
        match: new RegExp(`${tierWord}\\s+maintenance\\s+contract\\s+(cover|configuration)`, 'i'),
        html: P.letterHtml(spec, settings.prices, { imageUrl }),
      }, budget);
      if (r.note) job.notes.push(r.note);
      job.stage = 'descriptions';
      await save();
    }
    if (job.stage === 'descriptions') {
      const html = await itemDescriptions(env, Q, [...new Set(job.main.map((l) => l.name))], budget);
      // Quoter needs every line's category by its id: the item's own, else the category of that name.
      const cats = await Q.categoryIds(env, budget).catch((err) => { if (err.outOfCalls) throw err; return null; });
      const catFor = (name) => (cats ? cats.get(String(name || '').toLowerCase()) || cats.get('maintenance') || cats.values().next().value || null : null);
      for (const l of job.invoice) l.categoryId = catFor(l.category);
      for (const l of job.main) {
        const it = html[l.name] || {};
        if (it.html) l.description = Q.tidyDescription(it.html);
        l.categoryId = it.category || catFor(l.category);
      }
      job.stage = 'sections';
      await save();
    }
    if (job.stage === 'sections') {
      const names = ['Contract Pricing Breakdown', 'Invoice Schedule'];
      const reasons = [];
      for (const body of [names.map((name) => ({ name })), { sections: names.map((name) => ({ name })) }]) {
        try {
          const r = await Q.call(env, `/quotes/${encodeURIComponent(qid)}/sections`, { method: 'POST', budget, body });
          const all = (r?.data || r)?.sections || [];
          const find = (n) => all.find((x) => String(x.name ?? x.title ?? '').toLowerCase() === n.toLowerCase());
          const a = find(names[0]) || all[all.length - 2], b = find(names[1]) || all[all.length - 1];
          if (a?.id && b?.id && a.id !== b.id) { job.sections = { main: String(a.id), invoice: String(b.id) }; break; }
        } catch (err) { if (err.outOfCalls) throw err; reasons.push(String(err.message).slice(0, 200)); if (err.upstream === 403 || err.upstream === 404) break; }
      }
      if (!job.sections) { job.legacy = true; job.notes.push(`Quoter didn't take the sections, so every line is in one list (${reasons.slice(-1)[0] || 'no reason given'}).`); }
      job.stage = 'lines';
      await save();
    }
    if (job.stage === 'lines') {
      for (const part of ['main', 'invoice']) {
        const list = job[part];
        while (job.sent[part] < list.length) {
          if (!job.legacy && job.sections) {
            const batch = list.slice(job.sent[part], job.sent[part] + 25);
            const items = batch.map((l) => Object.fromEntries(Object.entries({
              name: String(l.name).slice(0, 100), description: (job.descLevel ? Q.plainer(l.description, job.descLevel) : l.description) || undefined,
              category: l.categoryId ? { id: l.categoryId } : undefined, code: l.part_number ? String(l.part_number).slice(0, 50) : undefined,
              quantity_decimal: String(l.quantity), unit_price_decimal: Number(l.unit_price || 0).toFixed(2), taxable: l.taxable !== 0,
            }).filter(([k, v]) => v !== undefined && !job.drop.includes(k))));
            // ScalePad takes the lines as a list on their own; a list inside an object is tried if not.
            const body = job.lineShape === 'object' ? { line_items: items } : items;
            try {
              await Q.call(env, `/quotes/${encodeURIComponent(qid)}/sections/${encodeURIComponent(job.sections[part])}/line-items`, { method: 'POST', budget, body });
              job.sent[part] += batch.length;
            } catch (err) {
              if (err.outOfCalls) throw err;
              // Turned away outright: the descriptions go plainer (no pictures, then no formatting, then none) and the lines again.
              (job.lineErrors ||= []).push(String(err.message).slice(0, 200));
              if (err.upstream === 403 && batch.some((l) => l.description) && (job.descLevel || 0) < 4) {
                job.descLevel = (job.descLevel || 0) + 1;
                if (job.descLevel === 1) job.notes.push(`ScalePad turned the item descriptions away as they were, so they went plainer (${String(err.message).slice(0, 160)}).`);
                await save();
                continue;
              }
              // A field Quoter won't take is left off and the lines sent again; anything else, they go the older way.
              const bad2 = fieldsIn(err.message).filter((f) => DROPPABLE.includes(f) && !job.drop.includes(f));
              if (bad2.length && job.drop.length < DROPPABLE.length) job.drop.push(...bad2);
              else if (job.lineShape !== 'object' && err.upstream !== 403) job.lineShape = 'object';
              else { job.legacy = true; job.notes.push(`Lines went on the older way. ScalePad said: ${[...new Set(job.lineErrors)].slice(-3).join(' | ')}`.slice(0, 600)); }
            }
          } else {
            const l = list[job.sent[part]];
            const desc = job.descLevel ? Q.plainer(l.description, job.descLevel) : l.description;
            try { await Q.call(env, '/line_items', { method: 'POST', budget, body: { ...Q.lineBody(qid, l), ...(desc ? { description: desc } : {}) } }); }
            catch (err) {
              if (err.upstream !== 403 || !desc || (job.descLevel || 0) >= 4) throw err;
              job.descLevel = (job.descLevel || 0) + 1;
              if (job.descLevel === 1) job.notes.push('ScalePad turned the item descriptions away as they were, so they went plainer.');
              await save();
              continue;
            }
            job.sent[part] += 1;
          }
          await save();
        }
      }
      job.stage = Q.viaScalePad(env) ? 'check' : 'done';
      await save();
    }
    // Quoter's prices and quantities checked against the builder's, and put right where they differ.
    if (job.stage === 'check') {
      const intended = [...job.main, ...job.invoice].map((l) => ({ ...l, description: l.description ? (job.descLevel ? Q.plainer(l.description, job.descLevel) : l.description) : null }));
      const found = await Q.pricePatches(env, qid, intended, budget);
      job.patches = [...found];
      if (!found.found) job.notes.push(`Quoter's copy of the quote showed no lines to check the prices against (it held: ${found.keys || 'nothing'}).`);
      job.stage = 'patch';
      await save();
    }
    if (job.stage === 'patch') {
      while (job.patches?.length) {
        const pt = job.patches[0];
        await Q.call(env, `/quotes/${encodeURIComponent(qid)}/sections/${encodeURIComponent(pt.section)}/line-items/${encodeURIComponent(pt.line)}`, { method: 'PATCH', budget, body: pt.body })
          .catch(async (err) => {
            if (err.outOfCalls) throw err;
            // Turned away with its description: the price and quantity go on without it.
            if (pt.body.description && (err.upstream === 403 || /description/i.test(err.message))) {
              const { description, ...rest } = pt.body;
              if (Object.keys(rest).length) await Q.call(env, `/quotes/${encodeURIComponent(qid)}/sections/${encodeURIComponent(pt.section)}/line-items/${encodeURIComponent(pt.line)}`, { method: 'PATCH', budget, body: rest })
                .catch((e2) => { if (e2.outOfCalls) throw e2; job.notes.push(`A price didn't go on: ${String(e2.message).slice(0, 150)}`); });
              return;
            }
            job.notes.push(`A price didn't go on: ${String(err.message).slice(0, 150)}`);
          });
        job.patches.shift();
        await save();
      }
      job.stage = 'done';
    }
    await saveJob(env, d.id, null);
    await env.DB.prepare('UPDATE contract_drafts SET quoter_error = ? WHERE id = ?').bind(job.notes.length ? job.notes.join(' ').slice(0, 1500) : null, d.id).run().catch(() => {});
    return { ok: true, done: true, quoterId: qid, number: (await env.DB.prepare('SELECT quote_number FROM contract_drafts WHERE id = ?').bind(d.id).first())?.quote_number || null,
      lines: job.main.length + job.invoice.length, notes: job.notes };
  } catch (err) {
    if (err.outOfCalls) {
      await save();
      const total = job.main.length + job.invoice.length;
      return { ok: true, done: false, quoterId: job.quoterId || null, progress: { stage: job.stage, sent: job.sent.main + job.sent.invoice, of: total } };
    }
    if (job.quoterId) await save();
    await env.DB.prepare('UPDATE contract_drafts SET quoter_error = ? WHERE id = ?').bind(String(err.message).slice(0, 500), d.id).run().catch(() => {});
    throw bad(job.quoterId ? `The quote was started in Quoter but not finished: ${err.message}. Press Carry on to try again.` : `Quoter didn't take it: ${err.message}`);
  }
}

// For developers testing or fixing the send: the hub forgets the quote it made in Quoter (which stays there, to be
// deleted by hand), so Make it in Quoter makes it again from scratch.
export async function remakeInQuoter(env, viewer, { id }) {
  if (!viewer.can?.developer) throw bad('Only developers can make a contract quote again in Quoter.', 403);
  const d = await env.DB.prepare('SELECT * FROM contract_drafts WHERE id = ?').bind(Number(id)).first();
  if (!d || !countriesOf(viewer).includes(d.country)) throw bad('That draft is no longer here.', 404);
  if (d.status === 'done') throw bad('This contract has been set up already.');
  await saveJob(env, d.id, null);
  await env.DB.prepare("UPDATE contract_drafts SET quoter_id = NULL, quote_number = NULL, quoter_error = NULL, updated_at = ? WHERE id = ?").bind(now(), d.id).run();
  return { ok: true, was: d.quote_number || d.quoter_id || null };
}

// The number Quoter gave the quote when it was published, read straight from Quoter.
export async function quoterNumber(env, viewer, { id }) {
  mustBuild(viewer);
  const d = await env.DB.prepare('SELECT * FROM contract_drafts WHERE id = ?').bind(Number(id)).first();
  if (!d || !countriesOf(viewer).includes(d.country)) throw bad('That draft is no longer here.', 404);
  if (!d.quoter_id) return { number: d.quote_number || null };
  const Q = await import('./quoter.js');
  if (!Q.viaScalePad(env)) return { number: d.quote_number || null };
  let gone = false;
  const q = await Q.call(env, `/quotes/${encodeURIComponent(d.quoter_id)}`, { budget: { left: 4 } }).then((r) => r?.data || r).catch((err) => { gone = err.upstream === 404; return null; });
  // Deleted in Quoter: the draft says so, so it can be made again.
  if (gone) return { number: d.quote_number || null, gone: true };
  const number = q ? String(q.custom_number || q.quote_number || q.number || '').trim() || null : null;
  const published = q && q.draft === false;
  if (number && (published || q.quote_number || q.custom_number) && number !== d.quote_number) {
    await env.DB.prepare("UPDATE contract_drafts SET quote_number = ?, status = CASE WHEN status = 'draft' THEN 'sent' ELSE status END, updated_at = ? WHERE id = ?").bind(number, now(), d.id).run();
    return { number, changed: true };
  }
  return { number: d.quote_number || null, waiting: !number };
}

// When ScalePad's read brings a quote made from a draft, its number goes on the draft.
export async function numberFromRead(env, quoterId, number) {
  if (!quoterId || !number) return false;
  const r = await env.DB.prepare("UPDATE contract_drafts SET quote_number = ?, updated_at = ? WHERE quoter_id = ? AND status != 'done' AND (quote_number IS NULL OR quote_number != ?)")
    .bind(String(number), now(), String(quoterId), String(number)).run().catch(() => null);
  return Boolean(r?.meta?.changes);
}

// ---------- following set-ups, in the tile's settings ----------

const DELAY_MS = 15 * 60 * 1000;
// Where a set-up has got to, in words: in progress, delayed, an error, waiting for the customer, or done.
export function stateOf(s, at = Date.now()) {
  const since = at - Date.parse(s.updated_at || s.created_at || 0);
  if (s.status === 'done') return { state: 'done', label: 'Done' };
  if (s.status === 'needs-project') return { state: 'waiting', label: 'Needs the customer chosen' };
  if (s.status === 'failed') {
    if ((s.attempts || 0) >= MAX_ATTEMPTS) return { state: 'error', label: 'Error: stopped trying' };
    return { state: 'delayed', label: `Delayed: Jira refused, trying again${s.next_at ? ` at ${new Date(s.next_at).toISOString().slice(11, 16)} UTC` : ' shortly'}` };
  }
  if (since > DELAY_MS) return { state: 'delayed', label: 'Delayed: waiting longer than it should' };
  return { state: 'progress', label: s.status === 'working' ? 'In progress' : 'Waiting its turn' };
}

const STEP_NAMES = [['contract', 'Contract made'], ['scon', 'Its SCON number set'], ['items', 'Invoices, visits and tokens under it'], ['oa', 'Order Acknowledgement on the first invoice'], ['quotePdf', 'Quote PDF on the contract'], ['confirmed', 'Moved to Contract Confirmed']];
function stepsOut(s) {
  const steps = json(s.steps, {});
  return STEP_NAMES.map(([k, label]) => {
    const v = steps[k];
    const skipped = typeof v === 'string' && v.startsWith('skipped');
    return { key: k, label, done: Boolean(v) && !skipped, skipped: skipped ? v.replace(/^skipped:\s*/, '') : null,
      detail: k === 'items' && v?.count ? `${v.count} items` : k === 'contract' && s.contract_key ? s.contract_key : k === 'oa' && steps.oaOn ? `on ${steps.oaOn}` : null };
  });
}

export async function setups(env, viewer) {
  mustBuild(viewer);
  const { results } = await env.DB.prepare("SELECT * FROM contract_setups WHERE (status != 'done' OR updated_at > ?) AND json_extract(steps, '$.resolved') IS NULL ORDER BY id DESC LIMIT 60")
    .bind(new Date(Date.now() - 60 * 86_400_000).toISOString()).all().catch(() => ({ results: [] }));
  const mine = countriesOf(viewer);
  const links = json(await getState(env, PDF_LINKS), {});
  return {
    setups: results.filter((s) => mine.includes(s.country)).map((s) => {
      const spec = json(s.spec, {});
      const quote = json(s.quote, {});
      const differs = COUNTS.map(([k, label, get]) => ({ k, label, quote: Number(get(quote) || 0), used: Number(get(spec) || 0) })).filter((x) => x.quote > 0 && x.quote !== x.used);
      return { ...setupOut(s), ...stateOf(s), stepList: stepsOut(s), counts: { tokens: Number(spec.tokens || 0), service: Number(spec.service?.visits || 0), calibration: Number(spec.calibration?.visits || 0) },
        quoteCounts: { tokens: Number(quote.tokens || 0), service: Number(quote.service?.visits || 0), calibration: Number(quote.calibration?.visits || 0) },
        differs, fromQuote: spec.fromQuote || [], createdAt: s.created_at, pdfLink: Boolean(quote.pdf || links[s.quoter_id]) };
    }),
  };
}

// Taken off the lists once someone has dealt with it by hand; a failed one also stops being tried again.
export async function resolve(env, viewer, id) {
  const s = await setupRow(env, viewer, id);
  const steps = json(s.steps, {});
  steps.resolved = { at: new Date().toISOString(), by: viewer.name || viewer.email || '' };
  await env.DB.prepare("UPDATE contract_setups SET steps = ?, next_at = NULL, attempts = CASE WHEN status = 'failed' AND attempts < ? THEN ? ELSE attempts END WHERE id = ?")
    .bind(JSON.stringify(steps), MAX_ATTEMPTS, MAX_ATTEMPTS, s.id).run();
  return { ok: true, label: `${s.customer || 'Customer not known'}, quote ${s.quote_number || '—'}` };
}

async function setupRow(env, viewer, id) {
  mustBuild(viewer);
  const s = await env.DB.prepare('SELECT * FROM contract_setups WHERE id = ?').bind(Number(id)).first();
  if (!s || !countriesOf(viewer).includes(s.country)) throw bad('That set-up is no longer here.', 404);
  return s;
}

// What's under the contract in Jira against what should be, and where the PDFs are.
export async function check(env, viewer, id) {
  const s = await setupRow(env, viewer, id);
  if (!s.contract_key) return { contractKey: null, missing: [], note: 'The contract hasn\'t been made in Jira yet.' };
  const spec = json(s.spec, {});
  const settings = (await loadSettings(env))[s.country] || {};
  const b = budget(env, 10);
  const have = await b.call(`/rest/api/3/search/jql?${new URLSearchParams({ jql: `parent = ${s.contract_key}`, fields: 'summary,issuetype,attachment', maxResults: '200' })}`);
  const items = (have.issues || []).map((i) => ({ key: i.key, summary: i.fields?.summary, type: i.fields?.issuetype?.id, attachments: (i.fields?.attachment || []).map((a) => a.filename) }));
  const want = childItems(spec, s.accepted_on, settings);
  const missing = missingItems(want, items);
  const contract = await b.call(`/rest/api/3/issue/${s.contract_key}?fields=attachment`);
  const onContract = (contract?.fields?.attachment || []).map((a) => a.filename);
  const firstInvoice = items.filter((i) => String(i.type) === TYPES.invoice).sort((a, b2) => String(a.key).localeCompare(String(b2.key), 'en', { numeric: true }))[0] || null;
  const count = (type) => items.filter((i) => String(i.type) === type).length;
  return {
    contractKey: s.contract_key,
    have: { invoices: count(TYPES.invoice), visits: count(TYPES.visit), calibrations: count(TYPES.calibration), tokens: count(TYPES.token) },
    want: { invoices: want.filter((w) => w.role === 'invoice').length, visits: want.filter((w) => ['visit', 'obsolescence'].includes(w.role)).length, calibrations: want.filter((w) => w.role === 'calibration').length, tokens: want.filter((w) => w.role === 'token').length },
    missing: missing.map((m) => m.summary),
    oaOnInvoice: Boolean(firstInvoice?.attachments.some((n) => /order acknowledgement/i.test(n))), firstInvoice: firstInvoice?.key || null,
    quoteOnContract: onContract.some((n) => /\.pdf$/i.test(n) && !/order acknowledgement/i.test(n)),
  };
}

// Put right: the counts changed (only ever up, so nothing in Jira is removed), anything missing made, the
// contract's own fields brought into line, and the Order Acknowledgement put on the first invoice if it isn't.
export async function fix(env, viewer, { id, useQuote = false, tokens, service, calibration, oa = false }) {
  const s = await setupRow(env, viewer, id);
  const spec = json(s.spec, {});
  const quote = json(s.quote, {});
  const before = { tokens: Number(spec.tokens || 0), service: Number(spec.service?.visits || 0), calibration: Number(spec.calibration?.visits || 0) };
  const want = { ...before };
  if (useQuote) { const q = { ...spec }; fromQuoteCounts(q, quote); want.tokens = Number(q.tokens || 0); want.service = Number(q.service?.visits || 0); want.calibration = Number(q.calibration?.visits || 0); }
  const n = (v, d) => (v === undefined || v === null || v === '' ? d : Math.max(0, Math.min(200, Math.round(Number(v)))));
  want.tokens = n(tokens, want.tokens); want.service = n(service, want.service); want.calibration = n(calibration, want.calibration);
  for (const k of Object.keys(want)) if (want[k] < before[k]) throw bad(`It can only add: there are already ${before[k]} ${k === 'tokens' ? 'tokens' : `${k} visits`} on the contract. Remove any extra in Jira.`);
  spec.tokens = want.tokens; spec.service = { ...(spec.service || {}), visits: want.service }; spec.calibration = { ...(spec.calibration || {}), visits: want.calibration };
  const steps = json(s.steps, {});
  delete steps.items;                    // look again for what's missing
  if (oa) delete steps.oa;
  const changed = Object.keys(want).filter((k) => want[k] !== before[k]);
  if (changed.length) steps.fields = null;
  await env.DB.prepare("UPDATE contract_setups SET spec = ?, steps = ?, status = 'queued', attempts = 0, next_at = NULL, error = NULL, updated_at = ? WHERE id = ?")
    .bind(JSON.stringify(spec), JSON.stringify(steps), now(), s.id).run();
  // The contract's own fields: its token count and whether it has visits.
  if (s.contract_key && changed.length) {
    const fields = { [F.tokens]: want.tokens, [F.serviceVisit]: opt(OPTIONS.serviceVisit[want.service > 0 ? 'yes' : 'no']), [F.calibrationVisit]: opt(OPTIONS.calibrationVisit[want.calibration > 0 ? 'yes' : 'no']) };
    await jira(env, `/rest/api/3/issue/${s.contract_key}`, { method: 'PUT', body: JSON.stringify({ fields }) });
    await env.DB.prepare('INSERT INTO contract_events (contract_key, at, text) VALUES (?, ?, ?)').bind(s.contract_key, now(),
      `Set-up put right by ${viewer.employee?.name || viewer.email}: ${changed.map((k) => `${k === 'tokens' ? 'tokens' : `${k} visits`} ${before[k]} to ${want[k]}`).join(', ')}`).run().catch(() => {});
  }
  const after = await runSetup(env, s.id);
  return { ...setupOut(after), ...stateOf(after), changed: changed.map((k) => ({ k, from: before[k], to: want[k] })) };
}

// The quote PDF fetched from Quoter's link again (the link kept from its deliveries).
export async function fetchQuote(env, viewer, id) {
  const s = await setupRow(env, viewer, id);
  if (!s.contract_key) throw bad('The contract hasn\'t been made in Jira yet.');
  const quote = json(s.quote, {});
  const link = quote.pdf || json(await getState(env, PDF_LINKS), {})[s.quoter_id];
  if (!link) throw bad('Quoter hasn\'t sent a link to this quote\'s PDF. Attach it from a file instead.');
  const steps = json(s.steps, {});
  delete steps.quotePdf;
  await env.DB.prepare("UPDATE contract_setups SET quote = ?, steps = ?, status = 'queued', attempts = 0, next_at = NULL, error = NULL WHERE id = ?").bind(JSON.stringify({ ...quote, pdf: link }), JSON.stringify(steps), s.id).run();
  const after = await runSetup(env, s.id);
  const got = json(after.steps, {}).quotePdf;
  if (!got || String(got).startsWith('skipped')) throw bad(`It couldn't be fetched: ${String(got || '').replace(/^skipped:\s*/, '') || 'no answer from Quoter'}. Attach it from a file instead.`);
  return { ok: true };
}

// The quote PDF, attached by hand when Quoter's link didn't give it.
export async function attachQuote(env, viewer, { id, file }) {
  const s = await setupRow(env, viewer, id);
  if (!s.contract_key) throw bad('The contract hasn\'t been made in Jira yet.');
  if (!file || typeof file === 'string' || !file.size) throw bad('Choose the quote PDF.');
  if (file.size > 20 * 1024 * 1024) throw bad('That file is over 20 MB.');
  const b = budget(env, 3);
  await attach(b, s.contract_key, new Uint8Array(await file.arrayBuffer()), file.name || `${s.quote_number || 'Quote'}.pdf`, file.type || 'application/pdf');
  const steps = json(s.steps, {});
  steps.quotePdf = now();
  await env.DB.prepare('UPDATE contract_setups SET steps = ?, updated_at = ? WHERE id = ?').bind(JSON.stringify(steps), now(), s.id).run();
  return { ok: true };
}
