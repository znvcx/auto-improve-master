// « Vitrine » : une page publique qui présente les projets, avec de vraies captures de leurs écrans.
//
// Le contenu tient dans vitrine.json (propre au poste, jamais commité). La page est du HTML statique
// généré depuis templates/vitrine : ni serveur, ni compilation, ni IA pour la produire.
// Une nouvelle capture attend toujours ton accord avant de remplacer l'ancienne, et rien ne part sans ton clic.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { findBrowser, openBrowser, parseSteps, startDemo } from './capture.mjs';
import { runAsync, spawnStreaming } from './exec.mjs';
import { BRANCH_RE, getHeadSha } from './git.mjs';
import { githubRepoUrl } from './github.mjs';
import { computePassStatsSummary } from './pass-stats.mjs';
import { expandPath } from './projects.mjs';
import { invokeReadOnlyAI } from './subagents.mjs';

export const ITEM_ID_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;
const RESERVED_IDS = new Set(['accueil', 'projets']);
const COLOR_RE = /^#[0-9a-f]{6}$/i;
export const SSH_HOST_RE = /^(?!-)[\w.-]+(@[\w.-]+)?$/;
// Dossier distant : absolu ou dans le dossier personnel, deux niveaux au moins, sans caractère que le shell interpréterait.
export const SSH_PATH_RE = /^(?!.*\/\.\.?(\/|$))(~|\/[\w.@+-]+)(\/[\w.@+-]+)+\/?$/;
export const PUBLISH_TYPES = ['none', 'ssh', 'git', 'command'];
const GENERATOR = 'Auto-Improve Master';
const STATIC_FILES = ['style.css', 'stage.js', 'geologica.woff2', 'geologica-ext.woff2'];
const NUMBERS_FR = ['zéro', 'un', 'deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit', 'neuf', 'dix', 'onze', 'douze', 'treize', 'quatorze', 'quinze', 'seize'];

const str = (v, max) => String(v ?? '').trim().slice(0, max);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hash = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 10);
const out = (r) => (r.stderr || r.stdout || '').trim();

function webUrl(value, where, { required = false } = {}) {
  const s = str(value, 500);
  if (!s && !required) return '';
  let u;
  try { u = new URL(s); } catch { throw new Error(`${where} : adresse invalide « ${s} » (elle commence par https://).`); }
  if (!['https:', 'http:'].includes(u.protocol)) throw new Error(`${where} : seules les adresses http et https sont acceptées.`);
  return u.href;
}

/** Valide et complète le contenu de vitrine.json ; lève une erreur lisible au premier problème. */
export function normalizeVitrine(raw = {}, baseDir = process.cwd()) {
  const s = raw.site || {};
  const p = raw.publish || {};
  const link = s.link?.url ? { label: str(s.link.label, 40) || 'GitHub', url: webUrl(s.link.url, 'Lien en haut à droite') } : null;
  const site = {
    title: str(s.title, 60) || 'Mes projets',
    headline: str(s.headline, 160) || 'Mes projets.',
    about: String(s.about ?? '').replace(/\r/g, '').trim().slice(0, 900),
    workLine: str(s.workLine, 160),
    enterLabel: str(s.enterLabel, 40) || 'Voir les projets',
    wallTitle: str(s.wallTitle, 80) || 'Tous les projets',
    intro: str(s.intro, 240) || 'Choisis un écran, ou fais défiler pour les visiter un par un.',
    description: str(s.description, 300),
    openLabel: str(s.openLabel, 40) || 'Ouvrir {nom}',
    lang: /^[a-z]{2}(-[A-Z]{2})?$/.test(s.lang || '') ? s.lang : 'fr',
    url: webUrl(s.url, 'Adresse de la page'),
    link,
    dir: s.dir ? expandPath(str(s.dir, 500), baseDir) : '',
    adopt: Boolean(s.adopt),
  };
  const publish = {
    type: PUBLISH_TYPES.includes(p.type) ? p.type : 'none',
    sshHost: str(p.sshHost, 120),
    sshPath: str(p.sshPath, 300),
    sudo: Boolean(p.sudo),
    branch: str(p.branch, 100) || 'main',
    command: str(p.command, 500),
  };
  if (publish.type === 'ssh') {
    if (!SSH_HOST_RE.test(publish.sshHost)) throw new Error('Mise en ligne : serveur SSH invalide (exemple : mon-serveur ou moi@exemple.org).');
    if (!SSH_PATH_RE.test(publish.sshPath)) throw new Error('Mise en ligne : dossier du serveur invalide (exemple : /var/www/mon-site, sans espace).');
  }
  if (publish.type === 'git' && !BRANCH_RE.test(publish.branch)) throw new Error('Mise en ligne : nom de branche invalide.');
  if (publish.type === 'command' && !publish.command) throw new Error('Mise en ligne : indique la commande à lancer.');

  const seen = new Set();
  const items = (Array.isArray(raw.items) ? raw.items : []).map((it) => {
    const name = str(it.name, 60);
    if (!name) throw new Error('Chaque projet de la vitrine doit avoir un nom.');
    const id = str(it.id, 41);
    if (!ITEM_ID_RE.test(id) || RESERVED_IDS.has(id)) throw new Error(`${name} : identifiant invalide « ${id} ».`);
    if (seen.has(id)) throw new Error(`${name} : l’identifiant « ${id} » est déjà utilisé.`);
    seen.add(id);
    const c = it.capture || {};
    const capture = {
      mode: c.mode === 'auto' ? 'auto' : 'manual',
      url: webUrl(c.url, `${name}, page à photographier`),
      start: str(c.start, 300),
      steps: String(c.steps || '').replace(/\r/g, '').slice(0, 4000),
      dark: c.dark !== false,
      width: Math.min(1920, Math.max(1000, Number(c.width) || 0)) || 0,
      sha: /^[0-9a-f]{7,64}$/.test(c.sha || '') ? c.sha : '',
      at: str(c.at, 40),
    };
    if (!Number(c.width)) capture.width = 0;
    try { parseSteps(capture.steps); } catch (err) { throw new Error(`${name} : ${err.message}`); }
    return {
      id,
      projectId: str(it.projectId, 64),
      name,
      color: COLOR_RE.test(it.color || '') ? it.color : '#2f6fb8',
      text: str(it.text, 600),
      details: String(it.details ?? '').replace(/\r/g, '').trim().slice(0, 1500),
      alt: str(it.alt, 300),
      url: webUrl(it.url, `${name}, adresse`, { required: true }),
      openLabel: str(it.openLabel, 60),
      links: (Array.isArray(it.links) ? it.links : []).slice(0, 4)
        .map((l) => ({ label: str(l?.label, 40), url: webUrl(l?.url, `${name}, lien « ${str(l?.label, 40)} »`) }))
        .filter((l) => l.label && l.url),
      openSource: Boolean(it.openSource),
      visible: it.visible !== false,
      phone: it.phone !== false,
      phoneSide: it.phoneSide === 'left' ? 'left' : 'right',
      capture,
    };
  });
  return { site, publish, items };
}

