// The monthly archive. Every customer project has four archive items, kept archived in Jira:
//
//   Quote List        "KEY - Closed Quotes"                    finished quotes go under it
//   Service           "KEY - Complete Service Contract Jobs"   finished service requests
//   PSC & Snag List   "KEY - Resolved PSC & Snags"             finished PSCs
//   Legacy Reference Tasks (the only one in the project)       finished orders (Epics)
//
// On the 1st of each month (or when an admin asks), the hub unarchives them, moves everything
// finished in each category under its archive item, and archives them again, in the order Quotes,
// Service, PSC, then Epics. Archived items can't be found by searching Jira, so their keys are
// remembered whenever they can be seen ("Find the archive items", and each run once they're out).
// The work is done a part at a time, so no run makes too many calls to Jira; each step carries on
// where the last left off.
import { jira, searchPage } from './jira.js';
import { customerFilter } from './jobs.js';
import { getState, setState, raiseAlert, londonDate } from './sync.js';
import { PSC_HOME, isArchiveSummary } from './customer-lists.js';

const PSC_TYPES = Object.entries(PSC_HOME).filter(([, k]) => k === 'pscs').map(([t]) => t);
export const ARCHIVES = {
  quotes: { type: 'Quote List', summary: 'Closed Quotes', label: 'Closed Quotes', items: ['Quote'], what: 'quotes' },
  service: { type: 'Service', summary: 'Complete Service Contract Jobs', label: 'Complete Service Contract Jobs', items: ['Service Request'], what: 'service requests' },
  pscs: { type: 'PSC & Snag List', summary: 'Resolved PSC & Snags', label: 'Resolved PSC & Snags', items: PSC_TYPES, what: 'PSCs' },
  epics: { type: 'Legacy Reference Tasks', summary: null, label: 'Legacy Reference Tasks', items: ['Epic'], what: 'orders' },
};
// The order they're put back into the archive.
export const ORDER = ['quotes', 'service', 'pscs', 'epics'];
export { isArchiveSummary };

const STATE = 'archive_run';
// Jira's answer when not one of the items can be archived or unarchived (all already are, or aren't).
const NONE_VALID = /no valid issue to archive or unarchive/i;
const STEP_CALLS = 28;
const MAX_TRIES = 3;
const refuse = (message, status = 400) => Object.assign(new Error(message), { status });

class OutOfCalls extends Error {}
function budget(env, max) {
  let used = 0;
  return { env, async call(path, init) { if (used >= max) throw new OutOfCalls('Call budget used'); used++; return jira(env, path, init); }, get used() { return used; }, left: () => max - used };
}
const jqlDay = (iso) => new Date(iso).toISOString().slice(0, 10).replace(/-/g, '/');
// An archive item: its issue type, and a summary that says it's for finished items (Legacy Reference
// Tasks needs no particular summary).
const kindOf = (issue) => {
  const type = String(issue.fields?.issuetype?.name || '').toLowerCase();
  const summary = String(issue.fields?.summary || '').toLowerCase();
  return ORDER.find((k) => ARCHIVES[k].type.toLowerCase() === type && (!ARCHIVES[k].summary || isArchiveSummary(summary))) || null;
};

async function readRun(env) { try { return JSON.parse((await getState(env, STATE)) || 'null'); } catch { return null; } }
const saveRun = (env, run) => setState(env, STATE, JSON.stringify(run));

// ---------- finding the archive items ----------

// Looks for every project's archive items in Jira and remembers their keys. Only items out of the
// archive can be found, so ones that are archived now keep the key remembered from before.
export async function findItems(env, b = budget(env, 40)) {
  const types = [...new Set(ORDER.map((k) => ARCHIVES[k].type))];
  const jql = `${customerFilter} AND issuetype in (${types.map((t) => `"${t}"`).join(', ')}) ORDER BY created ASC`;
  const found = new Map();
  let token = null;
  do {
    const params = { fields: 'summary,issuetype,project', maxResults: '100' };
    if (token) params.nextPageToken = token;
    const data = await searchPage(env, (path) => b.call(path), jql, params);
    for (const i of data.issues || []) {
      const kind = kindOf(i);
      const project = i.fields?.project?.key || i.key.split('-')[0];
      if (kind && !found.has(`${project}|${kind}`)) found.set(`${project}|${kind}`, { project, kind, id: String(i.id), key: i.key, summary: i.fields?.summary || '' });
    }
    token = data.nextPageToken || null;
  } while (token);
  const now = new Date().toISOString();
  const stmts = [...found.values()].map((x) => env.DB.prepare(
    `INSERT INTO archive_lists (project_key, kind, issue_id, issue_key, summary, found_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(project_key, kind) DO UPDATE SET issue_id = excluded.issue_id, issue_key = excluded.issue_key, summary = excluded.summary, found_at = excluded.found_at`
  ).bind(x.project, x.kind, x.id, x.key, x.summary, now));
  for (let i = 0; i < stmts.length; i += 90) await env.DB.batch(stmts.slice(i, i + 90));
  await setState(env, 'archive_found_at', now);
  return { found: found.size };
}

