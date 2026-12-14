// Correctifs refusés, conservés par run.mjs dans <projet>/.auto-improve/patches.
import fsp from 'node:fs/promises';
import path from 'node:path';

const ID_RE = /^[A-Za-z0-9_-]+$/;
const patchDir = (projectPath) => path.join(projectPath, '.auto-improve', 'patches');

export async function listPatches(projectPath) {
  let files;
  try {
    files = await fsp.readdir(patchDir(projectPath));
  } catch {
    return [];
  }
  const metas = await Promise.all(
    files.filter((f) => f.endsWith('.json')).sort().reverse().map(async (file) => {
      try {
        const { output, ...meta } = JSON.parse(await fsp.readFile(path.join(patchDir(projectPath), file), 'utf8'));
        return meta.id === file.slice(0, -5) && ID_RE.test(meta.id) ? meta : null;
      } catch {
        return null;
      }
    }),
  );
  return metas.filter(Boolean);
}

export async function readPatch(projectPath, id) {
  if (!ID_RE.test(String(id))) return null;
  try {
    const base = path.join(patchDir(projectPath), id);
    const meta = JSON.parse(await fsp.readFile(`${base}.json`, 'utf8'));
    return { ...meta, diff: await fsp.readFile(`${base}.patch`, 'utf8') };
  } catch {
    return null;
  }
}

export async function deletePatch(projectPath, id) {
  if (!ID_RE.test(String(id))) return false;
  const base = path.join(patchDir(projectPath), id);
  await Promise.all([`${base}.json`, `${base}.patch`].map((f) => fsp.rm(f, { force: true })));
  return true;
}