export function loadVitrine(file) {
  if (!fs.existsSync(file)) return normalizeVitrine({}, path.dirname(file));
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) { throw new Error(`vitrine.json illisible : ${err.message}`); }
  return normalizeVitrine(raw, path.dirname(file));
}

export function saveVitrine(file, raw) {
  const config = normalizeVitrine(raw, path.dirname(file));
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
  return config;
}

// ---------------------------------------------------------------- captures

export const shotsDir = (config) => path.join(config.site.dir, 'assets', 'shots');
const SHOT_SUFFIXES = ['.webp', '-m.webp', '-light.png'];
const readIf = (file) => { try { return fs.readFileSync(file); } catch { return null; } };

const readPendingMeta = (pendingDir, id) => {
  const info = readIf(path.join(pendingDir, `${id}.json`));
  if (!info) return null;
  try { return JSON.parse(info.toString()); } catch { return null; }
};

/** Chemin d'une image en attente (désignée par `${id}.json`, ou nom historique en repli). */
export function pendingImage(pendingDir, id, suffix) {
  const meta = readPendingMeta(pendingDir, id);
  if (meta?.files) {
    const name = meta.files[suffix];
    return name ? path.join(pendingDir, path.basename(name)) : null;
  }
  return path.join(pendingDir, id + suffix);
}

/** Une capture attend ici, hors du site, que tu choisisses entre l'ancienne et la nouvelle. */
export function savePending(pendingDir, id, { desk, phone, light, sha = '' }) {
  fs.mkdirSync(pendingDir, { recursive: true });
  const metaPath = path.join(pendingDir, `${id}.json`);
  const prevFiles = Object.values(readPendingMeta(pendingDir, id)?.files || {}).map((f) => path.basename(f));
  const token = `${process.pid}.${crypto.randomUUID()}`;
  const files = {};
  const created = [];
  try {
    for (const [suffix, data] of [['.webp', desk], ['-m.webp', phone], ['-light.png', light]]) {
      if (!data) continue;
      const name = `${id}.${token}${suffix}`;
      const filePath = path.join(pendingDir, name);
      created.push(filePath);
      fs.writeFileSync(filePath, data);
      files[suffix] = name;
    }
    const metaTmp = path.join(pendingDir, `${id}.${token}.json.tmp`);
    created.push(metaTmp);
    fs.writeFileSync(metaTmp, JSON.stringify({ sha, at: new Date().toISOString(), files }));
    fs.renameSync(metaTmp, metaPath);
  } catch (err) {
    for (const filePath of created) fs.rmSync(filePath, { force: true });
    throw err;
  }
  for (const name of prevFiles) fs.rmSync(path.join(pendingDir, name), { force: true });
  for (const suffix of SHOT_SUFFIXES) fs.rmSync(path.join(pendingDir, id + suffix), { force: true });
}

function dropPending(pendingDir, id) {
  const prevFiles = Object.values(readPendingMeta(pendingDir, id)?.files || {}).map((f) => path.basename(f));
  for (const name of prevFiles) fs.rmSync(path.join(pendingDir, name), { force: true });
  for (const suffix of [...SHOT_SUFFIXES, '.json']) fs.rmSync(path.join(pendingDir, id + suffix), { force: true });
}

