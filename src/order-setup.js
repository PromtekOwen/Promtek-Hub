// Orders from Quoter. When a quote that isn't a service contract is accepted, the hub builds the order in
// Jira, in place of the Zaps (one for the UK, one for South Africa): the Epic with the customer's details,
// its Drive folders, a category for each kind of work on the quote (Hardware, Software, Condor, Site
// Visit) with its phases under it, an invoice item for each invoicing line, R&D, Customer Tasks and the
// Documentation Check Phase, the quote and its Order Acknowledgement attached. Each step is recorded, so
// a retry carries on where it stopped, and nothing is made twice.
//
// What isn't done here because the hub does it already: the quote item's move to Quote Accepted (quote-
// jira.js), each category's difficulty and hours (quotes.js hand-off, from the quote number), XP rates
// (xprates.js), and which documents each category needs (docs.js, from each kind's Usual on).
import { jira, jiraFetch, customerProjects } from './jira.js';
import { getState, setState, raiseAlert, londonDate } from './sync.js';
import { orderAcknowledgement } from './oa-pdf.js';
import { readPo } from '../public/contract-plan.js';
import { isContractQuote } from '../public/contract-plan.js';

export const TYPES = {
  epic: '6', invoice: '11863', docCheck: '11907', customerTask: '10300', rd: '12469',
  hardware: '13235', software: '13236', siteVisit: '13237', condor: '13238',
  softwareDev: '13239', download: '13241', condorDev: '13242', design: '13243', purchaseOrder: '13244', build: '13245',
  configTest: '13246', dispatch: '13247', orderVisit: '13248',
};
export const F = {
  address: 'customfield_11300', total: 'customfield_12003', po: 'customfield_14126', email: 'customfield_14239', quoteNumber: 'customfield_14259',
  phone: 'customfield_14260', contact: 'customfield_14261', region: 'customfield_14321', team: 'customfield_14562', share: 'customfield_14317',
  quoteRef: 'customfield_15785', zeroA: 'customfield_15048', zeroB: 'customfield_15049',
};
export const OPTIONS = { region: { uk: '12537', sa: '12538' }, team: { projects: '12681', service: '12680', condor: '12682' } };
const RISK_ASSESSMENT = 'Please Create a Software Risk Assessment by using the link below:\nhttps://docs.google.com/document/d/1AtUqB6tJ1466uGuPJtC8YBS5yg7vgarizd61-zJt8Jo/copy';
const PANEL_LOG = 'Fill in Panel Log: https://docs.google.com/spreadsheets/d/1tpjCZHT87pgUSJqtqxJ5J_tLrrma9-fnR-IZt6NuYZQ/edit?usp=share_link';

export const DEFAULTS = {
  on: false,
  reporter: '5ebe7bdab882f90baea197e7',          // Operations Team
  tokenAssignee: '5ebe7bdab882f90baea197e7',
  assignees: { uk: '712020:84919f90-c38c-4dff-953d-110aa9334580', sa: '' },
  driveRoot: '1s6Vq0rwZoSjHlkQ1OpIVCHNpPButKkWN',   // Projecting (Main Directory)
  testProject: 'UKST',
  intro: 'R&D - If during this Project you are required to design something outside of the usual spec please fill in this Research and Development Report Form: https://forms.gle/7qYgTxJinKSKjmY56',
  aliases: 'AURIVO=AUR\nMATTWALK=MATWALK',   // learnt as customers are chosen
  // Words in a line's Type that make each kind of work (a Panel by words in a Hardware line's name, or a Project line's).
  rules: {
    hardware: 'hardware', panel: 'panel, enclosure, assembly workshop, electrical panel design', software: 'software, storaweigh, kestrel', sprint: 'sprint',
    condor: 'condor', siteVisit: 'engineering, commissioning, site visit', training: 'training', invoicing: 'invoicing', tokens: 'token',
    rd: 'research & development, research and development', customerAction: 'customer action',
  },
};
export const RULE_NAMES = {
  hardware: 'Hardware category (Type)', panel: 'Panel: adds Design and Build (name of a Hardware or Project line)', software: 'Software category (Type)',
  sprint: 'Software development item for each line whose name has', condor: 'Condor category (Type)', siteVisit: 'Site Visit category, Commissioning visit (Type)',
  training: 'Site Visit category, Training visit (Type)', invoicing: 'Invoice item (Type)', tokens: 'Paid with tokens (Type)', rd: 'Research and Development (Type)',
  customerAction: 'Customer Task (Type)',
};
const WON = ['accepted', 'ordered', 'won'];
const STATE = 'order_setup_settings';
// A run's outside calls (Jira and Google), kept well inside a Worker's limit alongside the database's own;
// the rest carries on in the next run, which follows straight on.
const RUN_CALLS = 12;
const MAX_ATTEMPTS = 6;
const now = () => new Date().toISOString();
const json = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const clip = (v, n) => String(v ?? '').trim().slice(0, n);
const words = (s) => String(s || '').split(/[,\n]/).map((w) => w.trim().toLowerCase()).filter(Boolean);
const has = (text, list) => { const t = String(text || '').toLowerCase(); return words(list).some((w) => t.includes(w)); };
const num = (v) => { const n = parseFloat(String(v ?? '').replace(/[^0-9.-]/g, '')); return Number.isFinite(n) ? n : 0; };
const fmtQty = (q) => (Number.isInteger(q) ? String(q) : String(Math.round(q * 100) / 100));
const adf = (text) => ({ type: 'doc', version: 1, content: String(text || '').split(/\n{2,}/).map((para) => ({ type: 'paragraph',
  content: para.split('\n').flatMap((l, i) => [...(i ? [{ type: 'hardBreak' }] : []), ...(l ? [{ type: 'text', text: l }] : [])]) })) });

// ---------- who can do what ----------

export const canSee = (viewer) => Boolean(viewer?.isAdmin || viewer?.isLead || viewer?.groups?.includes('management') || viewer?.can?.developer);
export const canSet = (viewer) => Boolean(viewer?.isAdmin);
const mustSee = (viewer) => { if (!canSee(viewer)) throw bad('Orders from Quoter are for admins, team leads and Management.', 403); };
const mustSet = (viewer) => { if (!canSet(viewer)) throw bad('Only admins change how orders are set up.', 403); };
const nameOf = (viewer) => viewer?.employee?.name || viewer?.email || 'Someone';

// ---------- settings ----------

// Who invoice items go to until someone is chosen: accounts in each country.
const ACCOUNTS = { uk: 'Nicola Beech', sa: 'Karen Vosloo' };
export async function loadSettings(env) {
  const s = json(await getState(env, STATE), {});
  const out = { ...DEFAULTS, ...s, assignees: { ...DEFAULTS.assignees, ...(s.assignees || {}) }, rules: { ...DEFAULTS.rules, ...(s.rules || {}) } };
  for (const c of ['uk', 'sa']) {
    if (out.assignees[c] || s.assignees?.[c] === '') continue;
    const e = await env.DB.prepare("SELECT account_id FROM employees WHERE active = 1 AND lower(name) = lower(?) AND account_id NOT LIKE 'pending%'").bind(ACCOUNTS[c]).first().catch(() => null);
    if (e?.account_id) out.assignees[c] = e.account_id;
  }
  return out;
}

