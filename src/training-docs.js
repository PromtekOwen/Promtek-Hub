// Training Docs: training documents kept in Google Drive, a folder for each kind of training (set in the
// tile's settings), shown in the hub as picture tiles like the Content Library (library.js does the work).
// Anyone can suggest a document: it's held in the hub, not in Drive, until someone who approves training
// documents (Management and admins, to begin with) approves it, when it goes into its folder in Drive.
// Those who approve can also upload, rename, move and delete straight away.
import { getState, setState } from './sync.js';
import { makeLibrary, refuse, who, cleanName, cleanTags, folderIdOf, driveFolder, whereIs, incoming, sendToDrive, streamOut } from './library.js';
import { access, loadAccessConfig } from './permissions.js';

export const TOP = 'trainingdocs-top';
export const MAX_SUGGESTION = 25 * 1024 * 1024;
const PART = 1024 * 1024;
const KEEP_DECIDED_DAYS = 90;
export const canApprove = (viewer) => Boolean(viewer?.isAdmin || viewer?.can?.trainingDocsApprove);

// The kinds of training, each with its Drive folder: [{ id, name }].
export async function types(env) {
  try { return (JSON.parse((await getState(env, 'trainingdocs_types')) || '[]') || []).filter((t) => t?.id && t?.name); } catch { return []; }
}

const L = makeLibrary({
  key: 'trainingdocs',
  name: 'Training Docs',
  roots: types,
  top: { id: TOP, name: 'Training Docs' },
  chooseWhat: 'the kind of training',
  canManage: canApprove,
  manageRefusal: 'Only those who approve training documents can change Training Docs directly. Suggest a document instead, and it\'s checked first.',
});

export const { read, thumbnail, file, upload, rename, move, remove, details, cover, newFolder } = L;

// The background run: the Drive folders read again when due, and old decisions cleared away.
export async function run(env) {
  const cutoff = new Date(Date.now() - KEEP_DECIDED_DAYS * 86_400_000).toISOString();
  await env.DB.prepare("DELETE FROM trainingdocs_suggestions WHERE status IN ('approved', 'declined') AND decided_at < ?").bind(cutoff).run().catch(() => {});
  if (!(await types(env)).length) return { idle: true };
  return L.run(env);
}

export async function list(env, viewer) {
  return { ...(await L.list(env, viewer, { canSuggest: true, canApprove: canApprove(viewer) })), suggestions: await suggestionsFor(env, viewer), maxSuggestion: MAX_SUGGESTION };
}
export async function refresh(env, viewer) {
  return { ...(await L.refresh(env, viewer, { canSuggest: true, canApprove: canApprove(viewer) })), suggestions: await suggestionsFor(env, viewer), maxSuggestion: MAX_SUGGESTION };
}

// ---------- suggestions, held for review ----------

const asSuggestion = (r) => ({ id: r.id, name: r.name, mime: r.mime, size: r.size, folder: r.folder_id, description: r.description || '', tags: (() => { try { return JSON.parse(r.tags || '[]'); } catch { return []; } })(),
  by: r.by_name, mine: false, at: r.created_at, status: r.status, decidedBy: r.decided_by, decidedAt: r.decided_at, reason: r.reason, driveId: r.drive_id });

// Those who approve see everything waiting (and what was decided lately); everyone sees their own.
async function suggestionsFor(env, viewer) {
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const { results } = await env.DB.prepare(
    `SELECT * FROM trainingdocs_suggestions WHERE status != 'uploading' AND (status = 'waiting' OR decided_at >= ?) ${canApprove(viewer) ? '' : 'AND account_id = ?'} ORDER BY created_at`
  ).bind(...[since, ...(canApprove(viewer) ? [] : [viewer?.accountId || '-'])]).all();
  return results.map((r) => ({ ...asSuggestion(r), mine: r.account_id === viewer?.accountId }));
}

async function suggestionOr404(env, id) {
  const r = await env.DB.prepare('SELECT * FROM trainingdocs_suggestions WHERE id = ?').bind(Number(id) || 0).first();
  if (!r || r.status === 'uploading') throw refuse('That suggestion isn\'t here any more.', 404);
  return r;
}