/** Tranche : la nouvelle capture remplace l'ancienne, ou elle est jetée. Les deux valent « vu » pour ce commit. */
export function resolvePending(file, pendingDir, id, use) {
  const config = loadVitrine(file);
  const item = config.items.find((i) => i.id === id);
  const info = readIf(path.join(pendingDir, `${id}.json`));
  if (!item || !info) throw new Error('Cette capture n’attend plus de réponse.');
  const { sha, at } = JSON.parse(info.toString());
  if (use) {
    if (!config.site.dir) throw new Error('Choisis d’abord le dossier du site (La page › Dossier).');
    fs.mkdirSync(shotsDir(config), { recursive: true });
    for (const suffix of SHOT_SUFFIXES) {
      const from = pendingImage(pendingDir, id, suffix);
      if (from && fs.existsSync(from)) fs.copyFileSync(from, path.join(shotsDir(config), id + suffix));
      // Une lumière ou un téléphone d'une ancienne capture ne doit pas accompagner la nouvelle.
      else fs.rmSync(path.join(shotsDir(config), id + suffix), { force: true });
    }
  }
  item.capture.sha = sha || item.capture.sha;
  if (use) item.capture.at = at;
  saveVitrine(file, config);
  dropPending(pendingDir, id);
}

const isWebp = (b) => b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP';

/** Image choisie à la main (déjà réduite en WebP par l'interface). */
export async function saveUpload({ pendingDir, item, desk, phone, browserPath }) {
  const decode = (v, label) => {
    if (!v) return null;
    const b = Buffer.from(String(v), 'base64');
    if (!isWebp(b)) throw new Error(`${label} : image illisible. Ouvre AIM dans Chrome, Edge ou Firefox pour l’ajouter.`);
    return b;
  };
  const images = { desk: decode(desk, 'Écran'), phone: decode(phone, 'Téléphone') };
  if (!images.desk) throw new Error('Choisis au moins l’image du grand écran.');
  if (browserPath) {
    const browser = await openBrowser({ browserPath });
    try { images.light = await browser.light(images.desk, item.color); } finally { await browser.close(); }
  }
  savePending(pendingDir, item.id, images);
}

/** Photographie un projet, en lançant d'abord sa démonstration si une commande est donnée. */
export async function captureItem({ item, project, pendingDir, options, stepId, ctx }) {
  const log = (t) => ctx.appendLog(stepId, t);
  const { capture } = item;
  const url = capture.url || item.url;
  const steps = parseSteps(capture.steps);
  let stopDemo = null;
  let browser = null;
  try {
    if (capture.start) {
      if (!project) return { outcome: 'échec', detail: 'La commande de démonstration demande un projet AIM (son dossier).' };
      log(`Démonstration : ${capture.start}\n`);
      stopDemo = await startDemo({ command: capture.start, cwd: project.path, url, timeoutMs: options.timeoutMs, onData: log, onChild: ctx.setActiveChild });
    }
    browser = await openBrowser({ ...options, onChild: stopDemo ? undefined : ctx.setActiveChild });
    const shot = { url, dark: capture.dark, steps, quality: options.quality, width: capture.width || options.width };
    log(`Grand écran : ${url}\n`);
    const desk = await browser.shoot({ ...shot, kind: 'desk' });
    let phone = null;
    if (item.phone && !ctx.shouldStop()) {
      log('Téléphone\n');
      phone = await browser.shoot({ ...shot, kind: 'phone' });
    }
    if (ctx.shouldStop()) return { outcome: 'annulé', detail: 'Arrêté : l’ancienne capture reste en place' };
    const light = await browser.light(desk, item.color);
    savePending(pendingDir, item.id, { desk, phone, light, sha: project ? await getHeadSha(project.path) || '' : '' });
    log('Prête : compare-la à l’ancienne dans la vitrine.\n');
    return { outcome: 'terminé', detail: 'Nouvelle capture à valider dans la vitrine' };
  } catch (err) {
    log(`\n${err.message}\n${err.seen ? `La page montrait alors : ${err.seen}\n` : ''}`);
    return { outcome: 'échec', detail: `${err.message} (l’ancienne capture reste en place)` };
  } finally {
    await browser?.close();
    stopDemo?.();
  }
}

// ---------------------------------------------------------------- page

/** « {nombre} projets, dont {libres} open source » suit le contenu tout seul. */
export function fillText(text, items, lang = 'fr') {
  const say = (n) => (lang.startsWith('fr') ? NUMBERS_FR[n] ?? String(n) : String(n));
  const filled = String(text).replace(/\{nombre\}/g, () => say(items.length)).replace(/\{libres\}/g, () => say(items.filter((i) => i.openSource).length));
  return filled.charAt(0).toUpperCase() + filled.slice(1);
}

/** Travail d'AIM sur chaque projet de la vitrine : { id du projet dans la vitrine: { passes, commits } }. */
export function workStats(config, projects = []) {
  const stats = {};
  for (const item of config.items) {
    const project = projects.find((p) => p.id === item.projectId);
    const raw = project && readIf(path.join(project.path, '.auto-improve', 'state.json'));
    if (!raw) continue;
    try {
      const { completedPasses, commits } = computePassStatsSummary(JSON.parse(raw.toString()));
      if (completedPasses > 0) stats[item.id] = { passes: completedPasses, commits };
    } catch { /* état illisible : le projet est montré sans chiffres */ }
  }
  return stats;
}

