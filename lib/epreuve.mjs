// Épreuve du réel : lance la version de démonstration d'un projet, la parcourt dans un navigateur vierge,
// l'attaque sans rien modifier et chronomètre ses pages. Les relevés deviennent des constats de la Cure.
import fs from 'node:fs';
import path from 'node:path';
import { findBrowser, openBrowser, parseSteps, startDemo } from './capture.mjs';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
const SLOW_MS = 3000;
const HEAVY_KB = 3000;

/** L'épreuve ne vise jamais une adresse distante : seulement une démonstration lancée sur ce poste. */
export function isLocalUrl(raw) {
  try {
    const u = new URL(raw);
    return /^https?:$/.test(u.protocol) && LOOPBACK.has(u.hostname);
  } catch {
    return false;
  }
}

/** Réglages d'un projet : « epreuve » dans son config.json, sinon la démonstration déjà décrite dans la vitrine. */
export function trialConfig(project, vitrineFile) {
  const read = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
  const own = read(path.join(project.path, 'scripts', 'auto-improve', 'config.json'))?.epreuve;
  const item = (read(vitrineFile)?.items ?? []).find((it) => it?.projectId === project.id)?.capture;
  const found = own ?? (item?.start ? { commande: item.start, url: item.url, etapes: item.steps } : null);
  if (!found?.commande || !isLocalUrl(found.url)) return null;
  return { commande: String(found.commande), url: String(found.url), etapes: String(found.etapes ?? '') };
}

