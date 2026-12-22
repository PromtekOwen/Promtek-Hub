// Minimal Jira Cloud REST client.

function authHeader(env) {
  return 'Basic ' + btoa(`${env.JIRA_EMAIL}:${env.JIRA_API_TOKEN}`);
}

export async function jira(env, path, init = {}) {
  // An issue in a path is always a plain key or id, so nothing typed into the hub
  // can steer a request to a different part of Jira.
  const issue = String(path).match(/^\/rest\/(?:api\/3|agile\/1\.0)\/issue\/([^/?#]+)/);
  if (issue && !['createmeta', 'bulkfetch', 'archive', 'unarchive'].includes(issue[1]) && !/^([A-Za-z][A-Za-z0-9_]*-\d+|\d+)$/.test(decodeURIComponent(issue[1]))) throw badInput('That isn\'t a Jira item.');
  const res = await jiraFetch(env, path, {
    ...init,
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });
  if (!res.ok) {
    const body = (await res.text()).slice(0, 300);
    const err = new Error(`Jira ${res.status} on ${path.split('?')[0]}: ${body}`);
    err.status = res.status;
    // Jira refused a status move: tried again through Admin, which every status can be reached from.
    const move = transitionPath(path, init);
    // (A move that also sets fields is left to its caller, which tries it again without them first.)
    if (move && !move.fields && (res.status === 400 || res.status === 409) && !init.noAdmin) {
      const done = await retryViaAdmin(env, move, init, err);
      if (done) return null;
    }
    throw err;
  }
  if (res.status === 204) return null;
  // Some calls, such as linking two issues, answer 201 with nothing in the body.
  const body = await res.text();
  return body ? JSON.parse(body) : null;
}

// ---------- Moving through Admin ----------
// Every workflow has an Admin status that any status can move to, and that can move to any status. When
// Jira refuses a move, or offers no way from where an item is to where it should go, the hub moves it to
// Admin and then on to the status it was after, so the regular flow never leaves an item stuck.
const lowerName = (t) => String(t?.to?.name || t?.name || '').trim().toLowerCase();
export const isAdminStatus = (name) => String(name || '').trim().toLowerCase() === 'admin';
function transitionPath(path, init) {
  if (String(init?.method || 'GET').toUpperCase() !== 'POST') return null;
  const m = String(path).match(/^\/rest\/api\/3\/issue\/([^/?#]+)\/transitions$/);
  if (!m) return null;
  let body = {};
  try { body = JSON.parse(init.body || '{}'); } catch { return null; }
  return body?.transition?.id ? { key: decodeURIComponent(m[1]), id: String(body.transition.id), fields: body.fields || null, update: body.update || null } : null;
}
async function retryViaAdmin(env, move, init, err) {
  const call = (p, i = {}) => jira(env, p, { ...i, noAdmin: true });
  try {
    const path = `/rest/api/3/issue/${encodeURIComponent(move.key)}/transitions`;
    const offered = (await call(path))?.transitions || [];
    const tried = offered.find((t) => String(t.id) === move.id);
    if (!tried || isAdminStatus(tried.to?.name)) return false;
    const target = lowerName(tried);
    await moveViaAdmin(call, move.key, (t) => lowerName(t) === target, { fields: move.fields, offered });
    console.warn(`Jira refused moving ${move.key} to ${tried.to?.name}; moved through Admin instead.`);
    return true;
  } catch (e) {
    err.message += ` (tried through Admin too: ${e.message})`;
    return false;
  }
}
// Moves an item to Admin, then on with the first move `pick` accepts. Returns that move, or null when the
// item's workflow has no Admin. `call` is how the caller reaches Jira (its own call budget, say).
export async function moveViaAdmin(call, key, pick, { fields = null, offered = null } = {}) {
  const path = `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`;
  const send = (id, withFields) => call(path, { method: 'POST', noAdmin: true, body: JSON.stringify({ transition: { id: String(id) }, ...(withFields ? { fields: withFields } : {}) }) });
  const list = offered || (await call(path))?.transitions || [];
  const admin = list.find((t) => isAdminStatus(t.to?.name || t.name));
  if (!admin) return null;
  await send(admin.id);
  const next = (await call(path))?.transitions || [];
  const go = next.find(pick);
  if (!go) throw Object.assign(new Error(`${key} has no move from Admin to where it should go, so it's been left in Admin`), { status: 409, leftInAdmin: true });
  if (fields) { try { await send(go.id, fields); return go; } catch (e) { if (e.status !== 400) throw e; } }
  await send(go.id);
  return go;
}

// The PSC board's own items are always changed as the hub's account; everything else,
// customers' copies of them included, can be changed as the person.
const HUB_ONLY_PROJECT = 'PSC';
const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-\d+$/;
async function hubOnly(env, path, init) {
  const segs = String(path).split('?')[0].split('/').map((x) => { try { return decodeURIComponent(x); } catch { return x; } });
  const keys = segs.filter((x) => ISSUE_KEY.test(x));
  let body = null;
  if (typeof init.body === 'string') { try { body = JSON.parse(init.body); } catch { body = null; } }
  if (body) {
    for (const k of [body.inwardIssue?.key, body.outwardIssue?.key, body.issueIdOrKey, body.issueKey]) if (k) keys.push(String(k));
    if (String(body.fields?.project?.key || '').toUpperCase() === HUB_ONLY_PROJECT) return true;
  }
  if (keys.some((k) => k.toUpperCase().startsWith(`${HUB_ONLY_PROJECT}-`))) return true;
  // An item named by its number: looked up among the tickets the hub has read.
  const ids = segs.filter((x, i) => /^\d+$/.test(x) && /^(issue|request)$/.test(segs[i - 1] || ''));
  for (const id of ids) {
    const row = await env.DB.prepare('SELECT project_key FROM psc_items WHERE issue_id = ?').bind(id).first().catch(() => null);
    if (row?.project_key === HUB_ONLY_PROJECT) return true;
  }
  return false;
}

// One request to Jira. A change made by someone in the hub is made as them in Jira, once
// they've connected their Jira account, so Jira's history shows who did it. Reading, the
// PSC board's own items, the hub's background work, and anything their own account can't
// do, use the hub's account.
export async function jiraFetch(env, path, init = {}) {
  const method = String(init.method || 'GET').toUpperCase();
  const headers = { ...(init.headers || {}) };
  delete headers.Authorization;
  if (env.JIRA_ACTOR && method !== 'GET' && method !== 'HEAD' && !await hubOnly(env, path, init)) {
    const as = await import('./jiraauth.js').then((A) => A.actorAuth(env)).catch((err) => { console.warn('Jira as the user:', err.message); return null; });
    if (as) {
      const res = await fetch(`https://api.atlassian.com/ex/jira/${as.cloudId}${path}`, { ...init, headers: { ...headers, Authorization: `Bearer ${as.token}` } });
      if (![401, 403, 404].includes(res.status)) return res;
      if (res.status === 401) await as.lost().catch(() => {});
      console.warn(`Jira as ${env.JIRA_ACTOR.email}: ${res.status} on ${method} ${path.split('?')[0]}; done as the hub instead`);
    }
  }
  return fetch(env.JIRA_BASE_URL + path, { ...init, headers: { ...headers, Authorization: authHeader(env) } });
}

// The Admin status is for admins: nobody else is offered a move to it.
export const adminOnlyStatus = (name) => String(name || '').trim().toLowerCase() === 'admin';
// The Admin status is offered to Management only (the hub still steps through it itself where Jira's workflow needs it).
export const statusAllowed = (viewer, name) => !adminOnlyStatus(name) || Boolean(viewer?.groups?.includes('management'));

// ---------- which projects the hub works with ----------
// Customer projects are the ones in the two customer categories. Any project
// outside them (testing, archive, special access) is left out of everything
// the hub lists or searches, except the hub's own working projects below.
export const CUSTOMER_CATEGORIES = ['Promtek UK Customers', 'Promtek SA Customers'];
export const CUSTOMER_CATEGORY_IDS = { uk: '10333', sa: '10300' };
// MES for Condor Dev, PSC for service items, PMB for general tasks and assisting,
// PROMTEKIT and ASSET for IT support, and the ten IMS projects for internal time.
export const HUB_PROJECTS = ['MES', 'PSC', 'PMB', 'PROMTEKIT', 'ASSET',
  'GOALS', 'LEGAL', 'HEALTH', 'COMPLIANCE', 'FINANCE', 'INNOV', 'IS', 'MARKETING', 'SUGGEST', 'QA'];
// Never shown, even if one is ever put in a customer category by mistake.
export const BLOCKED_PROJECTS = ['CSIMS', 'CSIMSB', 'CSIMST', 'ARCHIVE', 'TEST', 'TPB'];
// Left out of every list and search like the others, but an item can still be opened
// by its key, so the hub can be tried out on it.
const TESTING_PROJECTS = ['TEST'];
// Projects deleted or archived in Jira (found by the hub, or added in Admin): left out of
// everything like the blocked ones. Held here so the checks below stay quick; read from
// D1 every few minutes. Never put into JQL, since Jira refuses a search naming a deleted project.
export const RETIRED = new Set();
let retiredAt = 0;
export async function loadRetired(env, { fresh = false } = {}) {
  if (!env?.DB || (!fresh && Date.now() - retiredAt < 5 * 60 * 1000)) return RETIRED;
  try {
    const { results } = await env.DB.prepare('SELECT project_key FROM retired_projects').all();
    RETIRED.clear();
    for (const r of results) RETIRED.add(String(r.project_key).toUpperCase());
    retiredAt = Date.now();
  } catch { retiredAt = Date.now(); /* schema-121 not run yet */ }
  return RETIRED;
}
export const isRetired = (keyOrIssueKey) => RETIRED.has(String(keyOrIssueKey || '').split('-')[0].toUpperCase());
export const blockedForLookup = (key) => (BLOCKED_PROJECTS.includes(key) && !TESTING_PROJECTS.includes(key)) || isRetired(key);

const projectOf = (keyOrIssueKey) => String(keyOrIssueKey || '').split('-')[0].toUpperCase();

// ---------- checking what people send ----------
// Keys go into searches and addresses, so anything else is turned away.
export function badInput(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}
export function issueKeyOf(value) {
  const key = String(value ?? '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{0,19}-\d{1,9}$/.test(key)) throw badInput('That isn\'t a Jira key.');
  return key;
}
export function projectKeyOf(value) {
  const key = String(value ?? '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{0,19}$/.test(key)) throw badInput('That isn\'t a Jira project.');
  return key;
}
// An item or project the hub works with: a customer project or one of the hub's own, never a blocked one.
export async function mustBeHubIssue(env, keyOrProject) {
  if (TESTING_PROJECTS.includes(projectOf(keyOrProject))) return keyOrProject;
  const ok = await projectFilter(env);
  if (!ok(keyOrProject)) throw badInput('The hub doesn\'t work with that project.');
  return keyOrProject;
}
const PROJECT_LIST_MS = 6 * 3600 * 1000;
let listCache = null;

// Every customer project, with its name and region, kept for six hours.
export async function customerProjects(env, { fresh = false } = {}) {
  await loadRetired(env);
  const live = (list) => list.filter((p) => !isRetired(p.key));
  if (!fresh && listCache && Date.now() - listCache.at < PROJECT_LIST_MS) return live(listCache.list);
  if (!fresh && env.DB) {
    const row = await env.DB.prepare("SELECT value FROM sync_state WHERE key = 'customer_projects'").first().catch(() => null);
    const saved = row ? JSON.parse(row.value) : null;
    if (saved && Date.now() - saved.at < PROJECT_LIST_MS) { listCache = saved; return live(saved.list); }
  }
  const list = [];
  for (const [region, categoryId] of Object.entries(CUSTOMER_CATEGORY_IDS)) {
    let startAt = 0;
    for (let page = 0; page < 10; page++) {
      const data = await jira(env, `/rest/api/3/project/search?categoryId=${categoryId}&status=live&orderBy=name&maxResults=50&startAt=${startAt}`);
      for (const p of data.values || []) {
        if (!BLOCKED_PROJECTS.includes(p.key.toUpperCase())) list.push({ key: p.key, name: p.name, region, id: String(p.id) });
      }
      if (data.isLast || !data.values?.length) break;
      startAt += data.values.length;
    }
  }
  listCache = { at: Date.now(), list };
  if (env.DB) {
    await env.DB.prepare(`INSERT INTO sync_state (key, value) VALUES ('customer_projects', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value`).bind(JSON.stringify(listCache)).run().catch(() => {});
  }
  return live(list);
}

// A test for whether an issue or project key is one the hub works with.
export async function projectFilter(env) {
  let keys = null;
  try { keys = new Set((await customerProjects(env)).map((p) => p.key.toUpperCase())); } catch { /* fall back to the blocked list */ }
  return (keyOrIssueKey) => {
    const k = projectOf(keyOrIssueKey);
    if (BLOCKED_PROJECTS.includes(k) || RETIRED.has(k)) return false;
    if (HUB_PROJECTS.includes(k)) return true;
    return keys ? keys.has(k) : true;
  };
}

// Searches for particular keys, ids or children are left as they are; anything
// broader only looks in customer and hub projects. If Jira ever rejects the
// clause (a hub project renamed, say), results are filtered instead.
let scopeInJql = true;
const targeted = (jql) => /^(key|id|issuekey|parent)\s*(=|in\b)/i.test(String(jql).trim());

export function scopeJql(jql) {
  const text = String(jql).trim();
  if (!scopeInJql || targeted(text)) return text;
  const at = text.search(/\bORDER\s+BY\b/i);
  const where = (at < 0 ? text : text.slice(0, at)).trim();
  const order = at < 0 ? '' : ` ${text.slice(at)}`;
  // Keys are quoted: some, such as IS, are also words JQL keeps for itself.
  const q = (xs) => xs.map((x) => `"${x}"`).join(', ');
  const scope = `(category in (${q(CUSTOMER_CATEGORIES)}) OR project in (${q(HUB_PROJECTS)}))`
    + ` AND project not in (${q(BLOCKED_PROJECTS)})`;
  return where ? `${scope} AND (${where})${order}` : `${scope}${order}`;
}

// One page of a search, keeping to the projects above either way.
export async function searchPage(env, call, jql, params) {
  const run = (q) => call(`/rest/api/3/search/jql?${new URLSearchParams({ ...params, jql: q })}`);
  await loadRetired(env);
  let data;
  let scoped = scopeInJql && !targeted(jql);
  try {
    data = await run(scopeJql(jql));
  } catch (err) {
    // Any problem with the scoped search: try it as written, so one bad clause never stops the hub.
    if (!scoped || err.status !== 400) throw err;
    data = await run(String(jql).trim());      // if this fails too, the search itself is wrong, and that error is the one to see
    console.warn('Project scope rejected by Jira, filtering results instead:', err.message);
    scopeInJql = false; scoped = false;
  }
  if (!targeted(jql)) {
    // The JQL clause already did this when it worked; checking again costs nothing once the list is held.
    const ok = scoped ? (key) => !BLOCKED_PROJECTS.includes(projectOf(key)) && !RETIRED.has(projectOf(key)) : await projectFilter(env);
    data.issues = (data.issues || []).filter((i) => ok(i.key));
  } else {
    // Lookups by key or parent never return a blocked project's items either (TEST aside, for trying things out).
    data.issues = (data.issues || []).filter((i) => !blockedForLookup(projectOf(i.key)));
  }
  return data;
}

// Items by key, as Jira has them now: those deleted come back as missing rather than failing the lot
// (a search for a deleted key refuses the whole search). 100 at a time.
export async function fetchMany(env, keys, fields, call = (path, init) => jira(env, path, init)) {
  const found = new Map();
  const missing = new Set();
  const list = [...new Set(keys.filter(Boolean))];
  for (let i = 0; i < list.length; i += 100) {
    const part = list.slice(i, i + 100);
    const r = await call('/rest/api/3/issue/bulkfetch', { method: 'POST', body: JSON.stringify({ issueIdsOrKeys: part, fields }) });
    for (const issue of r?.issues || []) found.set(issue.key, issue);
    // Asked for by key, found under another (moved project): kept under the key asked for too.
    for (const issue of r?.issues || []) if (!part.includes(issue.key) && part.includes(issue.id)) found.set(issue.id, issue);
    for (const k of part) if (!found.has(k)) missing.add(k);
  }
  return { found, missing };
}

export async function searchJql(env, jql, fields, { limit = Infinity, pageSize = 100 } = {}) {
  const issues = [];
  let token = null;
  let pages = 0;
  do {
    const params = { fields: fields.join(','), maxResults: String(Math.min(pageSize, limit - issues.length)) };
    if (token) params.nextPageToken = token;
    const data = await searchPage(env, (path) => jira(env, path), jql, params);
    issues.push(...(data.issues || []));
    token = data.nextPageToken || null;
    pages++;
  } while (token && pages < 50 && issues.length < limit);
  return issues.slice(0, limit === Infinity ? undefined : limit);
}

export async function getIssue(env, idOrKey, fields) {
  try {
    return await jira(env, `/rest/api/3/issue/${idOrKey}?fields=${encodeURIComponent(fields.join(','))}`);
  } catch (err) {
    if (err.status === 404 || err.status === 403) return null;
    throw err;
  }
}

export async function findFieldId(env, name) {
  const fields = await jira(env, '/rest/api/3/field');
  const match = fields.find((f) => (f.name || '').toLowerCase() === name.toLowerCase());
  return match ? match.id : null;
}

// Finds the Atlassian account that belongs to a Google sign-in email.
export async function findAccountIdByEmail(env, email) {
  const users = await jira(env, `/rest/api/3/user/search?query=${encodeURIComponent(email)}`);
  const people = (users || []).filter((u) => u.accountType === 'atlassian');
  const exact = people.filter((u) => (u.emailAddress || '').toLowerCase() === email);
  if (exact.length === 1) return exact[0].accountId;
  if (people.length === 1) return people[0].accountId;
  return null;
}