/** Remplace {passes} et {ameliorations}. Sans chiffres connus, la phrase qui les cite disparaît : jamais de « 0 passage ». */
export function fillWork(text, work, lang = 'fr') {
  if (!work?.passes) return String(text).split(/(?<=[.!?])\s+/).filter((s) => !/\{(passes|ameliorations)\}/.test(s)).join(' ');
  const say = (n) => Number(n).toLocaleString(lang.startsWith('fr') ? 'fr-FR' : lang);
  return String(text).replace(/\{passes\}/g, () => say(work.passes)).replace(/\{ameliorations\}/g, () => say(work.commits));
}

/** Projets affichables : visibles, et avec au moins une capture. */
export const shownItems = (config) => (config.site.dir
  ? config.items.filter((i) => i.visible && fs.existsSync(path.join(shotsDir(config), `${i.id}.webp`)))
  : []);

/** La page complète. `asset(nom)` rend l'adresse d'un fichier de assets/ avec l'empreinte de son contenu, ou null s'il n'existe pas. */
export function renderPage(config, items, asset, stats = {}) {
  const { site } = config;
  const fr = site.lang.startsWith('fr');
  // En français, la ponctuation double et les guillemets restent collés à leur mot, même en fin de ligne.
  const e = (s) => (fr ? esc(String(s ?? '').replace(/ ([:;?!»])/g, '\u00a0$1').replace(/« /g, '«\u00a0')) : esc(s));
  const headline = fillText(site.headline, items, site.lang);
  const description = site.description || `${items.map((i) => i.name).join(', ')} : ${site.title}.`;
  const og = asset('og.jpg');
  const perso = asset('perso.css');
  const suivi = asset('suivi.js');
  const total = items.reduce((t, i) => ({ passes: t.passes + (stats[i.id]?.passes || 0), commits: t.commits + (stats[i.id]?.commits || 0) }), { passes: 0, commits: 0 });
  const about = site.about.split(/\n\s*\n/).map((p) => fillWork(p.trim(), total, site.lang)).filter(Boolean);
  const nl = (lines) => lines.filter(Boolean).join('\n');
  const section = (i, n) => {
    const lazy = n >= 2 ? ' loading="lazy"' : '';
    const light = asset(`shots/${i.id}-light.png`);
    const details = i.details.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
    const work = fillWork(site.workLine, stats[i.id], site.lang);
    const go = (i.openLabel || site.openLabel).replace(/\{nom\}/g, () => i.name);
    // Un bouton « Découvrir » seul ne dit rien à qui l'entend hors de son contexte : son nom complet cite le projet.
    const named = go.includes(i.name) ? '' : ` aria-label="${e(`${go} ${i.name}`)}"`;
    const phone = i.phone && asset(`shots/${i.id}-m.webp`);
    return nl([
      `  <section class="project${i.phoneSide === 'left' ? ' phone-left' : ''}" id="${e(i.id)}" data-color="${e(i.color)}"${light ? ` data-light="${e(light)}"` : ''}>`,
      `    <a class="screen" href="${e(i.url)}" tabindex="-1">`,
      `      <img class="desk" src="${e(asset(`shots/${i.id}.webp`))}" width="1440" height="900" alt="${e(i.alt || `Capture d’écran de ${i.name}`)}"${lazy} decoding="async">`,
      phone && `      <img class="phone" src="${e(phone)}" width="540" height="1169" alt="" loading="lazy" decoding="async">`,
      `      <span class="tag" aria-hidden="true">${e(i.name)}</span>`,
      '    </a>',
      '    <div class="info">',
      `      <h2 tabindex="-1">${e(i.name)}</h2>`,
      i.text && `      <p class="lead">${e(i.text)}</p>`,
      details.length && nl(['      <div class="details">', ...details.map((p) => `        <p>${e(p)}</p>`), '      </div>']),
      '      <div class="links">',
      `        <a class="go" href="${e(i.url)}"${named}>${e(go)}</a>`,
      ...i.links.map((l) => `        <a href="${e(l.url)}">${e(l.label)}</a>`),
      '      </div>',
      work && `      <p class="work">${e(work)}</p>`,
      '    </div>',
      '  </section>',
    ]);
  };
  return `${nl([
    '<!doctype html>',
    `<html lang="${e(site.lang)}">`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
    `<title>${e(site.title)} : ${e(headline.replace(/\.$/, '').replace(/^./, (c) => c.toLowerCase()))}</title>`,
    `<meta name="description" content="${e(description)}">`,
    `<meta name="generator" content="${GENERATOR}">`,
    '<meta name="theme-color" content="#0a0d14">',
    site.url && `<link rel="canonical" href="${e(site.url)}">`,
    '<meta property="og:type" content="website">',
    `<meta property="og:locale" content="${e(site.lang.replace('-', '_'))}">`,
    site.url && `<meta property="og:url" content="${e(site.url)}">`,
    `<meta property="og:title" content="${e(site.title)}">`,
    `<meta property="og:description" content="${e(headline)}">`,
    site.url && og && `<meta property="og:image" content="${e(new URL(og, site.url).href)}">`,
    '<meta name="twitter:card" content="summary_large_image">',
    asset('favicon.svg') && `<link rel="icon" href="${e(asset('favicon.svg'))}" type="image/svg+xml">`,
    `<link rel="stylesheet" href="${e(asset('style.css'))}">`,
    perso && `<link rel="stylesheet" href="${e(perso)}">`,
    // `blocking` : la page attend la scène au lieu de montrer un instant la liste de secours.
    `<script src="${e(asset('stage.js'))}" defer blocking="render"></script>`,
    // Mesure d’audience propre au site : un fichier à part, la page ne porte aucun script en ligne.
    suivi && `<script src="${e(suivi)}" async></script>`,
    '</head>',
    '<body>',
    '<div class="room" aria-hidden="true"></div>',
    '',
    '<header class="top">',
    `  <a href="#accueil">${e(site.title)}</a>`,
    site.link && `  <a href="${e(site.link.url)}">${e(site.link.label)}</a>`,
    '</header>',
    '',
    '<main>',
    '  <section class="home" id="accueil">',
    '    <div class="info">',
    `      <h1 tabindex="-1">${e(headline)}</h1>`,
    ...about.map((p) => `      <p>${e(p)}</p>`),
    `      <div class="links"><a class="go" href="#projets">${e(site.enterLabel)}</a></div>`,
    '    </div>',
    '  </section>',
    '  <section class="wall" id="projets">',
    '    <div class="info">',
    `      <h2 tabindex="-1">${e(site.wallTitle)}</h2>`,
    `      <p class="hint">${e(site.intro)}</p>`,
    '    </div>',
    '  </section>',
    ...items.map(section),
    '</main>',
    '',
    `<nav class="index" aria-label="${site.lang.startsWith('fr') ? 'Projets' : 'Projects'}">`,
    ...items.map((i) => `  <a href="#${e(i.id)}"><span>${e(i.name)}</span></a>`),
    '</nav>',
    items.some((i) => i.details) && `<dialog class="sheet" data-more="${fr ? 'En savoir plus' : 'Read more'}" data-close="${fr ? 'Fermer' : 'Close'}"></dialog>`,
    '</body>',
    '</html>',
  ])}\n`;
}

