// Promtek Hub Worker: serves the web app and the /api routes, and runs the
// scheduled Tempo sync.
import { getUser, allowedEmail, allowedDomains } from './auth.js';
import { findAccountIdByEmail, loadRetired } from './jira.js';
import { progressFor } from './progression.js';
import * as Elo from './elo.js';
import * as Disputes from './disputes.js';
import * as Modifiers from './modifiers.js';
import * as Quotes from './quotes.js';
import * as Audit from './audit.js';
import { access, canTile, loadAccessConfig, saveAccessConfig, rulesFrom, cleanRule, defaultTileRule, defaultPermissionRule, groupsOf, teamsOf, leadOf, TILES, PERMISSIONS, GROUPS, TEAMS as ALL_TEAMS, onlyCountry, countryOf, COUNTRY_TILES } from './permissions.js';
import * as OrgDocs from './orgdocs.js';
import { getState, setState, ledgerChanged, ledgerStamp, remembered, pollRecent, runScheduled, londonDate, snapshotWeek, sendAlerts, sendRaisedSince, backdateRate, reconcileUser } from './sync.js';
import { teamWeeks, engineerReport, leaderboard, eloReport, exportCsv } from './reports.js';
import * as Pow from './pow.js';
import * as It from './itsupport.js';
import * as Vehicles from './vehicles.js';
import * as Calls from './calls.js';
import * as Shop from './shop.js';
import * as Obs from './obsolescence.js';
import * as Org from './org.js';
import * as People from './people.js';
import * as Home from './home.js';
import * as JiraAuth from './jiraauth.js';
import * as Tablet from './tablet.js';
import * as Eotq from './eotq.js';
import { workDaysOf, weekHoursOf } from './hours.js';
import { browse, shortcuts, search, stageHint, createWorklog, createPsc, flagMissingStage, setFavourite, itemsByKey, dayLogs, updateWorklog, deleteWorklog, nextStatus, moveAfterLog } from './logging.js';
import { metered, addReads, readsReport, queryName, readOnly, utcMonth as utcMonthOfUsage } from './d1-meter.js';
import { scanCompleted, scanCategories, backfillStep, startBackfill, quotingSummary, backfillStatus, stageLibrary, difficultyAnalysis, recomputeStages } from './jobs.js';

const ROLES = ['engineer', 'lead', 'admin'];

const rowOf = (env, table, key, id) => (id ? env.DB.prepare(`SELECT * FROM ${table} WHERE ${key} = ?`).bind(id).first() : null);

// Employee changes are logged, and checked against the chart for its next version.
async function auditedPerson(env, user, id, action, run) {
  const before = await rowOf(env, 'employees', 'account_id', id);
  const result = await run();
  const after = await rowOf(env, 'employees', 'account_id', result?.accountId || id);
  const changes = Audit.diff('employees', before, after);
  // Managers are stored by account ID; the log shows who they are.
  for (const c of changes.filter((x) => x.field === 'manager_id')) {
    c.before = (await rowOf(env, 'employees', 'account_id', before?.manager_id))?.name || c.before;
    c.after = (await rowOf(env, 'employees', 'account_id', after?.manager_id))?.name || c.after;
  }
  if (changes.length || !after) {
    await Audit.record(env, user, { area: 'Employees', action: action(before, after), subjectType: 'employee',
      subjectId: after?.account_id || id, label: after?.name || before?.name, changes });
  }
  await OrgDocs.track(env, user, before, after);
  return result;
}

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
  });

// Changes only come from the hub's own pages. A page on another site can't make a
// signed-in person's browser send one, even though their sign-in cookie would go with it.
function fromAnotherSite(request, url) {
  if (request.method === 'GET' || request.method === 'HEAD') return false;
  const site = request.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') return true;
  const origin = request.headers.get('origin');
  return Boolean(origin && origin !== url.origin);
}

// Rows read by each page, kept in memory and saved about once a minute, so the
// count costs almost nothing. Counts from other copies of the Worker add up too.
const pageReads = {};
const pageWrites = {};
const pageQueries = {};
let pageReadsSaved = Date.now();
const pageName = (method, pathname) => `${method} ${pathname.replace(/\/[A-Z]+-\d+/g, '/KEY').replace(/\/\d+(?=\/|$)/g, '/ID')}`;

async function savePageReads(rawEnv) {
  const counts = { ...pageReads };
  const writes = { ...pageWrites };
  const queries = { ...pageQueries };
  for (const k of Object.keys(pageReads)) delete pageReads[k];
  for (const k of Object.keys(pageWrites)) delete pageWrites[k];
  for (const k of Object.keys(pageQueries)) delete pageQueries[k];
  pageReadsSaved = Date.now();
  try { await addReads(rawEnv, 'd1_reads_web', counts, { queries, writes }); } catch (err) { console.warn('Read count not saved:', err.message); }
}

const escHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function connectPage(message, ok) {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Jira account</title></head>
<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1rem;color:#1b2a35;background:#f4f7f9">
<h1 style="font-size:1.4rem">${ok ? 'Connected' : 'Not connected'}</h1><p>${escHtml(message)}</p>
<p><a href="${ok ? '/#/' : '/?jira-skip=1#/'}" style="color:#0b6aa6;font-weight:600">Back to the hub</a>${ok ? '' : ' · <a href="/api/jira-connect/start" style="color:#0b6aa6;font-weight:600">Try again</a>'}</p></body></html>`,
  { status: ok ? 200 : 400, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" } });
}

export default {
  async fetch(request, rawEnv, ctx) {
    const url = new URL(request.url);
    // A link from a Jira ticket straight to its estimate. Signing in keeps the path,
    // so it goes on to the page once someone has signed in.
    const estimate = /^\/estimate\/([A-Za-z][A-Za-z0-9]*-\d+)\/?$/.exec(url.pathname);
    if (estimate) return Response.redirect(`${url.origin}/#/condor?estimate=${estimate[1].toUpperCase()}`, 302);
    // Quoter's webhook: it can't sign in, so its deliveries are checked by their hash instead.
    // Cloudflare Access needs a Bypass rule for this one path (SETUP.md, Part 21).
    if (url.pathname === '/hooks/quoter') return (await import('./quotestatus.js')).webhook(request, rawEnv, ctx);
    // Customer portals: no sign-in, the secret link is checked instead. Access lets /c/ through (SETUP.md, Part 25).
    if (url.pathname.startsWith('/c/')) return (await import('./portal-web.js')).handle(request, rawEnv, ctx, url);
    if (!url.pathname.startsWith('/api/')) return rawEnv.ASSETS.fetch(request);

    if (fromAnotherSite(request, url)) return json({ error: 'That request didn\'t come from the hub.' }, 403);

    const name = pageName(request.method, url.pathname);
    const env = { ...rawEnv, waitUntil: (p) => ctx.waitUntil(p), DB: metered(rawEnv.DB, (rows, sql, written) => {
      if (rows) {
        pageReads[name] = (pageReads[name] || 0) + rows;
        const q = `${name}: ${queryName(sql)}`;
        pageQueries[q] = (pageQueries[q] || 0) + rows;
      }
      if (written) pageWrites[name] = (pageWrites[name] || 0) + written;
    }) };
    if (Date.now() - pageReadsSaved > 60_000 && (Object.keys(pageReads).length || Object.keys(pageWrites).length)) ctx.waitUntil(savePageReads(rawEnv));

    const user = await getUser(request, env);
    if (!user) return json({ error: 'Sign in with your Promtek Google account to continue.' }, 401);
    const startedAt = new Date(Date.now() - 2000).toISOString();

    try {
      let real;
      if (Tablet.isTablet(env, user.email)) {
        // The shared tablet: whoever has tapped their name and PIN, until they switch or leave it.
        const p = url.pathname;
        const withCookie = (body, cookie) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'set-cookie': cookie } });
        if (p === '/api/tablet/people' && request.method === 'GET') return json(await Tablet.people(env));
        if (p === '/api/tablet/unlock' && request.method === 'POST') {
          const r = await Tablet.unlock(env, await request.json().catch(() => ({})));
          await Audit.record(env, { email: user.email, employee: { name: r.name } }, { area: 'Hub', action: 'started using the shared tablet', subjectType: 'tablet', subjectId: user.email, label: r.name }).catch(() => {});
          return withCookie({ ok: true, name: r.name }, r.cookie);
        }
        if (p === '/api/tablet/lock' && request.method === 'POST') { await Tablet.lock(env, request); return withCookie({ ok: true }, Tablet.clearCookie()); }
        // The same account on the workshop PC: the stock board and the label printer's queue, with nobody signed in.
        if (p.startsWith('/api/station/') && request.headers.get('x-hub-station') === '1') return json(await (await import('./station.js')).route(env, request, url));
        // The station's Stock, used as whoever chose their name on it: their own stock rights, never admin.
        if (p.startsWith('/api/stock/') && request.headers.get('x-hub-station') === '1') {
          const as = request.headers.get('x-hub-as');
          const who = as ? await tabletViewer(env, as) : null;
          if (!who) return json({ error: 'Choose who you are on the workshop station first.', stationWho: true }, 401);
          return await route(request, env, url, { ...who, station: true });
        }
        const session = await Tablet.sessionOf(env, request);
        real = session ? await tabletViewer(env, session.accountId) : null;
        if (!real) {
          const locked = { error: 'Tap your name on the tablet to carry on.', tabletLocked: true, tablet: { locked: true, idleMinutes: Tablet.idleMinutes(env) } };
          return p === '/api/me' ? json(locked) : json(locked, 401);
        }
        if (p === '/api/tablet/ping') return json({ ok: true });
        if (Tablet.blocked(p)) return json({ error: 'That isn\'t available on the shared tablet. Use your own sign-in for it.' }, 403);
        const acting = JiraAuth.configured(env) && JiraAuth.actsAsUser(request.method, p)
          ? { ...env, JIRA_ACTOR: { accountId: real.accountId, email: real.email } } : env;
        return await route(request, acting, url, real);
      }
      real = await resolveViewer(env, user);
      // Developers can look at the hub as someone else sees it. Nothing can be changed while they do.
      if (url.pathname.startsWith('/api/dev/')) return await devRoute(request, env, url, real);
      const as = real.can?.developer ? viewAsCookie(request) : null;
      if (as) {
        const viewer = await viewAs(env, real, as);
        const helper = remoteHelper(env, real);
        if (viewer) viewer.viewingAs = { ...viewer.viewingAs, canEdit: helper, editing: helper && viewAsEditing(request) };
        if (viewer?.viewingAs.editing) {
          // Owen, helping: changes go through as them, each noted in the audit log as made by him.
          viewer.helpedBy = { name: real.employee?.name || real.email, email: real.email };
          // Their display (comfortable or compact) and their tile layout can be set for them; their other preferences are theirs.
          if (!['GET', 'HEAD'].includes(request.method) && url.pathname.startsWith('/api/prefs/') && !['/api/prefs/display', '/api/prefs/tiles'].includes(url.pathname)) return json({ ok: true });
          if (['/api/tablet/pin'].includes(url.pathname) || url.pathname.startsWith('/api/jira-connect')) return json({ error: 'That has to be done by them, from their own sign-in.' }, 403);
          // In Jira the change is Owen's, not theirs.
          const acting = !['GET', 'HEAD'].includes(request.method) && real.accountId && JiraAuth.configured(env) && JiraAuth.actsAsUser(request.method, url.pathname)
            ? { ...env, JIRA_ACTOR: { accountId: real.accountId, email: real.email } } : env;
          return await route(request, acting, url, viewer);
        }
        if (viewer) {
          // Guides marked as seen and tile layouts are theirs; those are let go quietly.
          if (!['GET', 'HEAD'].includes(request.method) && url.pathname.startsWith('/api/prefs/')) return json({ ok: true });
          // Checking their week against Tempo only brings the hub in line with Tempo, so it's allowed.
          if (request.method === 'POST' && url.pathname === '/api/time/recheck') return await route(request, { ...env, DB: readOnly(env.DB), RAW_DB: env.DB }, url, viewer);
          if (!['GET', 'HEAD'].includes(request.method)) {
            return json({ error: `You're viewing the hub as ${viewer.viewingAs.name}, so nothing can be changed. Stop viewing as them to make changes.` }, 403);
          }
          return await route(request, { ...env, DB: readOnly(env.DB), RAW_DB: env.DB }, url, viewer);
        }
      }
      // Connecting their own Jira account: there and back from Atlassian, as pages.
      if (url.pathname === '/api/jira-connect/start' && request.method === 'GET') {
        try { return Response.redirect(await JiraAuth.start(env, real, url.origin), 302); } catch (err) { return connectPage(err.message, false); }
      }
      if (url.pathname === '/api/jira-connect/callback' && request.method === 'GET') {
        try {
          await JiraAuth.finish(env, real, url.origin, { code: url.searchParams.get('code'), state: url.searchParams.get('state'), error: url.searchParams.get('error') });
          return connectPage('Your Jira account is connected. Changes you make in the hub now show as you in Jira.', true);
        } catch (err) { return connectPage(err.message, false); }
      }
      if (url.pathname === '/api/jira-connect/status' && request.method === 'GET') return json(await JiraAuth.status(env, real));
      if (url.pathname === '/api/jira-connect/disconnect' && request.method === 'POST') return json(await JiraAuth.disconnect(env, real));
      // Changes someone makes are made in Jira as them, once they've connected their account.
      const acting = real.accountId && JiraAuth.configured(env) && JiraAuth.actsAsUser(request.method, url.pathname)
        ? { ...env, JIRA_ACTOR: { accountId: real.accountId, email: real.email } } : env;
      return await route(request, acting, url, real);
    } catch (err) {
      console.error(err);
      return json({ error: err.message }, err.status || 500);
    } finally {
      // Emails a change has just raised (a reminder, a request, a notification) go now, after the reply.
      if (!['GET', 'HEAD'].includes(request.method)) ctx.waitUntil(sendRaisedSince(env, startedAt).catch((err) => console.warn('Sending alerts:', err.message)));
    }
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(runScheduled(env));
  },
};

// Involving someone from the other country in one PSC item or job, noted in the audit log.
async function involveRoute(env, user, C, action, input) {
  if (!canTile(user, input.kind === 'psc' ? 'psc' : 'jobs')) { const err = new Error('That tile isn\'t open to you.'); err.status = 403; throw err; }
  const r = await C[action](env, user, input);
  if (action !== 'involvement') {
    const { results } = await env.DB.prepare('SELECT name FROM employees WHERE account_id = ?').bind(String(input.accountId || '')).all();
    await Audit.record(env, user, { area: input.kind === 'psc' ? 'PSC' : 'Jobs', action: action === 'involve' ? 'Involved someone from the other country' : 'Stopped involving someone from the other country',
      subjectType: 'issue', subjectId: input.key, label: `${input.key}: ${results[0]?.name || input.accountId}` });
  }
  return r;
}

// Combines the signed-in identity with the role stored against their profile.
// The emails in ADMIN_EMAILS are always admins, so you can't lock yourself out.
// Someone using the shared tablet: themselves, without admin rights (those need their own sign-in).
async function tabletViewer(env, accountId) {
  const emp = await env.DB.prepare('SELECT email FROM employees WHERE account_id = ? AND active = 1').bind(accountId).first().catch(() => null);
  if (!emp?.email) return null;
  const v = await resolveViewer(env, { email: String(emp.email).toLowerCase(), isAdmin: false });
  if (!v.employee) return null;
  return { ...v, isAdmin: false, can: { ...(v.can || {}), admin: false, developer: false }, tiles: { ...(v.tiles || {}), admin: false }, tablet: true };
}

async function resolveViewer(env, user) {
  const [emp, config] = await Promise.all([findEmployee(env, user.email), loadAccessConfig(env)]);
  return { ...user, employee: emp, accountId: emp?.account_id || null, ...access(emp, { fallbackAdmin: user.isAdmin, config }) };
}

// ---------- viewing as someone else ----------

