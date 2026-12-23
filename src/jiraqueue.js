// Every change the hub is waiting to make in Jira, from every tile's queue, in one list: what it is, how
// long it's waited, how many tries, Jira's last answer, and whether it's still trying, delayed or has stopped.
// Admins can try one again now, or drop it.

import { isRetired, loadRetired } from './jira.js';

const DELAY_MS = 30 * 60 * 1000;          // waiting this long counts as delayed
// Jira's answers for an item (or the item it's going under) that's been deleted: never worth trying again.
export const GONE = /could not find issue by id or key|issue does not exist|does not exist or you do not have permission/i;
const now = () => new Date().toISOString();
const ago = (iso) => (iso ? Date.now() - Date.parse(iso) : 0);

// Each queue: how to read what's waiting, and how to try again or drop.
const QUEUES = {
  psc: {
    area: 'PSC',
    sql: "SELECT id, issue_key AS key, label AS what, attempts, error, created_at AS since, created_by AS who FROM psc_writes WHERE done_at IS NULL ORDER BY id DESC LIMIT 200",
    stopped: (r) => r.attempts >= 10,
    retry: "UPDATE psc_writes SET attempts = 0, error = NULL WHERE id = ?",
    drop: "UPDATE psc_writes SET done_at = ?, error = COALESCE(error, '') || ' (dropped by an admin)' WHERE id = ?",
  },
  handoff: {
    area: 'PSC to Condor or a quote',
    sql: "SELECT issue_key AS id, issue_key AS key, CASE kind WHEN 'condor' THEN 'Copying to Condor Dev (MES)' WHEN 'prospect' THEN 'Making a prospect' ELSE 'Making a quote' END AS what, attempts, error, created_at AS since, created_name AS who FROM psc_handoffs WHERE status = 'pending' ORDER BY created_at DESC LIMIT 200",
    stopped: (r) => r.attempts >= 10,
    retry: "UPDATE psc_handoffs SET attempts = 0, error = NULL WHERE issue_key = ?",
    drop: "UPDATE psc_handoffs SET status = 'done', done_at = ?, error = COALESCE(error, '') || ' (dropped by an admin)' WHERE issue_key = ?",
  },
  copy: {
    area: 'PSC customer copies',
    sql: "SELECT issue_key AS id, issue_key AS key, 'Making the customer copy' AS what, attempts, error, requested_at AS since, requested_by AS who FROM psc_copy_requests WHERE status = 'failed' ORDER BY requested_at DESC LIMIT 200",
    stopped: (r) => r.attempts >= 10,
    retry: "UPDATE psc_copy_requests SET attempts = 0, error = NULL WHERE issue_key = ?",
    drop: "UPDATE psc_copy_requests SET status = 'done', error = COALESCE(error, '') || ' (dropped by an admin)' WHERE issue_key = ? AND ? IS NOT NULL",
    dropArgs: (id) => [id, 1],
  },
  wip: {
    area: 'WIP',
    sql: "SELECT issue_key AS id, issue_key AS key, 'Moving it to ' || target AS what, tries AS attempts, last_error AS error, queued_at AS since, NULL AS who, next_at FROM wip_moves WHERE status = 'pending' ORDER BY queued_at DESC LIMIT 200",
    stopped: () => false,
    retry: "UPDATE wip_moves SET tries = 0, next_at = 0, last_error = NULL WHERE issue_key = ?",
    drop: "UPDATE wip_moves SET status = 'skipped', done_at = ?, last_error = COALESCE(last_error, '') || ' (dropped by an admin)' WHERE issue_key = ?",
  },
  lists: {
    area: 'Jira lists',
    sql: "SELECT issue_key AS id, issue_key AS key, 'Moving it under ' || to_parent AS what, tries AS attempts, error, at AS since, NULL AS who FROM list_moves WHERE status = 'failed' ORDER BY at DESC LIMIT 200",
    stopped: (r) => r.attempts >= 3,
    retry: "UPDATE list_moves SET tries = 0, error = NULL WHERE issue_key = ?",
    drop: "UPDATE list_moves SET status = 'dropped', at = ? WHERE issue_key = ?",
  },
  ims: {
    area: 'IMS',
    sql: "SELECT id, target_key AS key, kind AS what, attempts, error, created_at AS since, NULL AS who FROM ims_writes WHERE done_at IS NULL ORDER BY id DESC LIMIT 200",
    stopped: (r) => r.attempts >= 5,
    retry: "UPDATE ims_writes SET attempts = 0, error = NULL WHERE id = ?",
    drop: "UPDATE ims_writes SET done_at = ?, error = COALESCE(error, '') || ' (dropped by an admin)' WHERE id = ?",
  },
  charge: {
    area: 'Service contract tokens',
    sql: "SELECT id, contract_key AS key, 'Using a token' || CASE WHEN trigger_key IS NOT NULL THEN ' for ' || trigger_key ELSE '' END AS what, attempts, error, created_at AS since, NULL AS who FROM contract_charges WHERE step < 3 ORDER BY id DESC LIMIT 200",
    stopped: (r) => r.attempts >= 8,
    retry: "UPDATE contract_charges SET attempts = 0, error = NULL WHERE id = ?",
  },
  refund: {
    area: 'Service contract tokens',
    sql: "SELECT id, contract_key AS key, 'Giving back ' || token_key AS what, attempts, error, requested_at AS since, NULL AS who FROM contract_refunds WHERE done_at IS NULL ORDER BY id DESC LIMIT 200",
    stopped: (r) => r.attempts >= 8,
    retry: "UPDATE contract_refunds SET attempts = 0, error = NULL WHERE id = ?",
  },
  setup: {
    area: 'Contracts set up from Quoter',
    sql: "SELECT id, COALESCE(contract_key, quote_number) AS key, 'Setting up the contract for ' || COALESCE(customer, 'a customer') AS what, attempts, error, created_at AS since, NULL AS who, status FROM contract_setups WHERE status != 'done' AND json_extract(steps, '$.resolved') IS NULL ORDER BY id DESC LIMIT 200",
    stopped: (r) => r.attempts >= 6,
    retry: "UPDATE contract_setups SET attempts = 0, next_at = NULL, error = NULL, status = CASE WHEN status = 'failed' THEN 'queued' ELSE status END WHERE id = ?",
  },
  quotemove: {
    area: 'Quote items following Quoter',
    sql: "SELECT number AS id, number AS key, 'Moving the quote to ' || COALESCE(target, 'match Quoter') AS what, attempts, error, updated_at AS since, NULL AS who FROM quote_jira_moves WHERE due_at IS NOT NULL ORDER BY updated_at DESC LIMIT 200",
    stopped: (r) => r.attempts >= 4,
    retry: "UPDATE quote_jira_moves SET attempts = 0, error = NULL WHERE number = ?",
    drop: "UPDATE quote_jira_moves SET due_at = NULL, error = COALESCE(error, '') || ' (dropped by an admin)' WHERE number = ?",

    dropArgs: (key) => [key],
  },
};