const templateDir = (toolRoot) => path.join(toolRoot, 'templates', 'vitrine');

/** Fichier de assets/ : la mise en scène vient de l'outil, les images et tes ajouts viennent du site. */
export function assetFile(toolRoot, config, name) {
  if (STATIC_FILES.includes(name)) return path.join(templateDir(toolRoot), name);
  const own = path.join(config.site.dir, 'assets', name);
  if (name === 'favicon.svg' && !fs.existsSync(own)) return path.join(templateDir(toolRoot), name);
  return own;
}

const assetLinker = (toolRoot, config) => (name) => {
  const data = config.site.dir && readIf(assetFile(toolRoot, config, name));
  return data ? `assets/${name}?v=${hash(data)}` : null;
};

const PREVIEW_MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2' };

/** L'aperçu (/vitrine/) : la page exactement comme elle serait en ligne, sans rien écrire dans le dossier du site. */
export function previewResponse(toolRoot, config, pathname, projects = []) {
  const rel = decodeURIComponent(pathname.replace(/^\/vitrine\/?/, '')) || 'index.html';
  let body;
  if (rel === 'index.html') body = Buffer.from(renderPage(config, shownItems(config), assetLinker(toolRoot, config), workStats(config, projects)));
  else if (config.site.dir && /^assets\/(shots\/)?[\w-]+\.\w+$/.test(rel)) body = readIf(assetFile(toolRoot, config, rel.slice(7)));
  if (!body) return null;
  return {
    body,
    headers: {
      'Content-Type': PREVIEW_MIME[path.extname(rel)] || 'application/octet-stream',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      // L'adresse de l'aperçu peut porter une clé : elle ne part pas vers les sites cités.
      'Referrer-Policy': 'same-origin',
      'Content-Security-Policy': `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'`,
    },
  };
}

/** Une page déjà là que l'outil n'a pas écrite n'est jamais remplacée sans accord. */
export function foreignPage(config) {
  const html = config.site.dir && readIf(path.join(config.site.dir, 'index.html'));
  return Boolean(html) && !html.includes(`name="generator" content="${GENERATOR}"`);
}

