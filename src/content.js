// The Content Library: the Marketing team's shared Drive folder, shown in the hub as picture tiles laid out
// as it is in Drive. Anyone can find, preview and download; Marketing (and admins) upload, rename, move,
// make folders, and add descriptions and tags. The workings are shared with Training Docs (library.js).
import { getState, setState } from './sync.js';
import { makeLibrary, refuse, folderIdOf, driveFolder, whereIs, accountEmail, cleanTags, EXPORTS } from './library.js';

export { whereIs, accountEmail, cleanTags, EXPORTS };
export const DEFAULT_ROOT = '1xlSS3McS4hljYJW0oZnMDUd-p5gnBfNr';
export const canManage = (viewer) => Boolean(viewer?.isAdmin || viewer?.can?.contentManage);

async function rootId(env) { return (await getState(env, 'content_root')) || env.CONTENT_FOLDER_ID || DEFAULT_ROOT; }

const L = makeLibrary({
  key: 'content',
  name: 'the Content Library',
  roots: async (env) => [{ id: await rootId(env) }],
  canManage,
  manageRefusal: 'Only the Marketing team can change the Content Library.',
});

export const { read, run, thumbnail, file, upload, rename, move, remove, details, cover, newFolder } = L;
export const list = (env, viewer) => L.list(env, viewer);
export const refresh = (env, viewer) => L.refresh(env, viewer);

// ---------- settings ----------

export async function settings(env, viewer) {
  if (!viewer?.isAdmin) throw refuse('Admin only.', 403);
  const root = await rootId(env);
  const place = await whereIs(env, root).catch((err) => ({ error: err.message }));
  return { root, place, defaultRoot: DEFAULT_ROOT, ...(await L.status(env)) };
}

export async function saveSettings(env, viewer, { root }) {
  if (!viewer?.isAdmin) throw refuse('Admin only.', 403);
  const id = folderIdOf(root);
  if (!id) throw refuse('Paste the Drive folder\'s link or its ID.');
  const f = await driveFolder(env, id);
  if (id !== await rootId(env)) {
    await setState(env, 'content_root', id);
    await L.reset(env);
  } else await L.read(env, { calls: 35, force: true }).catch((err) => setState(env, 'content_error', String(err.message).slice(0, 300)));
  return { ...(await settings(env, viewer)), name: f.name };
}