async function approvers(env) {
  const config = await loadAccessConfig(env);
  const admins = (env.ADMIN_EMAILS || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  const staff = (await env.DB.prepare("SELECT * FROM employees WHERE active = 1 AND email IS NOT NULL AND account_id NOT LIKE 'pending%'").all()).results || [];
  return staff.filter((e) => { const a = access(e, { config, fallbackAdmin: admins.includes(String(e.email).toLowerCase()) }); return a.isAdmin || a.can.trainingDocsApprove; });
}

// Anyone: a document for a kind of training, held in the hub until it's approved.
export async function suggest(env, viewer, request, url) {
  const folder = await L.libraryFolder(env, url.searchParams.get('folder'));
  const { fileName, length, type } = incoming(request, url, MAX_SUGGESTION, 'Documents up to 25 MB can be suggested here. For a bigger one, ask Management to add it to Drive.');
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length !== length) throw refuse('Only part of the file arrived. Try again.');
  const now = new Date().toISOString();
  const description = String(url.searchParams.get('description') || '').trim().slice(0, 2000);
  const tags = cleanTags(url.searchParams.get('tags'));
  const made = await env.DB.prepare(`INSERT INTO trainingdocs_suggestions (name, mime, size, folder_id, description, tags, parts, account_id, by_name, created_at, status)
    VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 'uploading')`).bind(fileName, type, length, folder.id, description || null, JSON.stringify(tags), viewer?.accountId || null, who(viewer), now).run();
  const id = made.meta.last_row_id;
  // Kept in pieces, as the database holds no more than 2 MB in one place.
  try {
    const parts = Math.ceil(bytes.length / PART);
    for (let i = 0; i < parts; i += 4) {
      await env.DB.batch(Array.from({ length: Math.min(4, parts - i) }, (_, j) => env.DB.prepare('INSERT INTO trainingdocs_parts (suggestion_id, part, data) VALUES (?, ?, ?)')
        .bind(id, i + j, bytes.subarray((i + j) * PART, (i + j + 1) * PART))));
    }
    await env.DB.prepare("UPDATE trainingdocs_suggestions SET status = 'waiting', parts = ? WHERE id = ?").bind(parts, id).run();
  } catch (err) {
    await dropParts(env, id);
    await env.DB.prepare('DELETE FROM trainingdocs_suggestions WHERE id = ?').bind(id).run();
    throw err;
  }
  try {
    const N = await import('./notify.js');
    const where = folder.id === TOP ? '' : ` for ${folder.name}`;
    for (const p of await approvers(env)) {
      if (p.account_id === viewer?.accountId) continue;
      await N.toPerson(env, p.account_id, { tile: 'trainingdocs', kind: 'doc-review', dedupe: `doc-review:${id}`,
        subject: `${who(viewer)} suggested a training document: ${fileName}`, body: `${who(viewer)} suggested ${fileName}${where}. It's waiting for review in Training Docs.${description ? `\n\n${description}` : ''}`,
        link: '#/trainingdocs?review=1', ref: { key: `doc-${id}` } });
    }
  } catch (err) { console.warn('Training doc review notice:', err.message); }
  return { ok: true, id, name: fileName };
}

async function bytesOf(env, r) {
  const { results } = await env.DB.prepare('SELECT part, data FROM trainingdocs_parts WHERE suggestion_id = ? ORDER BY part').bind(r.id).all();
  if (results.length !== r.parts) throw refuse('Part of that file is missing from the hub. Ask for it to be suggested again.', 410);
  const out = new Uint8Array(r.size);
  let at = 0;
  for (const p of results) { const d = p.data instanceof Uint8Array ? p.data : new Uint8Array(p.data); out.set(d, at); at += d.length; }
  return at === r.size ? out : out.subarray(0, at);
}
const dropParts = (env, id) => env.DB.prepare('DELETE FROM trainingdocs_parts WHERE suggestion_id = ?').bind(id).run();

// A suggestion's file, for those who approve and for whoever suggested it.
export async function suggestionFile(env, viewer, id, { download = false } = {}) {
  const r = await suggestionOr404(env, id);
  if (!canApprove(viewer) && r.account_id !== viewer?.accountId) throw refuse('That isn\'t yours to see.', 403);
  if (r.status !== 'waiting') throw refuse(r.status === 'approved' ? 'It\'s been approved: open it in Training Docs.' : 'It was turned down, so the file has gone.', 410);
  const bytes = await bytesOf(env, r);
  return streamOut({ body: bytes, status: 200, headers: new Headers({ 'content-length': String(bytes.length) }) }, { type: r.mime || 'application/octet-stream', name: r.name, download });
}