function mustAdmin(viewer) {
  if (!viewer?.isAdmin && !viewer?.can?.developer) throw Object.assign(new Error('Admins only.'), { status: 403 });
}

// Where it's got to, in words.
function stateOf(q, r) {
  if (q.stopped(r)) return { state: 'stopped', label: 'Stopped trying' };
  if (r.status === 'needs-project') return { state: 'delayed', label: 'Waiting for the customer to be chosen' };
  if (r.error) return { state: 'error', label: `Jira refused it ${r.attempts || 1} time${(r.attempts || 1) === 1 ? '' : 's'}: still trying` };
  if (ago(r.since) > DELAY_MS) return { state: 'delayed', label: 'Waiting longer than it should' };
  return { state: 'waiting', label: 'Waiting its turn' };
}

// Changes for items deleted in Jira, or in projects left out of the hub, are dropped: trying again can't
// help. Run with the Jira lists each time, and as Admin's list is read.
export async function dropGone(env) {
  await loadRetired(env);
  let dropped = 0;
  for (const q of Object.values(QUEUES)) {
    if (!q.drop) continue;
    const { results } = await env.DB.prepare(q.sql).all().catch(() => ({ results: [] }));
    for (const r of results.filter((x) => GONE.test(x.error || '') || isRetired(x.key))) {
      const key = isNaN(Number(r.id)) ? r.id : Number(r.id);
      await env.DB.prepare(q.drop).bind(...(q.dropArgs ? q.dropArgs(key) : [now(), key])).run().catch(() => {});
      dropped++;
    }
  }
  return dropped;
}

export async function list(env, viewer) {
  mustAdmin(viewer);
  await dropGone(env).catch((err) => console.warn('Dropping gone Jira changes:', err.message));
  const items = [];
  for (const [kind, q] of Object.entries(QUEUES)) {
    const { results } = await env.DB.prepare(q.sql).all().catch(() => ({ results: [] }));
    for (const r of results) {
      items.push({ kind, id: String(r.id), area: q.area, key: r.key, what: r.what, attempts: r.attempts || 0, error: r.error || null, since: r.since, who: r.who || null,
        nextAt: r.next_at ? new Date(Number(r.next_at)).toISOString() : null, canDrop: Boolean(q.drop), ...stateOf(q, r) });
    }
  }
  const order = { stopped: 0, error: 1, delayed: 2, waiting: 3 };
  items.sort((a, b) => order[a.state] - order[b.state] || String(b.since || '').localeCompare(String(a.since || '')));
  const count = (s) => items.filter((x) => x.state === s).length;
  return { items, counts: { total: items.length, stopped: count('stopped'), error: count('error'), delayed: count('delayed'), waiting: count('waiting') },
    lastRun: (await env.DB.prepare("SELECT value FROM sync_state WHERE key = 'last_scheduled_run'").first().catch(() => null))?.value || null };
}

export async function act(env, viewer, { kind, id, action }) {
  mustAdmin(viewer);
  const q = QUEUES[kind];
  if (!q) throw Object.assign(new Error('Not a queue the hub has.'), { status: 400 });
  if (action === 'retry') {
    await env.DB.prepare(q.retry).bind(isNaN(Number(id)) ? id : Number(id)).run();
    // PSC changes are tried every few minutes; this makes the next run try straight away.
    if (kind === 'psc') await env.DB.prepare("INSERT INTO sync_state (key, value) VALUES ('psc_retry_at', '0') ON CONFLICT(key) DO UPDATE SET value = '0'").run();
    return { ok: true };
  }
  if (action === 'drop') {
    if (!q.drop) throw Object.assign(new Error('This one can\'t be dropped here: put it right from its own tile.'), { status: 400 });
    const key = isNaN(Number(id)) ? id : Number(id);
    await env.DB.prepare(q.drop).bind(...(q.dropArgs ? q.dropArgs(key) : [now(), key])).run();
    return { ok: true };
  }
  throw Object.assign(new Error('Try again or drop.'), { status: 400 });
}