export async function archiveKeys(env) {
  const { results } = await env.DB.prepare('SELECT project_key, kind, issue_key FROM archive_lists').all().catch(() => ({ results: [] }));
  return results;
}

// ---------- the run ----------

// Starts a run (an admin's button, or the 1st of the month), unless one is going already.
export async function start(env, { by = 'Promtek Hub', auto = false } = {}) {
  const now = await readRun(env);
  if (now && !['done', 'failed'].includes(now.stage)) throw refuse('The archive is already being done. It carries on by itself; check back in a few minutes.', 409);
  const known = await archiveKeys(env);
  if (!known.length) throw refuse('The hub doesn\'t know any archive items yet. Take them out of the archive in Jira, then use Find the archive items.');
  const last = await getState(env, 'archive_last_ok');
  const run = {
    id: `${Date.now()}`, month: londonDate().slice(0, 7), by, auto, stage: 'unarchive', startedAt: new Date().toISOString(),
    // Only items finished since a week before the last run that went through (all of them the first time).
    since: last ? new Date(Date.parse(last) - 7 * 86_400_000).toISOString() : null,
    gather: { kind: 0, token: null }, archived: {}, unarchived: 0, moved: 0, failed: 0, errors: [], tries: 0,
  };
  await saveRun(env, run);
  return run;
}

async function unarchive(env, b, run) {
  const keys = (await archiveKeys(env)).map((r) => r.issue_key);
  for (let i = 0; i < keys.length; i += 1000) {
    // Jira refuses the lot when none of them is archived (all out already): nothing to do, so carry on.
    const r = await b.call('/rest/api/3/issue/unarchive', { method: 'PUT', body: JSON.stringify({ issueIdsOrKeys: keys.slice(i, i + 1000) }) })
      .catch((err) => { if (NONE_VALID.test(err.message)) return { numberOfIssuesUpdated: 0 }; throw err; });
    run.unarchived += Number(r?.numberOfIssuesUpdated || 0);
    for (const [why, e] of Object.entries(r?.errors || {})) {
      const which = e?.issueIdsOrKeys || [];
      // Ones that weren't archived are fine: they're out already.
      if (/notArchived|not archived/i.test(why + (e?.message || ''))) continue;
      run.errors.push(`Couldn't take ${which.length ? which.join(', ') : 'some'} out of the archive: ${e?.message || why}`);
    }
  }
  run.stage = 'find';
}

async function gather(env, b, run) {
  const targets = new Map((await archiveKeys(env)).map((r) => [`${r.project_key}|${r.kind}`, r.issue_key]));
  while (run.gather.kind < ORDER.length) {
    const kind = ORDER[run.gather.kind];
    const a = ARCHIVES[kind];
    const jql = `${customerFilter} AND issuetype in (${a.items.map((t) => `"${t}"`).join(', ')}) AND statusCategory = Done${run.since ? ` AND statusCategoryChangedDate >= "${jqlDay(run.since)}"` : ''} ORDER BY key`;
    const params = { fields: 'parent,project', maxResults: '100' };
    if (run.gather.token) params.nextPageToken = run.gather.token;
    const data = await searchPage(env, (path) => b.call(path), jql, params);
    const stmts = [];
    for (const i of data.issues || []) {
      const project = i.fields?.project?.key || i.key.split('-')[0];
      const to = targets.get(`${project}|${kind}`);
      const from = i.fields?.parent?.key || null;
      if (to && from !== to) stmts.push(env.DB.prepare(`INSERT OR IGNORE INTO archive_moves (run_id, issue_key, kind, project_key, from_key, to_key, status, tries) VALUES (?, ?, ?, ?, ?, ?, 'pending', 0)`)
        .bind(run.id, i.key, kind, project, from, to));
    }
    for (let i = 0; i < stmts.length; i += 90) await env.DB.batch(stmts.slice(i, i + 90));
    run.gather.token = data.nextPageToken || null;
    if (!run.gather.token) run.gather.kind++;
    await saveRun(env, run);
  }
  run.stage = 'move';
}

