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
    out[c] = { prices: P.pricesFrom(s.prices, c), assignees: Object.fromEntries(ROLES.map((r) => [r, s.assignees?.[r] || ''])), signature: s.signature || '' };
  }
  return out;
}

export async function saveSettings(env, viewer, { country, prices, assignees, signature }) {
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
    env.DB.prepare('SELECT * FROM contract_setups ORDER BY id DESC LIMIT 60').all(),
  ]);
  const mine = countriesOf(viewer);
  const people = canSet(viewer) ? (await env.DB.prepare("SELECT account_id, name, chart_sa FROM employees WHERE active = 1 AND account_id NOT LIKE 'pending%' ORDER BY name").all()).results
    .map((e) => ({ accountId: e.account_id, name: e.name, country: e.chart_sa ? 'sa' : 'uk' })) : [];
  return {
    canSet: canSet(viewer), people, quoterOn: await (async () => { const Q = await import('./quoter.js'); return Q.configured(env) && Boolean((await Q.settings(env)).enabled); })().catch(() => false), today: londonDate(), tiers: P.TIERS, invoicing: Object.entries(P.INVOICING).map(([k, v]) => [k, v.label]),
    prices: Object.fromEntries(mine.map((c) => [c, settings[c].prices])),
    settings: canSet(viewer) ? Object.fromEntries(mine.map((c) => [c, settings[c]])) : null,
    projects: list,
    drafts: drafts.filter((d) => mine.includes(d.country)).map(draftOut),
    setups: setups.filter((s) => mine.includes(s.country)).map(setupOut),
  };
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
    if (qn === null) await env.DB.prepare('UPDATE contract_drafts SET quote_number = NULL WHERE id = ?').bind(d.id).run();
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
async function projectFor(env, quote, draft) {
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

// Called for every quote Quoter sends: ties a contract quote to its draft, and queues one that's been accepted.
export async function fromQuoter(env, data) {
  if (!data || !P.isContractQuote(data)) return null;
  const quote = P.readQuote(data);
  const quoterId = String(data.id);
  const draft = await draftFor(env, quote, quoterId);
  if (draft && !draft.quote_number && quote.number) await env.DB.prepare("UPDATE contract_drafts SET quote_number = ?, status = 'sent', updated_at = ? WHERE id = ?").bind(quote.number, now(), draft.id).run();
  if (!WON.includes(String(data.status || '').toLowerCase())) return { linked: draft?.id || null };
  const existing = await env.DB.prepare('SELECT id FROM contract_setups WHERE quoter_id = ?').bind(quoterId).first();
  if (existing) return { setup: existing.id, already: true };

  // The draft's contract, with what only the acceptance knows (the PO, and contact details if the draft had none).
  let spec;
  if (draft) {
    spec = json(draft.spec, {});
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

async function attach(b, key, bytes, name) {
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: 'application/pdf' }), name);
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
      const missing = want.filter((w) => !got.has(w.summary));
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
    // 4. The Order Acknowledgement, on the contract and the first invoice.
    if (!steps.oa) {
      const bytes = await oaFor(setup, spec, quote, settings);
      const name = `${quote.number || key} Order Acknowledgement.pdf`;
      await attach(b, key, bytes, name);
      if (steps.items.firstInvoice) await attach(b, steps.items.firstInvoice, bytes, name);
      steps.oa = now(); await save({});
    }
    // 5. The quote itself, as Quoter made it. Not worth stopping for if Quoter's link has gone.
    if (!steps.quotePdf && quote.pdf) {
      try {
        const res = await fetch(quote.pdf);
        if (!res.ok) throw new Error(`Quoter's link gave ${res.status}`);
        await attach(b, key, new Uint8Array(await res.arrayBuffer()), `${quote.number || 'Quote'}.pdf`);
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

// Makes the contract's quote in Quoter from the tier's template, with the customer contact and every line
// priced as the builder prices it. Quoter numbers it; that number ties the draft to the quote, so its
// acceptance sets the contract up. Bundles can't be made through Quoter's API, so the visit lines go on
// one by one; group them in Quoter if wanted.
export async function sendToQuoter(env, viewer, { id }) {
  mustBuild(viewer);
  const Q = await import('./quoter.js');
  const st = await Q.settings(env);
  if (!st.enabled || !Q.configured(env)) throw bad('Quoter isn\'t switched on yet: add the API key and switch it on in the Sales tile\'s Quoter settings.');
  const d = await env.DB.prepare('SELECT * FROM contract_drafts WHERE id = ?').bind(Number(id)).first();
  if (!d || !countriesOf(viewer).includes(d.country)) throw bad('That draft is no longer here.', 404);
  if (d.quoter_id) throw bad(`It's already in Quoter${d.quote_number ? ` as ${d.quote_number}` : ''}.`);
  const spec = json(d.spec, {});
  const missing = P.problems(spec);
  if (missing.length) throw bad(`First add: ${missing.join(', ').toLowerCase()}.`);
  const c = spec.contact || {};
  if (!c.email || !c.name) throw bad('Add the customer contact\'s name and email first.');
  const prices = (await loadSettings(env))[d.country].prices;
  const p = P.price(spec, prices);
  const title = `${spec.tier} Maintenance Contract`;
  const tpl = (await Q.templates(env)).find((t) => t.title.toLowerCase() === title.toLowerCase());
  if (!tpl) throw bad(`There's no Quoter template called "${title}".`);
  // Quoter's own items, for each line's category and code.
  const names = [...new Set(p.lines.map((l) => l.item))];
  const { results: items } = await env.DB.prepare(`SELECT id, name, category, code FROM quoter_items WHERE lower(name) IN (${names.map(() => '?').join(',')})`).bind(...names.map((n) => n.toLowerCase())).all();
  const item = (n) => items.find((x) => x.name.toLowerCase() === n.toLowerCase()) || {};
  const ukDate = (x) => `${x.slice(8, 10)}/${x.slice(5, 7)}/${x.slice(0, 4)}`;
  const lines = [
    ...p.lines.filter((l) => !l.bundle && l.qty > 0).map((l) => ({ name: l.item, category: item(l.item).category || 'Service', part_number: item(l.item).code || null, quantity: l.qty, unit_price: l.unit || 0, taxable: 1 })),
    { name: `Service Contract Invoicing Schedule: ${P.invoicingText(spec.invoicing, spec.start, spec.end)}`, category: 'Invoicing', quantity: 1, unit_price: 0, taxable: 1 },
    { name: `Contract Start Date:${ukDate(spec.start)}`, category: 'Invoicing', quantity: 1, unit_price: 0, taxable: 1 },
    { name: `Contract End Date:${ukDate(spec.end)}`, category: 'Invoicing', quantity: 1, unit_price: 0, taxable: 1 },
  ];
  const budget = { left: 40 };
  const [first, ...rest] = c.name.trim().split(/\s+/);
  const addr = String(spec.address || '').split('\n').map((x) => x.trim()).filter(Boolean);
  let quoterId = null;
  try {
    const cid = await Q.contactId(env, { firstName: first, lastName: rest.join(' '), email: c.email, phone: c.phone, organization: spec.customer, address: addr[0], city: addr.length > 2 ? addr[addr.length - 2] : '', postcode: addr.length > 1 ? addr[addr.length - 1] : '', country: d.country === 'sa' ? 'ZA' : 'GB' }, budget);
    const made = await Q.call(env, '/quotes', { method: 'POST', budget, body: { contact_id: cid, template_id: tpl.id, name: `${spec.customer} ${title}`, currency_abbr: d.country === 'sa' ? 'ZAR' : 'GBP' } });
    quoterId = String(made.id);
    await env.DB.prepare('UPDATE contract_drafts SET quoter_id = ?, quote_number = COALESCE(?, quote_number), status = ?, quoter_error = NULL, updated_at = ? WHERE id = ?')
      .bind(quoterId, made.number || null, 'sent', now(), d.id).run();
    for (const l of lines) await Q.call(env, '/line_items', { method: 'POST', budget, body: Q.lineBody(quoterId, l) });
    return { ok: true, quoterId, number: made.number || null, lines: lines.length };
  } catch (err) {
    await env.DB.prepare('UPDATE contract_drafts SET quoter_error = ? WHERE id = ?').bind(String(err.message).slice(0, 500), d.id).run().catch(() => {});
    throw bad(quoterId ? `The quote was started in Quoter but not every line went on: ${err.message}. Finish it in Quoter.` : `Quoter didn't take it: ${err.message}`);
  }
}