/** Écrit la page dans le dossier du site. Rend la liste des fichiers à envoyer (index.html en dernier) et le HTML. */
export async function buildSite({ toolRoot, config, backupDir, options, projects = [], log = () => {} }) {
  const { dir } = config.site;
  if (!dir) throw new Error('Choisis d’abord le dossier du site.');
  const items = shownItems(config);
  if (!items.length) throw new Error('Aucun projet à montrer : il faut au moins un projet visible avec une capture validée.');
  if (foreignPage(config)) {
    if (!config.site.adopt) throw new Error('Le dossier du site contient déjà une page qui ne vient pas d’AIM. Coche « Remplacer la page existante » pour continuer.');
    fs.mkdirSync(backupDir, { recursive: true });
    for (const name of ['index.html', ...[...STATIC_FILES, 'favicon.svg', 'og.jpg'].map((n) => `assets/${n}`)]) {
      const from = path.join(dir, name);
      if (fs.existsSync(from)) fs.copyFileSync(from, path.join(backupDir, path.basename(name)));
    }
    log(`Ancienne page gardée dans ${backupDir}\n`);
  }
  fs.mkdirSync(shotsDir(config), { recursive: true });
  for (const name of [...STATIC_FILES, 'favicon.svg']) {
    const from = assetFile(toolRoot, config, name);
    const to = path.join(dir, 'assets', name);
    if (path.resolve(from) !== path.resolve(to)) fs.copyFileSync(from, to);
  }
  const stats = workStats(config, projects);
  const write = () => {
    const html = renderPage(config, items, assetLinker(toolRoot, config), stats);
    fs.writeFileSync(path.join(dir, 'index.html'), html, 'utf8');
    return html;
  };
  let html = write();
  if (options?.browserPath) {
    // L'image de partage (réseaux sociaux, messageries) est la page elle-même, une fois les écrans allumés.
    const browser = await openBrowser(options);
    try {
      const og = await browser.shoot({ url: `${pathToFileURL(path.join(dir, 'index.html')).href}#projets`, kind: { width: 1200, height: 630 }, format: 'jpeg', quality: 84, wait: 3000 });
      fs.writeFileSync(path.join(dir, 'assets', 'og.jpg'), og);
      html = write();
    } catch (err) {
      log(`Image de partage non refaite : ${err.message}\n`);
    } finally {
      await browser.close();
    }
  }
  const names = [...STATIC_FILES, 'favicon.svg', 'og.jpg', 'perso.css', 'suivi.js', ...items.flatMap((i) => SHOT_SUFFIXES.map((s) => `shots/${i.id}${s}`))]
    .filter((n) => fs.existsSync(path.join(dir, 'assets', n)));
  return { files: [...names.map((n) => `assets/${n}`), 'index.html'], html, count: items.length };
}

// ---------------------------------------------------------------- mise en ligne

const SSH_OPTS = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '--'];

/** Commande lancée sur le serveur : elle n'écrit que les fichiers de la page et n'efface rien. */
export function remoteCommand({ sshPath, sudo }, files) {
  const dir = sshPath.replace(/\/$/, '');
  const s = sudo ? 'sudo -n ' : '';
  const list = files.map((f) => `${dir}/${f}`).join(' ');
  const dirs = `${dir}/assets ${dir}/assets/shots`;
  return [
    `${s}test -d ${dir}`,
    `${s}tar -C ${dir} --no-same-owner -xf -`,
    sudo && `${s}chown --reference=${dir} ${dirs} ${list}`,
    `${s}chmod 755 ${dirs}`,
    `${s}chmod 644 ${list}`,
  ].filter(Boolean).join(' && ');
}

function sendOverSsh({ dir, files, publish, log, onChild }) {
  return new Promise((resolve) => {
    const opts = { cwd: dir, windowsHide: true };
    const tar = spawn('tar', ['-cf', '-', ...files], { ...opts, stdio: ['ignore', 'pipe', 'pipe'] });
    const ssh = spawn('ssh', [...SSH_OPTS, publish.sshHost, remoteCommand(publish, files)], { ...opts, stdio: ['pipe', 'pipe', 'pipe'] });
    onChild?.(ssh);
    let tarCode = null;
    let sshCode = null;
    const done = () => {
      if (tarCode === null || sshCode === null) return;
      onChild?.(null);
      resolve(tarCode || sshCode);
    };
    for (const c of [tar, ssh]) c.stderr.setEncoding('utf8').on('data', log);
    ssh.stdout.setEncoding('utf8').on('data', log);
    tar.on('error', (err) => { log(`tar : ${err.message}\n`); tarCode = 1; ssh.stdin.destroy(); done(); });
    ssh.on('error', (err) => { log(`ssh : ${err.message}\n`); sshCode = 1; tar.kill(); done(); });
    tar.on('close', (code) => { tarCode ??= code ?? 1; done(); });
    ssh.on('close', (code) => { sshCode ??= code ?? 1; done(); });
    ssh.stdin.on('error', () => { /* connexion coupée : le code de retour de ssh le dira */ });
    tar.stdout.pipe(ssh.stdin);
  });
}

