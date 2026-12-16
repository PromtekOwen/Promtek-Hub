// A library of files kept in Google Drive and shown in the hub as picture tiles: the Content Library and
// Training Docs are both made from this. The hub reads the folder tree into D1 (every 15 minutes, or when
// someone presses Refresh), so browsing, searching and filtering cost nothing; files are streamed from
// Drive when they're previewed or downloaded, and uploads, renames and moves are made in Drive first,
// then here. Descriptions are Drive's own description field, so they show in Drive too; tags and the
// pictures on folders are kept in the hub.
//
// A library has one Drive folder at its top (the Content Library), or several, each shown as a category
// under a top of the hub's own that isn't in Drive (Training Docs: a folder for each kind of training).
import { getState, setState } from './sync.js';

const GOOGLE = 'https://www.googleapis.com';
export const FOLDER = 'application/vnd.google-apps.folder';
const SHORTCUT = 'application/vnd.google-apps.shortcut';
const READ_EVERY_MS = 15 * 60_000;
const PARENTS_PER_QUERY = 25;
export const MAX_UPLOAD = 100 * 1024 * 1024;
const FIELDS = 'nextPageToken,files(id,name,mimeType,parents,size,createdTime,modifiedTime,description,thumbnailLink,webViewLink,properties,owners(displayName),lastModifyingUser(displayName),shortcutDetails(targetId,targetMimeType))';
const FILE_FIELDS = FIELDS.replace(/^nextPageToken,files\((.*)\)$/, '$1');
// Google's own files have no bytes of their own: they're downloaded as Office files and previewed as PDFs.
export const EXPORTS = {
  'application/vnd.google-apps.document': { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ext: 'docx' },
  'application/vnd.google-apps.spreadsheet': { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ext: 'xlsx' },
  'application/vnd.google-apps.presentation': { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', ext: 'pptx' },
  'application/vnd.google-apps.drawing': { mime: 'image/png', ext: 'png' },
};

export const refuse = (message, status = 400) => Object.assign(new Error(message), { status });
export const who = (viewer) => viewer?.employee?.name || viewer?.email || 'Someone';
const chunk = (list, n) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));
const quote = (s) => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
export const cleanName = (s) => String(s || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 200);
export const cleanTags = (list) => [...new Set((Array.isArray(list) ? list : String(list || '').split(','))
  .map((t) => String(t).replace(/\s+/g, ' ').trim().slice(0, 40)).filter(Boolean))].slice(0, 20);
// A Drive folder's ID from its link (or the ID itself).
export const folderIdOf = (v) => String(v || '').match(/folders\/([A-Za-z0-9_-]{10,})/)?.[1] || (/^[A-Za-z0-9_-]{10,}$/.test(String(v || '').trim()) ? String(v).trim() : null);
const disposition = (kind, name) => `${kind}; filename="${String(name).replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(name)}`;

// The hub's Google account, as it has to be added in Drive.
export function accountEmail(env) { try { return JSON.parse(env.GOOGLE_SERVICE_ACCOUNT || '{}').client_email || null; } catch { return null; } }
export const cantSee = (env, id) => refuse(`The hub's Google account can't see the Drive folder ${id}. Add ${accountEmail(env) || 'the hub\'s Google account'} to the shared drive it's in, as a Content manager or Manager, then press Refresh.`, 404);

// ---------- talking to Drive ----------

let tokenCache = null;
async function token(env) {
  if (tokenCache && tokenCache.until > Date.now()) return tokenCache.token;
  const { googleToken } = await import('./pow.js');
  tokenCache = { token: await googleToken(env), until: Date.now() + 45 * 60_000 };
  return tokenCache.token;
}

export async function google(env, path, init = {}) {
  const res = await fetch(path.startsWith('http') ? path : `${GOOGLE}${path}`, { ...init, headers: { Authorization: `Bearer ${await token(env)}`, ...(init.headers || {}) } });
  if (res.status === 401) tokenCache = null;
  if (!res.ok && !init.raw) {
    const text = await res.text().catch(() => '');
    let message = text.slice(0, 200);
    try { message = JSON.parse(text).error?.message || message; } catch { /* not JSON */ }
    throw Object.assign(new Error(`Google Drive ${res.status}: ${message}`), { status: res.status });
  }
  return res;
}
export const driveJson = async (env, path, init) => (await google(env, path, init)).json();
const ALL = 'supportsAllDrives=true';