export async function saveSettings(env, viewer, input = {}) {
  mustSet(viewer);
  const s = await loadSettings(env);
  const id = (v) => clip(v, 80).replace(/[^\w:-]/g, '');
  if (input.on !== undefined) s.on = Boolean(input.on);
  if (input.reporter !== undefined) s.reporter = id(input.reporter);
  if (input.tokenAssignee !== undefined) s.tokenAssignee = id(input.tokenAssignee);
  if (input.assignees) for (const c of ['uk', 'sa']) if (input.assignees[c] !== undefined) s.assignees[c] = id(input.assignees[c]);
  if (input.driveRoot !== undefined) s.driveRoot = clip(input.driveRoot, 80).replace(/^.*folders\//, '').replace(/[^\w-]/g, '');
  if (input.testProject !== undefined) s.testProject = clip(input.testProject, 20).toUpperCase().replace(/[^A-Z0-9_]/g, '') || DEFAULTS.testProject;
  if (input.intro !== undefined) s.intro = clip(input.intro, 1000);
  if (input.aliases !== undefined) s.aliases = clip(input.aliases, 2000);
  if (input.rules) for (const k of Object.keys(DEFAULTS.rules)) if (input.rules[k] !== undefined) s.rules[k] = clip(input.rules[k], 300) || DEFAULTS.rules[k];
  await setState(env, STATE, JSON.stringify(s));
  const { record } = await import('./audit.js');
  await record(env, viewer, { area: 'Jobs', action: input.on !== undefined ? (s.on ? 'Switched on orders from Quoter' : 'Switched off orders from Quoter') : 'Changed how orders from Quoter are set up', subjectType: 'setting', subjectId: 'order_setup' }).catch(() => {});
  return s;
}

// ---------- reading the quote ----------

// What the hub keeps of an accepted quote: enough to build the order, and nothing it doesn't need.
export function readQuote(data) {
  const person = data?.person || {};
  const bill = person.addresses?.billing || person.addresses?.shipping || {};
  const address = [bill.line1, bill.line2, bill.city, bill.state?.name, bill.postal_code, bill.country?.code || bill.country?.name].filter((x) => x && String(x).trim()).join('\n');
  const upfront = num(data?.total?.upfront);
  const recurring = num(data?.total?.recurring);
  const custom = [...(data?.custom_fields || []), ...(data?.checkout_custom_fields || [])].map((f) => String(f?.value ?? '')).join(' ');
  return {
    quoterId: String(data?.id ?? ''), number: clip(data?.number, 40), title: clip(data?.name || data?.form?.title, 200), template: clip(data?.form?.title, 200),
    templateSlug: clip(data?.form?.slug, 120), custom: clip(custom, 400), status: clip(data?.status, 40).toLowerCase(),
    currency: clip(data?.currency?.code, 8).toUpperCase(), total: Math.max(0, Math.round((upfront - recurring) * 100) / 100), upfront, recurring,
    customer: clip(person.organization, 200), contact: { name: clip([person.first_name, person.last_name].filter(Boolean).join(' '), 120),
      email: clip(person.email_address, 160), phone: clip(person.telephone_numbers?.work || person.telephone_numbers?.mobile, 40) },
    address, po: readPo(data) || 'Awaiting PO', owner: clip(data?.quote_owner?.full_name || [data?.quote_owner?.first_name, data?.quote_owner?.last_name].filter(Boolean).join(' '), 120),
    pdf: data?.pdf_link || null,
    lines: (data?.line_items || []).map((l) => ({ type: clip(l?.type || l?.category || l?.item_category, 120), name: clip(l?.name, 400),
      quantity: num(l?.quantity), description: clip(String(l?.description || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '), 1200) })),
  };
}

const prefixOf = (number) => String(number || '').toUpperCase().match(/^([A-Z][A-Z0-9]*)-\d+/)?.[1] || null;

// Which customer project. The quote number's key when it is one (or has been matched to one before);
// otherwise the likeliest from what the key looks like and what the quote says: the customer's name, the
// contact's email domain and the address's postcode, against each project's name, contacts and sites.
const norm = (x) => String(x || '').toLowerCase().replace(/\b(ltd|limited|plc|llp|inc|group|uk|the|and|co)\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
const tokens = (x) => new Set(norm(x).split(' ').filter((w) => w.length > 1));
const postcodeOf = (x) => String(x || '').toUpperCase().match(/\b([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})\b/)?.slice(1).join(' ') || null;
const domainOf = (e) => String(e || '').toLowerCase().split('@')[1] || '';
const FREE_MAIL = /^(gmail|googlemail|hotmail|outlook|live|yahoo|icloud|me|aol|btinternet|sky|virginmedia)\./;

export function learnedAliases(settings) {
  return new Map(String(settings.aliases || '').split('\n').map((l) => l.split('=').map((x) => x.trim().toUpperCase())).filter(([a, b]) => a && b));
}

export async function matchProject(env, q, settings) {
  const list = await customerProjects(env).catch(() => []);
  const prefix = prefixOf(q.number);
  const byKey = (k) => list.find((x) => x.key === k);
  if (prefix && byKey(prefix)) return { project: byKey(prefix), how: 'its quote number', candidates: [] };
  const alias = prefix ? learnedAliases(settings).get(prefix) : null;
  if (alias && byKey(alias)) return { project: byKey(alias), how: `${prefix} has been ${alias} before`, candidates: [] };
  const score = new Map(list.map((x) => [x.key, { key: x.key, name: x.name, score: 0, why: [] }]));
  const add = (key, n, why) => { const c = score.get(key); if (c) { c.score += n; if (!c.why.includes(why)) c.why.push(why); } };
  // The customer's name.
  const org = norm(q.customer);
  if (org) {
    const mine = tokens(q.customer);
    for (const x of list) {
      const theirs = tokens(x.name);
      if (norm(x.name) === org) { add(x.key, 70, 'same name'); continue; }
      const shared = [...mine].filter((w) => theirs.has(w)).length;
      if (shared) add(x.key, Math.round(50 * shared / Math.max(mine.size, theirs.size)), 'similar name');
    }
    const m = await env.DB.prepare('SELECT project_key FROM contract_org_map WHERE lower(org) = lower(?)').bind(q.customer).first().catch(() => null);
    if (m?.project_key) add(m.project_key, 60, 'its contracts\' customer');
  }
  // What the key looks like: STWEED for STW, AURIVO for AUR.
  if (prefix) {
    for (const x of list) {
      if (prefix.startsWith(x.key) || x.key.startsWith(prefix)) add(x.key, 30, 'key looks alike');
      else if (prefix.slice(0, 3) === x.key.slice(0, 3)) add(x.key, 12, 'key starts the same');
      const initials = norm(x.name).split(' ').map((w) => w[0]).join('').toUpperCase();
      if (initials.length > 1 && prefix.startsWith(initials)) add(x.key, 15, 'key is its initials');
    }
  }
  // The contact's email domain, and the address's postcode, among each project's contacts, sites and items.
  const domain = domainOf(q.contact?.email);
  const postcode = postcodeOf(q.address);
  if ((domain && !FREE_MAIL.test(domain)) || postcode) {
    const rows = [
      ...(await env.DB.prepare('SELECT project_key, email, NULL AS address FROM customer_contacts').all().catch(() => ({ results: [] }))).results,
      ...(await env.DB.prepare('SELECT project_key, NULL AS email, address FROM customer_sites').all().catch(() => ({ results: [] }))).results,
      ...(await env.DB.prepare('SELECT project_key, email, address FROM customer_items').all().catch(() => ({ results: [] }))).results,
    ];
    const seen = new Set();
    for (const r of rows) {
      if (domain && !FREE_MAIL.test(domain) && domainOf(r.email) === domain && !seen.has(`d${r.project_key}`)) { seen.add(`d${r.project_key}`); add(r.project_key, 40, 'contact\'s email domain'); }
      if (postcode && postcodeOf(r.address) === postcode && !seen.has(`p${r.project_key}`)) { seen.add(`p${r.project_key}`); add(r.project_key, 35, 'site postcode'); }
    }
  }
  const candidates = [...score.values()].filter((c) => c.score > 0).sort((a, b) => b.score - a.score).slice(0, 5);
  const [top, next] = candidates;
  // Sure enough: a good score, well clear of the next.
  if (top && ((top.score >= 60 && top.score - (next?.score || 0) >= 25) || (top.score >= 40 && !next))) return { project: byKey(top.key), how: top.why.join(', '), candidates };
  return { project: null, candidates };
}

// Remembers a key chosen for a quote number that isn't a project's key, for next time.
export async function learnAlias(env, number, key) {
  const prefix = prefixOf(number);
  if (!prefix || prefix === key) return;
  const s = json(await getState(env, STATE), {});
  const map = learnedAliases({ aliases: s.aliases ?? DEFAULTS.aliases });
  if (map.get(prefix) === key) return;
  map.set(prefix, key);
  s.aliases = [...map].map(([a, b]) => `${a}=${b}`).join('\n');
  await setState(env, STATE, JSON.stringify(s));
}

// Projects or Service from the Quoter template (and the quote's custom fields); Condor work counts as Projects; otherwise none.
export function teamOf(q, rules = DEFAULTS.rules) {
  const pick = (text) => {
    const t = String(text || '').toLowerCase();
    const p = /project/.test(t);
    const sv = /service/.test(t);
    return p && !sv ? 'projects' : sv && !p ? 'service' : null;
  };
  const fromTemplate = pick(`${q.template} ${q.templateSlug}`) || pick(q.custom);
  if (fromTemplate) return fromTemplate;
  if (/condor/i.test(`${q.template} ${q.templateSlug}`) || q.lines.some((l) => has(l.type, rules.condor))) return 'projects';
  return null;
}

// ---------- the plan ----------

// One kind of work's category with its phases, for an order (or added to one afterwards).
export const CATEGORY_KINDS = { hardware: 'Hardware', software: 'Software', condor: 'Condor', siteVisit: 'Site Visit' };
export function categoryOf(kind, { epicKey = '{order}', team = null, panel = false, list = '', sprints = [], commissioning = true, training = false, from = 0 } = {}) {
  if (kind === 'hardware') {
    return { role: 'hardware', type: TYPES.hardware, typeName: 'Category - Hardware', summary: `${epicKey} - Hardware`, description: '', team, folder: 'Hardware', children: [
      ...(panel ? [{ role: 'design', type: TYPES.design, typeName: 'New Design', summary: 'Design Phase' },
        { role: 'build', type: TYPES.build, typeName: 'New Build', summary: 'Build Phase' }] : []),
      { role: 'purchaseOrder', type: TYPES.purchaseOrder, typeName: 'New Purchase Order', summary: 'Purchase Order Phase', description: list },
      { role: 'configTest', type: TYPES.configTest, typeName: 'New Configuration & Testing', summary: 'Configuration & Testing Phase', description: PANEL_LOG },
      { role: 'dispatch', type: TYPES.dispatch, typeName: 'New Dispatch', summary: 'Dispatch Phase' },
    ] };
  }
  if (kind === 'software') {
    return { role: 'software', type: TYPES.software, typeName: 'Category - Software', summary: `${epicKey} - Software`, description: '', team, folder: 'Software',
      // Each sprint line is developed, and installed, on its own.
      children: softwareItems(sprints, from) };
  }
  if (kind === 'condor') {
    return { role: 'condor', type: TYPES.condor, typeName: 'Category - Condor', summary: `${epicKey} - Condor`, description: list, team: OPTIONS.team.condor, folder: 'Condor Software', children: [
      { role: 'condorDev', type: TYPES.condorDev, typeName: 'New Condor Development', summary: 'Condor Development Phase' },
      { role: 'condorDownload', type: TYPES.download, typeName: 'New Download Phase', summary: 'Condor Download Phase', description: RISK_ASSESSMENT },
    ] };
  }
  if (kind === 'siteVisit') {
    return { role: 'siteVisit', type: TYPES.siteVisit, typeName: 'Category - Site Visit', summary: `${epicKey} - Site Visits`, description: list, team, folder: 'Commissioning', children: [
      ...(commissioning ? [{ role: 'commissioningVisit', type: TYPES.orderVisit, typeName: 'New Order Site Visit', summary: 'Commissioning Site Visit', description: RISK_ASSESSMENT }] : []),
      ...(training ? [{ role: 'trainingVisit', type: TYPES.orderVisit, typeName: 'New Order Site Visit', summary: 'Training Site Visit', description: RISK_ASSESSMENT }] : []),
    ] };
  }
  throw bad('That isn\'t a kind of category.');
}
// A development item and its download for each sprint line (name, with its quantity and description if it has them).
export function softwareItems(sprints, from = 0) {
  return sprints.flatMap((l, j) => {
    const i = from + j;
    const line = typeof l === 'string' ? { name: l, quantity: null, description: '' } : l;
    return [
      { role: `dev${i}`, type: TYPES.softwareDev, typeName: 'New Software Development', summary: clip(line.name, 250),
        description: `${line.name}${line.quantity != null ? ` Qty ${fmtQty(line.quantity)}` : ''}${line.description ? `\n\n${line.description}` : ''}` },
      { role: `download${i}`, type: TYPES.download, typeName: 'New Download Phase', summary: `{dev${i}} - Download Phase`, description: RISK_ASSESSMENT, after: `dev${i}` },
    ];
  });
}

// Everything the order will have in Jira, worked out from the quote alone, so it can be shown before it's made.
export function plan(q, settings, { epicKey = '{order}' } = {}) {
  const r = settings.rules;
  const lines = q.lines.filter((l) => l.name || l.type);
  const byType = (rule) => lines.filter((l) => has(l.type, rule));
  const list = (ls) => ls.map((l) => `${l.name} Qty ${fmtQty(l.quantity)}`).join('\n');
  const team = teamOf(q, r);
  const teamOption = team ? OPTIONS.team[team] : null;
  const invoicing = byType(r.invoicing);
  const tokens = byType(r.tokens).filter((l) => !has(l.type, r.invoicing));
  const hardware = byType(r.hardware);
  const software = byType(r.software);
  const condor = byType(r.condor);
  const visits = byType(r.siteVisit);
  const training = byType(r.training);
  const panel = [...hardware, ...lines.filter((l) => /project/i.test(l.type))].some((l) => has(l.name, r.panel));
  const categories = [];
  if (hardware.length) categories.push(categoryOf('hardware', { epicKey, team: teamOption, panel, list: list(hardware) }));
  // Development lines: named as a sprint, or development paid with service tokens (a "… Development Token Allocation" line).
  const isDev = (l) => has(l.name, r.sprint) || /development|token allocation/i.test(l.name || '');
  const sprints = software.filter(isDev);
  if (software.length) categories.push(categoryOf('software', { epicKey, team: teamOption, sprints }));
  if (condor.length) categories.push(categoryOf('condor', { epicKey, list: list(condor) }));
  if (visits.length || training.length) categories.push(categoryOf('siteVisit', { epicKey, team: teamOption, list: list([...visits, ...training]), commissioning: visits.length > 0, training: training.length > 0 }));
  const items = [];
  invoicing.forEach((l, i) => {
    const pct = l.quantity;
    const text = String(l.name).replace(/^\s*%+\s*/, '').trim();
    items.push({ role: `invoice${i}`, type: TYPES.invoice, typeName: 'Invoice', summary: clip(`${fmtQty(pct)}% ${text}`, 250), share: Math.round(pct * 100) / 10000, invoice: true,
      oa: /order acknowledg/i.test(text), pct, text });
  });
  // Paid with service tokens: an invoice item for the tokens, which are taken from their service contract once it's made.
  tokens.forEach((l, i) => items.push({ role: `tokens${i}`, type: TYPES.invoice, typeName: 'Invoice', summary: `Invoiced with Tokens: ${fmtQty(l.quantity)}`, tokens: true, tokenCount: Math.max(0, Math.round(Number(l.quantity) || 0)) }));
  if (byType(r.rd).length) items.push({ role: 'rd', type: TYPES.rd, typeName: 'Research & Development', summary: `${epicKey} - Research and Development` });
  byType(r.customerAction).forEach((l, i) => items.push({ role: `customer${i}`, type: TYPES.customerTask, typeName: 'Customer Task', summary: clip(l.name, 250) }));
  items.push({ role: 'docCheck', type: TYPES.docCheck, typeName: 'Documentation Check Phase', summary: `${epicKey} - Documentation Check Phase` });
  const used = new Set([...invoicing, ...tokens, ...hardware, ...software, ...condor, ...visits, ...training, ...byType(r.rd), ...byType(r.customerAction)]);
  const unused = lines.filter((l) => !used.has(l) && !/project/i.test(l.type) && l.type);
  const warnings = [];
  if (!team) warnings.push('The Quoter template doesn\'t say Projects or Service, so the order has no team: team leads and Management are told.');
  if (!invoicing.length && !tokens.length) warnings.push('No invoicing lines, so no invoice items.');
  if (software.length && !software.some(isDev)) warnings.push('Software lines, but none named as a sprint or development, so no development items.');
  if (!categories.length) warnings.push('No Hardware, Software, Condor or Site Visit lines, so no categories.');
  return { team, categories, items, unused: unused.map((l) => `${l.type}: ${l.name}`), warnings, oaOn: items.find((x) => x.oa)?.role || null };
}

// ---------- Quoter's side ----------

// Every quote Quoter sends: an accepted one that isn't a service contract is queued (held while it's switched off).
export async function fromQuoter(env, data) {
  if (!data || isContractQuote(data)) return null;
  if (!WON.includes(String(data.status || '').toLowerCase())) return null;
  const q = readQuote(data);
  if (!q.quoterId) return null;
  const existing = await env.DB.prepare('SELECT id, status, epic_key FROM order_setups WHERE quoter_id = ? AND test = 0').bind(q.quoterId).first().catch(() => null);
  if (existing) {
    // The PDF's link can arrive in a later delivery.
    if (q.pdf) await env.DB.prepare("UPDATE order_setups SET quote = json_set(quote, '$.pdf', ?) WHERE id = ? AND json_extract(quote, '$.pdf') IS NULL").bind(q.pdf, existing.id).run().catch(() => {});
    return { setup: existing.id, already: true };
  }
  // A revision accepted after its number has been set up already: told, not made again.
  const same = q.number ? await env.DB.prepare("SELECT id, epic_key FROM order_setups WHERE upper(quote_number) = upper(?) AND test = 0 AND status != 'cancelled'").bind(q.number).first().catch(() => null) : null;
  const settings = await loadSettings(env);
  const match = await matchProject(env, q, settings);
  const project = match.project;
  q.match = { how: match.how || null, candidates: match.candidates.map((c) => ({ key: c.key, name: c.name, score: c.score, why: c.why })) };
  const country = project?.region || (q.currency === 'ZAR' ? 'sa' : 'uk');
  const status = same ? 'duplicate' : !project ? 'needs-project' : settings.on ? 'queued' : 'held';
  const r = await env.DB.prepare(`INSERT INTO order_setups (quoter_id, quote_number, customer, country, project_key, quote, steps, status, error, attempts, test, accepted_on, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, '{}', ?, ?, 0, 0, ?, ?, ?)`)
    .bind(q.quoterId, q.number || null, q.customer || null, country, project?.key || null, JSON.stringify(q), status,
      same ? `Quote ${q.number} has been set up already${same.epic_key ? ` as ${same.epic_key}` : ''}` : null, londonDate(), now(), now()).run();
  const id = r.meta?.last_row_id;
  if (status === 'needs-project') await alertTeam(env, `order-project:${id}`, `Accepted quote ${q.number || q.quoterId} needs its customer choosing`,
    `${q.number || 'A quote'}${q.customer ? ` for ${q.customer}` : ''} was accepted, but the hub couldn't tell which Jira project it's for. Choose it in the Jobs settings, under Orders from Quoter, and the order is set up.`, { admins: true });
  return { setup: id, queued: status === 'queued', status };
}

// ---------- the run ----------

function budget(env, max) {
  let calls = 0;
  const over = () => Object.assign(new Error('Stopped for now: it carries on at the next sync.'), { outOfCalls: true });
  return {
    get calls() { return calls; },
    left: () => max - calls,
    tick(n = 1) { if (calls + n > max && calls > 0) throw over(); calls += n; },
    async call(path, init) { if (++calls > max) throw over(); return jira(env, path, init); },
    async raw(path, init) { if (++calls > max) throw over(); return jiraFetch(env, path, init); },
  };
}

async function attach(b, key, bytes, name) {
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: 'application/pdf' }), name);
  const res = await b.raw(`/rest/api/3/issue/${key}/attachments`, { method: 'POST', headers: { 'X-Atlassian-Token': 'no-check', Accept: 'application/json' }, body: form });
  if (!res.ok) throw new Error(`Jira didn't take ${name} (${res.status}).`);
}

// Makes items in as few calls as Jira allows; if a call was cut off before, what's there already is found first.
async function bulk(b, list) {
  const made = [];
  for (let i = 0; i < list.length; i += 50) {
    const part = list.slice(i, i + 50);
    const sent = await b.raw('/rest/api/3/issue/bulk', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ issueUpdates: part.map((x) => ({ fields: x.fields })) }) });
    const res = await sent.json().catch(() => ({}));
    if (!sent.ok && !res.issues?.length && !res.errors?.length) throw new Error(`Jira didn't make the items (${sent.status}).`);
    (res.issues || []).forEach((m, j) => made.push({ role: part[j]?.role, key: m.key }));
    if (res.errors?.length) {
      const e = res.errors[0];
      const why = Object.entries(e.elementErrors?.errors || {}).map(([f, m]) => `${f}: ${m}`).join(' ') || (e.elementErrors?.errorMessages || []).join(' ') || 'Jira refused some items';
      const err = new Error(`${res.errors.length} item${res.errors.length === 1 ? '' : 's'} weren't made: ${why}`);
      err.made = made;
      throw err;
    }
  }
  return made;
}

async function childrenOf(b, key) {
  const r = await b.call(`/rest/api/3/search/jql?${new URLSearchParams({ jql: `parent = ${key} ORDER BY created ASC`, fields: 'summary,issuetype', maxResults: '200' })}`);
  return (r.issues || []).map((i) => ({ key: i.key, summary: i.fields?.summary || '', type: String(i.fields?.issuetype?.id || '') }));
}

function oaFor(setup, q, p, settings, epicKey) {
  // Each invoicing line as the quote words it (an amount of the one-off total would be wrong for monthly fees).
  const terms = p.items.filter((x) => x.invoice).map((x) => `${fmtQty(x.pct)}% ${x.text}`);
  return orderAcknowledgement({
    country: setup.country, date: setup.accepted_on || londonDate(), jiraKey: epicKey, customer: q.customer, salesContact: q.owner, contact: q.contact.name,
    address: q.address, phone: q.contact.phone, email: q.contact.email, po: q.po, quoteNumber: q.number, description: q.title, total: q.total,
    terms: terms.length ? terms : ['As agreed on the quote'], invoices: [], signature: settings.signature || '',
  });
}

// An item's fields in Jira: under its parent, with the order's key and its development item's key in its summary.
function itemFields(x, parent, { project, settings, country, keys = {}, epicKey }) {
  const f = { project: { key: project }, issuetype: { id: x.type }, parent: { key: parent },
    // A download made alongside its development item is named after it once both have keys.
    summary: clip(x.summary.replace('{order}', epicKey).replace(/\{(dev\d+)\} - /, (_, r) => (keys[r] ? `${keys[r]} - ` : '')), 250) };
  if (x.description) f.description = adf(x.description);
  if (x.team) f[F.team] = [{ id: x.team }];
  if (x.share != null) f[F.share] = x.share;
  if (settings.reporter) f.reporter = { id: settings.reporter };
  if (x.invoice && settings.assignees[country]) f.assignee = { id: settings.assignees[country] };
  if (x.tokens && settings.tokenAssignee) f.assignee = { id: settings.tokenAssignee };
  return f;
}

export async function runSetup(env, id, { calls = RUN_CALLS } = {}) {
  const setup = await env.DB.prepare('SELECT * FROM order_setups WHERE id = ?').bind(Number(id)).first();
  if (!setup || !['queued', 'failed', 'working'].includes(setup.status)) return setup;
  // Taken by one run at a time; one left Being set up by a run that died is taken again after a minute.
  const claim = await env.DB.prepare(`UPDATE order_setups SET status = 'working', updated_at = ? WHERE id = ?
      AND (status IN ('queued', 'failed') OR (status = 'working' AND updated_at < ?))`).bind(now(), setup.id, new Date(Date.now() - 60_000).toISOString()).run();
  if (!claim.meta?.changes) return setup;
  const q = json(setup.quote, {});
  const steps = json(setup.steps, {});
  const settings = await loadSettings(env);
  const { loadSettings: contractSettings } = await import('./contractsetup.js');
  const signature = (await contractSettings(env).catch(() => ({})))?.[setup.country]?.signature || '';
  const b = budget(env, calls);
  const save = async (fields = {}) => {
    const sets = Object.keys(fields).map((k) => `${k} = ?, `).join('');
    await env.DB.prepare(`UPDATE order_setups SET ${sets}steps = ?, updated_at = ? WHERE id = ?`).bind(...Object.values(fields), JSON.stringify(steps), now(), setup.id).run();
    Object.assign(setup, fields);
  };
  // A running log of what's been done, for the page to show as it happens.
  const note = (text) => { steps.log = [...(steps.log || []), { at: now(), text: String(text).slice(0, 300) }].slice(-60); };
  const p = plan(q, settings);
  const project = setup.project_key;
  const test = Boolean(setup.test);
  try {
    if (!steps.log?.length) note(`Started${test ? ' (a test)' : ''}: ${q.number} for ${setup.customer || project}`);
    await save({ error: null });
    // 1. The Epic. A try cut off after asking Jira looks for the one it made before making another.
    if (!setup.epic_key) {
      if (steps.creating) {
        const found = await b.call(`/rest/api/3/search/jql?${new URLSearchParams({ jql: `project = "${project}" AND issuetype = Epic AND created >= -2d ORDER BY created DESC`, fields: `summary,${F.quoteRef}`, maxResults: '20' })}`);
        const ref = `Quote ${q.number}`;
        const hit = (found.issues || []).find((i) => String(i.fields?.[F.quoteRef] || '').endsWith(ref));
        if (hit) await save({ epic_key: hit.key });
      }
      if (!setup.epic_key) {
        steps.creating = now(); await save();
        const fields = {
          project: { key: project }, issuetype: { id: TYPES.epic }, summary: clip(test ? `TEST ${q.title}` : q.title, 250) || `Order ${q.number}`,
          [F.address]: adf(q.address), [F.total]: q.total, [F.po]: q.po, [F.email]: q.contact.email || undefined, [F.quoteNumber]: q.number || undefined,
          [F.phone]: q.contact.phone || undefined, [F.contact]: q.contact.name || undefined, [F.region]: { id: OPTIONS.region[setup.country] || OPTIONS.region.uk },
          [F.zeroA]: 0, [F.zeroB]: 0, [F.quoteRef]: `${q.template || q.title} Quote ${q.number}`,
          ...(p.team ? { [F.team]: [{ id: OPTIONS.team[p.team] }] } : {}),
          ...(settings.reporter ? { reporter: { id: settings.reporter } } : {}),
        };
        Object.keys(fields).forEach((k) => fields[k] === undefined && delete fields[k]);
        const made = await b.call('/rest/api/3/issue', { method: 'POST', body: JSON.stringify({ fields }) });
        steps.epic = now(); note(`Made the Epic ${made.key} in ${project}`);
        await save({ epic_key: made.key });
      }
    }
    const key = setup.epic_key;
    // 2. Its Drive folders: the customer's, the order's, and one for each kind of work. Then the link on the order.
    if (!steps.drive) {
      let link = null;
      if (env.GOOGLE_SERVICE_ACCOUNT && settings.driveRoot) {
        const projects = await customerProjects(env).catch(() => []);
        const name = projects.find((x) => x.key === project)?.name || setup.customer || project;
        const DF = await import('./drive-filing.js');
        const f = await DF.orderFolders(env, { root: settings.driveRoot, customer: name, epicKey: key, subfolders: p.categories.map((c) => c.folder), tick: (n) => b.tick(n) });
        link = f?.link || null;
      }
      steps.drive = link || 'skipped: Drive isn\'t set up for the hub';
      note(link ? 'Made the Drive folders' : 'No Drive folders: Drive isn\'t set up for the hub');
      await save();
    }
    if (!steps.description) {
      const link = String(steps.drive).startsWith('http') ? steps.drive : null;
      const text = [settings.intro, link ? `Documentation Drive: ${link}` : ''].filter(Boolean).join('\n\n');
      if (text) await b.call(`/rest/api/3/issue/${key}`, { method: 'PUT', body: JSON.stringify({ fields: { description: adf(text) } }) });
      steps.description = now(); note(link ? 'Wrote the description, with the Drive link' : 'Wrote the description'); await save();
    }
    // 3. Linked to its quote item.
    if (!steps.link) {
      if (test || !q.number) steps.link = 'skipped';
      else {
        try {
          await b.call('/rest/api/3/issueLink', { method: 'POST', body: JSON.stringify({ type: { id: '10003' }, inwardIssue: { key }, outwardIssue: { key: q.number.toUpperCase() } }) });
          steps.link = now();
        } catch (err) { if (err.outOfCalls) throw err; steps.link = `skipped: ${String(err.message).slice(0, 120)}`; }
      }
      note(String(steps.link).startsWith('skipped') ? `Not linked to the quote item${steps.link.length > 7 ? `: ${steps.link.slice(9)}` : ' (a test)'}` : `Linked to quote ${q.number}`);
      await save();
    }
    // 4. The categories, then what's under each, then each software line's download (named after its development item).
    const keys = steps.keys || {};
    const fieldsOf = (x, parent) => itemFields(x, parent, { project, settings, country: setup.country, keys, epicKey: key });
    const LABEL = { downloadsLeft: 'Download Phases', invoices: 'invoicing milestones', categories: 'categories', items: 'other items under the Epic', phases: 'phases under the categories' };
    const makeGroup = async (stepName, wanted) => {
      if (steps[stepName] || !wanted.length) { if (!steps[stepName]) { steps[stepName] = now(); if (stepName !== 'downloadsLeft') note(`No ${LABEL[stepName]} needed`); await save(); } return; }
      // Cut off last time: what's there under each parent already isn't made again.
      let todo = wanted.filter((w) => !keys[w.x.role]);
      if (steps[`${stepName}Try`] && todo.length) {
        const parents = [...new Set(wanted.map((w) => w.parent))];
        const there = [];
        for (const par of parents) there.push(...(await childrenOf(b, par)).map((c) => ({ ...c, parent: par })));
        todo = todo.filter((w) => {
          const s = fieldsOf(w.x, w.parent).summary;
          const bare = s.replace(/^[A-Z][A-Z0-9_]*-\d+ - (?=Download Phase$)/, '');
          const hit = there.find((c) => c.parent === w.parent && c.type === w.x.type && (c.summary === s || c.summary === bare) && !Object.values(keys).includes(c.key));
          if (hit) keys[w.x.role] = hit.key;
          return !hit;
        });
      }
      steps[`${stepName}Try`] = now(); steps.keys = keys; await save();
      try {
        for (const m of await bulk(b, todo.map((w) => ({ role: w.x.role, fields: fieldsOf(w.x, w.parent) })))) keys[m.role] = m.key;
      } catch (err) {
        for (const m of err.made || []) keys[m.role] = m.key;
        steps.keys = keys; await save();
        throw err;
      }
      steps[stepName] = now(); steps.keys = keys; note(`Made ${todo.length} ${LABEL[stepName]}`); await save();
    };
    // The invoicing milestones first, then the categories, then the rest under the Epic.
    const billing = (x) => x.invoice || x.tokens;
    if (steps.items && !steps.invoices) steps.invoices = steps.items;   // an order begun before the milestones came first
    await makeGroup('invoices', p.items.filter(billing).map((x) => ({ x, parent: key })));
    // Each tokens invoice: that many tokens taken from their service contract, renamed for the order, moved to
    // Token Allocated and linked to it; then the invoice item is Invoiced.
    for (const x of p.items.filter((y) => y.tokens && keys[y.role])) {
      const st = (steps.tokenUse ||= {})[x.role] ||= { tokens: [] };
      if (st.done) continue;
      if (!test && x.tokenCount > 0 && !st.allocated) {
        const C = await import('./contracts.js');
        const r = await C.allocateForOrder(env, b, { projectKey: project, count: x.tokenCount, orderKey: key, orderSummary: q.title, done: st.tokens });
        st.tokens = r.tokens; st.allocated = now();
        note(r.tokens.length ? `Allocated ${r.tokens.length} token${r.tokens.length === 1 ? '' : 's'} to ${key}: ${r.tokens.map((t) => t.key).join(', ')}` : `No tokens allocated for ${keys[x.role]}`);
        if (r.short) {
          note(`${r.short} of the ${x.tokenCount} tokens couldn't be allocated: ${r.contracts.length ? `no more Available on ${r.contracts.join(', ')}` : 'they have no active service contract'}`);
          await alertTeam(env, `order-tokens:${key}`, `Tokens not allocated for ${key}`,
            `${key}${q.title ? ` (${q.title})` : ''} for ${q.customer || project} is paid with ${x.tokenCount} service token${x.tokenCount === 1 ? '' : 's'}, but ${r.short} couldn't be allocated: ${r.contracts.length ? `there are no more Available tokens on ${r.contracts.join(', ')}` : 'they have no active service contract'}. Allocate them by hand, and move ${keys[x.role]} to Invoiced.`, { leads: true }).catch(() => {});
        }
        await save();
      }
      if (!st.short && (test || !x.tokenCount || st.tokens.length >= x.tokenCount)) {
        try {
          const C = await import('./contracts.js');
          await C.moveTo(b, keys[x.role], 'Invoiced');
          note(`Moved ${keys[x.role]} to Invoiced`);
        } catch (err) { if (err.outOfCalls) throw err; note(`${keys[x.role]} couldn't be moved to Invoiced: ${String(err.message).slice(0, 160)}`); }
      } else st.short = true;
      st.done = now(); await save();
    }
    await makeGroup('categories', p.categories.map((c) => ({ x: c, parent: key })));
    await makeGroup('items', p.items.filter((x) => !billing(x)).map((x) => ({ x, parent: key })));
    // Each category's phases in order, a software development item followed by its own download.
    if (steps.downloads && !steps.phases) steps.phases = steps.downloads;
    await makeGroup('phases', p.categories.flatMap((c) => c.children.filter((x) => !steps.downloads || !x.after).map((x) => ({ x, parent: keys[c.role] }))).filter((w) => w.parent));
    // An order begun when downloads were made after all the developments: any still missing are made now.
    if (!steps.downloads) await makeGroup('downloadsLeft', p.categories.flatMap((c) => c.children.filter((x) => x.after && !keys[x.role]).map((x) => ({ x, parent: keys[c.role] }))).filter((w) => w.parent));
    // Then each download named after its development item.
    if (!steps.downloads) {
      const renamed = new Set(steps.renamed || []);
      for (const c of p.categories) {
        for (const x of c.children.filter((y) => y.after && keys[y.role] && keys[y.after] && !renamed.has(y.role))) {
          await b.call(`/rest/api/3/issue/${keys[x.role]}`, { method: 'PUT', body: JSON.stringify({ fields: { summary: `${keys[x.after]} - Download Phase` } }) });
          renamed.add(x.role); steps.renamed = [...renamed]; await save();
        }
      }
      steps.downloads = now(); note(renamed.size ? `Named ${renamed.size} Download Phase${renamed.size === 1 ? '' : 's'} after their development items` : 'No Download Phases to name'); await save();
    }
    // 5. The Order Acknowledgement, on the invoice item invoiced with it (the order itself if there's none).
    if (!steps.oa) {
      const bytes = await oaFor(setup, q, p, { signature }, key);
      const on = (p.oaOn && keys[p.oaOn]) || key;
      await attach(b, on, bytes, `${q.number || key} Order Acknowledgement.pdf`);
      steps.oa = now(); steps.oaOn = on; note(`Attached the Order Acknowledgement to ${on}`); await save();
    }
    // 6. The quote as Quoter made it.
    if (!steps.quotePdf) {
      if (!q.pdf) steps.quotePdf = 'skipped: Quoter sent no link to the quote PDF';
      else {
        try {
          const res = await fetch(q.pdf, { redirect: 'follow' });
          if (!res.ok) throw new Error(`Quoter's link gave ${res.status}`);
          const bytes = new Uint8Array(await res.arrayBuffer());
          if (!(bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46)) throw new Error('Quoter\'s link didn\'t give a PDF');
          await attach(b, key, bytes, `${q.number || 'Quote'}.pdf`);
          steps.quotePdf = now();
        } catch (err) { if (err.outOfCalls) throw err; steps.quotePdf = `skipped: ${err.message}`; }
      }
      note(String(steps.quotePdf).startsWith('skipped') ? `Quote PDF not attached: ${steps.quotePdf.slice(9)}` : 'Attached the quote PDF');
      await save();
    }
    // 7. No team: the leads and Management are told, as nobody else will pick it up.
    if (!steps.teamAlert) {
      if (!p.team && !test) {
        await alertTeam(env, `order-team:${key}`, `Project without Team: ${key}`,
          `${key}${q.title ? ` (${q.title})` : ''}${q.customer ? ` for ${q.customer}` : ''} has been set up from quote ${q.number}, but its Quoter template doesn't say Projects or Service, so it has no team. Set its Promtek Team in Jira.`, { leads: true });
      }
      steps.teamAlert = p.team ? 'not needed' : test ? 'skipped: test' : now(); await save();
    }
    note('Finished');
    await save({ status: 'done', error: null, done_at: now() });
    return setup;
  } catch (err) {
    if (err.outOfCalls) { note('Paused to stay within Jira\'s limits: carrying on'); await save({ status: 'queued', error: null }); return setup; }
    const attempts = (setup.attempts || 0) + 1;
    const wait = Math.min(6 * 3600, 600 * 2 ** (attempts - 1));
    note(`Stopped: ${String(err.message || err).slice(0, 250)}`);
    await save({ status: 'failed', error: String(err.message || err).slice(0, 600), attempts, next_at: new Date(Date.now() + wait * 1000).toISOString() });
    if (attempts === 3 && !test) {
      await alertTeam(env, `order-setup:${setup.id}`, `An order couldn't be set up in Jira: ${setup.quote_number || setup.quoter_id}`,
        `Quote ${setup.quote_number || setup.quoter_id}${setup.customer ? ` for ${setup.customer}` : ''} was accepted, but setting the order up in Jira has failed three times:\n\n${err.message}\n\nThe Jobs settings, under Orders from Quoter, show where it stopped, with a Retry.`, { admins: true });
    }
    return setup;
  }
}

async function alertTeam(env, dedupe, subject, body, { leads = false, admins = false } = {}) {
  const { results } = await env.DB.prepare('SELECT * FROM employees WHERE active = 1 AND email IS NOT NULL').all().catch(() => ({ results: [] }));
  const { groupsOf } = await import('./permissions.js');
  const to = new Set();
  for (const e of results) {
    const g = groupsOf(e);
    if ((leads && (g.includes('lead') || g.includes('management'))) || (admins && g.includes('admin'))) to.add(String(e.email).toLowerCase());
  }
  if (!to.size) { await raiseAlert(env, { kind: 'order-setup', dedupe, subject, body, link: '#/jobs?settings' }); return; }
  for (const email of to) await raiseAlert(env, { kind: 'order-setup', dedupe: `${dedupe}:${email}`, recipient: email, subject, body, link: '#/jobs?settings' });
}

// From the background sync: anything queued, or failed and due another try.
export async function processPending(env) {
  const { results } = await env.DB.prepare(`SELECT id FROM order_setups WHERE status = 'queued' OR status = 'working'
      OR (status = 'failed' AND attempts < ? AND (next_at IS NULL OR next_at <= ?)) ORDER BY id LIMIT 1`).bind(MAX_ATTEMPTS, now()).all().catch(() => ({ results: [] }));
  for (const r of results) await runSetup(env, r.id);
  return results.length ? { ran: results.length } : { idle: true };
}

// ---------- for the Jobs settings ----------

export async function overview(env, viewer) {
  mustSee(viewer);
  const settings = await loadSettings(env);
  const { results } = await env.DB.prepare('SELECT id, quoter_id, quote_number, customer, country, project_key, status, error, attempts, epic_key, test, accepted_on, created_at, updated_at, steps FROM order_setups ORDER BY id DESC LIMIT 60')
    .all().catch(() => ({ results: null }));
  if (!results) return { ready: false };
  const { results: people } = await env.DB.prepare("SELECT account_id, name FROM employees WHERE active = 1 AND account_id NOT LIKE 'pending%' ORDER BY name").all().catch(() => ({ results: [] }));
  const projects = (await customerProjects(env).catch(() => [])).map((x) => ({ key: x.key, name: x.name }));
  return {
    ready: true, canSet: canSet(viewer), settings, ruleNames: RULE_NAMES, people, projects, drive: Boolean(env.GOOGLE_SERVICE_ACCOUNT), fixKinds: FIX_KINDS, categoryKinds: CATEGORY_KINDS,
    setups: results.map((r) => ({ ...r, steps: json(r.steps, {}), test: Boolean(r.test) })),
    matches: Object.fromEntries((await env.DB.prepare("SELECT id, json_extract(quote, '$.match') AS m FROM order_setups WHERE status = 'needs-project'").all().catch(() => ({ results: [] }))).results.map((r) => [r.id, json(r.m, null)])),
  };
}

// What an accepted quote would make, without touching Jira: the sample, or one already received.
export async function preview(env, viewer, { id = null } = {}) {
  mustSee(viewer);
  const settings = await loadSettings(env);
  let q;
  let project = null;
  if (id) {
    const s = await env.DB.prepare('SELECT * FROM order_setups WHERE id = ?').bind(Number(id)).first();
    if (!s) throw bad('That order has gone.', 404);
    q = json(s.quote, {});
    project = s.project_key;
  } else {
    q = readQuote((await import('./order-sample.js')).SAMPLE);
    project = settings.testProject;
  }
  const p = plan(q, settings, { epicKey: `${project || 'KEY'}-…` });
  for (const c of p.categories) for (const x of c.children) x.summary = x.summary.replace(/\{dev\d+\}/, 'its development item');
  return { quote: { number: q.number, title: q.title, customer: q.customer, total: q.total, po: q.po, template: q.template, lines: q.lines.length }, project, ...p };
}

// A test run: the sample quote (or one already received) set up in the test project, start to finish.
export async function test(env, viewer, { id = null } = {}) {
  mustSet(viewer);
  const settings = await loadSettings(env);
  let q;
  let country = 'uk';
  if (id) {
    const s = await env.DB.prepare('SELECT * FROM order_setups WHERE id = ?').bind(Number(id)).first();
    if (!s) throw bad('That order has gone.', 404);
    q = json(s.quote, {});
    country = s.country || 'uk';
  } else q = readQuote((await import('./order-sample.js')).SAMPLE);
  const r = await env.DB.prepare(`INSERT INTO order_setups (quoter_id, quote_number, customer, country, project_key, quote, steps, status, attempts, test, accepted_on, created_at, updated_at, created_by)
    VALUES (?, ?, ?, ?, ?, ?, '{}', 'queued', 0, 1, ?, ?, ?, ?)`)
    .bind(`test-${Date.now()}`, q.number || null, q.customer || null, country, settings.testProject, JSON.stringify({ ...q, pdf: null }), londonDate(), now(), now(), nameOf(viewer)).run();
  const setupId = r.meta?.last_row_id;
  await runSetup(env, setupId);
  return env.DB.prepare('SELECT id, status, error, epic_key, steps FROM order_setups WHERE id = ?').bind(setupId).first();
}

export async function act(env, viewer, { id, action, projectKey }) {
  mustSet(viewer);
  const s = await env.DB.prepare('SELECT * FROM order_setups WHERE id = ?').bind(Number(id)).first();
  if (!s) throw bad('That order has gone.', 404);
  if (action === 'project') {
    const list = await customerProjects(env).catch(() => []);
    const p = list.find((x) => x.key === String(projectKey || '').toUpperCase());
    if (!p) throw bad('Choose one of the customer projects.');
    const settings = await loadSettings(env);
    await env.DB.prepare('UPDATE order_setups SET project_key = ?, country = ?, status = ?, error = NULL, updated_at = ? WHERE id = ?')
      .bind(p.key, p.region || s.country, settings.on || s.test ? 'queued' : 'held', now(), s.id).run();
    if (!s.test) await learnAlias(env, s.quote_number, p.key);
  } else if (action === 'continue') {
    // Another go now, rather than waiting for the next sync: the page calls this until it's done.
    if (!['queued', 'working'].includes(s.status)) return env.DB.prepare('SELECT id, status, error, epic_key, project_key, steps FROM order_setups WHERE id = ?').bind(s.id).first();
    await runSetup(env, s.id);
    return env.DB.prepare('SELECT id, status, error, epic_key, project_key, steps FROM order_setups WHERE id = ?').bind(s.id).first();
  } else if (action === 'create' || action === 'retry') {
    if (!s.project_key) throw bad('Choose its customer first.');
    if (s.status === 'done') throw bad('It\'s been set up already.');
    await env.DB.prepare("UPDATE order_setups SET status = 'queued', attempts = 0, next_at = NULL, error = NULL, updated_at = ? WHERE id = ?").bind(now(), s.id).run();
    await runSetup(env, s.id);
  } else if (action === 'cancel') {
    if (s.status === 'done') throw bad('It\'s been set up already: change it in Jira.');
    await env.DB.prepare("UPDATE order_setups SET status = 'cancelled', updated_at = ? WHERE id = ?").bind(now(), s.id).run();
  } else throw bad('Unknown action.');
  const { record } = await import('./audit.js');
  await record(env, viewer, { area: 'Jobs', action: { project: 'Chose the customer for an order from Quoter', create: 'Set up an order from Quoter', retry: 'Retried an order from Quoter', cancel: 'Cancelled an order from Quoter' }[action],
    subjectType: 'order-setup', subjectId: String(s.id), label: s.quote_number || s.quoter_id }).catch(() => {});
  return env.DB.prepare('SELECT id, status, error, epic_key, project_key, steps FROM order_setups WHERE id = ?').bind(s.id).first();
}

// ---------- fixing an order afterwards ----------
//
// What the quote missed, added to an order already made: a category (with its phases), development items
// under its Software category, an invoicing milestone, a Customer Task, R&D, the Documentation Check
// Phase, or the Order Acknowledgement attached again.
export const FIX_KINDS = {
  category: 'Add a missing category', devItems: 'Add missing development items', invoice: 'Add a missing invoicing milestone',
  customerTask: 'Add a Customer Task', rd: 'Add Research and Development', docCheck: 'Add the Documentation Check Phase', oa: 'Attach the Order Acknowledgement again',
};

export async function fix(env, viewer, input = {}) {
  mustSet(viewer);
  const s = await env.DB.prepare('SELECT * FROM order_setups WHERE id = ?').bind(Number(input.id)).first();
  if (!s) throw bad('That order has gone.', 404);
  if (!s.epic_key) throw bad('Its Epic hasn\'t been made yet: set it up first.');
  const settings = await loadSettings(env);
  const q = json(s.quote, {});
  const steps = json(s.steps, {});
  const keys = steps.keys || {};
  const b = budget(env, 20);
  const epicKey = s.epic_key;
  const ctx = { project: s.project_key, settings, country: s.country, keys, epicKey };
  const team = (() => { const t = teamOf(q, settings.rules); return t ? OPTIONS.team[t] : null; })();
  const made = [];
  const create = async (list, parent) => {
    for (const m of await bulk(b, list.map((x) => ({ role: x.role, fields: itemFields(x, parent, ctx) })))) { keys[m.role] = m.key; made.push(m.key); }
  };
  // Development items then their downloads (named after them), each with a role not used before on this order.
  const addSoftware = async (parent, names) => {
    const from = Object.keys(keys).filter((k) => /^dev\d+$/.test(k)).length + 100;
    const items = softwareItems(names, from);
    await create(items, parent);
    for (const x of items.filter((y) => y.after && keys[y.role] && keys[y.after])) {
      await b.call(`/rest/api/3/issue/${keys[x.role]}`, { method: 'PUT', body: JSON.stringify({ fields: { summary: `${keys[x.after]} - Download Phase` } }) });
    }
  };
  const kind = String(input.kind || '');
  let what;
  if (kind === 'category') {
    const cat = String(input.category || '');
    if (!CATEGORY_KINDS[cat]) throw bad('Choose which category.');
    const names = String(input.sprints || '').split('\n').map((x) => x.trim()).filter(Boolean);
    if (cat === 'siteVisit' && !input.commissioning && !input.training) throw bad('Choose a Commissioning or a Training visit, or both.');
    const c = categoryOf(cat, { epicKey, team, panel: Boolean(input.panel), list: clip(input.list, 2000), commissioning: Boolean(input.commissioning), training: Boolean(input.training) });
    c.role = `${cat}${Date.now().toString(36)}`;
    await create([c], epicKey);
    const catKey = keys[c.role];
    if (cat === 'software') { if (names.length) await addSoftware(catKey, names); }
    else await create(c.children.map((x) => ({ ...x, role: `${x.role}${Date.now().toString(36)}` })), catKey);
    what = `${CATEGORY_KINDS[cat]} category ${catKey}`;
    if (env.GOOGLE_SERVICE_ACCOUNT && settings.driveRoot) {
      const DF = await import('./drive-filing.js');
      const name = (await customerProjects(env).catch(() => [])).find((x) => x.key === s.project_key)?.name || s.customer || s.project_key;
      await DF.orderFolders(env, { root: settings.driveRoot, customer: name, epicKey, subfolders: [c.folder] }).catch(() => {});
    }
  } else if (kind === 'devItems') {
    const names = String(input.sprints || '').split('\n').map((x) => x.trim()).filter(Boolean);
    if (!names.length) throw bad('Give each development item a name, one a line.');
    let parent = String(input.parent || '').toUpperCase() || keys.software;
    if (!parent) parent = (await childrenOf(b, epicKey)).find((c) => c.type === TYPES.software)?.key;
    if (!parent) throw bad('The order has no Software category: add one first.');
    await addSoftware(parent, names);
    what = `${names.length} development item${names.length === 1 ? '' : 's'} under ${parent}`;
  } else if (kind === 'invoice') {
    const pct = num(input.pct);
    const text = clip(String(input.text || '').replace(/^\s*%+\s*/, ''), 200);
    if (!(pct > 0 && pct <= 100)) throw bad('Give the percentage, from 1 to 100.');
    if (!text) throw bad('Say what it\'s invoiced on.');
    const x = { role: `invoice${Date.now().toString(36)}`, type: TYPES.invoice, summary: `${fmtQty(pct)}% ${text}`, share: Math.round(pct * 100) / 10000, invoice: true };
    await create([x], epicKey);
    what = `invoicing milestone ${keys[x.role]}`;
    if (input.oa) {
      const p = plan(q, settings);
      const { loadSettings: contractSettings } = await import('./contractsetup.js');
      const signature = (await contractSettings(env).catch(() => ({})))?.[s.country]?.signature || '';
      await attach(b, keys[x.role], await oaFor(s, q, p, { signature }, epicKey), `${q.number || epicKey} Order Acknowledgement.pdf`);
      steps.oaOn = keys[x.role];
      what += ', with the Order Acknowledgement';
    }
  } else if (kind === 'customerTask') {
    const summary = clip(input.summary, 250);
    if (!summary) throw bad('Say what the customer needs to do.');
    await create([{ role: `customer${Date.now().toString(36)}`, type: TYPES.customerTask, summary }], epicKey);
    what = `Customer Task ${made[0]}`;
  } else if (kind === 'rd') {
    await create([{ role: `rd${Date.now().toString(36)}`, type: TYPES.rd, summary: `${epicKey} - Research and Development` }], epicKey);
    what = `Research and Development ${made[0]}`;
  } else if (kind === 'docCheck') {
    await create([{ role: `docCheck${Date.now().toString(36)}`, type: TYPES.docCheck, summary: `${epicKey} - Documentation Check Phase` }], epicKey);
    what = `Documentation Check Phase ${made[0]}`;
  } else if (kind === 'oa') {
    const on = String(input.on || '').toUpperCase() || steps.oaOn || epicKey;
    const p = plan(q, settings);
    const { loadSettings: contractSettings } = await import('./contractsetup.js');
    const signature = (await contractSettings(env).catch(() => ({})))?.[s.country]?.signature || '';
    await attach(b, on, await oaFor(s, q, p, { signature }, epicKey), `${q.number || epicKey} Order Acknowledgement.pdf`);
    steps.oaOn = on;
    what = `Order Acknowledgement attached to ${on}`;
  } else throw bad('Choose what\'s missing.');
  steps.keys = keys;
  steps.fixes = [...(steps.fixes || []), { at: now(), by: nameOf(viewer), what }].slice(-30);
  await env.DB.prepare('UPDATE order_setups SET steps = ?, updated_at = ? WHERE id = ?').bind(JSON.stringify(steps), now(), s.id).run();
  const { record } = await import('./audit.js');
  await record(env, viewer, { area: 'Jobs', action: 'Fixed an order from Quoter', subjectType: 'jira', subjectId: epicKey, label: `${epicKey}: ${what}` }).catch(() => {});
  return { ok: true, what, made };
}
