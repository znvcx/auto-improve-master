// Routes /api/vitrine* et aperçu /vitrine/ : tout passe par vitrine.json et le dossier d'attente des captures.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  captureItem, captureOptions, draftItem, loadVitrine, pendingImage, previewResponse, publishVitrine,
  resolvePending, saveUpload, saveVitrine, suggestText, testSsh, vitrineStatus,
} from './vitrine.mjs';

const PENDING_EXACT_RE = /^\/api\/vitrine\/pending\/([a-z0-9-]+)\/(desk|phone)\.webp$/;
const PENDING_RE = /^\/api\/vitrine\/pending\/([a-z0-9-]+?)(-m)?\.webp$/;

const KEY_SECRET = crypto.randomBytes(32);
const KEYED_PREVIEW_RE = /^\/vitrine\/~([\w-]+)(\/.*)$/;

/** Clé de lecture de la vitrine, vide sans AIM_ADMIN_TOKEN. Elle change avec le jeton et à chaque démarrage, et ne le révèle pas. */
export function vitrineKey(env = process.env) {
  const token = String(env.AIM_ADMIN_TOKEN || '').trim();
  return token ? crypto.createHmac('sha256', KEY_SECRET).update(token).digest('base64url') : '';
}

/**
 * Aperçu (/vitrine/~clé/…) ou capture en attente (?cle=…) ouverts avec la bonne clé : rend true et retire la clé du chemin.
 * Dans le chemin de l'aperçu, elle suit d'elle-même vers les styles, images et scripts de la page.
 */
export function openVitrineKey(url, env = process.env) {
  const preview = KEYED_PREVIEW_RE.exec(url.pathname);
  const given = preview?.[1] ?? (url.pathname.startsWith('/api/vitrine/pending/') ? url.searchParams.get('cle') : '');
  const expected = Buffer.from(vitrineKey(env));
  const provided = Buffer.from(given || '');
  if (!expected.length || provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) return false;
  if (preview) url.pathname = `/vitrine${preview[2]}`;
  return true;
}