// A folder as Drive has it, or a plain refusal when the hub can't see it.
export async function driveFolder(env, id) {
  const f = await driveJson(env, `/drive/v3/files/${encodeURIComponent(id)}?${ALL}&fields=id,name,mimeType,createdTime,modifiedTime,webViewLink`)
    .catch((err) => { throw err.status === 404 ? cantSee(env, id) : err; });
  if (f.mimeType !== FOLDER) throw refuse(`That (${f.name}) isn't a folder.`);
  return f;
}

// Where a folder really is: a shared drive (its name), or someone's own My Drive (whose).
export async function whereIs(env, id) {
  const f = await driveJson(env, `/drive/v3/files/${encodeURIComponent(id)}?${ALL}&fields=id,name,driveId,owners(displayName,emailAddress)`);
  if (f.driveId) {
    const d = await driveJson(env, `/drive/v3/drives/${encodeURIComponent(f.driveId)}?fields=name`).catch(() => ({}));
    return { shared: true, drive: d.name || null };
  }
  return { shared: false, owner: f.owners?.[0]?.displayName || f.owners?.[0]?.emailAddress || null };
}

// Google's storage refusals, put plainly, with Google's own words kept.
async function quotaHelp(env, err, folder) {
  const msg = String(err.message || '');
  if (!/storage quota|storageQuotaExceeded/i.test(msg)) return err;
  const said = msg.replace(/^Google Drive \d+: /, '');
  const place = await whereIs(env, folder).catch(() => null);
  if (/service accounts? do not have storage quota/i.test(msg) && place && !place.shared) {
    return refuse(`That folder is in ${place.owner ? `${place.owner}'s` : 'someone\'s'} own My Drive, not in a shared drive, and Google won't let the hub's account add files there. Move the folder into the shared drive (or set a folder that's already in it in the settings). Google said: "${said}"`, 409);
  }
  if (/service accounts? do not have storage quota/i.test(msg)) return refuse(`Google refused the upload: "${said}"`, 409);
  return refuse(`Google says there's no storage left for it: "${said}". Files in a shared drive count against the company's Google Workspace storage; an admin can check it in the Google Admin console, under Storage.`, 409);
}

// Puts a file into a Drive folder: a resumable upload, the session first, then the bytes.
// body is the request's stream (with its length) or the bytes themselves.
export async function sendToDrive(env, { folder, name, type, length, body, description = '', addedBy = '' }) {
  const meta = { name, parents: [folder], properties: { hubAddedBy: String(addedBy || '').slice(0, 100) }, ...(description ? { description } : {}) };
  const start = await google(env, `${GOOGLE}/upload/drive/v3/files?uploadType=resumable&${ALL}`, {
    method: 'POST', headers: { 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': type, 'x-upload-content-length': String(length) }, body: JSON.stringify(meta) })
    .catch(async (err) => { throw await quotaHelp(env, err, folder); });
  const session = start.headers.get('location');
  if (!session) throw refuse('Google Drive didn\'t start the upload. Try again.', 502);
  let bytes = body;
  if (bytes && typeof bytes.pipeTo === 'function') {
    if (typeof FixedLengthStream === 'function') { const fixed = new FixedLengthStream(length); bytes.pipeTo(fixed.writable).catch(() => {}); bytes = fixed.readable; }
    else bytes = await new Response(bytes).arrayBuffer();
  }
  const put = await google(env, session, { method: 'PUT', headers: { 'content-type': type, 'content-length': String(length) }, body: bytes })
    .catch(async (err) => { throw await quotaHelp(env, err, folder); });
  const made = await put.json();
  return driveJson(env, `/drive/v3/files/${encodeURIComponent(made.id)}?${ALL}&fields=${encodeURIComponent(FILE_FIELDS)}`);
}

// ---------- one library ----------

// cfg: { key (the tables' and settings' prefix), name, roots(env) → [{ id, name }], top (a top of the
//   hub's own, { id, name }, for a library of several folders), canManage(viewer), manageRefusal }
export function makeLibrary(cfg) {
  const T = { files: `${cfg.key}_files`, tags: `${cfg.key}_tags`, covers: `${cfg.key}_covers` };
  const READ = `${cfg.key}_read`;
  const ERROR = `${cfg.key}_error`;
  const name = cfg.name;
  const many = Boolean(cfg.top);

  const roots = async (env) => (await cfg.roots(env)).filter((r) => r?.id);
  const topId = async (env) => (many ? cfg.top.id : (await roots(env))[0]?.id || null);
  // The folders whose place and name are set in the settings, not changed from the library.
  const fixed = async (env) => new Set([...(many ? [cfg.top.id] : []), ...(await roots(env)).map((r) => r.id)]);

  function rowOf(f, parent, now) {
    const short = f.mimeType === SHORTCUT ? f.shortcutDetails : null;
    return {
      id: f.id, name: f.name, mime: short ? short.targetMimeType : f.mimeType, parent_id: parent, folder: f.mimeType === FOLDER ? 1 : 0,
      size: f.size ? Number(f.size) : null, created_at: f.createdTime || null, modified_at: f.modifiedTime || null,
      added_by: f.properties?.hubAddedBy || f.owners?.[0]?.displayName || f.lastModifyingUser?.displayName || null,
      description: f.description || null, thumb: f.thumbnailLink || null, link: f.webViewLink || null, target_id: short ? short.targetId : null, seen_at: now,
    };
  }
  const COLS = ['id', 'name', 'mime', 'parent_id', 'folder', 'size', 'created_at', 'modified_at', 'added_by', 'description', 'thumb', 'link', 'target_id', 'seen_at'];
  async function saveRows(env, rows) {
    const sql = `INSERT INTO ${T.files} (${COLS.join(', ')}) VALUES (${COLS.map(() => '?').join(', ')})
      ON CONFLICT(id) DO UPDATE SET ${COLS.filter((c) => c !== 'id').map((c) => `${c} = excluded.${c}`).join(', ')}`;
    for (const part of chunk(rows, 50)) await env.DB.batch(part.map((r) => env.DB.prepare(sql).bind(...COLS.map((c) => r[c] ?? null))));
  }
  const readState = async (env) => { try { return JSON.parse((await getState(env, READ)) || 'null'); } catch { return null; } };

  // Reads the tree a level at a time, many folders to a query. A big tree carries on where it left off next time.
  async function read(env, { calls = 20, force = false } = {}) {
    const list = await roots(env);
    const sig = JSON.stringify(list.map((r) => [r.id, r.name || null]));
    let state = await readState(env);
    if (!list.length) {
      await env.DB.prepare(`DELETE FROM ${T.files}`).run();
      await setState(env, READ, JSON.stringify({ sig, startedAt: new Date().toISOString(), frontier: [], doneAt: Date.now(), files: 0 }));
      return { done: true, files: 0 };
    }
    if (!state || state.sig !== sig || !state.frontier?.length) {
      if (state && state.sig === sig && !force && state.doneAt && Date.now() - state.doneAt < READ_EVERY_MS) return { idle: true };
      const now = new Date().toISOString();
      const rows = many ? [{ id: cfg.top.id, name: cfg.top.name, mime: FOLDER, parent_id: null, folder: 1, seen_at: now }] : [];
      const frontier = [];
      const problems = [];
      for (const r of list) {
        try {
          const top = await driveFolder(env, r.id);
          calls -= 1;
          rows.push({ ...rowOf(top, many ? cfg.top.id : null, now), ...(r.name ? { name: r.name } : {}) });
          frontier.push(r.id);
        } catch (err) {
          calls -= 1;
          // One folder the hub can't see doesn't stop the rest.
          if (!many) throw err;
          problems.push(`${r.name || r.id}: ${err.message}`);
        }
      }
      await saveRows(env, rows);
      state = { sig, startedAt: now, frontier, doneAt: null, files: 0, problems };
    }
    while (state.frontier.length && calls > 0) {
      const parents = state.frontier.slice(0, PARENTS_PER_QUERY);
      const inBatch = new Set(parents);
      const q = `(${parents.map((p) => `${quote(p)} in parents`).join(' or ')}) and trashed = false`;
      let pageToken = state.pageToken || '';
      const found = [];
      let finished = true;
      do {
        if (calls <= 0) { finished = false; break; }
        const params = new URLSearchParams({ q, fields: FIELDS, pageSize: '1000', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true', corpora: 'allDrives' });
        if (pageToken) params.set('pageToken', pageToken);
        const page = await driveJson(env, `/drive/v3/files?${params}`);
        calls -= 1;
        found.push(...(page.files || []));
        pageToken = page.nextPageToken || '';
      } while (pageToken);
      const rows = [];
      for (const f of found) {
        const parent = (f.parents || []).find((p) => inBatch.has(p));
        // A shortcut to a folder would loop or reach outside the library, so only shortcuts to files are kept.
        if (!parent || (f.mimeType === SHORTCUT && (!f.shortcutDetails?.targetId || f.shortcutDetails.targetMimeType === FOLDER))) continue;
        rows.push(rowOf(f, parent, state.startedAt));
        if (f.mimeType === FOLDER) state.frontier.push(f.id);
      }
      await saveRows(env, rows);
      state.files += rows.length;
      if (finished) { state.frontier = state.frontier.slice(parents.length); state.pageToken = null; } else { state.pageToken = pageToken; break; }
    }
    if (!state.frontier.length) {
      // Everything not seen this time has gone from the folders in Drive (deleted, or moved out).
      await env.DB.prepare(`DELETE FROM ${T.files} WHERE seen_at < ? OR seen_at IS NULL`).bind(state.startedAt).run();
      await env.DB.prepare(`DELETE FROM ${T.tags} WHERE file_id NOT IN (SELECT id FROM ${T.files})`).run();
      await env.DB.prepare(`DELETE FROM ${T.covers} WHERE folder_id NOT IN (SELECT id FROM ${T.files}) OR file_id NOT IN (SELECT id FROM ${T.files})`).run();
      state.doneAt = Date.now();
      await setState(env, ERROR, (state.problems || []).join(' ').slice(0, 600));
    }
    await setState(env, READ, JSON.stringify(state));
    return { done: !state.frontier.length, files: state.files };
  }

  // From the background run: quiet, and only when it's due.
  async function run(env) {
    try { return await read(env, { calls: 10 }); } catch (err) { await setState(env, ERROR, String(err.message).slice(0, 300)); throw err; }
  }

  async function list(env, viewer, extra = {}) {
    let state = await readState(env);
    let note = null;
    if (!state?.doneAt) {
      // Never read yet (or part way): read now, so the tile isn't empty.
      try { await read(env, { calls: 30, force: true }); } catch (err) { note = err.message; await setState(env, ERROR, String(err.message).slice(0, 300)); }
      state = await readState(env);
    }
    const { results } = await env.DB.prepare(`SELECT id, name, mime, parent_id, folder, size, created_at, modified_at, added_by, description, thumb, link, target_id FROM ${T.files}`).all();
    const { results: tags } = await env.DB.prepare(`SELECT file_id, tag FROM ${T.tags}`).all();
    const { results: covers } = await env.DB.prepare(`SELECT folder_id, file_id FROM ${T.covers}`).all();
    const coverOf = new Map(covers.map((c) => [c.folder_id, c.file_id]));
    const byFile = new Map();
    for (const t of tags) { if (!byFile.has(t.file_id)) byFile.set(t.file_id, []); byFile.get(t.file_id).push(t.tag); }
    const items = results.map((r) => ({ id: r.id, name: r.name, mime: r.mime, parent: r.parent_id, folder: Boolean(r.folder), size: r.size, created: r.created_at,
      modified: r.modified_at, by: r.added_by, description: r.description, thumb: Boolean(r.thumb), link: r.link, tags: (byFile.get(r.id) || []).sort(),
      ...(r.folder && coverOf.has(r.id) ? { cover: coverOf.get(r.id) } : {}) }));
    return {
      root: await topId(env), virtualTop: many, fixed: [...(await fixed(env))], items, readAt: state?.doneAt || null, reading: Boolean(state && state.frontier?.length),
      error: note || (await getState(env, ERROR)) || null,
      me: { canManage: cfg.canManage(viewer), isAdmin: Boolean(viewer?.isAdmin), ...extra },
      allTags: [...new Set(tags.map((t) => t.tag))].sort((a, b) => a.localeCompare(b)),
    };
  }

  async function fileRow(env, id) {
    const row = await env.DB.prepare(`SELECT * FROM ${T.files} WHERE id = ?`).bind(String(id || '')).first();
    if (!row) throw refuse(`That isn't in ${name}.`, 404);
    return row;
  }

  // A Drive folder in the library (its own top, when that's the hub's, isn't in Drive).
  async function libraryFolder(env, id) {
    const row = await fileRow(env, id);
    const top = await topId(env);
    if (!row.folder) throw refuse(`Choose a folder in ${name}.`);
    if (many && row.id === top) throw refuse(`Choose ${cfg.chooseWhat || 'a folder'} first.`);
    let cur = row.id;
    for (let i = 0; i < 50 && cur; i++) {
      if (cur === top) return row;
      cur = (await env.DB.prepare(`SELECT parent_id FROM ${T.files} WHERE id = ?`).bind(cur).first())?.parent_id || null;
    }
    throw refuse(`Choose a folder in ${name}.`);
  }

  // ---------- previews, thumbnails and downloads ----------

  async function thumbnail(env, id, size = 400) {
    const row = await fileRow(env, id);
    const cache = globalThis.caches?.default;
    const key = new Request(`https://${cfg.key}-thumb.hub/${row.id}/${encodeURIComponent(row.modified_at || '')}/${size}`);
    if (cache) { const hit = await cache.match(key); if (hit) return hit; }
    const sized = (link) => String(link).replace(/=s\d+$/, '') + `=s${size}`;
    let link = row.thumb;
    let res = link ? await google(env, sized(link), { raw: true }) : null;
    if (!res || !res.ok) {
      // Drive's thumbnail addresses expire after a while: a fresh one.
      const f = await driveJson(env, `/drive/v3/files/${encodeURIComponent(row.target_id || row.id)}?${ALL}&fields=thumbnailLink`).catch(() => ({}));
      link = f.thumbnailLink || null;
      await env.DB.prepare(`UPDATE ${T.files} SET thumb = ? WHERE id = ?`).bind(link, row.id).run();
      if (!link) throw refuse('No picture of that one.', 404);
      res = await google(env, sized(link), { raw: true });
      if (!res.ok) throw refuse('No picture of that one.', 404);
    }
    const out = new Response(res.body, { headers: { 'content-type': res.headers.get('content-type') || 'image/jpeg', 'cache-control': 'private, max-age=86400' } });
    if (cache) { const copy = out.clone(); await cache.put(key, new Response(copy.body, { headers: { 'content-type': copy.headers.get('content-type'), 'cache-control': 'max-age=86400' } })).catch(() => {}); }
    return out;
  }

  // Streams a file from Drive. Previews of Google's own files come as PDFs; downloads as Office files.
  async function file(env, id, { download = false, range = null } = {}) {
    const row = await fileRow(env, id);
    if (row.folder) throw refuse('That\'s a folder.');
    const src = encodeURIComponent(row.target_id || row.id);
    const exp = EXPORTS[row.mime] || (row.mime?.startsWith('application/vnd.google-apps.') ? { mime: 'application/pdf', ext: 'pdf' } : null);
    let res;
    let fileName = row.name;
    let type = row.mime || 'application/octet-stream';
    if (exp) {
      const as = download ? exp : { mime: 'application/pdf', ext: 'pdf' };
      res = await google(env, `/drive/v3/files/${src}/export?mimeType=${encodeURIComponent(as.mime)}`);
      type = as.mime;
      if (!new RegExp(`\\.${as.ext}$`, 'i').test(fileName)) fileName = `${fileName}.${as.ext}`;
    } else {
      res = await google(env, `/drive/v3/files/${src}?alt=media&${ALL}`, { headers: range ? { Range: range } : {}, raw: true });
      if (!res.ok && res.status !== 206) throw refuse(`Google Drive ${res.status}: the file couldn't be read.`, res.status === 404 ? 404 : 502);
    }
    return streamOut(res, { type, name: fileName, download });
  }

  // ---------- changing things ----------

  function mustManage(viewer) { if (!cfg.canManage(viewer)) throw refuse(cfg.manageRefusal || `You can't change ${name}.`, 403); }

  // Straight into Drive, for those who manage the library.
  async function upload(env, viewer, request, url) {
    mustManage(viewer);
    const folder = (await libraryFolder(env, url.searchParams.get('folder') || await topId(env))).id;
    const { fileName, length, type } = incoming(request, url, MAX_UPLOAD, 'Files up to 100 MB can be uploaded here. Put bigger ones straight into Drive.');
    const description = String(url.searchParams.get('description') || '').trim().slice(0, 2000);
    const f = await sendToDrive(env, { folder, name: fileName, type, length, body: request.body || await request.arrayBuffer(), description, addedBy: who(viewer) });
    await saveRows(env, [rowOf(f, folder, new Date().toISOString())]);
    const tags = cleanTags(url.searchParams.get('tags'));
    if (tags.length) await setTags(env, f.id, tags);
    return { ok: true, id: f.id, name: f.name };
  }

  // A file made in Drive some other way (an approved suggestion, say), put into the library at once.
  async function added(env, f, folder, tags = []) {
    await saveRows(env, [rowOf(f, folder, new Date().toISOString())]);
    if (tags.length) await setTags(env, f.id, cleanTags(tags));
  }

  async function setTags(env, id, tags) {
    await env.DB.batch([env.DB.prepare(`DELETE FROM ${T.tags} WHERE file_id = ?`).bind(id),
      ...tags.map((t) => env.DB.prepare(`INSERT OR IGNORE INTO ${T.tags} (file_id, tag) VALUES (?, ?)`).bind(id, t))]);
  }

  async function rename(env, viewer, { id, name: next }) {
    mustManage(viewer);
    const row = await fileRow(env, id);
    if ((await fixed(env)).has(row.id)) throw refuse(many ? 'Its name is set in the settings.' : 'The library\'s own folder is renamed in Drive.');
    const clean = cleanName(next);
    if (!clean) throw refuse('Give it a name.');
    // Keeps the file's extension unless a new one is typed.
    const ext = (row.name.match(/\.[A-Za-z0-9]{1,6}$/) || [''])[0];
    const final = !row.folder && ext && !/\.[A-Za-z0-9]{1,6}$/.test(clean) ? `${clean}${ext}` : clean;
    await google(env, `/drive/v3/files/${encodeURIComponent(row.id)}?${ALL}&fields=id`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: final }) });
    await env.DB.prepare(`UPDATE ${T.files} SET name = ? WHERE id = ?`).bind(final, row.id).run();
    return { ok: true, before: row.name, name: final };
  }

  async function move(env, viewer, { id, to }) {
    mustManage(viewer);
    const row = await fileRow(env, id);
    if ((await fixed(env)).has(row.id)) throw refuse('That folder\'s place is set in the settings.');
    const dest = await libraryFolder(env, to);
    if (dest.id === row.parent_id) return { ok: true, unchanged: true };
    // A folder can't go inside itself.
    if (row.folder) {
      let cur = dest.id;
      for (let i = 0; i < 50 && cur; i++) {
        if (cur === row.id) throw refuse('A folder can\'t go inside itself.');
        cur = (await env.DB.prepare(`SELECT parent_id FROM ${T.files} WHERE id = ?`).bind(cur).first())?.parent_id || null;
      }
    }
    await google(env, `/drive/v3/files/${encodeURIComponent(row.id)}?${ALL}&addParents=${encodeURIComponent(dest.id)}&removeParents=${encodeURIComponent(row.parent_id || '')}&fields=id`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: '{}' });
    await env.DB.prepare(`UPDATE ${T.files} SET parent_id = ? WHERE id = ?`).bind(dest.id, row.id).run();
    return { ok: true, name: row.name, to: dest.name };
  }

  // Deleting sends the file to Drive's bin, where it can be restored for 30 days.
  async function remove(env, viewer, { id }) {
    mustManage(viewer);
    const row = await fileRow(env, id);
    if (row.folder) throw refuse('Folders are deleted in Drive.');
    await google(env, `/drive/v3/files/${encodeURIComponent(row.id)}?${ALL}&fields=id`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trashed: true }) })
      .catch((err) => { throw err.status === 403 ? refuse(`Google won't let the hub's account delete files there: make it a Content manager (not a Contributor) of the shared drive. Google said: "${String(err.message).replace(/^Google Drive \d+: /, '')}"`, 403) : err; });
    await env.DB.batch([env.DB.prepare(`DELETE FROM ${T.files} WHERE id = ?`).bind(row.id), env.DB.prepare(`DELETE FROM ${T.tags} WHERE file_id = ?`).bind(row.id),
      env.DB.prepare(`DELETE FROM ${T.covers} WHERE file_id = ?`).bind(row.id)]);
    return { ok: true, name: row.name };
  }

  async function details(env, viewer, { id, description, tags }) {
    mustManage(viewer);
    const row = await fileRow(env, id);
    if (description !== undefined) {
      const text = String(description || '').trim().slice(0, 2000);
      if (text !== (row.description || '')) {
        await google(env, `/drive/v3/files/${encodeURIComponent(row.id)}?${ALL}&fields=id`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ description: text }) });
        await env.DB.prepare(`UPDATE ${T.files} SET description = ? WHERE id = ?`).bind(text || null, row.id).run();
      }
    }
    if (tags !== undefined) await setTags(env, row.id, cleanTags(tags));
    return { ok: true, name: row.name };
  }

  // The picture on a folder's tile: one chosen from the files in the library, or (none) the newest picture inside it.
  async function cover(env, viewer, { folder, file: fileId }) {
    mustManage(viewer);
    const f = await fileRow(env, folder);
    if (!f.folder) throw refuse('Choose a folder.');
    if (!fileId) {
      await env.DB.prepare(`DELETE FROM ${T.covers} WHERE folder_id = ?`).bind(f.id).run();
      return { ok: true, name: f.name };
    }
    const pic = await fileRow(env, fileId);
    if (pic.folder || !pic.thumb) throw refuse('Choose a file with a picture.');
    await env.DB.prepare(`INSERT INTO ${T.covers} (folder_id, file_id, set_by, set_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(folder_id) DO UPDATE SET file_id = excluded.file_id, set_by = excluded.set_by, set_at = excluded.set_at`).bind(f.id, pic.id, who(viewer), new Date().toISOString()).run();
    return { ok: true, name: f.name, picture: pic.name };
  }

  async function newFolder(env, viewer, { parent, name: folderName }) {
    mustManage(viewer);
    const dest = await libraryFolder(env, parent);
    const clean = cleanName(folderName);
    if (!clean) throw refuse('Give the folder a name.');
    const f = await driveJson(env, `/drive/v3/files?${ALL}&fields=${encodeURIComponent(FILE_FIELDS)}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: clean, mimeType: FOLDER, parents: [dest.id] }) }).catch(async (err) => { throw await quotaHelp(env, err, dest.id); });
    await saveRows(env, [rowOf(f, dest.id, new Date().toISOString())]);
    return { ok: true, id: f.id, name: f.name };
  }

  async function refresh(env, viewer, extra) {
    const r = await read(env, { calls: 35, force: true });
    return { ...(await list(env, viewer, extra)), more: !r.done };
  }

  // What the settings show about how the library stands.
  async function status(env) {
    const state = await readState(env);
    const counts = await env.DB.prepare(`SELECT SUM(folder) AS folders, COUNT(*) - SUM(folder) AS files FROM ${T.files}`).first();
    const tops = (await roots(env)).length + (many ? 1 : 0);
    return { account: accountEmail(env), readAt: state?.doneAt || null, reading: Boolean(state?.frontier?.length),
      folders: Math.max(0, (counts?.folders || 0) - tops), files: counts?.files || 0, error: (await getState(env, ERROR)) || null, configured: Boolean(env.GOOGLE_SERVICE_ACCOUNT) };
  }
  // A change of folders in the settings: forget what was read, and read the new ones.
  async function reset(env) {
    await env.DB.batch([env.DB.prepare(`DELETE FROM ${T.files}`), env.DB.prepare('DELETE FROM sync_state WHERE key = ?').bind(READ)]);
    await read(env, { calls: 35, force: true }).catch((err) => setState(env, ERROR, String(err.message).slice(0, 300)));
  }

  return { read, run, list, fileRow, libraryFolder, thumbnail, file, upload, added, rename, move, remove, details, cover, newFolder, refresh, status, reset, topId, roots, T };
}

// ---------- a file arriving ----------

// The name, size and type of a file sent to the hub, checked.
export function incoming(request, url, max, tooBig) {
  const fileName = cleanName(url.searchParams.get('name'));
  if (!fileName) throw refuse('The file needs a name.');
  const length = Number(request.headers.get('content-length') || 0);
  if (!length) throw refuse('That file is empty.');
  if (length > max) throw refuse(tooBig, 413);
  const ct = request.headers.get('content-type');
  const type = ct && ct !== 'application/json' ? ct : 'application/octet-stream';
  return { fileName, length, type };
}

// A file sent back to the browser: shown in the page, or downloaded. Anything that could run script is only downloaded.
export function streamOut(res, { type, name, download }) {
  const headers = { 'content-type': type, 'content-disposition': disposition(download ? 'attachment' : 'inline', name), 'cache-control': 'private, max-age=300', 'x-content-type-options': 'nosniff' };
  for (const h of ['content-length', 'content-range', 'accept-ranges']) { const v = res.headers?.get?.(h); if (v) headers[h] = v; }
  if (!download && /html|svg|xml|javascript/i.test(type)) headers['content-disposition'] = disposition('attachment', name);
  return new Response(res.body, { status: res.status === 206 ? 206 : 200, headers });
}