/** Transforme les relevés bruts en constats, un par problème distinct. */
export function toFindings({ pages, problems, probes }) {
  const list = [];
  const seen = new Set();
  const add = (domaine, gravite, titre, probleme, scenario, fichier = '') => {
    if (seen.has(titre)) return;
    seen.add(titre);
    list.push({ domaine, gravite, titre: titre.slice(0, 140), probleme, scenario, correction: '', fichier });
  };
  for (const p of problems) {
    const where = p.where.replace(/^https?:\/\/[^/]+\//, '');
    if (p.type === 'xss') add('sécurité', 'critique', `Code exécuté depuis un champ de saisie sur ${p.page}`, p.text, `Ouvrir ${p.page} et saisir <img src=x onerror=…> dans les champs.`);
    else if (p.type === 'exception') add('bugs', 'haute', `Erreur JavaScript : ${p.text}`, `Exception non gérée dans la page ${p.page}.`, `Ouvrir ${p.page}, remplir les champs avec des valeurs inattendues et cliquer sur les boutons.`, where);
    else if (p.type === 'http') add('bugs', /^5/.test(p.text) ? 'haute' : 'moyenne', `Réponse ${p.text}`, `La page ${p.page} demande une ressource qui échoue.`, `Ouvrir ${p.page}.`);
    else if (p.type === 'inaccessible') add('bugs', 'haute', `Page inaccessible : ${p.page}`, p.text, `Suivre un lien vers ${p.page}.`);
  }
  for (const p of pages) {
    if (p.ms > SLOW_MS) add('performance', 'moyenne', `Page lente : ${p.page}`, `${p.ms} ms pour se charger sur ce poste, ${p.requetes} requêtes, ${p.ko} Ko.`, `Ouvrir ${p.page} avec un cache vide.`);
    else if (p.ko > HEAVY_KB) add('performance', 'moyenne', `Page lourde : ${p.page}`, `${p.ko} Ko et ${p.requetes} requêtes.`, `Ouvrir ${p.page} avec un cache vide.`);
    if (p.sansNom) add('interface', 'basse', `Commandes sans nom accessible sur ${p.page}`, `${p.sansNom} bouton(s), lien(s) ou champ(s) sans libellé pour un lecteur d'écran.`, `Parcourir ${p.page} avec un lecteur d'écran.`);
  }
  for (const p of probes) add('sécurité', p.gravite, p.titre, p.probleme, p.scenario);
  return list;
}

/** Requêtes de lecture piégées. Aucune ne modifie de données. */
export async function probe(origin, pages = [], fetchImpl = fetch) {
  const found = [];
  const get = async (target) => {
    const res = await fetchImpl(`${origin}${target}`, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    return { status: res.status, headers: res.headers, body: (await res.text()).slice(0, 200_000) };
  };
  const attempt = async (target, check) => {
    try {
      const problem = check(await get(target));
      if (problem) found.push({ scenario: `GET ${target}`, ...problem });
    } catch (err) {
      found.push({ gravite: 'haute', titre: 'Le serveur ne répond plus après une requête inattendue', probleme: err.message, scenario: `GET ${target}` });
    }
  };
  const exposed = (titre, re) => (r) => (r.status === 200 && re.test(r.body) ? { gravite: 'critique', titre, probleme: 'Un fichier privé est servi à n’importe quel visiteur.' } : null);
  await attempt('/', (r) => {
    const missing = ['content-security-policy', 'x-content-type-options'].filter((h) => !r.headers.get(h));
    return missing.length ? { gravite: 'basse', titre: 'En-têtes de sécurité absents', probleme: `Absents de la page d’accueil : ${missing.join(', ')}.` } : null;
  });
  await attempt('/.git/HEAD', exposed('Dossier .git accessible', /^ref: /));
  await attempt('/.env', exposed('Fichier .env accessible', /^(?!\s*<)[\s\S]*^[A-Z][A-Z0-9_]*=/m));
  for (const t of ['/..%2fpackage.json', '/%2e%2e/%2e%2e/package.json', '/..%5cpackage.json']) await attempt(t, exposed('Fichier du serveur lisible par traversée de chemin', /"(dependencies|scripts)"\s*:/));
  const crash = (r) => (r.status >= 500 ? { gravite: 'haute', titre: `Erreur ${r.status} sur une requête mal formée`, probleme: 'Le serveur répond par une erreur interne au lieu de refuser proprement.' } : null);
  await attempt('/%E0%A4%A', crash);
  const reflected = (r) => crash(r) ?? (/text\/html/.test(r.headers.get('content-type') ?? '') && r.body.includes('<aim-essai>')
    ? { gravite: 'critique', titre: 'Paramètre d’adresse renvoyé tel quel dans la page', probleme: 'Un lien piégé peut exécuter du code chez le visiteur.' } : null);
  const targets = new Set(['/?q=%3Caim-essai%3E%27%22', '/aim-inconnu-%3Caim-essai%3E']);
  for (const p of pages) {
    const u = new URL(p, origin);
    for (const k of u.searchParams.keys()) {
      const copy = new URL(u);
      copy.searchParams.set(k, '<aim-essai>\'"');
      targets.add(copy.pathname + copy.search);
    }
  }
  for (const t of [...targets].slice(0, 20)) await attempt(t, reflected);
  return found;
}

/** Épreuve complète. Renvoie { constats, pages, plusLente }. */
export async function runTrial({ config, cwd, browserPath = '', log = console.log, onChild }) {
  if (!isLocalUrl(config.url)) throw new Error('L’épreuve ne vise qu’une adresse de ce poste (localhost ou 127.0.0.1).');
  const binary = findBrowser(browserPath);
  if (!binary) throw new Error('Aucun navigateur trouvé (Chrome, Edge ou Chromium).');
  log(`Démonstration : ${config.commande}`);
  const stop = await startDemo({ command: config.commande, cwd, url: config.url, onChild });
  let browser = null;
  try {
    browser = await openBrowser({ browserPath: binary, timeoutMs: 120_000 });
    log(`Exploration de ${config.url} …`);
    const { pages, problems } = await browser.explore({ url: config.url, steps: parseSteps(config.etapes) });
    log(`${pages.length} page(s) parcourue(s). Requêtes piégées …`);
    const probes = await probe(new URL(config.url).origin, pages.map((p) => p.page));
    return { date: new Date().toISOString(), pages, plusLente: Math.max(0, ...pages.map((p) => p.ms)), constats: toFindings({ pages, problems, probes }) };
  } finally {
    await browser?.close();
    stop();
  }
}