/** Traite les routes de la vitrine ; rend true si la requête est prise en charge. */
export async function handleVitrineRoute(req, res, url, ctx) {
  const isPreview = url.pathname === '/vitrine' || url.pathname.startsWith('/vitrine/');
  if (!isPreview && !url.pathname.startsWith('/api/vitrine')) return false;
  const { toolRoot, file, dataDir, getConfig, getProjects, readJsonBody, sendJson, isBusy, launch } = ctx;
  const pendingDir = path.join(dataDir, 'pending');
  const route = `${req.method} ${url.pathname}`;
  const reply = (status, data) => { sendJson(res, status, data); return true; };
  const status = async () => ({
    ...await vitrineStatus({ config: loadVitrine(file), projects: getProjects(), pendingDir, browserPath: captureOptions(getConfig).browserPath }),
    busy: isBusy(),
    cle: vitrineKey(),
  });

  if (getConfig('features.showVitrine') === false) return reply(403, { error: 'La vitrine est désactivée dans les paramètres.' });

  try {
    if (isPreview) {
      if (req.method !== 'GET') return reply(405, { error: 'Lecture seule.' });
      if (url.pathname === '/vitrine') {
        res.writeHead(302, { Location: '/vitrine/' });
        res.end();
        return true;
      }
      const page = previewResponse(toolRoot, loadVitrine(file), url.pathname, getProjects());
      if (!page) return reply(404, { error: 'Fichier introuvable.' });
      res.writeHead(200, page.headers);
      res.end(page.body);
      return true;
    }

    if (route === 'GET /api/vitrine') return reply(200, await status());

    const pendingExact = req.method === 'GET' && PENDING_EXACT_RE.exec(url.pathname);
    const pending = !pendingExact && req.method === 'GET' && PENDING_RE.exec(url.pathname);
    if (pendingExact || pending) {
      let image = pendingExact
        ? pendingImage(pendingDir, pendingExact[1], pendingExact[2] === 'phone' ? '-m.webp' : '.webp')
        : pendingImage(pendingDir, pending[1], `${pending[2] || ''}.webp`);
      if (pending && (!image || !fs.existsSync(image)) && pending[2]) {
        image = pendingImage(pendingDir, `${pending[1]}${pending[2]}`, '.webp');
      }
      if (!image || !fs.existsSync(image)) return reply(404, { error: 'Capture introuvable.' });
      res.writeHead(200, { 'Content-Type': 'image/webp', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(fs.readFileSync(image));
      return true;
    }

    if (req.method !== 'POST') return reply(404, { error: 'Route de vitrine inconnue.' });
    const body = await readJsonBody(req, res);
    if (!body) return true;

    if (route === 'POST /api/vitrine/test') return reply(200, await testSsh(body));
    if (route === 'POST /api/vitrine/draft') {
      const project = getProjects().find((p) => p.id === body.projectId);
      if (!project) return reply(404, { error: 'Projet introuvable.' });
      return reply(200, { item: await draftItem(project, loadVitrine(file).items.map((i) => i.id)) });
    }
    if (route === 'POST /api/vitrine/text') {
      const project = getProjects().find((p) => p.id === body.projectId);
      if (!project) return reply(404, { error: 'Projet introuvable.' });
      const item = { id: String(body.id || ''), name: String(body.name || project.name).slice(0, 60), text: String(body.text || '').slice(0, 600) };
      return reply(200, { text: await suggestText({ project, item, config: loadVitrine(file), provider: body.provider, model: body.model }) });
    }

    // Le reste change le contenu ou lance un travail : jamais pendant un cycle.
    if (isBusy()) return reply(409, { error: 'Une opération est déjà en cours : attends sa fin.' });
    if (route === 'POST /api/vitrine/save') {
      saveVitrine(file, body.config || {});
      return reply(200, await status());
    }
    if (route === 'POST /api/vitrine/resolve') {
      resolvePending(file, pendingDir, String(body.id || ''), Boolean(body.use));
      return reply(200, await status());
    }
    if (route === 'POST /api/vitrine/upload') {
      const item = loadVitrine(file).items.find((i) => i.id === body.id);
      if (!item) return reply(404, { error: 'Enregistre d’abord ce projet.' });
      await saveUpload({ pendingDir, item, desk: body.desk, phone: body.phone, browserPath: captureOptions(getConfig).browserPath });
      return reply(200, await status());
    }

    const config = loadVitrine(file);
    const options = captureOptions(getConfig);
    if (route === 'POST /api/vitrine/capture') {
      if (!options.browserPath) return reply(400, { error: 'Aucun navigateur trouvé : installe Chrome, Edge ou Chromium, ou indique son chemin dans Paramètres › Vitrine.' });
      const ids = new Set(Array.isArray(body.ids) ? body.ids : []);
      const items = config.items.filter((i) => ids.has(i.id));
      if (!items.length) return reply(400, { error: 'Coche au moins un projet à photographier.' });
      const projects = getProjects();
      launch(items.map((item) => ({
        projectId: item.projectId || item.id,
        projectName: item.name,
        label: 'Capture pour la vitrine',
        run: (stepId, runCtx) => captureItem({ item, project: projects.find((p) => p.id === item.projectId), pendingDir, options, stepId, ctx: runCtx }),
      })));
      return reply(200, { ok: true, count: items.length });
    }
    if (route === 'POST /api/vitrine/publish') {
      const backupDir = path.join(dataDir, `avant-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}`);
      const verify = getConfig('vitrine.verifyOnline') !== false;
      launch([{
        projectId: 'vitrine',
        projectName: config.site.title,
        label: config.publish.type === 'none' ? 'Fabriquer la vitrine' : 'Mettre la vitrine en ligne',
        run: (stepId, runCtx) => publishVitrine({ toolRoot, config, backupDir, options, projects: getProjects(), verify, stepId, ctx: runCtx }),
      }]);
      return reply(200, { ok: true });
    }
    return reply(404, { error: 'Route de vitrine inconnue.' });
  } catch (err) {
    if (res.headersSent) throw err;
    return reply(400, { error: err?.message || 'Opération impossible.' });
  }
}
