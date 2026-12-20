const HTML_CSP = [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const API_CSP = "default-src 'none'; frame-ancestors 'none'";

/**
 * En-têtes de sécurité HTTP (CSP, anti-MIME-sniffing, anti-framing).
 * Les pages HTML autorisent les scripts 'self' et les styles inline dynamiques ; l'API bloque tout.
 */
export function securityHeaders({ html = false } = {}) {
  return {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': html ? HTML_CSP : API_CSP,
  };
}

/**
 * Vérifie les en-têtes Host, Origin et Content-Type contre le CSRF et le DNS rebinding.
 * Retourne null si la requête est autorisée, sinon { status, error }.
 */
export function validateRequestSecurity(req, port, extraHosts = []) {
  const portNum = Number(port);
  const allowedHosts = new Set([`127.0.0.1:${portNum}`, `localhost:${portNum}`]);
  if (portNum === 80) {
    allowedHosts.add('127.0.0.1');
    allowedHosts.add('localhost');
  }

  const normalizedExtra = (Array.isArray(extraHosts)
    ? extraHosts
    : String(extraHosts || '').split(','))
    .map((raw) => String(raw || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, ''))
    .filter(Boolean);

  for (const h of normalizedExtra) {
    allowedHosts.add(h);
    if (!/:\d+$/.test(h)) {
      allowedHosts.add(`${h}:${portNum}`);
    }
  }

  const host = String(req.headers?.host || '').trim().toLowerCase();
  if (!allowedHosts.has(host)) {
    return { status: 403, error: 'En-tête Host non autorisé.' };
  }

  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    const allowedOrigins = new Set([
      `http://127.0.0.1:${portNum}`,
      `http://localhost:${portNum}`,
    ]);
    if (portNum === 80) {
      allowedOrigins.add('http://127.0.0.1');
      allowedOrigins.add('http://localhost');
    }

    for (const h of normalizedExtra) {
      allowedOrigins.add(`https://${h}`);
      allowedOrigins.add(`http://${h}`);
      if (!/:\d+$/.test(h)) {
        allowedOrigins.add(`https://${h}:${portNum}`);
        allowedOrigins.add(`http://${h}:${portNum}`);
      }
    }

    const origin = String(req.headers?.origin || '').trim().toLowerCase();
    if (!allowedOrigins.has(origin)) {
      return { status: 403, error: 'Origine non autorisée.' };
    }

    const mediaType = String(req.headers?.['content-type'] || '')
      .split(';')[0]
      .trim()
      .toLowerCase();
    if (mediaType !== 'application/json') {
      return { status: 415, error: 'Content-Type application/json requis.' };
    }
  }

  return null;
}