/** Vérifie l'accès au serveur sans rien y écrire. */
export async function testSsh(publish) {
  const { sshHost, sshPath, sudo } = publish;
  if (!SSH_HOST_RE.test(sshHost || '') || !SSH_PATH_RE.test(sshPath || '')) return { ok: false, message: 'Serveur ou dossier invalide.' };
  const dir = sshPath.replace(/\/$/, '');
  const s = sudo ? 'sudo -n ' : '';
  const r = await runAsync('ssh', [...SSH_OPTS, sshHost, `${s}true && { ${s}test -d ${dir} || { echo absent; exit 0; }; ${s}test -w ${dir} || { echo protege; exit 0; }; ${s}test -f ${dir}/index.html && echo page || echo vide; }`], undefined, { timeoutMs: 20_000 });
  if (r.status !== 0) return { ok: false, message: `Connexion impossible : ${out(r).split('\n').at(-1) || 'aucune réponse du serveur'}` };
  const answer = r.stdout.trim().split('\n').at(-1);
  if (answer === 'absent') return { ok: false, message: `Connecté, mais le dossier ${dir} n’existe pas.` };
  if (answer === 'protege') return { ok: false, message: `Connecté, mais ce compte ne peut pas écrire dans ${dir}. Essaie « Écrire avec sudo ».` };
  return { ok: true, message: answer === 'page' ? 'Tout est bon : le dossier contient déjà une page, elle sera remplacée.' : 'Tout est bon : le dossier est prêt.' };
}

async function pushSite({ dir, files, publish, log, onChild }) {
  const git = (...args) => runAsync('git', args, dir);
  const branch = await git('symbolic-ref', '--short', '-q', 'HEAD');
  if (branch.status !== 0) return 'le dossier du site n’est pas un dépôt git (ou aucune branche n’est active)';
  if (branch.stdout.trim() !== publish.branch) return `le dépôt du site est sur « ${branch.stdout.trim()} » au lieu de « ${publish.branch} »`;
  const add = await git('add', '--', ...files);
  if (add.status !== 0) return `git add : ${out(add)}`;
  if ((await git('diff', '--cached', '--quiet', '--', ...files)).status !== 0) {
    // --only : ce que tu avais déjà indexé dans ce dépôt ne part pas avec la page.
    const c = await git('commit', '--only', '-m', 'Met à jour la vitrine', '--', ...files);
    if (c.status !== 0) return `commit impossible : ${out(c)}`;
    log(`${c.stdout.trim().split('\n')[0]}\n`);
  } else log('Page inchangée depuis le dernier commit.\n');
  return await spawnStreaming('git', ['push', 'origin', publish.branch], dir, { onData: log, onChild }) === 0 ? null : 'git push en échec';
}

/** Relit la page publique : seule façon de savoir qu'elle est vraiment en ligne. */
async function isOnline(url, html) {
  for (let i = 0; i < 3; i++) {
    if (i) await new Promise((r) => { setTimeout(r, 2000); });
    try {
      const res = await fetch(`${url}${url.includes('?') ? '&' : '?'}aim=${Date.now()}`, { signal: AbortSignal.timeout(10_000), cache: 'no-store' });
      if (res.ok && (await res.text()).replace(/\r/g, '') === html) return true;
    } catch { /* nouvel essai */ }
  }
  return false;
}