async function moveAll(env, b, run) {
  for (;;) {
    const { results } = await env.DB.prepare("SELECT * FROM archive_moves WHERE run_id = ? AND status = 'pending' ORDER BY kind, issue_key LIMIT 20").bind(run.id).all();
    if (!results.length) break;
    for (const m of results) {
      const now = new Date().toISOString();
      try {
        await b.call(`/rest/api/3/issue/${encodeURIComponent(m.issue_key)}`, { method: 'PUT', body: JSON.stringify({ fields: { parent: { key: m.to_key } } }) });
      } catch (err) {
        if (err instanceof OutOfCalls) throw err;
        const gone = err.status === 404 || /could not find issue by id or key|issue does not exist/i.test(String(err.message));
        const tries = m.tries + 1;
        const status = gone ? 'gone' : tries >= MAX_TRIES ? 'failed' : 'pending';
        await env.DB.prepare('UPDATE archive_moves SET status = ?, tries = ?, error = ? WHERE run_id = ? AND issue_key = ?').bind(status, tries, String(err.message).slice(0, 300), run.id, m.issue_key).run();
        if (status === 'failed') run.failed++;
        continue;
      }
      const table = m.kind === 'quotes' ? 'jira_quotes' : m.kind === 'epics' ? null : 'psc_items';
      await env.DB.batch([
        env.DB.prepare("UPDATE archive_moves SET status = 'moved', error = NULL WHERE run_id = ? AND issue_key = ?").bind(run.id, m.issue_key),
        ...(table ? [env.DB.prepare(`UPDATE ${table} SET parent_key = ? WHERE issue_key = ?`).bind(m.to_key, m.issue_key)] : []),
        env.DB.prepare(`INSERT INTO audit_log (at, actor_email, actor_name, area, action, subject_type, subject_id, subject_label, changes, note) VALUES (?, NULL, 'Promtek Hub', 'Jira lists', ?, 'jira', ?, ?, ?, NULL)`)
          .bind(now, `Moved under ${ARCHIVES[m.kind].label} for the archive`, m.issue_key, m.issue_key, JSON.stringify([{ label: 'Parent', before: m.from_key || 'none', after: m.to_key }])),
      ]);
      run.moved++;
    }
    await saveRun(env, run);
  }
  run.stage = 'archive';
}

async function archiveAll(env, b, run) {
  const known = await archiveKeys(env);
  for (const kind of ORDER) {
    if (run.archived[kind] !== undefined) continue;
    const keys = known.filter((r) => r.kind === kind).map((r) => r.issue_key);
    let n = 0;
    for (let i = 0; i < keys.length; i += 1000) {
      // Refused as a lot when every one is archived already: done.
      const r = await b.call('/rest/api/3/issue/archive', { method: 'PUT', body: JSON.stringify({ issueIdsOrKeys: keys.slice(i, i + 1000) }) })
        .catch((err) => { if (NONE_VALID.test(err.message)) return { numberOfIssuesUpdated: 0 }; throw err; });
      n += Number(r?.numberOfIssuesUpdated || 0);
      for (const [why, e] of Object.entries(r?.errors || {})) {
        if (/alreadyArchived|already archived/i.test(why + (e?.message || ''))) continue;
        run.errors.push(`Couldn't put ${e?.issueIdsOrKeys?.length ? e.issueIdsOrKeys.join(', ') : `some ${ARCHIVES[kind].label} items`} back in the archive: ${e?.message || why}`);
      }
    }
    run.archived[kind] = n;
    await saveRun(env, run);
  }
  run.stage = 'done';
  run.finishedAt = new Date().toISOString();
  await setState(env, 'archive_last_ok', run.startedAt);
}

