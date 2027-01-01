// Contagion : un défaut prouvé et corrigé dans un projet devient un motif à rechercher dans les autres.
// Seuls le titre et le résumé du commit sont gardés, jamais le code ni le nom du projet d'origine dans les consignes.
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const MOTIF_MARKER = '__AIM_MOTIF__ ';
const MAX_MOTIFS = 200;
const AREAS = ['sécurité', 'bugs', 'données', 'performance'];
const clean = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** Lit la ligne écrite par run.mjs ; null si elle est absente ou mal formée. */
export function parseMotifLine(line) {
  const at = String(line).indexOf(MOTIF_MARKER);
  if (at < 0) return null;
  try {
    const data = JSON.parse(line.slice(at + MOTIF_MARKER.length));
    const titre = clean(data?.titre, 140);
    if (!titre || !AREAS.includes(data.domaine)) return null;
    return { domaine: data.domaine, titre, resume: clean(data.resume, 400) };
  } catch {
    return null;
  }
}

export function loadMotifs(file) {
  try {
    const list = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function addMotif(file, projectId, motif, now = new Date()) {
  const id = createHash('sha256').update(`${projectId}\n${motif.titre}`).digest('hex').slice(0, 12);
  const list = loadMotifs(file);
  if (list.some((m) => m.id === id)) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify([...list, { id, projet: projectId, date: now.toISOString(), ...motif }].slice(-MAX_MOTIFS), null, 2)}\n`);
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return true;
}