/** Génère la page puis l'envoie comme choisi. */
export async function publishVitrine({ toolRoot, config, backupDir, options, projects = [], verify = true, stepId, ctx }) {
  const log = (t) => ctx.appendLog(stepId, t);
  const { site, publish } = config;
  log('— Fabriquer la page\n');
  const built = await buildSite({ toolRoot, config, backupDir, options, projects, log });
  log(`${built.count} projet(s), ${built.files.length} fichiers dans ${site.dir}\n`);
  if (ctx.shouldStop()) return { outcome: 'annulé', detail: 'Page prête dans son dossier, rien n’a été envoyé' };
  if (publish.type === 'none') return { outcome: 'terminé', detail: `Page prête dans ${site.dir}` };

  log('\n— Envoyer\n');
  const send = { dir: site.dir, files: built.files, publish, log, onChild: ctx.setActiveChild };
  let problem = null;
  if (publish.type === 'ssh') problem = await sendOverSsh(send) === 0 ? null : 'envoi sur le serveur en échec';
  else if (publish.type === 'git') problem = await pushSite(send);
  else {
    const code = await new Promise((resolve) => {
      const child = spawn(publish.command, { cwd: site.dir, shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      ctx.setActiveChild(child);
      child.stdout.setEncoding('utf8').on('data', log);
      child.stderr.setEncoding('utf8').on('data', log);
      child.on('error', (err) => { log(`${err.message}\n`); resolve(1); });
      child.on('close', (c) => { ctx.setActiveChild(null); resolve(c ?? 1); });
    });
    problem = code === 0 ? null : `la commande d’envoi a échoué (code ${code})`;
  }
  if (problem) {
    log(`\n✗ ${problem}\n`);
    return { outcome: 'échec', detail: problem };
  }
  if (!verify || !site.url) return { outcome: 'terminé', detail: 'Page envoyée' };
  log(`\n— Vérifier ${site.url}\n`);
  if (await isOnline(site.url, built.html)) {
    log('La nouvelle version est en ligne.\n');
    return { outcome: 'terminé', detail: `En ligne sur ${site.url}` };
  }
  log('La page publique ne montre pas encore cette version (publication en cours, cache, ou mauvais dossier).\n');
  return { outcome: 'partiel', detail: `Envoyée, mais ${site.url} ne montre pas encore la nouvelle version` };
}

// ---------------------------------------------------------------- état affiché et aides

/** Ce que l'interface doit savoir : contenu, captures, changements depuis la dernière capture, projets absents. */
export async function vitrineStatus({ config, projects, pendingDir, browserPath }) {
  const items = await Promise.all(config.items.map(async (item) => {
    const project = projects.find((p) => p.id === item.projectId);
    let commits = null;
    if (project && item.capture.sha) {
      const r = await runAsync('git', ['rev-list', '--count', `${item.capture.sha}..HEAD`], project.path);
      if (r.status === 0) commits = Number(r.stdout.trim());
    }
    const file = (dir, suffix) => { const b = dir && readIf(path.join(dir, item.id + suffix)); return b ? hash(b) : null; };
    const dir = config.site.dir && shotsDir(config);
    const pendingFile = (suffix) => { const p = pendingImage(pendingDir, item.id, suffix); const b = p && readIf(p); return b ? hash(b) : null; };
    return {
      id: item.id,
      projectMissing: Boolean(item.projectId && !project),
      commits,
      shot: file(dir, '.webp'),
      phone: file(dir, '-m.webp'),
      pending: fs.existsSync(path.join(pendingDir, `${item.id}.json`)) ? { shot: pendingFile('.webp'), phone: pendingFile('-m.webp') } : null,
    };
  }));
  const used = new Set(config.items.map((i) => i.projectId).filter(Boolean));
  return {
    config,
    items,
    available: projects.filter((p) => !used.has(p.id)).map(({ id, name, color }) => ({ id, name, color })),
    foreign: foreignPage(config),
    dirExists: Boolean(config.site.dir) && fs.existsSync(config.site.dir),
    browser: Boolean(browserPath),
  };
}

export function slugId(name, taken = []) {
  const base = String(name).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36) || 'projet';
  let id = RESERVED_IDS.has(base) ? `${base}-1` : base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}

/** Fiche préremplie depuis un projet AIM ; le lien vers le code n'est proposé que si le dépôt est public. */
export async function draftItem(project, taken) {
  const item = { id: slugId(project.name, taken), projectId: project.id, name: project.name, color: COLOR_RE.test(project.color || '') ? project.color : '#2f6fb8', text: '', url: '', links: [], openSource: false, visible: true, phone: true, capture: { mode: 'auto', dark: true } };
  const remote = await runAsync('git', ['remote', 'get-url', 'origin'], project.path);
  const repo = githubRepoUrl(remote.status === 0 ? remote.stdout.trim() : '', project.githubRepo);
  if (!repo) return item;
  const r = await runAsync('gh', ['repo', 'view', repo, '--json', 'isPrivate,homepageUrl,description'], project.path, { timeoutMs: 15_000 });
  if (r.status !== 0) return item;
  let info;
  try { info = JSON.parse(r.stdout); } catch { return item; }
  item.text = info.description || '';
  if (/^https?:\/\//.test(info.homepageUrl || '')) item.url = info.homepageUrl;
  if (!info.isPrivate) {
    item.openSource = true;
    item.links.push({ label: 'Code source', url: repo });
    item.url ||= repo;
  }
  return item;
}

/** Demande à l'IA choisie une présentation, d'après le code du projet et le ton des textes existants. Elle ne modifie rien. */
export async function suggestText({ project, item, config, provider, model, run = invokeReadOnlyAI }) {
  const samples = config.items.filter((i) => i.id !== item.id && i.text).slice(0, 4).map((i) => `- ${i.name} : ${i.text}`).join('\n');
  const prompt = `Lis le README et les pages principales du projet « ${item.name} » dans le dossier courant, sans rien modifier.
Écris sa présentation pour une page publique qui montre plusieurs projets.
- Langue : ${config.site.lang}. Une ou deux phrases, 220 caractères au plus.
- Dis ce que la personne peut faire avec, en mots simples. Ni jargon technique, ni superlatif, ni slogan.
- N'écris que ce que le code ou la documentation confirme. Aucun nom de personne, aucune donnée privée.
${item.text ? `Texte actuel, à garder s'il est toujours juste : ${item.text}\n` : ''}${samples ? `Suis le ton de ces textes :\n${samples}\n` : ''}Termine par le texte seul, entre <texte> et </texte>.`;
  const raw = await run({ cwd: project.path, provider, model, prompt });
  // Le moteur peut commenter sa lecture avant de répondre : seul le dernier bloc balisé compte.
  const text = [...String(raw || '').matchAll(/<texte>([\s\S]*?)<\/texte>/g)].at(-1)?.[1].replace(/\s+/g, ' ').trim();
  if (!text) throw new Error('L’IA n’a pas proposé de texte exploitable. Réessaie, ou écris-le toi-même.');
  return text.slice(0, 600);
}

export const captureOptions = (getConfig) => ({
  browserPath: findBrowser(getConfig('vitrine.browserPath') || ''),
  timeoutMs: Number(getConfig('vitrine.captureTimeoutSec') || 60) * 1000,
  settleMs: Number(getConfig('vitrine.settleMs') ?? 1500),
  width: Number(getConfig('vitrine.captureWidth') || 1280),
  quality: Number(getConfig('vitrine.imageQuality') || 80),
});