// One step of a run, within a budget of calls to Jira. Called by the scheduled sync, and straight
// away when an admin starts one. On the 1st of the month, it starts the month's run by itself.
export async function step(env, { calls = STEP_CALLS } = {}) {
  let run = await readRun(env);
  const today = londonDate();
  if ((!run || ['done', 'failed'].includes(run.stage)) && today.endsWith('-01') && run?.month !== today.slice(0, 7) && (await archiveKeys(env)).length) {
    run = await start(env, { by: 'Promtek Hub (the 1st of the month)', auto: true });
  }
  if (!run || ['done', 'failed'].includes(run.stage)) return { idle: true };
  await setState(env, 'archive_step_at', String(Date.now()));
  const b = budget(env, calls);
  try {
    if (run.stage === 'unarchive') { await unarchive(env, b, run); await saveRun(env, run); }
    if (run.stage === 'find') { await findItems(env, b); run.stage = 'gather'; await saveRun(env, run); }
    if (run.stage === 'gather') { await gather(env, b, run); await saveRun(env, run); }
    if (run.stage === 'move') { await moveAll(env, b, run); await saveRun(env, run); }
    if (run.stage === 'archive') { await archiveAll(env, b, run); await saveRun(env, run); }
  } catch (err) {
    // Only out of calls for this go: Jira took everything asked of it.
    if (err instanceof OutOfCalls) { run.lastError = null; run.tries = 0; await saveRun(env, run); return { partial: true, stage: run.stage, calls: b.used }; }
    run.tries = (run.tries || 0) + 1;
    run.lastError = String(err.message).slice(0, 400);
    if (run.tries >= 5) {
      run.stage = 'failed'; run.finishedAt = new Date().toISOString();
      await raiseAlert(env, { kind: 'archive', dedupe: `archive:${run.id}`, subject: 'The monthly archive in Jira stopped part way',
        body: `It stopped while ${STAGES[run.stage] || 'working'}: ${run.lastError}\n\nAny archive items it took out may still be out of the archive. Run it again from Admin once the problem's fixed.` }).catch(() => {});
    }
    await saveRun(env, run);
    return { error: run.lastError, stage: run.stage };
  }
  if (run.lastError) { run.lastError = null; run.tries = 0; await saveRun(env, run); }
  if (run.stage === 'done' && (run.failed || run.errors.length)) {
    await raiseAlert(env, { kind: 'archive', dedupe: `archive:${run.id}`, subject: 'The monthly archive in Jira finished with problems',
      body: `${run.moved} moved under their archive items, ${run.failed} couldn't be moved.\n${run.errors.join('\n')}\n\nSee Admin for the details.` }).catch(() => {});
  }
  return { stage: run.stage, calls: b.used };
}

const STAGES = { unarchive: 'taking the archive items out of the archive', find: 'finding the archive items', gather: 'finding what\'s finished',
  move: 'moving finished items under their archive items', archive: 'putting the archive items back in the archive', done: 'done', failed: 'stopped' };

// Stops a run where it is (an admin's button): it can be started again from the beginning.
export async function stop(env, { by }) {
  const run = await readRun(env);
  if (!run || ['done', 'failed'].includes(run.stage)) throw refuse('No archive is being done.');
  run.lastError = `Stopped by ${by} while ${STAGES[run.stage] || run.stage}`;
  run.stage = 'failed';
  run.finishedAt = new Date().toISOString();
  await saveRun(env, run);
  return run;
}

// ---------- for Admin ----------

export async function status(env) {
  const known = await env.DB.prepare('SELECT project_key, kind, issue_key FROM archive_lists ORDER BY project_key').all().then((r) => r.results, () => null);
  if (!known) return { ready: false };
  const { customerProjects } = await import('./jira.js');
  const projects = await customerProjects(env).catch(() => []);
  const byProject = new Map();
  for (const r of known) { if (!byProject.has(r.project_key)) byProject.set(r.project_key, {}); byProject.get(r.project_key)[r.kind] = r.issue_key; }
  const missing = projects.map((p) => ({ key: p.key, name: p.name, have: byProject.get(p.key) || {} }))
    .map((p) => ({ ...p, lacking: ORDER.filter((k) => !p.have[k]) })).filter((p) => p.lacking.length && p.lacking.length < ORDER.length);
  const none = projects.filter((p) => !byProject.has(p.key)).map((p) => ({ key: p.key, name: p.name }));
  const run = await readRun(env);
  let moves = null;
  if (run) {
    const { results } = await env.DB.prepare('SELECT status, COUNT(*) AS n FROM archive_moves WHERE run_id = ? GROUP BY status').bind(run.id).all();
    moves = Object.fromEntries(results.map((r) => [r.status, r.n]));
    const { results: failed } = await env.DB.prepare("SELECT issue_key, to_key, error FROM archive_moves WHERE run_id = ? AND status = 'failed' LIMIT 30").bind(run.id).all();
    moves.failedList = failed;
  }
  return {
    ready: true, foundAt: await getState(env, 'archive_found_at'),
    counts: Object.fromEntries(ORDER.map((k) => [k, known.filter((r) => r.kind === k).length])),
    projects: byProject.size, missing, none, labels: Object.fromEntries(ORDER.map((k) => [k, ARCHIVES[k].label])),
    run: run && { ...run, stageText: STAGES[run.stage] || run.stage }, moves,
  };
}
