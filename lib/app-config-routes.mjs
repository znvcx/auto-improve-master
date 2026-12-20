// Routes /api/config* : lecture publique filtrée et administration protégée.
import crypto from 'node:crypto';

const LOOPBACK_ADDRS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function safeTokenEqual(provided, expected) {
  const a = Buffer.from(String(provided || ''), 'utf8');
  const b = Buffer.from(String(expected || ''), 'utf8');
  if (a.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Contrôle d'accès administrateur :
 * - Restreint par défaut à la boucle locale (127.0.0.1 / ::1).
 * - Si AIM_ADMIN_TOKEN est défini dans l'environnement (.env), exige un jeton valide
 *   via Authorization: Bearer <token> ou X-Admin-Token: <token>.
 */
export function checkAdminAccess(req, { env = process.env } = {}) {
  const remoteAddr = req.socket?.remoteAddress || '';
  if (remoteAddr && !LOOPBACK_ADDRS.has(remoteAddr)) {
    return { ok: false, status: 403, error: 'Accès administrateur réservé au poste local.' };
  }
  const requiredToken = String(env.AIM_ADMIN_TOKEN || '').trim();
  if (!requiredToken) {
    return { ok: true, actor: 'admin-local', authRequired: false };
  }
  const authHeader = String(req.headers?.authorization || '');
  const bearer = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
  const provided = String(req.headers?.['x-admin-token'] || bearer || '').trim();
  if (!safeTokenEqual(provided, requiredToken)) {
    return {
      ok: false,
      status: 401,
      error: 'Authentification administrateur requise (AIM_ADMIN_TOKEN).',
      authRequired: true,
    };
  }
  return { ok: true, actor: 'admin-token', authRequired: true };
}

/**
 * Traite les routes /api/config*.
 * Retourne true si la requête a été gérée, false sinon.
 */
export async function handleAppConfigRoute(req, res, url, ctx) {
  if (!url.pathname.startsWith('/api/config')) return false;
  const { configStore, sendJson, readJsonBody, env = process.env } = ctx;
  const route = `${req.method} ${url.pathname}`;

  try {
    // Route publique en lecture seule : jamais de secret ni de paramètre interne sensible.
    if (route === 'GET /api/config/public') {
      sendJson(res, 200, {
        values: configStore.getPublic(),
      });
      return true;
    }

    // Toutes les autres routes /api/config* sont strictement réservées aux administrateurs.
    const auth = checkAdminAccess(req, { env });
    if (!auth.ok) {
      sendJson(res, auth.status, { error: auth.error, authRequired: Boolean(auth.authRequired) });
      return true;
    }

    if (route === 'GET /api/config') {
      sendJson(res, 200, {
        ...configStore.getAdminPayload(),
        authRequired: Boolean(auth.authRequired),
      });
      return true;
    }

    if (route === 'GET /api/config/export') {
      const exported = configStore.exportJson();
      res.writeHead(200, {
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': 'attachment; filename="aim-config.json"',
      });
      res.end(JSON.stringify(exported, null, 2));
      return true;
    }

    if (route === 'POST /api/config' || route === 'PUT /api/config') {
      const body = await readJsonBody(req, res);
      if (!body) return true;
      const patch = body.values && typeof body.values === 'object' ? body.values : body;
      const result = configStore.update(patch, { actor: auth.actor, action: 'update' });
      if (!result.ok) {
        sendJson(res, 400, {
          error: result.errors?.[0]?.error || 'Configuration invalide.',
          errors: result.errors || [],
        });
        return true;
      }
      sendJson(res, 200, {
        ok: true,
        changed: result.changed,
        diff: result.diff,
        config: result.config,
      });
      return true;
    }

    if (route === 'POST /api/config/reset') {
      const body = await readJsonBody(req, res);
      if (!body) return true;
      const section = body.section ? String(body.section) : null;
      const result = configStore.reset({ section, actor: auth.actor });
      if (!result.ok) {
        sendJson(res, 400, { error: result.errors?.[0]?.error || 'Réinitialisation impossible.', errors: result.errors || [] });
        return true;
      }
      sendJson(res, 200, {
        ok: true,
        changed: result.changed,
        diff: result.diff,
        config: result.config,
      });
      return true;
    }

    if (route === 'POST /api/config/restore') {
      const body = await readJsonBody(req, res);
      if (!body) return true;
      const result = configStore.restoreRevision(String(body.revisionId || ''), { actor: auth.actor });
      if (!result.ok) {
        sendJson(res, 404, { error: result.errors?.[0]?.error || 'Révision introuvable.' });
        return true;
      }
      sendJson(res, 200, {
        ok: true,
        changed: result.changed,
        diff: result.diff,
        config: result.config,
      });
      return true;
    }

    if (route === 'POST /api/config/import') {
      const body = await readJsonBody(req, res);
      if (!body) return true;
      const dryRun = Boolean(body.dryRun);
      const payload = body.config && typeof body.config === 'object' ? body.config : body;
      const result = configStore.importJson(payload, { actor: auth.actor, dryRun });
      if (!result.ok) {
        sendJson(res, 400, {
          error: result.errors?.[0]?.error || 'Fichier de configuration invalide.',
          errors: result.errors || [],
          unknownKeys: result.unknownKeys || [],
        });
        return true;
      }
      sendJson(res, 200, result);
      return true;
    }

    sendJson(res, 404, { error: 'Route de configuration inconnue.' });
    return true;
  } catch (err) {
    if (!res.headersSent) {
      sendJson(res, 400, { error: err?.message || 'Erreur de gestion de la configuration.' });
    }
    return true;
  }
}
