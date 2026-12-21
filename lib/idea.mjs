import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateClaudeIdeaTitle } from './subagents.mjs';

const APP_ROOT = fileURLToPath(new URL('../', import.meta.url));
const SEPARATEURS = /[\r\n\u0085\u2028\u2029]/;
const CONTROLES = /\p{Cc}/u;

function bornerTitre(titre) {
  return titre.slice(0, 200).replace(/[\uD800-\uDBFF]$/, '').trimEnd();
}

export function validateIdeaText(text) {
  return typeof text === 'string' && text.length <= 4000 && !text.includes('\0') && Boolean(text.trim());
}

/** Extrait le numéro d'issue d'une URL GitHub renvoyée par `gh issue create`. */
export function parseIssueNumberFromUrl(url) {
  const m = String(url ?? '').trim().match(/\/issues\/(\d+)\/?$/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** Nettoie un nom d'étiquette GitHub configuré ; retombe sur `source:auto-improve`. */
export function sanitizeIssueLabel(label) {
  const cleaned = String(label ?? '').trim().slice(0, 40);
  if (!cleaned || /[\0\r\n]/.test(cleaned) || cleaned.startsWith('-')) return 'source:auto-improve';
  return cleaned;
}

export async function ideaTitle({ project, text, provider, model }) {
  const ligne = text.split(SEPARATEURS).find((ligne) => ligne.trim());
  const repli = bornerTitre(ligne.replace(/\p{Cc}/gu, ' ').replace(/\s+/g, ' ').trim()) || 'Idée';
  // Les profils de cycle Codex et Antigravity laissent des outils de lecture accessibles.
  if (provider !== 'claude') return repli;

  let cwd;
  try {
    const dossierTemporaire = await realpath(tmpdir());
    for (const depot of [await realpath(APP_ROOT), await realpath(project.path)]) {
      const relatif = path.relative(depot, dossierTemporaire);
      if (!path.isAbsolute(relatif) && relatif !== '..' && !relatif.startsWith('..' + path.sep)) return repli;
    }
    cwd = await mkdtemp(path.join(dossierTemporaire, 'aim-idee-'));
    const titre = await generateClaudeIdeaTitle({ cwd, model, text });
    if (typeof titre === 'string' && !SEPARATEURS.test(titre) && !CONTROLES.test(titre)) {
      return bornerTitre(titre.trim()) || repli;
    }
  } catch {
    // L’issue reste publiable si le moteur ou le dossier temporaire est indisponible.
  } finally {
    if (cwd) await rm(cwd, { recursive: true, force: true }).catch(() => {});
  }
  return repli;
}