// Approving puts it into Drive (into the folder chosen, under the name and with the details given); turning down lets it go.
export async function review(env, viewer, { id, action, folder, name, description, tags, reason }) {
  if (!canApprove(viewer)) throw refuse('Only those who approve training documents can do that.', 403);
  const r = await suggestionOr404(env, id);
  if (r.status !== 'waiting') throw refuse(`${r.decided_by || 'Someone'} has already ${r.status === 'approved' ? 'approved' : 'turned down'} it.`, 409);
  const now = new Date().toISOString();
  if (action === 'decline') {
    const why = String(reason || '').trim().slice(0, 1000);
    await env.DB.prepare("UPDATE trainingdocs_suggestions SET status = 'declined', decided_by = ?, decided_at = ?, reason = ? WHERE id = ? AND status = 'waiting'").bind(who(viewer), now, why || null, r.id).run();
    await dropParts(env, r.id);
    return { ok: true, name: r.name, declined: true };
  }
  if (action !== 'approve') throw refuse('Approve or turn down.');
  const dest = await L.libraryFolder(env, folder || r.folder_id);
  const bytes = await bytesOf(env, r);
  const finalName = cleanName(name) || r.name;
  const text = description === undefined ? (r.description || '') : String(description || '').trim().slice(0, 2000);
  const tagList = tags === undefined ? JSON.parse(r.tags || '[]') : cleanTags(tags);
  // Taken first, so two people approving at once don't both send it.
  const took = await env.DB.prepare("UPDATE trainingdocs_suggestions SET status = 'sending', decided_by = ?, decided_at = ? WHERE id = ? AND status = 'waiting'").bind(who(viewer), now, r.id).run();
  if (!took.meta.changes) throw refuse('Someone else is dealing with it.', 409);
  let f;
  try {
    f = await sendToDrive(env, { folder: dest.id, name: finalName, type: r.mime || 'application/octet-stream', length: bytes.length, body: bytes, description: text, addedBy: r.by_name });
  } catch (err) {
    await env.DB.prepare("UPDATE trainingdocs_suggestions SET status = 'waiting', decided_by = NULL, decided_at = NULL WHERE id = ?").bind(r.id).run();
    throw err;
  }
  await L.added(env, f, dest.id, tagList);
  await env.DB.prepare("UPDATE trainingdocs_suggestions SET status = 'approved', drive_id = ?, name = ?, folder_id = ? WHERE id = ?").bind(f.id, f.name, dest.id, r.id).run();
  await dropParts(env, r.id);
  return { ok: true, name: f.name, id: f.id, folder: dest.name };
}

// Whoever suggested it can take it back while it's waiting.
export async function withdraw(env, viewer, { id }) {
  const r = await suggestionOr404(env, id);
  if (r.account_id !== viewer?.accountId) throw refuse('Only whoever suggested it can take it back.', 403);
  if (r.status !== 'waiting') throw refuse('It\'s already been dealt with.', 409);
  await dropParts(env, r.id);
  await env.DB.prepare('DELETE FROM trainingdocs_suggestions WHERE id = ?').bind(r.id).run();
  return { ok: true, name: r.name };
}

// ---------- settings: the kinds of training and their folders ----------

export async function settings(env, viewer) {
  if (!viewer?.isAdmin) throw refuse('Admin only.', 403);
  const list = await types(env);
  const withPlace = [];
  for (const t of list) withPlace.push({ ...t, place: await whereIs(env, t.id).catch((err) => ({ error: err.message })) });
  return { types: withPlace, ...(await L.status(env)) };
}

export async function saveSettings(env, viewer, { types: input }) {
  if (!viewer?.isAdmin) throw refuse('Admin only.', 403);
  const rows = (Array.isArray(input) ? input : []).map((t) => ({ name: String(t?.name || '').replace(/\s+/g, ' ').trim().slice(0, 80), link: String(t?.link || '').trim() }))
    .filter((t) => t.name || t.link);
  const out = [];
  const seen = new Set();
  for (const [i, t] of rows.entries()) {
    const id = folderIdOf(t.link);
    if (!t.name) throw refuse(`Give the kind of training on line ${i + 1} a name.`);
    if (!id) throw refuse(`Paste the Drive folder's link for ${t.name}.`);
    if (seen.has(id)) throw refuse(`${t.name} has the same folder as another kind of training.`);
    if (out.some((o) => o.name.toLowerCase() === t.name.toLowerCase())) throw refuse(`There are two called ${t.name}.`);
    await driveFolder(env, id).catch((err) => { throw refuse(`${t.name}: ${err.message}`, err.status || 400); });
    seen.add(id);
    out.push({ id, name: t.name });
  }
  const before = JSON.stringify(await types(env));
  await setState(env, 'trainingdocs_types', JSON.stringify(out));
  if (before !== JSON.stringify(out)) await L.reset(env);
  return settings(env, viewer);
}