const VIEW_AS_COOKIE = 'hub_view_as';
// Changing things while viewing as someone, to help them: only the people named here (Owen to begin with).
const VIEW_AS_EDIT_COOKIE = 'hub_view_as_edit';
const remoteHelper = (env, real) => String(env.REMOTE_HELP_EMAILS || 'owen.hume@promtek.com').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean).includes(String(real?.email || '').toLowerCase());
const viewAsEditing = (request) => /(?:^|;\s*)hub_view_as_edit=1(?:;|$)/.test(request.headers.get('cookie') || '');
function viewAsCookie(request) {
  const m = (request.headers.get('cookie') || '').match(new RegExp(`(?:^|;\\s*)${VIEW_AS_COOKIE}=([^;]+)`));
  const v = m ? decodeURIComponent(m[1]) : '';
  return /^[\w:-]{3,80}$/.test(v) ? v : null;
}
async function viewAs(env, real, accountId) {
  const emp = await env.DB.prepare('SELECT * FROM employees WHERE account_id = ? AND active = 1').bind(accountId).first();
  if (!emp || emp.account_id === real.accountId) return null;
  const admins = (env.ADMIN_EMAILS || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  const isAdmin = Boolean(emp.email && admins.includes(String(emp.email).toLowerCase()));
  return {
    email: emp.email || '', isAdmin, employee: emp, accountId: emp.account_id, ...access(emp, { fallbackAdmin: isAdmin, config: await loadAccessConfig(env) }),
    viewingAs: { name: emp.name, email: emp.email || null }, realEmail: real.email,
  };
}
async function devRoute(request, env, url, real) {
  if (!real.can?.developer) return json({ error: 'That is for developers.' }, 403);
  if (request.method === 'GET' && url.pathname === '/api/dev/people') {
    const { results } = await env.DB.prepare("SELECT account_id, name, email, groups, teams, role, team, lead_of FROM employees WHERE active = 1 AND account_id NOT LIKE 'pending-%' ORDER BY name").all();
    return json({ people: results.filter((e) => e.account_id !== real.accountId).map((e) => {
      const a = access(e);
      return { id: e.account_id, name: e.name, email: e.email, teams: a.teams, groups: a.groups, leads: a.leads };
    }) });
  }
  if (request.method === 'POST' && url.pathname === '/api/dev/view-as') {
    const body = await request.json().catch(() => ({}));
    const id = body.accountId ? String(body.accountId) : null;
    let name = null;
    if (id) {
      const emp = await env.DB.prepare('SELECT name FROM employees WHERE account_id = ? AND active = 1').bind(id).first();
      if (!emp || !/^[\w:-]{3,80}$/.test(id)) return json({ error: 'That person isn\'t in the hub.' }, 400);
      name = emp.name;
      await Audit.record(env, real, { area: 'Developer', action: 'Viewed the hub as someone else', subjectType: 'employee', subjectId: id, label: name });
    }
    const cookie = id
      ? `${VIEW_AS_COOKIE}=${encodeURIComponent(id)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=28800`
      : `${VIEW_AS_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
    // A new person, or stopping, always starts with changes off.
    const headers = new Headers({ 'content-type': 'application/json', 'cache-control': 'no-store' });
    headers.append('set-cookie', cookie);
    headers.append('set-cookie', `${VIEW_AS_EDIT_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`);
    return new Response(JSON.stringify({ ok: true, name }), { headers });
  }
  // Letting changes through while viewing as someone, to fix things for them.
  if (request.method === 'POST' && url.pathname === '/api/dev/view-as-edit') {
    if (!remoteHelper(env, real)) return json({ error: 'Only Owen can make changes while viewing as someone.' }, 403);
    const as = viewAsCookie(request);
    if (!as) return json({ error: 'View the hub as someone first.' }, 400);
    const body = await request.json().catch(() => ({}));
    const on = Boolean(body.on);
    const emp = await env.DB.prepare('SELECT name FROM employees WHERE account_id = ?').bind(as).first();
    await Audit.record(env, real, { area: 'Developer', action: on ? 'Started making changes as someone else, to help them' : 'Stopped making changes as someone else', subjectType: 'employee', subjectId: as, label: emp?.name || as });
    return new Response(JSON.stringify({ ok: true, on }), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store',
      'set-cookie': on ? `${VIEW_AS_EDIT_COOKIE}=1; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=3600` : `${VIEW_AS_EDIT_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0` } });
  }
  return json({ error: 'Not found' }, 404);
}

// The requests that belong to one tile alone.
const TILE_APIS = {
  condor: ['/api/mes/'], jobs: ['/api/jobs', '/api/approvals'], obsolescence: ['/api/obs/'], pow: ['/api/pow/'], coshh: ['/api/coshh'], customers: ['/api/customers'], it: ['/api/it/'], assets: ['/api/assets/'], content: ['/api/content/'], trainingdocs: ['/api/trainingdocs/'],
  requests: ['/api/requests'], feedback: ['/api/feedback'], stock: ['/api/stock'], performance: ['/api/performance/'], vehicles: ['/api/vehicles'], eotq: ['/api/eotq'], nearmiss: ['/api/nearmiss'],
};

// Developers can reach the hub's technical side of Admin, and nothing else there.
const DEVELOPER_ADMIN = new Set(['/api/admin/overview', '/api/admin/reads', '/api/admin/sync-now', '/api/admin/bitbucket', '/api/admin/bitbucket-test',
  '/api/admin/bitbucket-poll', '/api/admin/bitbucket-reread', '/api/admin/org-order', '/api/admin/bitbucket-link', '/api/admin/send-alerts', '/api/admin/test-8x8',
  '/api/admin/jira-queue', '/api/admin/jira-queue/act']);

async function route(request, env, url, user) {
  const { pathname } = url;
  const method = request.method;
  await loadRetired(env);
  // A tile someone can't open: its own requests are refused too, not just the tile hidden.
  // Tiles with their own checks inside (PSC, contracts, WIP and so on) aren't listed here.
  for (const [tile, prefixes] of Object.entries(TILE_APIS)) {
    if (prefixes.some((x) => pathname.startsWith(x)) && !canTile(user, tile)) {
      return json({ error: `${TILES[tile].name} isn't open to you.` }, 403);
    }
  }

  if (method === 'GET' && pathname === '/api/tablet/pin') return json(await Tablet.pinState(env, user));
  if (method === 'POST' && pathname === '/api/tablet/pin') return json(await Tablet.setPin(env, user, await request.json().catch(() => ({}))));
  if (method === 'GET' && pathname === '/api/me') {
    try { await (await import('./usage.js')).seen(env, user); } catch (err) { console.warn('Last seen not kept:', err.message); }
    // The hub's own address, for links it puts in Jira.
    if (url.hostname.includes('.') && !/^127\./.test(url.hostname)) {
      try { if ((await getState(env, 'hub_origin')) !== url.origin) await setState(env, 'hub_origin', url.origin); } catch { /* next time */ }
    }
    return json(await getMe(env, user));
  }
  if (method === 'POST' && pathname === '/api/prefs/usage') {
    const body = await request.json().catch(() => ({}));
    try { return json(await (await import('./usage.js')).record(env, user, body.page)); } catch { return json({ ok: true }); }
  }

  if (method === 'GET' && pathname === '/api/time') return json(await getTime(env, user, url));
  if (method === 'POST' && pathname === '/api/time/recheck') return json(await recheckWeek(env, user, await request.json().catch(() => ({}))));
  if (method === 'GET' && pathname === '/api/toil') return json(await (await import('./toil.js')).mine(env, user));

  if (method === 'POST' && pathname === '/api/sync') {
    try {
      return json(await pollRecent(env));
    } catch (err) {
      return json({ error: `Couldn't reach Tempo just now: ${err.message}` }, 502);
    }
  }

  if (pathname.startsWith('/api/log/')) {
    const body = method === 'POST' ? await request.json().catch(() => ({})) : {};
    if (method === 'GET' && pathname === '/api/log/browse') return json(await browse(env, url.searchParams.get('node') || 'root'));
    if (method === 'GET' && pathname === '/api/log/shortcuts') {
      return json(user.accountId ? await shortcuts(env, user.accountId, user.accountId || user.email) : { recent: [], favourites: [], assigned: [] });
    }
    if (method === 'GET' && pathname === '/api/log/search') return json(await search(env, url.searchParams.get('q')));
    if (method === 'GET' && pathname === '/api/log/hint') return json(await stageHint(env, url.searchParams.get('issueKey')) || {});
    if (method === 'GET' && pathname === '/api/log/bonus') return json(await (await import('./xprates.js')).bonusItems(env));
    if (method === 'GET' && pathname === '/api/log/keys') return json(await itemsByKey(env, url.searchParams.get('keys')));
    if (method === 'GET' && pathname === '/api/log/day') return json(await dayLogs(env, user, url.searchParams.get('date')));
    if (method === 'GET' && pathname === '/api/log/next') return json(await nextStatus(env, url.searchParams.get('issueId'), user));
    if (method === 'POST' && pathname === '/api/log/worklog') {
      const result = await createWorklog(env, user, body);
      try { await pollRecent(env, { force: true }); } catch (err) { console.warn('Post-log sync failed:', err.message); }
      // The time is in; moving the item on is a second step that can fail on its own.
      if (body.transitionId) {
        try { result.moved = await moveAfterLog(env, user, { issueId: body.issueId, transitionId: body.transitionId }); }
        catch (err) { result.moveError = err.message; }
      }
      return json(result);
    }
    if (method === 'POST' && pathname === '/api/log/worklog-edit') return json(await updateWorklog(env, user, body));
    if (method === 'GET' && pathname === '/api/log/modifiers') return json({ modifiers: (await import('./xp-modifiers.js')).offeredList() });
    if (method === 'POST' && pathname === '/api/log/bonus-decide') return json(await (await import('./xp-modifiers.js')).decide(env, user, body));
    if (method === 'POST' && pathname === '/api/log/worklog-delete') return json(await deleteWorklog(env, user, body.worklogId));
    if (method === 'POST' && pathname === '/api/log/psc') return json(await createPsc(env, user, body));
    if (method === 'POST' && pathname === '/api/log/flag-stage') return json(await flagMissingStage(env, user, body));
  }

  if (method === 'POST' && pathname === '/api/prefs/favourites') {
    const body = await request.json().catch(() => ({}));
    return json(await setFavourite(env, user.accountId || user.email, body));
  }

  if (method === 'GET' && pathname === '/api/prefs/tiles') {
    // Folders came later; until schema-056 adds them, the order and hidden tiles still load.
    const row = await env.DB.prepare('SELECT tile_order, hidden_tiles, tile_folders FROM user_prefs WHERE account_id = ?').bind(user.accountId || user.email).first()
      .catch(() => env.DB.prepare('SELECT tile_order, hidden_tiles FROM user_prefs WHERE account_id = ?').bind(user.accountId || user.email).first());
    const parse = (v, d) => { try { return v ? JSON.parse(v) : d; } catch { return d; } };
    return json({ order: parse(row?.tile_order, null), hidden: parse(row?.hidden_tiles, []), folders: parse(row?.tile_folders, []) });
  }
  if (method === 'POST' && pathname === '/api/prefs/tiles') {
    const body = await request.json().catch(() => ({}));
    // Each person's own layout: tile ids, and folders of them with a name.
    const id = (v) => String(v || '').slice(0, 60);
    const order = (Array.isArray(body.order) ? body.order : []).map(id).filter(Boolean).slice(0, 200);
    const hidden = (Array.isArray(body.hidden) ? body.hidden : []).map(id).filter(Boolean).slice(0, 200);
    const folders = (Array.isArray(body.folders) ? body.folders : []).slice(0, 40).map((f) => ({
      id: id(f?.id).replace(/[^\w-]/g, ''), name: String(f?.name || 'Folder').trim().slice(0, 40) || 'Folder',
      tiles: [...new Set((Array.isArray(f?.tiles) ? f.tiles : []).map(id).filter(Boolean))].slice(0, 60),
    })).filter((f) => f.id && f.tiles.length);
    const who = user.accountId || user.email, now = new Date().toISOString();
    try {
      await env.DB.prepare(
        `INSERT INTO user_prefs (account_id, tile_order, hidden_tiles, tile_folders, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(account_id) DO UPDATE SET tile_order = excluded.tile_order, hidden_tiles = excluded.hidden_tiles,
           tile_folders = excluded.tile_folders, updated_at = excluded.updated_at`
      ).bind(who, JSON.stringify(order), JSON.stringify(hidden), JSON.stringify(folders), now).run();
    } catch {
      await env.DB.prepare(
        `INSERT INTO user_prefs (account_id, tile_order, hidden_tiles, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(account_id) DO UPDATE SET tile_order = excluded.tile_order, hidden_tiles = excluded.hidden_tiles, updated_at = excluded.updated_at`
      ).bind(who, JSON.stringify(order), JSON.stringify(hidden), now).run();
      return json({ ok: true, folders: false });
    }
    return json({ ok: true });
  }

  // Which guides this person has seen, so each runs once wherever they sign in.
  // How the hub is laid out for them: comfortable (as everyone has it) or compact (tight rows, like a spreadsheet).
  if (method === 'GET' && pathname === '/api/prefs/display') {
    const row = await env.DB.prepare('SELECT density FROM user_prefs WHERE account_id = ?').bind(user.accountId || user.email).first().catch(() => null);
    return json({ density: row?.density === 'compact' ? 'compact' : 'comfortable' });
  }
  if (method === 'POST' && pathname === '/api/prefs/display') {
    const body = await request.json().catch(() => ({}));
    const density = body.density === 'compact' ? 'compact' : 'comfortable';
    await env.DB.prepare(
      `INSERT INTO user_prefs (account_id, density, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(account_id) DO UPDATE SET density = excluded.density, updated_at = excluded.updated_at`
    ).bind(user.accountId || user.email, density, new Date().toISOString()).run();
    return json({ density });
  }
  if (method === 'GET' && pathname === '/api/prefs/tours') {
    const row = await env.DB.prepare('SELECT tours_seen FROM user_prefs WHERE account_id = ?').bind(user.accountId || user.email).first();
    return json({ seen: row?.tours_seen ? JSON.parse(row.tours_seen) : [] });
  }
  if (method === 'POST' && pathname === '/api/prefs/tours') {
    const body = await request.json().catch(() => ({}));
    const seen = [...new Set((Array.isArray(body.seen) ? body.seen : []).map((x) => String(x).slice(0, 40)))].slice(0, 100);
    await env.DB.prepare(
      `INSERT INTO user_prefs (account_id, tours_seen, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(account_id) DO UPDATE SET tours_seen = excluded.tours_seen, updated_at = excluded.updated_at`
    ).bind(user.accountId || user.email, JSON.stringify(seen), new Date().toISOString()).run();
    return json({ ok: true });
  }

  if (method === 'GET' && pathname === '/api/org') {
    const latest = await OrgDocs.current(env);
    return json({ ...(await Org.chart(env)), document: { reference: latest.reference, issuedAt: latest.issued_at } });
  }

  if (pathname.startsWith('/api/obs')) {
    const body = method === 'POST' ? await request.json().catch(() => ({})) : {};
    const sales = user.can.quotes || user.inTeam('Sales');

    if (method === 'GET' && pathname === '/api/obs/config') {
      return json({ sections: Obs.SECTIONS, cardTypes: Obs.CARD_TYPES, conditions: Obs.CONDITIONS, uniqueFields: Obs.UNIQUE_FIELDS, sales });
    }
    if (method === 'GET' && pathname === '/api/obs/library') return json(await Obs.library(env, url.searchParams.get('kind')));
    if (method === 'GET' && pathname === '/api/obs/reports') return json(await Obs.listReports(env));
    if (method === 'GET' && pathname === '/api/obs/surveys') return json(await Obs.listSurveys(env, user, { all: url.searchParams.get('all') === '1' }));
    if (method === 'GET' && pathname === '/api/obs/survey') return json(await Obs.getSurvey(env, user, url.searchParams.get('id')));
    if (method === 'GET' && pathname === '/api/obs/pdf') {
      const { bytes, filename } = await Obs.renderPdf(env, user, url.searchParams.get('id'));
      return new Response(bytes, {
        headers: {
          'content-type': 'application/pdf',
          'content-disposition': `inline; filename="${filename}"`,
          'cache-control': 'no-store',
        },
      });
    }
    if (method === 'GET' && pathname === '/api/obs/sales') {
      if (!sales) return json({ error: 'The sales review is for the sales team.' }, 403);
      return json(await Obs.salesQueue(env));
    }
    if (method === 'POST' && pathname === '/api/obs/draft') return json(await Obs.saveSurvey(env, user, body));
    if (method === 'POST' && pathname === '/api/obs/submit') return json(await Obs.submitSurvey(env, user, body));
    if (method === 'POST' && pathname === '/api/obs/delete') return json(await Obs.deleteSurvey(env, user, body.id));
    if (method === 'POST' && pathname === '/api/obs/quote') {
      if (!sales) return json({ error: 'Only the sales team can decide on quotes.' }, 403);
      return json(await Obs.quoteDecision(env, user, body));
    }
  }

  if (pathname.startsWith('/api/shop')) {
    // Demonstration only: admins can look, and nothing here spends anything.
    if (!canTile(user, 'shop')) return json({ error: 'The shop is still being worked on.' }, 403);
    const totals = user.accountId
      ? await env.DB.prepare('SELECT COALESCE(SUM(xp), 0) AS xp FROM xp_ledger WHERE account_id = ?').bind(user.accountId).first()
      : { xp: 0 };
    const xp = (user.employee?.opening_xp || 0) + (totals?.xp || 0);
    if (method === 'GET' && pathname === '/api/shop') return json(Shop.catalogue(env, user, xp));
    if (method === 'GET' && pathname === '/api/shop/simulate') {
      return json(Shop.simulate(xp, url.searchParams.get('reward')));
    }
  }

  if (pathname.startsWith('/api/calls')) {
    const body = method === 'POST' ? await request.json().catch(() => ({})) : {};
    if (method === 'GET' && pathname === '/api/calls') {
      return json(await Calls.myCalls(env, user, {
        date: url.searchParams.get('date'),
        all: url.searchParams.get('all') === '1',
      }));
    }
    if (method === 'GET' && pathname === '/api/calls/customers') return json(await Calls.customerList(env, user));
    if (method === 'GET' && pathname === '/api/calls/pscs') return json(await Calls.openPscs(env, url.searchParams.get('projectKey')));
    if (method === 'POST' && pathname === '/api/calls/link') return json(await Calls.linkNumber(env, user, body));
    if (method === 'POST' && pathname === '/api/calls/handled') return json(await Calls.markHandled(env, user, body));
  }

  if (pathname.startsWith('/api/mes/')) {
    const Mes = await import('./mes.js');
    // A picture for a release note arrives as the file itself.
    if (method === 'POST' && pathname === '/api/mes/notes/upload') {
      if (!Mes.canEstimate(user)) return json({ error: 'Release notes are for the Condor team.' }, 403);
      return json(await (await import('./release-notes.js')).upload(env, user, url.searchParams.get('issue'), request));
    }
    const body = method === 'POST' ? await request.json().catch(() => ({})) : {};
    if (method === 'GET' && pathname === '/api/mes/outstanding') {
      return json(await Mes.outstanding(env, user, { filter: url.searchParams.get('filter') || 'untriaged', query: url.searchParams.get('q') || '',
        releaseId: url.searchParams.get('release') || null, assignee: url.searchParams.get('assignee') || '' }));
    }
    if (method === 'POST' && pathname === '/api/mes/lookup') return json(await Mes.lookup(env, body.q));
    if (method === 'POST' && pathname === '/api/mes/question') return json(await Mes.nextQuestion(env, body));
    if (method === 'POST' && pathname === '/api/mes/estimate') return json(await Mes.saveEstimate(env, user, body));
    if (method === 'POST' && pathname === '/api/mes/triage') return json(await Mes.triage(env, user, body));
    if (method === 'GET' && pathname === '/api/mes/mid-release') return json(await Mes.midRelease(env, user, url.searchParams.get('versionId')));
    if (method === 'POST' && pathname === '/api/mes/mid-release/restart') return json(await Mes.restartReview(env, user, body.versionId));
    if (method === 'GET' && pathname === '/api/mes/rating') return json(await Mes.ratingHistory(env, user, url.searchParams.get('accountId')));
    if (method === 'GET' && pathname === '/api/mes/team') return json({ team: await Mes.team(env, user) });
    if (method === 'GET' && pathname === '/api/mes/psc') return json(await (await import('./psc-handoff.js')).condorList(env));
    if (method === 'POST' && pathname === '/api/mes/psc/decide') {
      const r = await (await import('./psc-handoff.js')).decideCondor(env, user, body);
      await Audit.record(env, user, { area: 'Condor', action: body.add ? 'PSC added to MES' : 'PSC sent back to the service team', subjectType: 'psc', subjectId: body.key, label: body.key,
        changes: [{ label: body.add ? 'MES ticket' : 'Why', before: '', after: body.add ? (r.target || 'Waiting for Jira') : String(body.note || '').slice(0, 300) }] });
      return json(r);
    }
    if (pathname.startsWith('/api/mes/notes')) {
      if (!Mes.canEstimate(user)) return json({ error: 'Release notes are for the Condor team.' }, 403);
      const Notes = await import('./release-notes.js');
      if (method === 'GET' && pathname === '/api/mes/notes') {
        return json(await Notes.view(env, user, { versionId: url.searchParams.get('versionId'), refresh: url.searchParams.get('refresh') === '1' }));
      }
      if (method === 'GET' && pathname === '/api/mes/notes/image') {
        return Notes.image(env, { issueId: url.searchParams.get('issue'), attachmentId: url.searchParams.get('att') });
      }
      if (method === 'POST' && pathname === '/api/mes/notes/item') {
        const r = await Notes.saveItem(env, user, body);
        if (body.kind !== undefined) {
          const label = Notes.KINDS.find((k) => k.id === body.kind)?.label || body.kind;
          await Audit.record(env, user, { area: 'Condor release notes', action: `Release note: ${label}`,
            subjectType: 'mes', subjectId: String(body.issueId), label: body.key || null });
        }
        return json(r);
      }
      if (method === 'POST' && pathname === '/api/mes/notes/write') return json(await Notes.write(env, user, body));
      if (method === 'POST' && pathname === '/api/mes/notes/intro') return json(await Notes.saveIntro(env, user, body));
      if (method === 'POST' && pathname === '/api/mes/notes/date') return json(await Notes.setDateShown(env, user, body));
      if (method === 'POST' && pathname === '/api/mes/notes/released') {
        const r = await Notes.markReleased(env, user, body);
        await Audit.record(env, user, { area: 'Condor releases', action: `Release ${r.name} marked as released`, subjectType: 'mes-release', subjectId: String(body.versionId || ''), label: r.name,
          changes: [{ label: 'Released', before: '', after: `${r.releaseDate}${r.moved ? ', unfinished tickets moved' : ''}` }] });
        return json(r);
      }
      if (method === 'POST' && pathname === '/api/mes/notes/section') {
        const r = await Notes.saveSection(env, user, body);
        await Audit.record(env, user, { area: 'Condor release notes', action: Array.isArray(body.sections) ? 'Release note sections reordered' : body.reset ? 'Release note section reset' : 'Release note section edited',
          subjectType: 'mes-release', subjectId: String(body.versionId || ''), label: body.heading || null });
        return json(r);
      }
    }
    const Plan = await import('./mes-plan.js');
    if (method === 'GET' && pathname === '/api/mes/plan') return json(await Plan.view(env, user, url.searchParams.get('versionId')));
    if (method === 'POST' && pathname === '/api/mes/capacity') {
      const before = await rowOf(env, 'mes_capacity', 'account_id', body.accountId);
      const r = await Plan.saveCapacity(env, user, body);
      const after = await rowOf(env, 'mes_capacity', 'account_id', body.accountId);
      const who = await rowOf(env, 'employees', 'account_id', body.accountId);
      await Audit.record(env, user, { area: 'Condor capacity', action: 'Capacity changed', subjectType: 'employee', subjectId: body.accountId,
        label: who?.name, changes: Audit.diff('mes_capacity', before, after) });
      return json(r);
    }
    if (method === 'POST' && pathname === '/api/mes/reserve') {
      const r = await Plan.saveReserve(env, user, body.percent);
      await Audit.record(env, user, { area: 'Condor capacity', action: 'Reserve changed', changes: [{ label: 'Kept free', before: '', after: `${body.percent}%` }] });
      return json(r);
    }
    if (method === 'POST' && pathname === '/api/mes/suggestion') return json(await Plan.decide(env, user, body));
    if (method === 'POST' && pathname === '/api/mes/accept-plan') return json(await Plan.accept(env, user, body.versionId));
    if (method === 'POST' && pathname === '/api/mes/release') {
      const r = await (await import('./mes-sprints.js')).createRelease(env, user, body);
      await Audit.record(env, user, { area: 'Condor releases', action: `Release ${r.name} started`, changes: [{ label: 'Dates', before: '', after: `${r.startDate} to ${r.releaseDate}` }] });
      return json(r);
    }
    if (method === 'POST' && pathname === '/api/mes/make-sprints') return json(await Plan.makeSprints(env, user, body.versionId));
  }

  // A PSC or customer project item, shown in the hub instead of Jira.
  if (pathname.startsWith('/api/jira/')) {
    const View = await import('./jiraview.js');
    const Psc = await import('./psc.js');
    Psc.mustSee(user);
    const body = method === 'POST' ? await request.json().catch(() => ({})) : {};
    if (method === 'GET' && pathname === '/api/jira/projects') return json({ projects: await View.viewableProjects(env) });
    if (method === 'GET' && pathname === '/api/jira/view') return json(await View.view(env, user, url.searchParams.get('key')));
    if (method === 'GET' && pathname === '/api/jira/kind') return json({ kind: await View.kindOf(env, url.searchParams.get('key')) });
    if (method === 'GET' && pathname === '/api/jira/attachment') return View.attachment(env, user, url.searchParams.get('key'), url.searchParams.get('id'));
    if (method === 'POST' && pathname === '/api/jira/comment') return json(await View.comment(env, user, body));
  }
  // The IMS tile. Meeting minutes come as a form, the rest as JSON.
  if (pathname.startsWith('/api/ims')) {
    const Ims = await import('./ims.js');
    if (method === 'POST' && pathname === '/api/ims/minutes') {
      const form = await request.formData().catch(() => null);
      if (!form) return json({ error: 'That upload didn\'t come through. Try again.' }, 400);
      return json(await Ims.minutes(env, user, form.get('key'), form));
    }
    const body = method === 'POST' ? await request.json().catch(() => ({})) : {};
    const q = (k) => url.searchParams.get(k);
    if (method === 'GET' && pathname === '/api/ims') return json(await Ims.list(env, user, { done: q('done') === '1' }));
    if (method === 'GET' && pathname === '/api/ims/cleanup') return json(await Ims.cleanup(env, user));
    if (method === 'POST' && pathname === '/api/ims/dismiss') return json(await Ims.dismiss(env, user, body));
    if (method === 'GET' && pathname === '/api/ims/stats') return json(await Ims.stats(env, user, { area: q('area') || null, month: q('month') || null }));
    if (method === 'GET' && pathname === '/api/ims/item') return json(await Ims.item(env, user, q('key')));
    if (method === 'GET' && pathname === '/api/ims/options') return json(await Ims.options(env, user));
    if (method === 'GET' && pathname === '/api/ims/raise-form') return json(await Ims.raiseForm(env, user, { type: url.searchParams.get('type'), home: url.searchParams.get('home') }));
    if (method === 'GET' && pathname === '/api/ims/meetings') return json(await Ims.meetings(env, user));
    if (method === 'GET' && pathname === '/api/ims/meeting') return json(await Ims.meeting(env, user, q('key')));
    if (method === 'GET' && pathname === '/api/ims/attachment') return Ims.attachment(env, user, q('key'), q('id'));
    if (method === 'POST' && pathname === '/api/ims/edit') return json(await Ims.edit(env, user, body));
    if (method === 'GET' && pathname === '/api/ims/moves') return json(await Ims.moves(env, user, url.searchParams.get('key') || ''));
    if (method === 'POST' && pathname === '/api/ims/move') return json(await Ims.move(env, user, body));
    if (method === 'POST' && pathname === '/api/ims/subtask') return json(await Ims.addSubtask(env, user, body));
    if (method === 'POST' && pathname === '/api/ims/resolve') return json(await Ims.resolveConflict(env, user, body));
    if (method === 'POST' && pathname === '/api/ims/resolve-all') return json(await Ims.resolveAll(env, user, body));
    if (method === 'POST' && pathname === '/api/ims/comment') return json(await Ims.comment(env, user, body));
    if (method === 'POST' && pathname === '/api/ims/create') return json(await Ims.create(env, user, body));
    if (method === 'POST' && pathname === '/api/ims/meeting') return json(await Ims.newMeeting(env, user, body));
    if (pathname.startsWith('/api/ims/gaps')) {
      const G = await import('./gaps.js');
      const sub = pathname.slice('/api/ims/gaps'.length) || '/';
      if (method === 'GET' && sub === '/') return json(await G.overview(env, user));
      if (method === 'GET' && sub === '/options') return json(await G.options(env, user));
      if (method === 'GET' && sub === '/area') return json(await G.area(env, user, q('id')));
      if (method === 'GET' && sub === '/assessment') return json(await G.assessment(env, user, q('id')));
      const post = { '/start': G.start, '/area': G.addArea, '/skills': G.saveSkills, '/send': G.sendAssessments, '/rate': G.rate, '/gaps': G.saveGaps,
        '/raise': G.raiseTraining, '/done': G.trainingDone, '/link': G.linkCourse, '/remove': G.removeArea };
      if (method === 'POST' && post[sub]) return json(await post[sub](env, user, body));
    }
    if (method === 'POST' && pathname === '/api/ims/link-meeting') return json(await Ims.linkToMeeting(env, user, body));
    if (method === 'POST' && pathname === '/api/ims/refresh') return json(await Ims.refresh(env, user));
  }

  // Raising a PSC, with pictures, so the form comes as it was sent rather than as JSON.
  if (pathname === '/api/psc/create' || pathname === '/api/psc/create-options') {
    const Create = await import('./psc-create.js');
    if (method === 'GET') return json(await Create.options(env, user));
    if (method === 'POST') {
      const form = await request.formData().catch(() => null);
      if (!form) return json({ error: 'That form didn\'t come through. Try again.' }, 400);
      return json(await Create.create(env, user, form));
    }
  }
  if (pathname.startsWith('/api/training/')) {
    const T = await import('./training.js');
    // A tool box talk's document comes as the file itself, not JSON.
    if (method === 'POST' && pathname === '/api/training/talk/file') return json(await T.addTalkFile(env, user, url.searchParams.get('id'), url.searchParams.get('name'), request));
    if (method === 'GET' && pathname === '/api/training/talk/files') return json(await T.talkFiles(env, user, url.searchParams.get('id')));
    if (method === 'GET' && pathname === '/api/training/talk-record') return json(await T.talkRecord(env, user));
    if (method === 'GET' && pathname === '/api/training/talk/file') return T.talkFile(env, user, url.searchParams.get('id'), url.searchParams.get('file'), url.searchParams.get('download') === '1');
    const body = method === 'POST' ? await request.json().catch(() => ({})) : {};
    if (method === 'GET' && pathname === '/api/training/matrix') return json(await T.matrix(env, user, { division: url.searchParams.get('division') }));
    if (method === 'GET' && pathname === '/api/training/talks') return json(await T.talks(env, user));
    if (method === 'GET' && pathname === '/api/training/policies') return json(await T.policies(env, user));
    if (method === 'GET' && pathname === '/api/training/options') return json(await T.options(env, user));
    if (method === 'GET' && pathname === '/api/training/mine') return json(await T.mine(env, user));
    if (method === 'POST' && pathname === '/api/training/record') return json(await T.setRecord(env, user, body));
    if (method === 'POST' && pathname === '/api/training/course') return json(await T.saveCourse(env, user, body));
    if (method === 'POST' && pathname === '/api/training/division') return json(await T.saveDivision(env, user, body));
    if (method === 'POST' && pathname === '/api/training/member') return json(await T.saveMember(env, user, body));
    if (method === 'POST' && pathname === '/api/training/talk') return json(body.id ? await T.updateTalk(env, user, body) : await T.createTalk(env, user, body));
    if (method === 'POST' && pathname === '/api/training/policy') return json(await T.savePolicy(env, user, body));
    if (method === 'POST' && pathname === '/api/training/acknowledge') return json(await T.acknowledge(env, user, body));
    if (method === 'POST' && pathname === '/api/training/chase') return json(await T.chase(env, user, body));
    if (method === 'POST' && pathname === '/api/training/talk/file/remove') return json(await T.removeTalkFile(env, user, body));
  }
  if (pathname.startsWith('/api/notifications')) {
    const Notify = await import('./notify.js');
    const body = method === 'POST' ? await request.json().catch(() => ({})) : {};
    if (method === 'GET' && pathname === '/api/notifications') return json(await Notify.list(env, user, { before: url.searchParams.get('before') }));
    if (method === 'GET' && pathname === '/api/notifications/count') return json(await Notify.count(env, user).catch(() => ({ unread: 0, latest: 0 })));
    if (method === 'POST' && pathname === '/api/notifications/read') return json(await Notify.markRead(env, user, body));
    if (method === 'GET' && pathname === '/api/notifications/tiles') return json({ tiles: Notify.tilesFor(user) });
    const m = pathname.match(/^\/api\/notifications\/settings\/([a-z]+)$/);
    if (m) {
      if (!Notify.tilesFor(user).includes(m[1])) return json({ error: 'You can\'t open that tile.' }, 403);
      if (method === 'GET') return json(await Notify.getPrefs(env, user, m[1]));
      if (method === 'POST') return json(await Notify.savePrefs(env, user, m[1], body));
    }
  }
  if (pathname.startsWith('/api/psc')) {
    const Psc = await import('./psc.js');
    const body = method === 'POST' ? await request.json().catch(() => ({})) : {};
    if (method === 'GET' && pathname === '/api/psc') return json(await Psc.overview(env, user));
    if (method === 'GET' && pathname === '/api/psc/version') return json({ version: await Psc.version(env) });
    if (method === 'POST' && pathname === '/api/psc/copy') return json(await Psc.copyNow(env, user, body.key));
    if (method === 'GET' && pathname === '/api/psc/copy-settings') return json(await Psc.copySettings(env, user));
    if (method === 'POST' && pathname === '/api/psc/copy-settings') return json(await Psc.setCopyOn(env, user, Boolean(body.on)));
    if (pathname.startsWith('/api/psc/contacts')) {
      const Contacts = await import('./psccontacts.js');
      const orgs = await Psc.organizations(env);
      if (method === 'GET' && pathname === '/api/psc/contacts') return json(await Contacts.list(env, user, { q: url.searchParams.get('q') || '' }, orgs));
      if (method === 'POST' && pathname === '/api/psc/contacts/add') return json(await Contacts.add(env, user, body, orgs));
      if (method === 'POST' && pathname === '/api/psc/contacts/remove') return json(await Contacts.remove(env, user, body, orgs));
      if (method === 'POST' && pathname === '/api/psc/contacts/move') return json(await Contacts.move(env, user, body, orgs));
    }
    if (pathname === '/api/psc/involve' || pathname === '/api/psc/uninvolve') {
      const C = await import('./country.js');
      const input = method === 'POST' ? body : { key: url.searchParams.get('key') };
      return json(await involveRoute(env, user, C, pathname.endsWith('uninvolve') ? 'uninvolve' : method === 'POST' ? 'involve' : 'involvement', { ...input, kind: 'psc' }));
    }
    if (method === 'GET' && pathname === '/api/psc/item') return json(await Psc.item(env, user, url.searchParams.get('key') || ''));
    if (method === 'GET' && pathname === '/api/psc/insights') return json(await Psc.insights(env, user));
    if (method === 'GET' && pathname === '/api/psc/orgs') return json(await Psc.orgOptions(env, user));
    if (method === 'POST' && pathname === '/api/psc/refresh') return json(await Psc.refresh(env, user));
    if (method === 'POST' && pathname === '/api/psc/pickup') return json(await Psc.pickUp(env, user, body.key));
    if (method === 'POST' && pathname === '/api/psc/assign') return json(await Psc.assign(env, user, body.key, body.accountId));
    if (method === 'GET' && pathname === '/api/psc/moves') return json(await Psc.moves(env, user, url.searchParams.get('key') || ''));
    if (method === 'POST' && pathname === '/api/psc/move') return json(await Psc.move(env, user, body));
    if (method === 'POST' && pathname === '/api/psc/org') return json(await Psc.setOrg(env, user, body.key, body.orgId));
    if (method === 'POST' && pathname === '/api/psc/not-in-hand') {
      const r = await Psc.setNotInHand(env, user, body);
      await Audit.record(env, user, { area: 'PSC', action: body.undo ? 'Not-in-hand mark taken off' : 'Marked not in hand', subjectType: 'psc', subjectId: body.key, label: body.key });
      return json(r);
    }
    if (method === 'POST' && pathname === '/api/psc/resolve') {
      const r = await Psc.resolve(env, user, body);
      await Audit.record(env, user, { area: 'PSC', action: `Resolved (${body.chargeable ? 'chargeable' : 'Promtek at fault'})`, subjectType: 'psc', subjectId: body.key, label: body.key,
        changes: [{ label: 'Symptom', before: '', after: String(body.symptom || '').slice(0, 300) }, { label: 'Solution', before: '', after: String(body.solution ?? body.rootCause ?? '').slice(0, 300) }] });
      return json(r);
    }
    if (method === 'POST' && pathname === '/api/psc/charge') {
      const r = await Psc.setCharge(env, user, body.key, body.chargeable);
      await Audit.record(env, user, { area: 'PSC', action: body.chargeable ? 'Marked chargeable' : 'Marked Promtek at fault', subjectType: 'psc', subjectId: body.key, label: body.key });
      return json(r);
    }
    if (method === 'POST' && (pathname === '/api/psc/quote' || pathname === '/api/psc/condor')) {
      const H = await import('./psc-handoff.js');
      const condor = pathname === '/api/psc/condor';
      const r = condor ? await H.toCondor(env, user, body) : await H.toQuote(env, user, body);
      await Audit.record(env, user, { area: 'PSC', action: condor ? 'Sent to the Condor team' : r.prospectId ? 'Sent to Prospects' : 'Turned into a quote', subjectType: 'psc', subjectId: body.key, label: body.key,
        changes: [{ label: condor ? 'MES ticket' : r.prospectId ? 'Prospect' : 'Quote', before: '', after: r.triage ? 'Waiting for the Condor team' : r.target || (r.saved ? (body.prospect ? `For ${body.prospect}` : 'Made') : 'Waiting for Jira') }] });
      return json(r);
    }
    if (method === 'POST' && pathname === '/api/psc/flag-org') {
      const r = await (await import('./psc-handoff.js')).setFlagOrg(env, user, body);
      await Audit.record(env, user, { area: 'PSC', action: 'Organization set from an alert', subjectType: 'psc', subjectId: r.flag.ref_key, label: r.flag.ref_key,
        changes: [{ label: 'Organization', before: '', after: r.org }] });
      return json({ ok: true, saved: r.saved, message: r.message, org: r.org });
    }
    if (method === 'POST' && pathname === '/api/psc/flag-resolve') {
      const r = await (await import('./psc-handoff.js')).resolveFlag(env, user, body.id);
      await Audit.record(env, user, { area: 'PSC', action: 'Alert marked resolved', subjectType: 'psc', subjectId: r.flag.ref_key, label: r.flag.ref_key,
        changes: [{ label: 'Alert', before: r.flag.detail, after: 'Resolved' }] });
      return json({ ok: true });
    }
    if (method === 'GET' && pathname === '/api/psc/settings') return json(await Psc.getSettings(env, user));
    if (method === 'POST' && pathname === '/api/psc/settings') {
      const r = await Psc.saveSettings(env, user, body);
      const flat = (x) => ({ ...Object.fromEntries(Object.entries(x.targets || {}).map(([k, v]) => [`First look, ${Psc.TIERS[k]?.name || k} (hours)`, v])),
        'Day shift starts': x.shiftStart, 'Day shift ends': x.shiftEnd, 'Quiet after (days)': x.staleDays });
      const before = flat(r.before), after = flat(r.after);
      await Audit.record(env, user, { area: 'PSC', action: 'Settings changed',
        changes: Object.keys(after).filter((k) => before[k] !== after[k]).map((k) => ({ label: k, before: String(before[k] ?? ''), after: String(after[k]) })) });
      return json({ ok: true });
    }
  }

  if (method === 'GET' && pathname === '/api/capacity') return json(await (await import('./capacity.js')).overview(env, user, { team: url.searchParams.get('team') }));
  if (method === 'POST' && pathname === '/api/capacity/refresh') {
    const Cap = await import('./capacity.js');
    if (!Cap.canSee(user)) return json({ error: 'Capacity is for team leads and management.' }, 403);
    await setState(env, 'capacity_sync_at', '0');
    return json({ ok: true });
  }

  if (pathname.startsWith('/api/invoicing')) {
    const Wip = await import('./wip.js');
    if (method === 'GET' && pathname === '/api/invoicing') return json(await Wip.invoicing(env, user, { region: url.searchParams.get('region') }));
    if (method === 'GET' && pathname === '/api/invoicing/insights') return json(await (await import('./invoice-stats.js')).insights(env, user, { region: url.searchParams.get('region'), months: url.searchParams.get('months') }));
    if (method === 'POST' && pathname === '/api/invoicing/terms') {
      const body = await request.json().catch(() => ({}));
      return json(await Wip.saveTerms(env, user, body.terms));
    }
    if (method === 'POST' && pathname === '/api/invoicing/action') {
      const body = await request.json().catch(() => ({}));
      const r = await Wip.invoiceAction(env, user, body);
      await Audit.record(env, user, { area: 'Invoicing', action: r.label, subjectType: 'invoice', subjectId: r.key, label: r.order ? `${r.key} on ${r.order}` : r.key });
      return json(r);
    }
    if (method === 'POST' && pathname === '/api/invoicing/overdue') {
      const body = await request.json().catch(() => ({}));
      const r = await Wip.setOverdue(env, user, Boolean(body.on));
      await Audit.record(env, user, { area: 'Invoicing', action: r.on ? 'Moving invoices to Overdue switched on' : 'Moving invoices to Overdue switched off', subjectType: 'setting', subjectId: 'invoice_overdue_on', label: 'Invoicing' });
      return json(r);
    }
  }

  // The hub's euro rate (€1 = £…), for counting euro amounts in pounds.
  if (pathname === '/api/money/eur') {
    const M = await import('./money.js');
    if (method === 'GET') return json(await M.rateInfo(env, user));
    if (method === 'POST') return json(await M.saveRate(env, user, await request.json().catch(() => ({}))));
  }
  if (pathname.startsWith('/api/wip')) {
    const Wip = await import('./wip.js');
    const q = (k) => url.searchParams.get(k);
    const body = method === 'POST' ? await request.json().catch(() => ({})) : {};
    if (method === 'GET' && pathname === '/api/wip') return json(await Wip.overview(env, user, { region: q('region'), month: q('month') }));
    if (method === 'GET' && pathname === '/api/wip/order') return json(await Wip.order(env, user, q('key')));
    if (method === 'POST' && pathname === '/api/wip/lookup') return json(await Wip.lookup(env, user));
    if (method === 'GET' && pathname === '/api/wip/book') return json(await Wip.book(env, user, { region: q('region'), month: q('month'), fy: q('fy') }));
    if (method === 'GET' && pathname === '/api/wip/recurring') return json(await Wip.recurring(env, user, { region: q('region'), month: q('month') }));
    if (method === 'GET' && pathname === '/api/wip/history') return json(await Wip.history(env, user, { region: q('region') }));
    if (method === 'GET' && pathname === '/api/wip/month') return json(await Wip.monthJobs(env, user, { region: q('region'), month: q('month'), chart: q('chart') }));
    if (method === 'GET' && pathname === '/api/wip/period') return json(await (await import('./wip-value.js')).period(env, user, { region: q('region'), from: q('from'), to: q('to') }));
    if (method === 'GET' && pathname === '/api/wip/insights') return json(await Wip.insights(env, user, { region: q('region') }));
    if (method === 'GET' && pathname === '/api/wip/settings') return json(await Wip.settings(env, user));
    if (method === 'POST' && pathname === '/api/wip/settings') {
      const r = await Wip.saveSettings(env, user, body);
      if (r.changes.length) await Audit.record(env, user, { area: 'WIP', action: 'Settings changed', changes: r.changes });
      return json({ ok: true });
    }
    if (method === 'POST' && pathname === '/api/wip/currency') {
      const r = await Wip.saveCurrency(env, user, body);
      await Audit.record(env, user, { area: 'WIP', action: 'Set the currency', subjectType: 'wip', subjectId: r.key, label: r.key, changes: [{ label: 'Currency', before: r.before?.currency || 'As read', after: r.after.currency || 'As read' }] }).catch(() => {});
      return json(r);
    }
    if (method === 'POST' && pathname === '/api/wip/override') {
      const r = await Wip.saveOverride(env, user, body);
      const show = (o) => (o ? [o.division && `Division ${o.division}`, o.upfront != null && `Value ${o.upfront}`, o.excluded && 'Left out'].filter(Boolean).join(', ') : '');
      await Audit.record(env, user, { area: 'WIP', action: 'Order details changed', subjectType: 'order', subjectId: r.key, label: r.key,
        changes: [{ label: 'Set in the hub', before: show(r.before), after: show(r.after) || 'From Jira' }] });
      return json({ ok: true });
    }
    if (method === 'POST' && pathname === '/api/wip/refresh') return json(await Wip.refresh(env, user));
    if (method === 'GET' && pathname === '/api/wip/compare') return json(await (await import('./wip-history.js')).compare(env, user, { region: q('region') }));
    if (method === 'POST' && pathname === '/api/wip/rebuild') {
      const r = await (await import('./wip-history.js')).start(env, user);
      await Audit.record(env, user, { area: 'WIP', action: 'Past months rebuilt from Jira history' });
      return json(r);
    }
    if (method === 'POST' && pathname === '/api/wip/rebuild-older') {
      const r = await (await import('./wip-history.js')).startOlder(env, user);
      await Audit.record(env, user, { area: 'WIP', action: 'Months before the old sheets added from Jira' });
      return json(r);
    }
    if (method === 'POST' && pathname === '/api/wip/import') {
      const r = await Wip.importSheet(env, user, body);
      await Audit.record(env, user, { area: 'WIP', action: 'Sheet read in', label: r.region.toUpperCase(),
        changes: [{ label: 'Read in', before: '', after: `${r.months.length} months, ${r.seeded} orders, ${r.contracts} contracts, ${r.history} history months` }] });
      return json(r);
    }
  }

  // A quote PDF attached by hand to a contract set up from Quoter (a file, so read before the JSON below).
  if (method === 'POST' && pathname === '/api/contracts/builder/attach-quote') {
    const CS = await import('./contractsetup.js');
    const form = await request.formData();
    const r = await CS.attachQuote(env, user, { id: form.get('id'), file: form.get('file') });
    await Audit.record(env, user, { area: 'Service contracts', action: 'Quote PDF attached to a contract by hand', subjectType: 'contract-setup', subjectId: String(form.get('id')), label: String(form.get('id')) }).catch(() => {});
    return json(r);
  }
  if (pathname.startsWith('/api/contracts')) {
    const Con = await import('./contracts.js');
    const body = method === 'POST' ? await request.json().catch(() => ({})) : {};
    if (method === 'GET' && pathname === '/api/contracts') return json(await Con.overview(env, user));
    // A search that finds nothing has the contracts read from Jira again, at most once a minute.
    if (method === 'POST' && pathname === '/api/contracts/lookup') {
      if (!Con.canSee(user)) return json({ error: 'Service contracts are for the service team and management.' }, 403);
      if (Date.now() - Number((await getState(env, 'contracts_lookup_at')) || 0) < 60_000) return json({ skipped: true });
      await setState(env, 'contracts_lookup_at', String(Date.now()));
      return json(await Con.run(env, { force: true }));
    }
    if (method === 'GET' && pathname === '/api/contracts/detail') return json(await Con.detail(env, user, url.searchParams.get('key') || ''));
    if (method === 'GET' && pathname === '/api/contracts/insights') return json(await Con.insights(env, user));
    if (method === 'GET' && pathname === '/api/contracts/check') return json(await Con.check(env, user, url.searchParams.get('issueId') || ''));
    // Someone's own time on contract items still needing a chargeable answer. Theirs only.
    if (method === 'GET' && pathname === '/api/contracts/mine') return json({ time: await Con.myUndecided(env, user.accountId) });
    if (method === 'GET' && pathname === '/api/contracts/token') return json(await Con.tokenUsage(env, user, url.searchParams.get('key') || ''));
    if (method === 'POST' && pathname === '/api/contracts/not-chargeable') {
      const r = await Con.markNotChargeable(env, user, body);
      await Audit.record(env, user, { area: 'Service contracts', action: body.via === 'psc' ? 'PSC marked not chargeable from a token' : 'Contract time marked not chargeable from a token',
        subjectType: 'contract', subjectId: r.contract, label: r.contract, changes: [{ label: body.via === 'psc' ? 'Item' : 'Worklogs', before: 'Chargeable', after: `${body.via === 'psc' ? body.key : (body.worklogIds || []).join(', ')}: not chargeable` }] });
      return json(r);
    }
    if (method === 'POST' && pathname === '/api/contracts/charge') {
      const r = await Con.decideTime(env, user, body);
      await Audit.record(env, user, { area: 'Service contracts', action: body.chargeable ? 'Time marked chargeable' : 'Time marked Promtek at fault',
        subjectType: 'contract', subjectId: r.contract, label: r.contract, changes: [{ label: 'Worklog', before: '', after: String(body.worklogId) }] });
      return json(r);
    }
    if (method === 'POST' && pathname === '/api/contracts/resolve') {
      const r = await Con.resolveFlag(env, user, body.id);
      await Audit.record(env, user, { area: 'Service contracts', action: 'Alert marked resolved', subjectType: 'contract', subjectId: r.flag.contract_key || r.flag.ref_key,
        label: r.flag.contract_key || r.flag.ref_key, changes: [{ label: 'Alert', before: r.flag.detail, after: 'Resolved' }] });
      return json({ ok: true });
    }
    if (method === 'POST' && pathname === '/api/contracts/flag-org') {
      const r = await Con.setFlagOrg(env, user, body);
      await Audit.record(env, user, { area: 'Service contracts', action: 'Organization set from an alert', subjectType: 'contract', subjectId: r.flag.ref_key,
        label: r.flag.ref_key, changes: [{ label: 'Organization', before: '', after: r.org }] });
      return json({ ok: true, saved: r.saved, message: r.message, org: r.org });
    }
    if (method === 'GET' && pathname === '/api/contracts/settings') return json(await Con.settings(env, user));
    if (method === 'POST' && pathname === '/api/contracts/recipients') {
      const r = await Con.saveRecipients(env, user, body.emails);
      await Audit.record(env, user, { area: 'Service contracts', action: 'Alert recipients changed',
        changes: [{ label: 'Also alerted', before: r.before.join(', '), after: r.after.join(', ') }] });
      return json({ ok: true });
    }
    if (method === 'POST' && pathname === '/api/contracts/org') {
      const before = await env.DB.prepare('SELECT project_key FROM contract_org_map WHERE org = ?').bind(String(body.org || '')).first();
      const r = await Con.saveOrgMatch(env, user, body);
      await Audit.record(env, user, { area: 'Service contracts', action: 'Organization matched', label: body.org,
        changes: [{ label: body.org, before: before?.project_key || '', after: body.projectKey || '' }] });
      return json(r);
    }
    if (method === 'POST' && pathname === '/api/contracts/start') {
      const r = await Con.start(env, user);
      await Audit.record(env, user, { area: 'Service contracts', action: 'Contract tracking started', changes: [{ label: 'Started', before: '', after: r.started }] });
      let run = null;
      try { run = await Con.run(env, { force: true }); } catch (err) { run = { error: err.message }; }
      return json({ ...r, run });
    }
    // The contract builder, and contracts set up from accepted quotes.
    if (pathname.startsWith('/api/contracts/builder')) {
      const CS = await import('./contractsetup.js');
      const sub = pathname.slice('/api/contracts/builder'.length);
      if (method === 'GET' && sub === '') return json(await CS.builder(env, user));
      if (method === 'GET' && sub === '/renewal') return json(await CS.renewal(env, user, url.searchParams.get('key') || ''));
      if (method === 'GET' && sub === '/oa') {
        const bytes = await CS.previewOa(env, user, { id: url.searchParams.get('setup'), draftId: url.searchParams.get('draft') });
        return new Response(bytes, { headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': 'inline; filename="Order Acknowledgement.pdf"', 'Cache-Control': 'no-store' } });
      }
      if (method === 'POST' && sub === '/draft') {
        const r = await CS.saveDraft(env, user, body);
        await Audit.record(env, user, { area: 'Service contracts', action: body.id ? 'Contract draft changed' : 'Contract draft made', subjectType: 'contract-draft', subjectId: String(r.id),
          label: body.spec?.customer || body.spec?.projectKey || 'Contract draft', changes: [{ label: 'Total', before: '', after: String(r.total) }] });
        return json(r);
      }
      if (method === 'POST' && sub === '/delete') {
        const r = await CS.deleteDraft(env, user, body.id);
        await Audit.record(env, user, { area: 'Service contracts', action: 'Contract draft deleted', subjectType: 'contract-draft', subjectId: String(body.id), label: r.deleted.customer || 'Contract draft', changes: [{ label: 'Draft', before: r.deleted.customer || '', after: 'Deleted' }] });
        return json({ ok: true });
      }
      if (method === 'POST' && sub === '/retry') return json(await CS.retry(env, user, body.id));
      if (method === 'POST' && sub === '/resolve') {
        const r = await CS.resolve(env, user, body.id);
        await Audit.record(env, user, { area: 'Service contracts', action: 'Contract set-up marked resolved', subjectType: 'contract-setup', subjectId: String(body.id), label: r.label || 'Contract set-up' }).catch(() => {});
        return json(r);
      }
      if (method === 'GET' && sub === '/setups') return json(await CS.setups(env, user));
      if (method === 'POST' && sub === '/check') return json(await CS.check(env, user, body.id));
      if (method === 'POST' && sub === '/fetch-quote') return json(await CS.fetchQuote(env, user, body.id));
      if (method === 'POST' && sub === '/fix') {
        const r = await CS.fix(env, user, body);
        if (r.changed?.length || body.oa) await Audit.record(env, user, { area: 'Service contracts', action: 'Contract set-up put right', subjectType: 'contract', subjectId: r.contractKey || String(body.id), label: r.contractKey || r.customer || String(body.id),
          changes: [...(r.changed || []).map((c) => ({ label: c.k === 'tokens' ? 'Tokens' : `${c.k} visits`, before: String(c.from), after: String(c.to) })), ...(body.oa ? [{ label: 'Order Acknowledgement', before: '', after: 'Attached again' }] : [])] });
        return json(r);
      }
      if (method === 'POST' && sub === '/quoter') {
        const r = await CS.sendToQuoter(env, user, { ...body, origin: url.origin });
        if (r.done) await Audit.record(env, user, { area: 'Service contracts', action: 'Contract sent to Quoter', subjectType: 'contract-draft', subjectId: String(body.id), label: r.number || r.quoterId, changes: [{ label: 'Quoter', before: '', after: r.number || r.quoterId }] });
        return json(r);
      }
      if (method === 'POST' && sub === '/quoter-number') return json(await CS.quoterNumber(env, user, body));
      if (method === 'POST' && sub === '/quoter-remake') return json(await CS.remakeInQuoter(env, user, body));
      if (method === 'POST' && sub === '/miles') return json(await CS.milesFor(env, user, body));
      if (method === 'POST' && sub === '/project') {
        const r = await CS.chooseProject(env, user, body);
        await Audit.record(env, user, { area: 'Service contracts', action: 'Customer chosen for an accepted contract', subjectType: 'contract-setup', subjectId: String(body.id), label: r.quoteNumber || '', changes: [{ label: 'Customer', before: '', after: body.projectKey }] });
        return json(r);
      }
      if (method === 'POST' && sub === '/settings') {
        const r = await CS.saveSettings(env, user, body);
        await Audit.record(env, user, { area: 'Service contracts', action: 'Contract builder settings changed', label: body.country === 'sa' ? 'South Africa' : 'UK',
          changes: [{ label: 'Settings', before: JSON.stringify(r.before).slice(0, 400), after: JSON.stringify(r.after).slice(0, 400) }] });
        return json({ ok: true });
      }
      return json({ error: 'Not found' }, 404);
    }
    if (method === 'POST' && pathname === '/api/contracts/refresh') {
      if (!user.isAdmin) return json({ error: 'Admin only.' }, 403);
      return json(await Con.run(env, { force: true }));
    }
  }

  if (pathname.startsWith('/api/feedback')) {
    const Fb = await import('./feedback.js');
    const body = method === 'POST' ? await request.json().catch(() => ({})) : {};
    if (method === 'GET' && pathname === '/api/feedback') return json(await Fb.overview(env, user));
    if (method === 'GET' && pathname === '/api/feedback/thread') return json(await Fb.thread(env, user, url.searchParams.get('id')));
    if (method === 'POST' && pathname === '/api/feedback/check') return json(await Fb.checkText(env, body.text));
    if (method === 'POST' && pathname === '/api/feedback') return json(await Fb.create(env, user, body));
    if (method === 'POST' && pathname === '/api/feedback/vote') return json(await Fb.vote(env, user, body));
    if (method === 'POST' && pathname === '/api/feedback/reply') return json(await Fb.reply(env, user, body));
    if (method === 'POST' && pathname === '/api/feedback/decide') return json(await Fb.decide(env, user, body));
    if (method === 'GET' && pathname === '/api/feedback/settings') {
      if (!user.isAdmin) return json({ error: 'Only admins can change the word lists.' }, 403);
      return json({ ...(await Fb.settings(env)), ready: Boolean(env.FEEDBACK_SECRET) });
    }
    if (method === 'POST' && pathname === '/api/feedback/settings') return json(await Fb.saveSettings(env, user, body));
  }

  if (pathname.startsWith('/api/requests')) {
    const Req = await import('./requests.js');
    const body = method === 'POST' ? await request.json().catch(() => ({})) : {};
    if (method === 'GET' && pathname === '/api/requests') return json(await Req.list(env, user, { status: url.searchParams.get('status') || '' }));
    if (method === 'POST' && pathname === '/api/requests') return json(await Req.create(env, user, body));
    if (method === 'POST' && pathname === '/api/requests/update') return json(await Req.update(env, user, body));
    if (method === 'GET' && pathname === '/api/requests/thread') return json(await Req.thread(env, user, url.searchParams.get('id')));
    if (method === 'POST' && pathname === '/api/requests/message') return json(await Req.message(env, user, body));
  }

  if (pathname.startsWith('/api/tracker')) {
    const T = await import('./tracker.js');
    const body = method === 'POST' ? await request.json().catch(() => ({})) : {};
    if (method === 'GET' && pathname === '/api/tracker') return json(await T.status(env, user));
    if (method === 'GET' && pathname === '/api/tracker/poll') return json(await T.poll(env, user));
    const actions = { start: T.start, pause: T.pause, resume: T.resume, stop: T.stop, assist: T.assist,
      'end-interruption': T.endInterruption, call: T.answerCall, 'call-logged': T.callLogged };
    const name = pathname.replace('/api/tracker/', '');
    if (method === 'POST' && actions[name]) return json(await actions[name](env, user, body));
  }
  if (method === 'POST' && pathname === '/api/admin/test-live-calls') {
    if (!user.isAdmin && !user.can.developer) return json({ error: 'Only admins can do that.' }, 403);
    const { activeCalls } = await import('./calls.js');
    const calls = await activeCalls(env);
    return json({ ok: true, count: calls.length, sample: calls.slice(0, 3) });
  }

  if (pathname.startsWith('/api/devtime')) {
    const DevTime = await import('./devtime.js');
    const body = method === 'POST' ? await request.json().catch(() => ({})) : {};
    if (!user.accountId) return json({ days: [] });
    // A developer viewing as someone also sees what was detected but is already covered.
    if (method === 'GET' && pathname === '/api/devtime/drafts') return json(await DevTime.drafts(env, user.accountId, { detail: Boolean(user.viewingAs) }));
    if (method === 'POST' && pathname === '/api/devtime/log') return json(await DevTime.logDrafts(env, user, body));
    if (method === 'POST' && pathname === '/api/devtime/dismiss') return json(await DevTime.dismiss(env, user, body));
  }

  if (pathname.startsWith('/api/quote-status')) {
    const QS = await import('./quotestatus.js');
    const sub = pathname.slice('/api/quote-status'.length).replace(/^\//, '');
    const body = method === 'POST' ? await request.json().catch(() => ({})) : {};
    if (method === 'GET' && !sub) return json(await QS.list(env, user));
    if (method === 'POST' && sub === 'jira-moves') {
      const r = await (await import('./quote-jira.js')).setOn(env, user, Boolean(body.on));
      await Audit.record(env, user, { area: 'Quotes', action: r.on ? 'Turned on Quote items following Quoter in Jira' : 'Turned off Quote items following Quoter in Jira' }).catch(() => {});
      return json(r);
    }
    if (method === 'GET' && sub === 'history') return json(await QS.history(env, user, url.searchParams.get('id')));
    if (method === 'GET' && sub === 'history-all') return json(await QS.historyAll(env, user, { since: url.searchParams.get('since') || null }));
    if (method === 'POST' && sub === 'edit') return json(await QS.edit(env, user, body));
    if (method === 'POST' && sub === 'hide') return json(await QS.hide(env, user, body));
    if (method === 'POST' && sub === 'add') return json(await QS.add(env, user, body));
    if (method === 'POST' && sub === 'check') return json(await QS.checkQuoter(env, user));
    if (method === 'POST' && sub === 'sample') {
      if (!user.isAdmin) return json({ error: 'Only admins can do that.' }, 403);
      const SPm = await import('./scalepad.js');
      return json(body?.number ? await SPm.sampleOne(env, body.number) : await SPm.sample(env));
    }
    if (method === 'POST' && sub === 'pull') {
      if (!user.isAdmin) return json({ error: 'Only admins can do that.' }, 403);
      return json({ ...(await QS.pullFromQuoter(env, { force: true })), status: await QS.pullStatus(env) });
    }
    if (method === 'GET' && sub === 'needing-month') return json(await QS.needingMonth(env, user));
    if (method === 'POST' && sub === 'import') return json(await QS.importCsv(env, user, body));
    if (sub.startsWith('cashflow')) {
      const CF = await import('./cashflow.js');
      if (method === 'GET' && sub === 'cashflow') return json(await CF.status(env, user));
      if (method === 'POST' && sub === 'cashflow') {
        const r = await CF.save(env, user, body);
        await Audit.record(env, user, { area: 'Quotes', action: 'Set the cash flow spreadsheet', subjectType: 'cashflow', subjectId: r.sheet, label: `${r.tab}${r.on ? '' : ' (off)'}` }).catch(() => {});
        return json(r);
      }
      if (method === 'POST' && sub === 'cashflow/send') return json(await CF.sendNow(env, user));
    }
  }
  if (pathname.startsWith('/api/quotes')) {
    const body = method === 'POST' ? await request.json().catch(() => ({})) : {};
    if (method === 'GET' && pathname === '/api/quotes') return json(await Quotes.list(env, user, { scope: url.searchParams.get('scope') || 'open' }));
    if (pathname.startsWith('/api/quotes/prospects')) {
      const P = await import('./prospects.js');
      const sub = pathname.slice('/api/quotes/prospects'.length);
      if (method === 'GET' && sub === '') return json(await P.list(env, user, { show: url.searchParams.get('show') || 'open' }));
      if (method === 'GET' && sub === '/one') return json(await P.get(env, user, url.searchParams.get('id')));
      const post = { '/add': P.create, '/save': P.save, '/remove': P.remove, '/quote': P.startQuote };
      if (method === 'POST' && post[sub]) return json(await post[sub](env, user, body));
    }
    if (method === 'GET' && pathname === '/api/quotes/get') return json(await Quotes.get(env, user, url.searchParams.get('id')));
    if (method === 'GET' && pathname === '/api/quotes/people') return json({ people: await Quotes.people(env) });
    if (method === 'GET' && pathname === '/api/quotes/customers') {
      const { customerList } = await import('./calls.js');
      return json(await customerList(env, user, 'quotes'));
    }
    if (method === 'POST' && pathname === '/api/quotes/create') return json(await Quotes.create(env, user, body));
    if (method === 'POST' && pathname === '/api/quotes/link-project') {
      const r = await Quotes.linkProject(env, user, body);
      await Audit.record(env, user, { area: 'Quotes', action: 'New customer\'s quote put in their project', subjectType: 'quote', subjectId: String(body.id),
        changes: [{ label: 'Customer', before: r.was || '', after: `${r.customer} (${r.project})` }] });
      return json(r);
    }
    if (method === 'POST' && pathname === '/api/quotes/category') {
      const r = await Quotes.setCategory(env, user, body);
      if (r.changed) await Audit.record(env, user, { area: 'Quotes', action: body.on ? 'Category added' : 'Category removed', subjectType: 'quote', subjectId: String(body.id), label: r.quoteKey,
        changes: [{ label: 'Category', before: body.on ? '' : body.discipline, after: body.on ? body.discipline : '' }] });
      return json(r);
    }
    if (method === 'POST' && pathname === '/api/quotes/team') {
      const r = await Quotes.setTeam(env, user, body);
      await Audit.record(env, user, { area: 'Quotes', action: 'Promtek Team changed', subjectType: 'quote', subjectId: String(body.id), changes: [{ label: 'Team', before: '', after: body.team }] });
      return json(r);
    }
    // Every open quote in Jira, whoever made it and wherever.
    if (method === 'GET' && pathname === '/api/quotes/open') {
      if (!user.can?.quotes) return json({ error: 'Only the sales team and team leads see every quote.' }, 403);
      const Lists = await import('./customer-lists.js');
      // Read Jira now when asked, at most once a minute.
      if (url.searchParams.get('refresh') === '1' && Date.now() - Number((await getState(env, 'lists_at')) || 0) > 60_000) {
        await Lists.run(env, { force: true }).catch((err) => console.error('Jira lists', err));
      }
      const data = await Lists.openQuotes(env);
      const { customerProjects } = await import('./jira.js');
      const names = new Map((await customerProjects(env).catch(() => [])).map((p) => [p.key, p.name]));
      const country = await (await import('./country.js')).scopeFor(env, user, 'quotes');
      return json({ ...data, quotes: data.quotes.filter((q) => country.seesProject(q.project)).map((q) => ({ ...q, customer: names.get(q.project) || q.hubCustomer || q.project })), teams: Quotes.QUOTE_TEAMS });
    }
    if (method === 'POST' && pathname === '/api/quotes/section') return json(await Quotes.saveSection(env, user, body));
    if (method === 'POST' && pathname === '/api/quotes/status') return json(await Quotes.setStatus(env, user, body));
    if (method === 'POST' && pathname === '/api/quotes/description') return json(await Quotes.saveDescription(env, user, body));
    if (method === 'POST' && pathname === '/api/quotes/ask') return json(await Quotes.ask(env, user, body));
    if (method === 'POST' && pathname === '/api/quotes/answer') return json(await Quotes.answer(env, user, body));
    if (method === 'POST' && pathname === '/api/quotes/use-answer') return json(await Quotes.useAnswer(env, user, body.requestId));
    if (method === 'POST' && pathname === '/api/quotes/retry-jira') return json(await Quotes.retryJira(env, body.id));
    if (method === 'POST' && pathname === '/api/quotes/check-counts') return json(await Quotes.checkCounts(env, user, body));
    // The customer contact, items, and building the quote in Quoter.
    if (method === 'POST' && pathname === '/api/quotes/contact') return json(await Quotes.saveContact(env, user, body));
    if (method === 'POST' && pathname === '/api/quotes/line') return json(await Quotes.saveLine(env, user, body));
    if (method === 'POST' && pathname === '/api/quotes/line-remove') return json(await Quotes.removeLine(env, user, body));
    if (method === 'POST' && pathname === '/api/quotes/line-move') return json(await Quotes.moveLine(env, user, body));
    if (method === 'POST' && pathname === '/api/quotes/invoicing') return json(await Quotes.saveInvoicing(env, user, body));
    if (method === 'POST' && pathname === '/api/quotes/extra') return json(await Quotes.saveExtra(env, user, body));
    if (method === 'POST' && pathname === '/api/quotes/condor-item') return json(await Quotes.condorItem(env, user, body));
    if (method === 'POST' && pathname === '/api/quotes/miles') return json(await Quotes.miles(env, user, body));
    if (method === 'POST' && pathname === '/api/quotes/spares') return json(await Quotes.setSpares(env, user, body));
    if (method === 'POST' && pathname === '/api/quotes/spare') return json(await Quotes.spareItem(env, user, body));
    if (method === 'POST' && pathname === '/api/quotes/spare-section') return json(await Quotes.spareSection(env, user, body));
    if (method === 'POST' && pathname === '/api/quotes/price-check') return json(await Quotes.priceCheck(env, user, body));
    if (method === 'POST' && pathname === '/api/quotes/link-status') return json(await Quotes.linkStatus(env, user, body));
    if (method === 'POST' && pathname === '/api/quotes/supplier-page') return json(await Quotes.supplierPage(env, user, body));
    if (method === 'GET' && pathname === '/api/quotes/items') return json(await Quotes.searchItems(env, user, { q: url.searchParams.get('q'), quoteId: url.searchParams.get('quote'), grp: url.searchParams.get('grp') }));
    if (method === 'POST' && pathname === '/api/quotes/build') {
      const r = await Quotes.buildInQuoter(env, user, { ...body, origin: url.origin });
      if (r.done) await Audit.record(env, user, { area: 'Quotes', action: 'Quote built in Quoter', subjectType: 'quote', subjectId: String(body.id), label: r.quoteKey, changes: [{ label: 'Quoter quote', before: '', after: r.number || r.quoterId }] });
      return json(r);
    }
    if (method === 'POST' && pathname === '/api/quotes/remake-in-quoter') {
      const r = await Quotes.remakeInQuoter(env, user, body);
      await Audit.record(env, user, { area: 'Quotes', action: 'Quote set to be made again in Quoter', subjectType: 'quote', subjectId: String(body.id), label: r.quoteKey, changes: [{ label: 'Quoter quote', before: r.was || '', after: '' }] });
      return json(r);
    }
    if (method === 'GET' && pathname === '/api/quotes/scalepad-refusals') {
      if (!user.isAdmin) return json({ error: 'Admins only.' }, 403);
      return json({ list: await (await import('./scalepad.js')).lastRefusal(env) });
    }
    if (pathname.startsWith('/api/quotes/quoter/')) {
      const Qr = await import('./quoter.js');
      const sub = pathname.slice('/api/quotes/quoter/'.length);
      if (method === 'POST' && sub === 'picture-probe') {
        if (!user.isAdmin) return json({ error: 'Admins only.' }, 403);
        return json(await (await import('./scalepad.js')).pictureProbe(env, body || {}));
      }
      if (method === 'GET' && sub === 'settings') {
        if (!user.isAdmin) return json({ error: 'Admins only.' }, 403);
        const templates = Qr.configured(env) ? await Qr.templates(env).catch((err) => ({ error: err.message })) : null;
        return json({ settings: await Qr.settings(env), configured: Qr.configured(env), via: Qr.viaScalePad(env) ? 'scalepad' : 'quoter', templates,
          lastRefusal: Qr.viaScalePad(env) ? await (await import('./scalepad.js')).lastRefusal(env) : null,
          lastAccepted: Qr.viaScalePad(env) ? await (await import('./scalepad.js')).lastAccepted(env) : null,
          lastPicture: Qr.viaScalePad(env) ? await (await import('./scalepad.js')).lastPictureAccepted(env) : null, keys: Qr.TEMPLATE_KEYS, per: Qr.PER, marker: Qr.MARKER,
          items: await Qr.itemCount(env), itemsAt: await getState(env, 'quoter_items_at'),
          labourItems: ((await env.DB.prepare("SELECT DISTINCT name FROM quoter_items WHERE COALESCE(category, '') NOT IN ('Hardware', 'Invoicing') ORDER BY name").all().catch(() => ({ results: [] }))).results || []).map((r) => r.name),
          allItems: ((await env.DB.prepare('SELECT DISTINCT name FROM quoter_items ORDER BY name LIMIT 5000').all().catch(() => ({ results: [] }))).results || []).map((r) => r.name),
          itemLinks: await Quotes.itemLinks(env) });
      }
      if (method === 'POST' && sub === 'item-link') {
        if (!user.isAdmin) return json({ error: 'Admins only.' }, 403);
        return json(await Quotes.supplierPage(env, user, { key: body.key, url: body.url }));
      }
      if (method === 'POST' && sub === 'settings') return json(await Qr.saveSettings(env, user, body));
      if (method === 'POST' && sub === 'sync') return json(await Qr.syncItems(env, user));
      if (method === 'POST' && sub === 'import') return json(await Qr.importItems(env, user, body));
    }
  }

  if (pathname.startsWith('/api/jobs') || pathname.startsWith('/api/modifiers') || pathname === '/api/approvals') {
    const body = method === 'POST' ? await request.json().catch(() => ({})) : {};
    if (pathname === '/api/jobs/involve' || pathname === '/api/jobs/uninvolve') {
      const C = await import('./country.js');
      const input = method === 'POST' ? body : { kind: 'job', key: url.searchParams.get('key') };
      return json(await involveRoute(env, user, C, pathname.endsWith('uninvolve') ? 'uninvolve' : method === 'POST' ? 'involve' : 'involvement', { ...input, kind: 'job' }));
    }
    if (method === 'GET' && pathname === '/api/jobs') return json(await Disputes.listActive(env, user, { scope: url.searchParams.get('scope') || 'mine' }));
    if (method === 'POST' && pathname === '/api/jobs/history/drive') {
      const JH = await import('./jobs-history.js');
      const r = await JH.setDrive(env, user, body);
      await Audit.record(env, user, { area: 'Jobs', action: r.set ? 'Set a job\'s Google Drive link' : 'Took off a job\'s Google Drive link', subjectType: 'job', subjectId: r.key, label: r.key, note: r.drive }).catch(() => {});
      return json(r);
    }
    if (method === 'GET' && pathname === '/api/jobs/history') return json(await (await import('./jobs-history.js')).history(env, user, { from: url.searchParams.get('from'), to: url.searchParams.get('to') }));
    if (method === 'GET' && pathname === '/api/jobs/category') return json(await Disputes.categoryDetail(env, url.searchParams.get('id')));
    if (method === 'POST' && pathname === '/api/jobs/order-date') return json(await Disputes.setOrderDate(env, user, body));
    if (method === 'POST' && pathname === '/api/jobs/dispute') return json(await Disputes.raiseDispute(env, user, body));
    if (method === 'POST' && pathname === '/api/jobs/dispute-withdraw') return json(await Disputes.withdrawDispute(env, user, body.id));
    if (method === 'POST' && pathname === '/api/jobs/dispute-decide') return json(await Disputes.decideDispute(env, user, body));
    if (method === 'GET' && pathname === '/api/jobs/subtasks') return json(await Disputes.subtasksOf(env, url.searchParams.get('keys')));
    if (method === 'GET' && pathname === '/api/jobs/transitions') return json(await Disputes.transitionsOf(env, url.searchParams.get('key'), user));
    if (method === 'POST' && pathname === '/api/jobs/transition') return json(await Disputes.transition(env, user, body));
    // Orders from Quoter, set up in Jira (the Jobs settings).
    if (pathname.startsWith('/api/jobs/orders')) {
      const OS = await import('./order-setup.js');
      if (method === 'GET' && pathname === '/api/jobs/orders') return json(await OS.overview(env, user));
      if (method === 'GET' && pathname === '/api/jobs/orders/preview') return json(await OS.preview(env, user, { id: url.searchParams.get('id') }));
      if (method === 'POST' && pathname === '/api/jobs/orders/settings') return json(await OS.saveSettings(env, user, body));
      if (method === 'POST' && pathname === '/api/jobs/orders/test') return json(await OS.test(env, user, body));
      if (method === 'POST' && pathname === '/api/jobs/orders/act') return json(await OS.act(env, user, body));
      if (method === 'POST' && pathname === '/api/jobs/orders/fix') return json(await OS.fix(env, user, body));
    }
    if (method === 'POST' && pathname === '/api/jobs/sub-assignee') return json(await Disputes.setSubAssignee(env, user, body));
    // A job file's kind of document: For the customer kinds show on the customer's portal.
    if (method === 'POST' && pathname === '/api/jobs/file-kind') return json(await (await import('./job-files.js')).setKind(env, user, body));
    if (method === 'POST' && pathname === '/api/jobs/file-name') return json(await (await import('./job-files.js')).setName(env, user, body));
    if (method === 'GET' && pathname === '/api/jobs/file') return (await import('./job-files.js')).content(env, user, url.searchParams.get('id'));
    if (method === 'POST' && pathname === '/api/jobs/difficulty') return json(await Disputes.setDifficulty(env, user, body));
    if (method === 'GET' && pathname === '/api/approvals') {
      const [disputes, modifiers, supervised, countChecks] = await Promise.all([
        Disputes.pendingDisputes(env, user), Modifiers.pending(env, user), Modifiers.supervised(env, user), Quotes.pendingCountChecks(env, user)]);
      return json({ disputes, modifiers, supervised, countChecks });
    }
    if (method === 'GET' && pathname === '/api/modifiers') return json(await Modifiers.mine(env, user));
    if (method === 'POST' && pathname === '/api/modifiers/request') return json(await Modifiers.request(env, user, body));
    if (method === 'POST' && pathname === '/api/modifiers/end') return json(await Modifiers.end(env, user, body.id));
    if (method === 'POST' && pathname === '/api/modifiers/decide') return json(await Modifiers.decide(env, user, body));
  }

  if (pathname.startsWith('/api/it/')) {
    const body = method === 'POST' ? await request.json().catch(() => ({})) : {};
    if (method === 'GET' && pathname === '/api/it/options') return json(await It.options(env));
    if (method === 'GET' && pathname === '/api/it/assets') return json({ assets: await It.myAssets(env, user.accountId, url.searchParams.get('q')) });
    if (method === 'GET' && pathname === '/api/it/requests') return json(await It.myRequests(env, user, { all: url.searchParams.get('all') === '1' }));
    if (method === 'POST' && pathname === '/api/it/raise') return json(await It.raise(env, user, body));
  }

  if (pathname.startsWith('/api/content/')) {
    const C = await import('./content.js');
    const what = pathname.slice('/api/content/'.length);
    const q = (k) => url.searchParams.get(k);
    if (method === 'GET') {
      if (what === 'list') return json(await C.list(env, user));
      if (what === 'settings') return json(await C.settings(env, user));
      if (what === 'thumb') return await C.thumbnail(env, q('id'), Math.min(800, Math.max(100, Number(q('size')) || 400)));
      if (what === 'file') return await C.file(env, q('id'), { download: q('download') === '1', range: request.headers.get('range') });
    }
    if (method === 'POST' && what === 'upload') {
      const r = await C.upload(env, user, request, url);
      await Audit.record(env, user, { area: 'Content Library', action: 'Uploaded a file', subjectType: 'content', subjectId: r.id, label: r.name }).catch(() => {});
      return json(r);
    }
    if (method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const posts = {
        rename: [C.rename, (r) => ({ action: 'Renamed', label: `${r.before} → ${r.name}` })],
        move: [C.move, (r) => ({ action: 'Moved', label: `${r.name} → ${r.to}` })],
        details: [C.details, (r) => ({ action: 'Changed the description or tags of', label: r.name })],
        delete: [C.remove, (r) => ({ action: 'Deleted (to Drive\'s bin)', label: r.name })],
        folder: [C.newFolder, (r) => ({ action: 'Made a folder', label: r.name })],
        cover: [C.cover, (r) => ({ action: 'Changed the picture on a folder', label: r.picture ? `${r.name}: ${r.picture}` : `${r.name}: the newest picture in it` })],
        settings: [C.saveSettings, (r) => ({ action: 'Set the Content Library\'s Drive folder', label: r.name })],
        refresh: [C.refresh, null],
      };
      if (posts[what]) {
        const [fn, note] = posts[what];
        const r = await fn(env, user, body);
        if (note && !r.unchanged) { const n = note(r); await Audit.record(env, user, { area: 'Content Library', action: n.action, subjectType: 'content', subjectId: body.id || r.id || '', label: n.label }).catch(() => {}); }
        return json(r);
      }
    }
  }

  // Condor customers: open to everyone signed in; the Condor team keeps them.
  if (pathname === '/api/condor-sites' || pathname.startsWith('/api/condor-sites/')) {
    const CS = await import('./condor-sites.js');
    const what = pathname.slice('/api/condor-sites'.length).replace(/^\//, '');
    if (method === 'GET' && what === '') return json(await CS.list(env, user));
    if (what.startsWith('document')) {
      const CD = await import('./condor-doc.js');
      if (method === 'GET' && what === 'document') return json(await CD.get(env));
      if (method === 'GET' && what === 'document/media') return CD.media(env, url.searchParams.get('id'));
      const b = await request.json().catch(() => ({}));
      if (method === 'POST' && what === 'document') return json(await CD.save(env, user, b));
      if (method === 'POST' && what === 'document/reset') return json(await CD.reset(env, user));
      if (method === 'POST' && what === 'document/media') return json(await CD.addMedia(env, user, b));
      return json({ error: 'Not found' }, 404);
    }
    const body = method === 'POST' ? await request.json().catch(() => ({})) : null;
    if (method === 'POST' && what === 'save') return json(await CS.save(env, user, body));
    if (method === 'POST' && what === 'remove') return json(await CS.remove(env, user, body));
    if (method === 'POST' && what === 'versions') return json(await CS.saveVersions(env, user, body));
    if (method === 'POST' && what === 'rate') return json(await CS.saveRate(env, user, body));
    if (method === 'POST' && what === 'import') return json(await CS.importSheet(env, user, body));
    return json({ error: 'Not found' }, 404);
  }
  if (pathname.startsWith('/api/trainingdocs/')) {
    const D = await import('./training-docs.js');
    const what = pathname.slice('/api/trainingdocs/'.length);
    const q = (k) => url.searchParams.get(k);
    const audit = (action, subjectId, label) => Audit.record(env, user, { area: 'Training Docs', action, subjectType: 'trainingdocs', subjectId: String(subjectId || ''), label }).catch(() => {});
    if (method === 'GET') {
      if (what === 'list') return json(await D.list(env, user));
      if (what === 'settings') return json(await D.settings(env, user));
      if (what === 'thumb') return await D.thumbnail(env, q('id'), Math.min(800, Math.max(100, Number(q('size')) || 400)));
      if (what === 'file') return await D.file(env, q('id'), { download: q('download') === '1', range: request.headers.get('range') });
      if (what === 'suggestion') return await D.suggestionFile(env, user, q('id'), { download: q('download') === '1' });
    }
    if (method === 'POST' && what === 'upload') {
      const r = await D.upload(env, user, request, url);
      await audit('Uploaded a file', r.id, r.name);
      return json(r);
    }
    if (method === 'POST' && what === 'suggest') {
      const r = await D.suggest(env, user, request, url);
      await audit('Suggested a document for review', r.id, r.name);
      return json(r);
    }
    if (method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const posts = {
        rename: [D.rename, (r) => ({ action: 'Renamed', label: `${r.before} → ${r.name}` })],
        move: [D.move, (r) => ({ action: 'Moved', label: `${r.name} → ${r.to}` })],
        details: [D.details, (r) => ({ action: 'Changed the description or tags of', label: r.name })],
        delete: [D.remove, (r) => ({ action: 'Deleted (to Drive\'s bin)', label: r.name })],
        folder: [D.newFolder, (r) => ({ action: 'Made a folder', label: r.name })],
        cover: [D.cover, (r) => ({ action: 'Changed the picture on a folder', label: r.picture ? `${r.name}: ${r.picture}` : `${r.name}: the newest picture in it` })],
        review: [D.review, (r) => ({ action: r.declined ? 'Turned down a suggested document' : 'Approved a suggested document', label: r.declined ? r.name : `${r.name} → ${r.folder}` })],
        withdraw: [D.withdraw, (r) => ({ action: 'Took back a suggested document', label: r.name })],
        settings: [D.saveSettings, (r) => ({ action: 'Set the kinds of training and their Drive folders', label: (r.types || []).map((t) => t.name).join(', ') || 'none' })],
        refresh: [D.refresh, null],
      };
      if (posts[what]) {
        const [fn, note] = posts[what];
        const r = await fn(env, user, body);
        if (note && !r.unchanged) { const n = note(r); await audit(n.action, body.id || r.id || '', n.label); }
        return json(r);
      }
    }
  }

  if (pathname.startsWith('/api/assets/')) {
    const A = await import('./assets.js');
    const body = method === 'POST' ? await request.json().catch(() => ({})) : {};
    const q = (k) => url.searchParams.get(k);
    const what = pathname.slice('/api/assets/'.length);
    if (method === 'GET') {
      const gets = {
        list: () => A.list(env, user, { refresh: q('refresh') !== '0' }),
        asset: () => A.get(env, user, q('key')),
        choices: () => A.choices(env, user),
        settings: () => A.settings(env, user),
      };
      if (gets[what]) return json(await gets[what]());
    }
    if (method === 'POST') {
      const posts = { create: A.create, update: A.update, assign: A.assign, unassign: A.unassign, maintenance: A.maintenance, repaired: A.repaired, retire: A.retire, dispose: A.dispose, choice: A.addChoice, 'choice-remove': A.removeChoice, settings: A.setSettings };
      if (posts[what]) {
        const r = await posts[what](env, user, body);
        if (['create', 'retire', 'dispose', 'assign', 'unassign'].includes(what)) {
          await Audit.record(env, user, { area: 'Assets', action: { create: 'Added an asset', retire: 'Retired an asset', dispose: 'Disposed of an asset', assign: 'Assigned an asset', unassign: 'Recorded an asset handed back' }[what], subjectType: 'asset', subjectId: r.asset?.key || body.key, label: `${r.asset?.key || body.key}: ${r.asset?.summary || ''}` }).catch(() => {});
        }
        return json(r);
      }
    }
  }

  if (pathname.startsWith('/api/vehicles')) {
    const body = method === 'POST' ? await request.json().catch(() => ({})) : {};
    const vehicleCountry = onlyCountry(user, 'vehicles');
    if (method === 'GET' && pathname === '/api/vehicles') return json(await Vehicles.listVehicles(env, { country: vehicleCountry }));
    if (method === 'GET' && pathname === '/api/vehicles/week') return json(await Vehicles.weekBookings(env, url.searchParams.get('week') || londonDate(), { country: vehicleCountry }));
    if (method === 'GET' && pathname === '/api/vehicles/mine') return json(await Vehicles.myBookings(env, user));
    if (method === 'GET' && pathname === '/api/vehicles/check-schema') return json(Vehicles.checkSchema());
    if (method === 'GET' && pathname === '/api/vehicles/defects') return json(await Vehicles.listDefects(env, { status: url.searchParams.get('status') || 'open', country: vehicleCountry }));
    if (method === 'POST' && pathname === '/api/vehicles/book') return json(await Vehicles.book(env, user, body));
    if (method === 'POST' && pathname === '/api/vehicles/cancel') return json(await Vehicles.cancelBooking(env, user, body.id));
    if (method === 'POST' && pathname === '/api/vehicles/check') return json(await Vehicles.submitCheck(env, user, body));
    if (method === 'POST' && pathname === '/api/vehicles/resolve-defect') {
      if (!user.isLead) return json({ error: 'Only team leads and admins can clear defects.' }, 403);
      return json(await Vehicles.resolveDefect(env, user, body));
    }
  }

  if (pathname.startsWith('/api/pow/')) {
    const body = method === 'POST' ? await request.json().catch(() => ({})) : {};
    if (method === 'GET' && pathname === '/api/pow/schema') {
      return json({ ...Pow.formSchema(), ras: (await Pow.raLibrary(env)).map((r) => r.title) });
    }
    if (method === 'GET' && pathname === '/api/pow/browse') return json(await Pow.browseVisits(env, url.searchParams.get('node') || 'root'));
    if (method === 'GET' && pathname === '/api/pow/visit') return json(await Pow.visitDetails(env, url.searchParams.get('issueKey')));
    if (method === 'GET' && pathname === '/api/pow/forms') {
      return json(await Pow.listForms(env, user, { all: url.searchParams.get('all') === '1' && user.isLead }));
    }
    if (method === 'GET' && pathname === '/api/pow/form') return json(await Pow.getForm(env, user, url.searchParams.get('id')));
    if (method === 'GET' && pathname === '/api/pow/pdf') {
      const { bytes, filename } = await Pow.renderPdf(env, user, url.searchParams.get('id'));
      return new Response(bytes, {
        headers: {
          'content-type': 'application/pdf',
          'content-disposition': `inline; filename="${filename}"`,
          'cache-control': 'no-store',
        },
      });
    }
    if (method === 'POST' && pathname === '/api/pow/draft') return json(await Pow.saveDraft(env, user, body));
    if (method === 'POST' && pathname === '/api/pow/submit') return json(await Pow.submitForm(env, user, body));
    if (method === 'POST' && pathname === '/api/pow/delete') return json(await Pow.deleteDraft(env, user, body.id));
  }

  if (method === 'GET' && pathname === '/api/home') return json(await Home.feed(env, user));
  if (method === 'GET' && pathname === '/api/home/tasks') return json(await (await import('./tasks.js')).quickTasks(env, user));

  if (pathname.startsWith('/api/eotq')) {
    const q = (k) => url.searchParams.get(k);
    // A certificate arrives as the file itself.
    if (method === 'POST' && pathname === '/api/eotq/certificate') return json(await Eotq.uploadCertificate(env, user, q('round'), request));
    if (method === 'GET' && pathname === '/api/eotq/certificate') {
      const f = await Eotq.certificateFile(env, user, q('round'));
      return new Response(f.bytes, { headers: { 'content-type': f.mime, 'content-disposition': `inline; filename="${f.filename.replace(/"/g, '')}"`, 'cache-control': 'private, max-age=300' } });
    }
    if (method === 'GET' && pathname === '/api/eotq/export.csv') {
      const { body: text, filename } = await Eotq.csv(env, user, q('round'));
      return new Response(text, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${filename}"`, 'cache-control': 'no-store' } });
    }
    const body = method === 'POST' ? await request.json().catch(() => ({})) : {};
    if (method === 'GET' && pathname === '/api/eotq') return json(await Eotq.page(env, user));
    if (method === 'POST' && pathname === '/api/eotq/vote') return json(await Eotq.vote(env, user, body));
    if (method === 'POST' && pathname === '/api/eotq/edit') return json(await Eotq.edit(env, user, body));
    if (method === 'POST' && pathname === '/api/eotq/withdraw') return json(await Eotq.withdraw(env, user, body));
    if (method === 'POST' && pathname === '/api/eotq/seen') return json(await Eotq.markSeen(env, user));
    if (method === 'GET' && pathname === '/api/eotq/history') return json(await Eotq.history(env, user));
    if (method === 'GET' && pathname === '/api/eotq/certificate-data') return json(await Eotq.certificateData(env, user, q('round')));
    if (method === 'POST' && pathname === '/api/eotq/certificate-remove') return json(await Eotq.removeCertificate(env, user, body.roundId));
    if (method === 'GET' && pathname === '/api/eotq/manage') return json(await Eotq.manage(env, user, q('round')));
    if (method === 'POST' && pathname === '/api/eotq/round') return json(await Eotq.saveRound(env, user, body));
    if (method === 'GET' && pathname === '/api/eotq/settings') return json(await Eotq.settings(env, user));
    if (method === 'POST' && pathname === '/api/eotq/import') return json(await Eotq.importHistory(env, user, body));
    if (method === 'POST' && pathname === '/api/eotq/past-round') return json(await Eotq.addPastRound(env, user, body));
    if (method === 'POST' && pathname === '/api/eotq/past-round-remove') return json(await Eotq.removePastRound(env, user, body));
    if (method === 'POST' && pathname === '/api/eotq/link') return json(await Eotq.link(env, user, body));
    if (method === 'POST' && pathname === '/api/eotq/winner') return json(await Eotq.chooseWinner(env, user, body));
  }

  if (pathname.startsWith('/api/customers')) {
    const Cu = await import('./customers.js');
    const q = (k) => url.searchParams.get(k);
    if (method === 'GET' && pathname === '/api/customers') return json(await Cu.list(env, user));
    if (method === 'GET' && pathname === '/api/customers/one') return json(await Cu.detail(env, user, q('key')));
    if (pathname.startsWith('/api/customers/portal')) {
      const Pt = await import('./portal.js');
      const origin = url.origin;
      if (method === 'GET' && pathname === '/api/customers/portal') return json(await Pt.status(env, user, q('key'), origin));
      if (method === 'GET' && pathname === '/api/customers/portals') return json(await Pt.linked(env, user));
      if (method === 'GET' && pathname === '/api/customers/portal/file') return (await import('./job-files.js')).content(env, user, q('id'));
      if (method === 'GET' && pathname === '/api/customers/portal/docs') {
        if (!Pt.canManage(user) && !user.isAdmin) return json({ error: 'Only those who look after customer portals see this.' }, 403);
        return json(await (await import('./job-files.js')).forCustomer(env, user, q('key'), { fresh: q('fresh') === '1' }));
      }
      if (method === 'POST') {
        const b = await request.json().catch(() => ({}));
        const act = pathname.slice('/api/customers/portal/'.length);
        const label = async () => (await env.DB.prepare('SELECT name FROM customers WHERE project_key = ?').bind(String(b.key || '').toUpperCase()).first().catch(() => null))?.name || b.key;
        const log = async (action) => Audit.record(env, user, { area: 'Customers', action, subjectType: 'customer', subjectId: String(b.key || '').toUpperCase(), label: await label() }).catch(() => {});
        if (act === 'make') { const r = await Pt.make(env, user, b.key, origin); await log('made a customer portal link'); return json(r); }
        if (act === 'reset') { const r = await Pt.reset(env, user, b.key, origin); await log('replaced a customer portal link'); return json(r); }
        if (act === 'enabled') { const r = await Pt.setEnabled(env, user, b.key, Boolean(b.on), origin); await log(b.on ? 'switched a customer portal on' : 'switched a customer portal off'); return json(r); }
        if (act === 'sections') return json(await Pt.setSections(env, user, b.key, b.sections, origin));
        if (act === 'file-kind') return json(await (await import('./job-files.js')).setKind(env, user, b));
        if (act === 'file-name') return json(await (await import('./job-files.js')).setName(env, user, b));
      }
      return json({ error: 'Not found' }, 404);
    }
    if (pathname === '/api/customers/logo') {
      const Ho = await import('./handover.js');
      if (method === 'GET') return Ho.logo(env, user, q('key'));
      if (method === 'POST') {
        const r = await Ho.setLogo(env, user, q('key'), request);
        await Audit.record(env, user, { area: 'Customers', action: 'changed the company logo', subjectType: 'customer', subjectId: String(q('key') || '').toUpperCase(), label: r.label }).catch(() => {});
        return json(r);
      }
      if (method === 'DELETE') {
        const r = await Ho.removeLogo(env, user, q('key'));
        await Audit.record(env, user, { area: 'Customers', action: 'removed the company logo', subjectType: 'customer', subjectId: String(q('key') || '').toUpperCase(), label: r.label }).catch(() => {});
        return json(r);
      }
    }
    if (pathname.startsWith('/api/customers/handover')) {
      const Ho = await import('./handover.js');
      if (method === 'GET' && pathname === '/api/customers/handover') return json(await Ho.view(env, user, q('key')));
      if (method === 'GET' && pathname === '/api/customers/handover/image') return Ho.image(env, user, q('id'));
      if (method === 'POST' && pathname === '/api/customers/handover/image') return json(await Ho.addImage(env, user, q('key'), request));
      if (method === 'GET' && pathname === '/api/customers/handover/live') return json(await Ho.live(env, user, q('key'), { fresh: q('fresh') === '1' }));
      if (method === 'GET' && pathname === '/api/customers/handover/find') return json(await Ho.findIssue(env, user, { key: q('key'), q: q('q') }));
      if (method === 'POST' && pathname === '/api/customers/handover/miles') return json(await Ho.workOutMiles(env, user, (await request.json().catch(() => ({}))).key));
      if (method === 'POST' && pathname === '/api/customers/handover/save') {
        const b = await request.json().catch(() => ({}));
        const r = await Ho.save(env, user, b);
        await Audit.record(env, user, { area: 'Customers', action: `updated the handover: ${r.title}`, subjectType: 'customer', subjectId: String(b.key || '').toUpperCase(), label: r.label }).catch(() => {});
        return json(r);
      }
      return json({ error: 'Not found' }, 404);
    }
    if (method === 'GET' && pathname === '/api/customers/stats') return json(await Cu.stats(env, user, q('key'), { fresh: q('fresh') === '1' }));
    if (method === 'GET' && pathname === '/api/customers/comms') return json(await Cu.comms(env, user, q('key'), { fresh: q('fresh') === '1' }));
    const post = { 'site-save': Cu.saveSite, 'site-remove': Cu.removeSite, 'contact-save': Cu.saveContact, 'contact-remove': Cu.removeContact, 'contact-primary': Cu.setPrimary };
    const sub = pathname.slice('/api/customers/'.length);
    if (method === 'POST' && post[sub]) return json(await post[sub](env, user, await request.json().catch(() => ({}))));
  }

  if (pathname === '/api/custfeedback' && method === 'GET') return json(await (await import('./custfeedback.js')).list(env, user));
  if (pathname === '/api/custfeedback/done' && method === 'POST') return json(await (await import('./custfeedback.js')).markDone(env, user, await request.json().catch(() => ({}))));

  // Features: what each tile does and what's being worked on (account menu → Features).
  if (pathname.startsWith('/api/features')) {
    const F = await import('./features-api.js');
    const sub = pathname.slice('/api/features'.length).replace(/^\//, '');
    if (method === 'GET' && !sub) return json(await F.list(env, user));
    if (method === 'GET' && sub === 'latest') return json(await F.latest(env, user));
    const post = { edit: F.edit, add: F.add, remove: F.removeOwn, plan: F.planSave, 'plan-remove': F.planRemove, 'plan-move': F.planMove };
    if (method === 'POST' && post[sub]) return json(await post[sub](env, user, await request.json().catch(() => ({}))));
  }

  // Stock: the workshop's parts, held for work orders and traced from delivery to job.
  if (pathname.startsWith('/api/stock')) {
    const S = await import('./stock.js');
    const q = (k) => url.searchParams.get(k);
    const sub = pathname.slice('/api/stock/'.length);
    if (method === 'GET') {
      const get = {
        orders: () => S.orders(env, user, { status: q('status') || 'open', sync: q('sync') !== '0' }),
        order: () => S.orderDetail(env, user, q('id')),
        lookup: () => S.lookup(env, user, q('code')),
        suggest: async () => ({ items: await S.suggest(env, q('q')) }),
        barcode: () => S.barcodeLookup(env, user, q('code')),
        items: () => S.itemsList(env, user, { q: q('q') || '' }),
        locations: () => S.locations(env),
        putaway: () => S.putaway(env, user, q('item')),
        expected: () => S.expectedList(env),
        waiting: () => S.waiting(env),
        'put-in': () => S.putIn(env, user, { code: q('code') }),
        'scan-info': () => S.scanInfo(env, user, { code: q('code') }),
        lists: () => S.lists(env),
        buy: () => S.buyList(env, user),
        panels: () => S.panels(env),
        'take-from': () => S.takeFromPreview(env, q('id')),
        checks: () => S.checks(env),
        check: () => S.checkView(env, user, q('id')),
        'check-location': () => S.checkLocation(env, user, { checkId: q('id'), location: q('code') }),
        trace: () => S.trace(env, user, Object.fromEntries(url.searchParams)),
        unit: () => S.unitHistory(env, user, q('id')),
        recall: () => S.recall(env, user, { lot: q('lot'), itemId: q('item'), supplier: q('supplier') }),
        dashboard: () => S.dashboard(env, user),
        time: () => S.timeSuggest(env, user, q('date')),
        settings: () => S.settings(env, user),
        'needs-deleted': () => S.needsDeleted(env, user),
        labels: () => S.labels(env, user, { units: q('units'), locations: q('locations'), items: q('items') }),
        'print-job': async () => (await import('./station.js')).jobStatus(env, user, q('id')),
      };
      if (get[sub]) return json(S.forViewer(user, await get[sub]()));
    }
    if (method === 'POST') {
      const post = {
        sync: (b) => S.syncOrders(env, { force: true }), item: S.itemSave, 'item-remove': S.itemRemove, alias: S.addAlias, location: S.locationSave, 'location-remove': S.locationRemove,
        intake: S.intake, 'put-in': S.putIn, 'list-add': S.listAdd, internal: S.useInternal, 'intake-issue': S.intakeIssue, expected: S.expectedSave, 'expected-remove': S.expectedRemove, ordered: S.markOrdered,
        need: S.needAdd, 'need-set': S.needSet, manual: S.addManualOrder, panel: S.panelSave, 'panel-remove': S.panelRemove, 'panel-apply': S.panelApply,
        priority: S.setPriority, 'take-from': S.takeFrom, reassign: S.reassign, hold: S.hold, 'order-status': S.setOrderStatus,
        pick: S.pick, return: S.giveBack, quarantine: S.quarantine, 'quarantine-release': S.releaseQuarantine, relocate: S.relocate,
        complete: S.complete, reopen: S.reopen, plan: S.planSave, 'plan-remove': S.planRemove, 'check-start': S.checkStart, 'check-count': S.checkCount,
        'check-finish': S.checkFinish, 'import-quoter': S.importQuoter, 'import-quoter-list': S.importQuoterList, 'location-full': S.locationFull, 'locations-place': S.locationsPlace, 'bin-for': S.binFor, 'to-quoter': (e, u, b) => { if (!S.canManage(u)) throw Object.assign(new Error('A team lead, management or a developer does that.'), { status: 403 }); return S.toQuoter(e, b.id); }, 'need-restore': S.needRestore, print: async (e, u, b) => (await import('./station.js')).sendLabels(e, u, b), 'print-test': async (e, u) => { if (!S.canManage(u)) throw Object.assign(new Error('A team lead, management or a developer does that.'), { status: 403 }); return (await import('./station.js')).testLabel(e, u); }, 'check-apply': S.checkApply, 'time-hide': S.timeHide, settings: S.setSettings, recheck: S.recheckOrders,
      };
      if (post[sub]) {
        const body = await request.json().catch(() => ({}));
        try { return json(S.forViewer(user, await (sub === 'sync' ? post[sub](body) : post[sub](env, user, body)))); }
        catch (err) { if (err.confirm) return json({ error: err.message, confirm: err.confirm, fromKey: err.fromKey || null }, err.status || 409); throw err; }
      }
    }
  }

  // Performance: costs, Units and Velocity, prices and department scores. Named people only.
  if (pathname.startsWith('/api/performance/')) {
    const P = await import('./performance.js');
    const q = (k) => url.searchParams.get(k);
    const sub = pathname.slice('/api/performance/'.length);
    if (method === 'GET') {
      const get = {
        overview: () => P.overview(env, user, { country: q('country'), months: q('months'), live: q('live') === '1' }),
        people: () => P.people(env, user, { country: q('country') }),
        person: () => P.personDetail(env, user, { id: q('id'), country: q('country') }),
        settings: () => P.settingsView(env, user, { country: q('country') }),
        xp: () => P.xpView(env, user),
        workload: async () => (await import('./forecast.js')).forecast(env, user, { country: q('country') }),
      };
      if (get[sub]) return json(await get[sub]());
    }
    if (method === 'POST') {
      const post = { person: P.savePerson, settings: P.saveSettings, expense: P.saveExpense, 'expense-remove': P.removeExpense,
        revenue: P.saveRevenue, 'revenue-remove': P.removeRevenue, access: P.saveAccess, 'people-access': P.savePeopleAccess, 'person-add': P.addPerson, 'person-remove': P.removePerson, refresh: (e, u) => P.refreshNow(e, u),
        xp: P.saveXpSettings, 'xp-now': async (e, u) => { P.mustSee(u); if (!u.isAdmin) throw Object.assign(new Error('Admins only.'), { status: 403 }); return P.freezeXpFactors(e, { force: true }); } };
      if (post[sub]) return json(await post[sub](env, user, await request.json().catch(() => ({}))));
    }
  }

  // Job documents: chosen per category, filled in on the job, laid out by the hub and put on the category in Jira.
  if (pathname.startsWith('/api/docs')) {
    const D = await import('./docs.js');
    const q = (k) => url.searchParams.get(k);
    const sub = pathname.slice('/api/docs'.length);
    if (method === 'GET') {
      if (sub === '/category') return json(await D.forCategory(env, user, q('id')));
      if (sub === '/open') return json(await D.open(env, user, { id: q('id'), categoryId: q('category'), type: q('type') }));
      if (sub === '/mine') return json(await D.mine(env, user));
      if (sub === '/changes') return json(await D.changes(env, user, { id: q('id'), since: q('since'), session: q('session'), field: q('field') }));
      if (sub === '/library') return json(await D.libraryView(env, user));
      if (sub === '/drive') return json(await D.driveView(env, user));
      if (sub === '/type') return json(await D.typeDef(env, user, q('id')));
      if (sub === '/photo') return new Response(await D.photo(env, user, q('id')), { headers: { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' } });
      if (sub === '/preview') {
        const { bytes, filename } = await D.preview(env, user, q('id'));
        return new Response(bytes, { headers: { 'content-type': 'application/pdf', 'content-disposition': `inline; filename="${filename.replace(/[^\w .()-]+/g, '_')}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
      }
    }
    if (method === 'POST' && sub === '/type-preview') {
      const { bytes, filename } = await D.previewType(env, user, await request.json().catch(() => ({})));
      return new Response(bytes, { headers: { 'content-type': 'application/pdf', 'content-disposition': `inline; filename="${filename.replace(/[^\w .()-]+/g, '_')}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
    }
    if (method === 'POST' && sub === '/photo') return json(await D.addPhoto(env, user, { id: q('id'), field: q('field'), caption: q('caption') }, request));
    if (method === 'POST' && sub === '/file') return json(await D.addFile(env, user, { id: q('id'), field: q('field'), name: q('name') }, request));
    const post = { '/needs': D.setNeeds, '/save': D.save, '/remove': D.removeDoc, '/finish': D.finish, '/reopen': D.reopen, '/log': D.logTime, '/photo-change': D.photoChange, '/file-remove': D.removeFile, '/type': D.saveType, '/usual': D.saveUsual, '/type-remove': D.removeType, '/type-restore': D.restoreType, '/drive': D.driveSet, '/drive-retry': D.driveRetry, '/drive-check': D.driveCheck };
    if (method === 'POST' && post[sub]) return json(await post[sub](env, user, await request.json().catch(() => ({}))));
  }

  if (pathname.startsWith('/api/coshh')) {
    const C = await import('./coshh.js');
    const q = (k) => url.searchParams.get(k);
    if (method === 'GET' && pathname === '/api/coshh') return json(await C.list(env, user));
    if (method === 'GET' && pathname === '/api/coshh/item') return json(await C.get(env, user, q('id')));
    if (method === 'GET' && pathname === '/api/coshh/photo') {
      const bytes = await C.photo(env, user, q('id'));
      return new Response(bytes, { headers: { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' } });
    }
    if (method === 'GET' && pathname === '/api/coshh/file') {
      const f = await C.download(env, user, q('id'));
      const safe = f.name.replace(/[^\w .()-]+/g, '_');
      return new Response(f.bytes, { headers: { 'content-type': f.type, 'content-disposition': `${q('download') ? 'attachment' : 'inline'}; filename="${safe}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
    }
    if (method === 'POST' && pathname === '/api/coshh/photo') return json(await C.addPhoto(env, user, q('id'), request));
    if (method === 'GET' && pathname === '/api/coshh/sheet') {
      const r = await C.sheet(env, user, q('url'));
      if (r.kind === 'pdf') return new Response(r.bytes, { headers: { 'content-type': 'application/pdf', 'cache-control': 'private, max-age=3600', 'x-content-type-options': 'nosniff', 'x-sheet-url': encodeURI(r.url), 'content-disposition': 'inline' } });
      return json(r);
    }
    const body = method === 'POST' ? await request.json().catch(() => ({})) : {};
    const post = { save: C.save, submit: C.submit, review: C.review, 'in-house': C.setInHouse, locations: C.setLocations, details: C.setDetails, remove: C.remove,
      'photo-remove': C.removePhoto, refile: C.refile, import: C.importFromConfluence, change: C.change, release: C.release, 'release-continue': C.continueRelease, 'undo-change': C.undoChange };
    const sub = pathname.slice('/api/coshh/'.length);
    if (method === 'POST' && post[sub]) return json(await post[sub](env, user, body));
  }

  if (pathname.startsWith('/api/nearmiss')) {
    const N = await import('./nearmiss.js');
    const body = method === 'POST' ? await request.json().catch(() => ({})) : {};
    if (method === 'GET' && pathname === '/api/nearmiss') return json(await N.setup(env, user));
    if (method === 'GET' && pathname === '/api/nearmiss/mine') return json(await N.mine(env, user));
    if (method === 'GET' && pathname === '/api/nearmiss/all') return json(await N.all(env, user, { status: url.searchParams.get('status') || 'open' }));
    if (method === 'GET' && pathname === '/api/nearmiss/get') return json(await N.get(env, user, url.searchParams.get('id')));
    if (method === 'POST' && pathname === '/api/nearmiss/submit') return json(await N.submit(env, user, body));
    if (method === 'POST' && pathname === '/api/nearmiss/review') return json(await N.review(env, user, body));
    if (method === 'GET' && pathname === '/api/nearmiss/export.csv') {
      const { body: text, filename } = await N.csv(env, user);
      return new Response(text, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${filename}"`, 'cache-control': 'no-store' } });
    }
  }

  if (pathname === '/api/forms/get' && method === 'GET') return json(await (await import('./forms.js')).get(env, user, url.searchParams.get('id')));
  if (pathname === '/api/forms/answer' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    return json(await (await import('./forms.js')).answer(env, user, body));
  }

  if (method === 'POST' && pathname === '/api/home/dismiss') {
    const body = await request.json().catch(() => ({}));
    return json(await Home.dismiss(env, user, body.id));
  }

  if (method === 'GET' && pathname === '/api/leaderboard') {
    return json(await leaderboard(env, { period: url.searchParams.get('period') || 'week', metric: url.searchParams.get('metric') === 'elo' ? 'elo' : 'xp',
      accountId: user.accountId, team: url.searchParams.get('team') || null }));
  }

  if (method === 'GET' && pathname === '/api/elo/history') {
    const accountId = url.searchParams.get('accountId') || user.accountId;
    if (!accountId) return json({ error: 'Your account isn\'t linked to a profile yet.' }, 404);
    if (accountId !== user.accountId && !user.isLead) return json({ error: 'Only team leads and admins can see someone else\'s history.' }, 403);
    const data = await Elo.history(env, accountId, user);
    return data ? json(data) : json({ error: 'No such person.' }, 404);
  }

  if (method === 'GET' && pathname === '/api/reports/me') {
    if (!user.accountId) return json({ error: 'Your account isn\'t linked to a profile yet.' }, 404);
    return json(await engineerReport(env, user.accountId, { weeks: 12 }));
  }

  if (pathname.startsWith('/api/reports/')) {
    if (!canTile(user, 'reports')) return json({ error: 'Team reports aren\'t open to you.' }, 403);

    if (method === 'GET' && pathname === '/api/reports/team') {
      return json(await teamWeeks(env, {
        weeks: Math.min(26, Number(url.searchParams.get('weeks')) || 8),
        team: url.searchParams.get('team') || null,
      }));
    }
    if (method === 'GET' && pathname === '/api/reports/days') {
      return json(await (await import('./reports.js')).teamDays(env, { week: url.searchParams.get('week'), team: url.searchParams.get('team') || null }));
    }
    if (method === 'GET' && pathname === '/api/reports/quoting') {
      return json(await quotingSummary(env, {
        discipline: url.searchParams.get('discipline') || null,
        minConfidence: url.searchParams.get('all') === '1' ? 'any' : 'good',
        team: url.searchParams.get('team') || null,
      }));
    }
    if (method === 'GET' && pathname === '/api/reports/stages') {
      const discipline = url.searchParams.get('discipline') || null;
      const [stages, difficulty] = await Promise.all([
        stageLibrary(env, { discipline, minJobs: Number(url.searchParams.get('minJobs')) || 2, team: url.searchParams.get('team') || null,
          customer: url.searchParams.get('customer') || null, groupBy: url.searchParams.get('group') || 'type' }),
        difficultyAnalysis(env, { discipline }),
      ]);
      return json({ ...stages, difficulty });
    }
    if (method === 'GET' && pathname === '/api/reports/condor') return json(await (await import('./condor-sites.js')).report(env, user, { region: url.searchParams.get('region') === 'sa' ? 'sa' : 'uk' }));
    if (method === 'GET' && pathname === '/api/reports/elo') {
      return json(await eloReport(env, {
        weeks: Math.min(104, Math.max(4, Number(url.searchParams.get('weeks')) || 26)),
        team: url.searchParams.get('team') || null,
      }));
    }
    if (method === 'GET' && pathname === '/api/reports/engineer') {
      const report = await engineerReport(env, url.searchParams.get('accountId'), { weeks: 12 });
      return report ? json(report) : json({ error: 'No such engineer.' }, 404);
    }
    if (method === 'GET' && pathname === '/api/reports/export') {
      const { filename, csv } = await exportCsv(env, {
        stageOptions: { discipline: url.searchParams.get('discipline') || null, team: url.searchParams.get('team') || null,
          customer: url.searchParams.get('customer') || null, groupBy: url.searchParams.get('group') || 'type', weeks: url.searchParams.get('weeks') },
        type: url.searchParams.get('type') || 'ledger',
        from: url.searchParams.get('from'),
        to: url.searchParams.get('to'),
        accountId: url.searchParams.get('accountId'),
      });
      return new Response(csv, {
        headers: {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': `attachment; filename="${filename}"`,
          'cache-control': 'no-store',
        },
      });
    }
  }

  if (pathname.startsWith('/api/admin/')) {
    if (!user.isAdmin && !(user.can.developer && DEVELOPER_ADMIN.has(pathname))) return json({ error: 'Only admins can do that.' }, 403);
    const body = method === 'POST' ? await request.json().catch(() => ({})) : {};

    if (method === 'GET' && pathname === '/api/admin/overview') return json(await adminOverview(env));
    if (pathname === '/api/admin/retired' && method === 'GET') return json(await (await import('./retired.js')).list(env));
    if (pathname === '/api/admin/retired' && method === 'POST') {
      const R = await import('./retired.js');
      const keys = String(body.keys || body.key || '').toUpperCase().split(/[\s,]+/).filter(Boolean);
      if (!keys.length) return json({ error: 'Give a project key.' }, 400);
      if (keys.length > 50) return json({ error: 'At most 50 at a time.' }, 400);
      const done = [];
      for (const k of keys) {
        const r = body.action === 'remove' ? await R.remove(env, k) : await R.add(env, { key: k, by: user.employee?.name || user.email });
        done.push(r.key);
        await Audit.record(env, user, { area: 'Admin', action: body.action === 'remove' ? 'Brought a project back into the hub' : 'Left a project out of the hub', subjectType: 'project', subjectId: r.key, label: r.key }).catch(() => {});
      }
      return json({ done, ...(await R.list(env)) });
    }
    if (pathname === '/api/admin/archive' && method === 'GET') return json(await (await import('./archive-lists.js')).status(env));
    if (pathname === '/api/admin/archive/step' && method === 'POST') {
      const A = await import('./archive-lists.js');
      const r = await A.step(env);
      return json({ ...(await A.status(env)), stepped: r });
    }
    if (pathname === '/api/admin/archive/stop' && method === 'POST') {
      const A = await import('./archive-lists.js');
      const run = await A.stop(env, { by: user.employee?.name || user.email });
      await Audit.record(env, user, { area: 'Admin', action: 'Stopped the monthly archive', subjectType: 'archive', subjectId: run.id, label: run.month }).catch(() => {});
      return json(await A.status(env));
    }
    if (pathname === '/api/admin/archive/find' && method === 'POST') {
      const r = await (await import('./archive-lists.js')).findItems(env);
      await Audit.record(env, user, { area: 'Admin', action: 'Found the archive items in Jira', subjectType: 'archive', subjectId: 'find', label: `${r.found} found` }).catch(() => {});
      return json(r);
    }
    if (pathname === '/api/admin/archive/run' && method === 'POST') {
      const A = await import('./archive-lists.js');
      const run = await A.start(env, { by: user.employee?.name || user.email });
      await Audit.record(env, user, { area: 'Admin', action: 'Started the monthly archive', subjectType: 'archive', subjectId: run.id, label: run.month }).catch(() => {});
      await A.step(env).catch((err) => console.error('Archive', err));
      return json(await A.status(env));
    }
    if (pathname === '/api/admin/jira-queue' && method === 'GET') return json(await (await import('./jiraqueue.js')).list(env, user));
    if (pathname === '/api/admin/jira-queue/act' && method === 'POST') {
      const JQ = await import('./jiraqueue.js');
      const verb = body.action === 'drop' ? 'Dropped a waiting Jira change' : 'Tried a waiting Jira change again';
      if (Array.isArray(body.items)) {
        if (body.items.length > 200) return json({ error: 'At most 200 at a time.' }, 400);
        let done = 0, failed = 0;
        for (const it of body.items) {
          try {
            await JQ.act(env, user, { kind: it.kind, id: it.id, action: body.action });
            done += 1;
            await Audit.record(env, user, { area: 'Admin', action: verb, subjectType: 'jira-queue', subjectId: `${it.kind}:${it.id}`, label: String(it.key || it.id) }).catch(() => {});
          } catch (err) { if (err.status === 403) throw err; failed += 1; }
        }
        return json({ ok: true, done, failed });
      }
      const r = await JQ.act(env, user, body);
      await Audit.record(env, user, { area: 'Admin', action: verb, subjectType: 'jira-queue', subjectId: `${body.kind}:${body.id}`, label: String(body.key || body.id) }).catch(() => {});
      return json(r);
    }
    // Database use is for the Developer group only, admins included only if they're in it.
    if (pathname.startsWith('/api/admin/reads') && !user.groups?.includes('developer')) return json({ error: 'Database use is for developers.' }, 403);
    if (method === 'GET' && pathname === '/api/admin/reads') return json(await readsReport(env));
    if (method === 'POST' && pathname === '/api/admin/reads-carry-on') {
      await setState(env, 'd1_carry_on_month', utcMonthOfUsage());
      await Audit.record(env, user, { area: 'Admin', action: 'Let background jobs carry on this month', subjectType: 'sync', subjectId: 'd1', label: 'Database reads' });
      return json({ ok: true });
    }
    if (pathname.startsWith('/api/admin/xp-rates')) {
      const Rates = await import('./xprates.js');
      if (method === 'GET' && pathname === '/api/admin/xp-rates') return json(await Rates.list(env));
      if (method === 'GET' && pathname === '/api/admin/xp-rates/search') return json(await Rates.lookup(env, url.searchParams.get('q')));
      if (method === 'POST' && pathname === '/api/admin/xp-rates/set') return json(await Rates.setRate(env, user, body));
    }
    if (pathname.startsWith('/api/admin/toil')) {
      const Toil = await import('./toil.js');
      if (method === 'GET' && pathname === '/api/admin/toil') return json(await Toil.overview(env));
      if (method === 'GET' && pathname === '/api/admin/toil/person') return json(await Toil.personFor(env, url.searchParams.get('id')));
      if (method === 'POST' && pathname === '/api/admin/toil/adjust') return json(await Toil.adjust(env, user, body));
      if (method === 'POST' && pathname === '/api/admin/toil/remove') return json(await Toil.removeAdjustment(env, user, body.id));
    }
    if (method === 'GET' && pathname === '/api/admin/home-messages') return json(await Home.adminList(env));
    if (method === 'POST' && pathname === '/api/admin/home-messages') return json(await Home.send(env, user, body));
    if (method === 'POST' && pathname === '/api/admin/home-messages/end') return json(await Home.end(env, user, body.id));
    if (pathname.startsWith('/api/admin/forms')) {
      const Forms = await import('./forms.js');
      if (method === 'POST' && pathname === '/api/admin/forms') return json(await Forms.create(env, user, body));
      if (method === 'POST' && pathname === '/api/admin/forms/close') return json(await Forms.close(env, user, body.id));
      if (method === 'GET' && pathname === '/api/admin/forms/responses') return json(await Forms.responses(env, url.searchParams.get('id')));
      if (method === 'GET' && pathname === '/api/admin/forms/export.csv') {
        const { body: text, filename } = await Forms.csv(env, url.searchParams.get('id'));
        return new Response(text, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${filename.replace(/"/g, '')}"`, 'cache-control': 'no-store' } });
      }
    }
    if (method === 'GET' && pathname === '/api/admin/elo') return json(await Elo.status(env));
    if (method === 'GET' && pathname === '/api/admin/bitbucket') return json(await (await import('./devtime.js')).status(env));
    if (method === 'POST' && pathname === '/api/admin/bitbucket-test') return json(await (await import('./devtime.js')).testConnection(env));
    if (method === 'POST' && pathname === '/api/admin/bitbucket-poll') return json(await (await import('./devtime.js')).poll(env, { force: true }));
    if (method === 'POST' && pathname === '/api/admin/bitbucket-reread') return json(await (await import('./devtime.js')).readAgain(env));
    if (method === 'POST' && pathname === '/api/admin/bitbucket-link') {
      const body = await request.json().catch(() => ({}));
      const DevTime = await import('./devtime.js');
      const r = await DevTime.link(env, body);
      await Audit.record(env, user, { area: 'Condor Dev', action: body.accountId === 'ignore' ? 'Bitbucket identity ignored' : body.accountId ? 'Bitbucket identity linked' : 'Bitbucket identity unlinked',
        label: String(body.key || ''), changes: [{ label: String(body.key || ''), before: '', after: String(body.accountId || '') }] });
      if (r.reread) await DevTime.readAgain(env).catch(() => null);
      return json(r);
    }
    if (method === 'GET' && pathname === '/api/admin/quote-config') return json(await Quotes.config(env));
    if (method === 'POST' && pathname === '/api/admin/quote-config') {
      const r = await Quotes.saveConfig(env, body);
      await Audit.record(env, user, { area: 'Settings', action: 'Quote counts and conditions changed' });
      return json(r);
    }
    if (method === 'POST' && pathname === '/api/admin/elo-start') {
      const r = await Elo.startEngine(env, body.from);
      await Audit.record(env, user, { area: 'Settings', action: 'ELO engine started', changes: [{ label: 'Rating jobs finished from', before: '', after: body.from }] });
      return json(r);
    }
    if (method === 'POST' && pathname === '/api/admin/elo-stop') {
      const r = await Elo.stopEngine(env);
      await Audit.record(env, user, { area: 'Settings', action: 'ELO engine paused' });
      return json(r);
    }
    if (method === 'GET' && pathname === '/api/admin/audit') {
      return json(await Audit.list(env, { area: url.searchParams.get('area') || '', q: url.searchParams.get('q') || '', before: url.searchParams.get('before') }));
    }
    if (method === 'GET' && pathname === '/api/admin/audit.csv') {
      return new Response(await Audit.csv(env, { area: url.searchParams.get('area') || '', q: url.searchParams.get('q') || '' }), {
        headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="Promtek hub audit log ${new Date().toISOString().slice(0, 10)}.csv"` },
      });
    }
    if (method === 'GET' && pathname === '/api/admin/org') return json(await OrgDocs.status(env));
    if (method === 'POST' && pathname === '/api/admin/org-issue') {
      const r = await OrgDocs.issue(env, user, body);
      await Audit.record(env, user, { area: 'Company chart', action: `${r.reference} issued`, note: r.published ? 'Published to Confluence' : 'Waiting to reach Confluence' });
      return json(r);
    }
    if (method === 'POST' && pathname === '/api/admin/org-publish') return json({ published: await OrgDocs.publish(env, Number(body.n)) });
    if (method === 'POST' && pathname === '/api/admin/elo-step') return json(await Elo.rateStep(env));
    if (method === 'POST' && pathname === '/api/admin/elo-reverse') {
      const ev = await rowOf(env, 'elo_events', 'id', Number(body.id));
      const r = await Elo.reverseEvent(env, user, body.id);
      const who = ev && await rowOf(env, 'employees', 'account_id', ev.account_id);
      await Audit.record(env, user, { area: 'Settings', action: 'ELO rating undone', subjectType: 'employee', subjectId: ev?.account_id, label: who?.name,
        changes: [{ label: 'ELO', before: String(Math.round(r.elo + (ev?.delta || 0))), after: String(Math.round(r.elo)) }] });
      return json(r);
    }

    if (method === 'POST' && pathname === '/api/admin/snapshot') return json(await snapshotWeek(env, body.week || null));
    if (method === 'POST' && pathname === '/api/admin/scan-jobs') {
      const orders = await scanCompleted(env);
      const categories = await scanCategories(env);
      return json({ ...orders, categories: categories.categories, rows: orders.rows + categories.rows });
    }
    if (method === 'POST' && pathname === '/api/admin/backfill-start') return json(await startBackfill(env, Number(body.months) || 24));
    if (method === 'POST' && pathname === '/api/admin/backfill-step') return json(await backfillStep(env));
    if (method === 'POST' && pathname === '/api/admin/recompute-stages') return json(await recomputeStages(env));
    if (method === 'GET' && pathname === '/api/admin/ra-library') return json({ items: await Pow.raLibrary(env, { includeInactive: true }) });
    if (method === 'POST' && pathname === '/api/admin/ra-save') return json(await Pow.saveRa(env, body));
    if (method === 'GET' && pathname === '/api/admin/it-types') {
      const map = await It.requestTypeMap(env);
      let jiraTypes = { types: [], serviceDeskId: null };
      try { jiraTypes = await It.jiraRequestTypes(env); } catch (err) { jiraTypes.error = err.message; }
      return json({
        categories: It.IT_CATEGORIES.map(([id, label]) => ({ id, label, mapped: map.get(id)?.request_type_id || null })),
        ...jiraTypes,
      });
    }
    if (method === 'POST' && pathname === '/api/admin/it-types') {
      const r = await It.saveRequestTypeMap(env, body);
      await Audit.record(env, user, { area: 'Settings', action: 'IT request types changed' });
      return json(r);
    }
    if (method === 'POST' && pathname === '/api/admin/vehicle') {
      const before = await rowOf(env, 'vehicles', 'id', body.id);
      const r = await Vehicles.saveVehicle(env, body);
      const after = await rowOf(env, 'vehicles', 'id', r.id);
      const changes = Audit.diff('vehicles', before, after);
      if (changes.length) {
        await Audit.record(env, user, { area: 'Vehicles', action: before ? 'Vehicle changed' : 'Vehicle added', subjectType: 'vehicle',
          subjectId: r.id, label: after?.registration, changes });
      }
      return json(r);
    }
    if (method === 'GET' && pathname === '/api/admin/vehicles') return json(await Vehicles.listVehicles(env, { includeInactive: true }));
    if (method === 'POST' && pathname === '/api/admin/vehicle-expiries') return json(await Vehicles.checkExpiries(env));
    if (method === 'POST' && pathname === '/api/admin/test-8x8') {
      try { return json(await Calls.testConnection(env)); } catch (err) { return json({ ok: false, error: err.message }); }
    }
    if (method === 'POST' && pathname === '/api/admin/set-extension') {
      await env.DB.prepare('UPDATE employees SET extension = ? WHERE account_id = ?')
        .bind(String(body.extension || '').trim() || null, body.accountId).run();
      return json({ ok: true });
    }
    if (method === 'POST' && pathname === '/api/admin/forget-number') return json(await Calls.forgetNumber(env, body.phone));
    if (method === 'POST' && pathname === '/api/admin/remove-employee') {
      const accountId = String(body.accountId || '');
      if (!accountId) return json({ error: 'Which person?' }, 400);
      if (body.keepHistory) {
        await env.DB.prepare('UPDATE employees SET active = 0, updated_at = ? WHERE account_id = ?')
          .bind(new Date().toISOString(), accountId).run();
        return json({ ok: true, kept: true });
      }
      // A full removal takes their XP history with them.
      await env.DB.batch([
        env.DB.prepare('DELETE FROM xp_ledger WHERE account_id = ?').bind(accountId),
        env.DB.prepare('DELETE FROM weekly_snapshots WHERE account_id = ?').bind(accountId),
        env.DB.prepare('DELETE FROM unmatched_worklogs WHERE account_id = ?').bind(accountId),
        env.DB.prepare('DELETE FROM employees WHERE account_id = ?').bind(accountId),
      ]);
      await ledgerChanged(env);
      return json({ ok: true, kept: false });
    }
    if (method === 'GET' && pathname === '/api/admin/access') return json(await accessOverview(env));
    if (method === 'POST' && pathname === '/api/admin/access') return json(await saveAccess(env, user, body));
    if (method === 'GET' && pathname === '/api/admin/people') return json({ ...(await People.listPeople(env)), icons: People.ICONS.map(([id, label]) => ({ id, label })), departments: Org.DEPARTMENTS.map(([name, colour]) => ({ name, colour })) });
    if (method === 'POST' && pathname === '/api/admin/person') {
      return json(await auditedPerson(env, user, body.accountId, (b) => (b ? 'Details changed' : 'Added'), () => People.savePerson(env, body)));
    }
    if (method === 'GET' && pathname === '/api/admin/xp-backdate') return json(await (await import('./backdate.js')).status(env));
    if (method === 'POST' && pathname === '/api/admin/xp-backdate') {
      const Backdate = await import('./backdate.js');
      const r = await Backdate.start(env, { from: body.from, by: user.email });
      await Audit.record(env, user, { area: 'Admin', action: 'XP backdated', subjectType: 'sync', subjectId: 'ledger', label: 'XP ledger',
        changes: [{ label: 'XP runs from', before: r.job.previousStart, after: r.job.from },
          ...(r.job.clearedOpening ? [{ label: 'Carried-over XP', before: String(r.job.clearedOpening), after: '0' }] : [])] });
      return json(r);
    }
    if (method === 'POST' && pathname === '/api/admin/backdate-rate') {
      const accountId = String(body.accountId || '');
      if (!accountId) return json({ error: 'Which person?' }, 400);
      const r = await backdateRate(env, accountId, { preview: Boolean(body.preview) });
      if (!body.preview && r.changed) {
        await Audit.record(env, user, { area: 'Employees', action: 'Past XP recalculated at their XP rate', subjectType: 'employee', subjectId: accountId, label: r.name,
          changes: [{ label: `Logged XP (${r.changed} of ${r.logs} logs, at ${r.rate} an hour)`, before: String(r.before), after: String(r.after) }] });
      }
      return json(r);
    }
    if (method === 'POST' && pathname === '/api/admin/person-id') {
      const who = await rowOf(env, 'employees', 'account_id', body.from);
      const r = await People.changeAccountId(env, body);
      await Audit.record(env, user, { area: 'Employees', action: 'Jira account ID changed', subjectType: 'employee', subjectId: body.to, label: who?.name,
        changes: [{ label: 'Jira account ID', before: body.from, after: body.to }] });
      return json(r);
    }
    if (method === 'POST' && pathname === '/api/admin/person-remove') {
      return json(await auditedPerson(env, user, body.accountId, (b, a) => (a ? 'Deactivated' : 'Removed with their history'), () => People.removePerson(env, body)));
    }
    if (method === 'POST' && pathname === '/api/admin/org-order') {
      const r = await Org.saveOrder(env, body.items);
      await Audit.record(env, user, { area: 'Employees', action: 'Chart order changed', subjectType: 'chart', subjectId: 'order', label: 'Company chart',
        changes: [{ label: 'People moved', before: '', after: String((body.items || []).length) }] });
      return json(r);
    }
    if (method === 'POST' && pathname === '/api/admin/org-person') {
      return json(await auditedPerson(env, user, body.accountId, () => 'Chart details changed', () => Org.savePerson(env, body)));
    }
    if (method === 'POST' && pathname === '/api/admin/library-add') return json(await Obs.addLibraryEntry(env, body));
    if (method === 'POST' && pathname === '/api/admin/library-remove') return json(await Obs.removeLibraryEntry(env, body.id));
    if (method === 'POST' && pathname === '/api/admin/send-alerts') return json(await sendAlerts(env, { limit: 45 }));

    if (method === 'POST' && pathname === '/api/admin/sync-now') return json(await pollRecent(env, { force: true }));
    if (method === 'POST' && pathname === '/api/admin/xp-rate-check') return json(await (await import('./sync.js')).checkXpRates(env, { force: true }));
    if (method === 'POST' && pathname === '/api/admin/xp-rate-backdate') return json(await (await import('./sync.js')).startRateBackdate(env));
    if (method === 'GET' && pathname === '/api/admin/xp-rate-backdate') return json(await (await import('./sync.js')).rateBackdateStatus(env));
    if (method === 'GET' && pathname === '/api/admin/usage') {
      if (!user.isAdmin) return json({ error: 'Admins only.' }, 403);
      return json(await (await import('./usage.js')).report(env, { days: url.searchParams.get('days') }));
    }

    if (method === 'POST' && pathname === '/api/admin/link') {
      const email = String(body.email || '').trim().toLowerCase();
      if (!body.accountId || !allowedEmail(env, email)) {
        return json({ error: `Choose an employee and enter an email ending ${allowedDomains(env).map((d) => `@${d}`).join(' or ')}.` }, 400);
      }
      await env.DB.batch([
        env.DB.prepare('UPDATE employees SET email = NULL WHERE email = ?').bind(email),
        env.DB.prepare('UPDATE employees SET email = ? WHERE account_id = ?').bind(email, body.accountId),
      ]);
      return json({ ok: true });
    }
  }

  return json({ error: 'Not found' }, 404);
}

// ---------- Profile ----------

async function findEmployee(env, email) {
  let emp = await env.DB.prepare('SELECT * FROM employees WHERE email = ?').bind(email).first();
  if (emp) return emp;

  // First sign-in: match the Google email to the person's Atlassian account.
  let accountId = null;
  try {
    accountId = await findAccountIdByEmail(env, email);
  } catch (err) {
    console.warn('Account lookup failed:', err.message);
  }
  if (!accountId) return null;
  emp = await env.DB.prepare('SELECT * FROM employees WHERE account_id = ?').bind(accountId).first();
  if (!emp) return null;
  if (!emp.email) {
    await env.DB.prepare('UPDATE employees SET email = ? WHERE account_id = ?').bind(email, accountId).run();
    emp.email = email;
  }
  return emp;
}

function weekStart() {
  const today = londonDate();
  const dow = new Date(`${today}T12:00:00Z`).getUTCDay(); // 0 = Sunday
  return londonDate(Date.parse(`${today}T12:00:00Z`) - ((dow + 6) % 7) * 86_400_000);
}

async function getMe(env, user) {
  const base = {
    user: { email: user.email, role: user.role, team: user.team, teams: user.teams, leads: user.leads, groups: user.groups, can: user.can, tiles: user.tiles,
      scopeTeams: user.scopeTeams, isAdmin: user.isAdmin, isLead: user.isLead,
      // UK or South Africa, and the split tiles where they see both countries.
      // A whole working day for them, for Log time's Whole day button.
      dailyMinutes: Math.round((weekHoursOf(user.employee) * 60) / Math.max(1, workDaysOf(user.employee?.work_days).length)),
      country: user.country || 'uk', bothCountries: Object.fromEntries(COUNTRY_TILES.map((t) => [t, !onlyCountry(user, t)])) },
    jiraBaseUrl: env.JIRA_BASE_URL,
    teamsList: ALL_TEAMS,
    ledgerStart: await getState(env, 'ledger_start'),
    viewingAs: user.viewingAs || null,
    tablet: user.tablet ? { idleMinutes: Tablet.idleMinutes(env) } : null,
    // Their own Jira account, connected so their changes show as them: asked for until it is.
    jiraConnect: user.tablet || user.viewingAs ? null : await JiraAuth.status(env, user).then((s) => (s.available && !s.connected ? { needed: true, problem: s.problem } : null)).catch(() => null),
    // Replies waiting on the viewer's own anonymous feedback, worked out without anyone else knowing which posts are theirs.
    feedbackUnread: user.viewingAs ? 0 : await (await import('./feedback.js')).unreadFor(env, user).catch(() => 0),
    requestsUnread: user.viewingAs ? 0 : await (await import('./requests.js')).unreadFor(env, user).catch(() => 0),
  };
  const emp = user.employee;
  if (!emp) return { ...base, linked: false };

  const monday = weekStart();
  // Time logged ahead in Tempo (holiday, say) doesn't count until its day.
  const today = londonDate();
  const [totals, week, recent] = await Promise.all([
    env.DB.prepare('SELECT COALESCE(SUM(xp), 0) AS xp FROM xp_ledger WHERE account_id = ?').bind(emp.account_id).first(),
    // Lunch and breaks aren't working time, so they're left out of the week's hours.
    (async () => env.DB.prepare(
      'SELECT COALESCE(SUM(xp), 0) AS xp, COALESCE(SUM(CASE WHEN issue_id = ? THEN 0 ELSE seconds END), 0) AS seconds FROM xp_ledger WHERE account_id = ? AND work_date BETWEEN ? AND ?'
    ).bind((await (await import('./specialitems.js')).lunchIssueId(env)) || '', emp.account_id, monday, today).first())(),
    env.DB.prepare(
      `SELECT l.worklog_id, l.work_date, l.seconds, l.description, l.job_elo, l.engineer_elo, l.override, l.rate, l.xp, l.overtime_seconds,
              j.issue_key, j.summary
         FROM xp_ledger l LEFT JOIN jobs j ON j.issue_id = l.issue_id
        WHERE l.account_id = ? AND l.work_date <= ?
        ORDER BY l.work_date DESC, l.updated_at DESC
        LIMIT 50`
    ).bind(emp.account_id, today).all(),
  ]);

  const xp = emp.opening_xp + totals.xp;
  const peak = (await Elo.peakElos(env)).get(emp.account_id) ?? null;
  return {
    ...base,
    linked: true,
    employee: {
      name: emp.name,
      accountId: emp.account_id,
      team: emp.team,
      elo: emp.elo,
      baseline: emp.baseline,
      rank: Elo.rankWithPeak(emp.elo, peak),
      velocityXp: await (await import('./performance.js')).myXpFactor(env, emp.account_id).catch(() => null),
      medal: await Eotq.medal(env, emp.account_id),
      progress: progressFor(xp),
      week: { xp: week.xp, seconds: week.seconds, from: monday },
    },
    recent: recent.results,
  };
}

// One week of the signed-in person's logged time. ?week=YYYY-MM-DD (a Monday).
// Checks one week against Tempo now, for whoever's My time is open (someone being viewed as,
// too), and says what it found.
async function recheckWeek(env, user, { week }) {
  if (!user.accountId) throw Object.assign(new Error('Your account isn\'t linked to an employee record yet.'), { status: 400 });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(week || ''))) throw Object.assign(new Error('Which week?'), { status: 400 });
  const today = londonDate();
  const sunday = londonDate(Date.parse(`${week}T12:00:00Z`) + 6 * 86_400_000);
  if (week > today) return { fetched: 0, removed: [], added: 0, tempoSeconds: 0, hubSeconds: 0 };
  const w = { ...env, DB: env.RAW_DB || env.DB };
  const r = await reconcileUser(w, user.accountId, week, sunday < today ? sunday : today, { force: true });
  await setState(w, `time_checked:${user.accountId}`, `${week}|${Date.now()}`).catch(() => {});
  return r;
}

async function getTime(env, user, url) {
  const emp = await findEmployee(env, user.email);
  if (!emp) return { linked: false };
  const requested = url.searchParams.get('week');
  const monday = /^\d{4}-\d{2}-\d{2}$/.test(requested || '') ? requested : weekStart();
  const sunday = londonDate(Date.parse(`${monday}T12:00:00Z`) + 6 * 86_400_000);
  const today = londonDate();
  // The week is checked against Tempo as it's opened (once every couple of minutes at most),
  // so time removed in Tempo, however long ago it was logged, is gone from it here too.
  const checkKey = `time_checked:${emp.account_id}`;
  const [lastWeek, lastAt] = String((await getState(env, checkKey)) || '|0').split('|');
  if (monday <= today && (lastWeek !== monday || Date.now() - Number(lastAt || 0) > 2 * 60 * 1000)) {
    const w = { ...env, DB: env.RAW_DB || env.DB };
    try {
      await setState(w, checkKey, `${monday}|${Date.now()}`);
      await reconcileUser(w, emp.account_id, monday, sunday < today ? sunday : today);
    } catch (err) { console.warn('Week not checked against Tempo:', err.message); }
  }
  const { results } = await env.DB.prepare(
    `SELECT l.worklog_id, l.work_date, l.start_time, l.seconds, l.description, l.xp, l.overtime_seconds, j.issue_key, j.summary,
            m.modifier, m.bonus, m.bonus_status, m.decline_note, COALESCE(m.not_work_hours, 0) AS not_work_hours
       FROM xp_ledger l LEFT JOIN jobs j ON j.issue_id = l.issue_id LEFT JOIN worklog_marks m ON m.worklog_id = l.worklog_id
      WHERE l.account_id = ? AND l.work_date BETWEEN ? AND ?
      ORDER BY l.work_date, COALESCE(l.start_time, '99:99'), l.created_at`
  ).bind(emp.account_id, monday, sunday < today ? sunday : today).all();
  return { linked: true, week: monday, entries: results, jiraBaseUrl: env.JIRA_BASE_URL,
    workDays: workDaysOf(emp.work_days), weekSeconds: weekHoursOf(emp) * 3600 };
}

// ---------- Admin ----------

// Who can open each tile and do each thing inside them, with everyone's roles and
// teams so Admin can show who that comes to as the ticks change.
async function accessOverview(env) {
  const config = await loadAccessConfig(env);
  const rules = rulesFrom(config);
  const admins = (env.ADMIN_EMAILS || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  const { results } = await env.DB.prepare("SELECT * FROM employees WHERE active = 1 AND account_id NOT LIKE 'pending-%' ORDER BY name").all();
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  return {
    groups: Object.entries(GROUPS).map(([k, g]) => [k, g.name]), teams: ALL_TEAMS,
    tiles: Object.entries(TILES).map(([id, t]) => ({ id, name: t.name, rule: rules.tiles[id], changed: !same(rules.tiles[id], defaultTileRule(id)),
      admins: Array.isArray(config.tileAdmins?.[id]) ? config.tileAdmins[id] : [], split: COUNTRY_TILES.includes(id), named: Boolean(t.named) })),
    permissions: Object.entries(PERMISSIONS).map(([key, p]) => ({ key, name: p.name, about: p.about, tile: p.tile || null, fixed: Boolean(p.fixed),
      rule: rules.permissions[key], changed: !same(rules.permissions[key], defaultPermissionRule(key)) })),
    people: results.map((e) => {
      const groups = groupsOf(e);
      const admin = groups.includes('admin') || admins.includes(String(e.email || '').toLowerCase());
      return { id: e.account_id, name: e.name, admin, groups, teams: teamsOf(e), leads: groups.includes('lead') ? leadOf(e) : [], country: countryOf(e) };
    }),
  };
}

// Tile admins: named people who can open a tile, do everything in it and see both countries there.
async function saveTileAdmins(env, user, body) {
  const tile = String(body.tile || '');
  if (!TILES[tile]) { const err = new Error('That isn\'t a tile the hub knows.'); err.status = 400; throw err; }
  const { results } = await env.DB.prepare("SELECT account_id, name FROM employees WHERE active = 1 AND account_id NOT LIKE 'pending-%'").all();
  const names = new Map(results.map((e) => [e.account_id, e.name]));
  const people = [...new Set(Array.isArray(body.people) ? body.people.map(String) : [])].filter((id) => names.has(id));
  const config = JSON.parse(JSON.stringify(await loadAccessConfig(env)));
  config.tileAdmins ||= {};
  const before = config.tileAdmins[tile] || [];
  if (people.length) config.tileAdmins[tile] = people; else delete config.tileAdmins[tile];
  await saveAccessConfig(env, config);
  const say = (ids) => ids.map((id) => names.get(id) || id).join(', ') || 'Nobody';
  await Audit.record(env, user, { area: 'Admin', action: 'Tile admins changed', subjectType: 'access', subjectId: `tileAdmins:${tile}`,
    label: TILES[tile].name, changes: [{ label: 'Tile admins', before: say(before), after: say(people) }] });
  return { ok: true, tile, people };
}

async function saveAccess(env, user, body) {
  if (body.kind === 'tileAdmins') return saveTileAdmins(env, user, body);
  const kind = body.kind === 'tile' ? 'tile' : body.kind === 'permission' ? 'permission' : null;
  const key = String(body.key || '');
  const bad = (message) => { const err = new Error(message); err.status = 400; return err; };
  if (!kind || !(kind === 'tile' ? TILES[key] : PERMISSIONS[key])) throw bad('That isn\'t a tile or permission the hub knows.');
  if (kind === 'permission' && PERMISSIONS[key].fixed) throw bad('Admin access can\'t be changed, so nobody is locked out.');
  if (kind === 'tile' && TILES[key].named) throw bad(`${TILES[key].name} is opened only by the people named in its own settings.`);
  const config = JSON.parse(JSON.stringify(await loadAccessConfig(env)));
  const bucket = kind === 'tile' ? 'tiles' : 'permissions';
  config[bucket] ||= {};
  const before = rulesFrom(config)[bucket][key];
  if (body.reset) delete config[bucket][key];
  else config[bucket][key] = cleanRule(body.rule, { tile: kind === 'tile' });
  await saveAccessConfig(env, config);
  const after = rulesFrom(config)[bucket][key];
  const say = (r) => (r.open ? 'Everyone' : [...r.groups.map((g) => GROUPS[g]?.name || g), ...r.teams, ...r.leads.map((t) => `Leads of ${t}`)].join(', ') || 'Admins only');
  await Audit.record(env, user, { area: 'Admin', action: kind === 'tile' ? 'Tile access changed' : 'Permission changed', subjectType: 'access', subjectId: `${kind}:${key}`,
    label: kind === 'tile' ? TILES[key].name : PERMISSIONS[key].name, changes: [{ label: 'Who', before: say(before), after: say(after) }] });
  return { ok: true, rule: after };
}

async function ledgerTotals(env) {
  return remembered(env, 'ledger_totals', await ledgerStamp(env), async () => (await env.DB.prepare(
    'SELECT account_id, COALESCE(SUM(xp), 0) AS xp, COUNT(*) AS worklogs FROM xp_ledger GROUP BY account_id'
  ).all()).results);
}

async function adminOverview(env) {
  const [employees, unmatched, state, alerts, jobs] = await Promise.all([
    (async () => {
      // Each person's ledger total is kept until the ledger changes, rather than added up on every visit.
      const totals = new Map((await ledgerTotals(env)).map((t) => [t.account_id, t]));
      const { results } = await env.DB.prepare(
        `SELECT e.account_id, e.name, e.email, e.elo, e.opening_xp, e.role, e.team, e.extension, e.active
           FROM employees e ORDER BY e.name`
      ).all();
      return { results: results.map((e) => ({ ...e, ledger_xp: totals.get(e.account_id)?.xp || 0, worklogs: totals.get(e.account_id)?.worklogs || 0 })) };
    })(),
    env.DB.prepare(
      `SELECT account_id, COUNT(*) AS worklogs, SUM(seconds) AS seconds, MAX(work_date) AS latest
         FROM unmatched_worklogs GROUP BY account_id ORDER BY worklogs DESC LIMIT 50`
    ).all(),
    env.DB.prepare('SELECT key, value FROM sync_state').all(),
    env.DB.prepare('SELECT id, kind, subject, body, created_at, sent_at, not_before, recipient FROM alerts ORDER BY id DESC LIMIT 20').all().catch(() => env.DB.prepare('SELECT id, kind, subject, body, created_at, sent_at FROM alerts ORDER BY id DESC LIMIT 20').all()),
    backfillStatus(env),
  ]);

  return {
    employees: employees.results.map((e) => ({
      ...e,
      app_xp: e.opening_xp + e.ledger_xp,
    })),
    unmatched: unmatched.results,
    alerts: alerts.results,
    jobs,
    mailRelay: Boolean(env.ALERT_WEBHOOK_URL),
    mailLast: JSON.parse((await getState(env, 'alert_send_last').catch(() => null)) || 'null'),
    mailWaiting: (await env.DB.prepare('SELECT COUNT(*) AS n FROM alerts WHERE sent_at IS NULL').first().catch(() => null))?.n || 0,
    state: Object.fromEntries(state.results.map((r) => [r.key, r.value])),
  };
}
