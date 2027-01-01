// Être compté parmi les utilisateurs : avec son accord, et seulement avec lui, l'installation envoie
// une fois par semaine au plus le nom du logiciel, sa version et un numéro tiré au hasard.
// Rien ne part tant que la question n'a pas reçu un oui. Un non, ou un retrait, efface l'installation des chiffres.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DAY = 86400_000;

/** `url` vide : ni question, ni envoi. `file` garde la réponse : { enabled, instance, lastSentAt, forget, forgetUntil }. */
export function createTelemetry({ app, version, file, url }) {
  // Absent ou illisible : la question n'a pas encore été posée.
  const load = () => {
    try {
      const s = JSON.parse(fs.readFileSync(file, 'utf8'));
      return typeof s?.enabled === 'boolean' ? s : null;
    } catch {
      return null;
    }
  };
  const save = (s) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(s));
      fs.renameSync(tmp, file);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  };
  const status = () => {
    const s = load();
    return { available: !!url, ask: !!url && !s, enabled: !!s?.enabled, lastSentAt: s?.lastSentAt || null, version };
  };

  async function post(body) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': `${app}/${version}` },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || data?.ok !== true) throw new Error(`réponse ${res.status}`);
  }

  async function step() {
    let s = load();
    if (s?.forget) {
      // Au-delà de 30 jours, le service a déjà effacé une installation silencieuse.
      if (Date.now() < s.forgetUntil) await post({ instance: s.forget, retirer: true });
      const cur = load();
      if (cur?.forget === s.forget) save({ enabled: cur.enabled, ...(cur.instance && { instance: cur.instance }) });
      s = load();
    }
    if (!s?.enabled || Date.now() - (Date.parse(s.lastSentAt) || 0) < 7 * DAY) return;
    await post({ instance: s.instance, app, version });
    const cur = load();
    if (cur?.instance === s.instance) save({ ...cur, lastSentAt: new Date().toISOString() });
    // Accord retiré pendant l'envoi, peut-être depuis un autre processus : on efface ce qui vient de partir.
    else await post({ instance: s.instance, retirer: true });
  }

  let running = false;
  let again = false;
  /** Envoie ce qui doit l'être. Un échec n'a aucun effet : nouvel essai une heure plus tard. */
  async function sync() {
    if (!url) return;
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      do {
        again = false;
        await step();
      } while (again);
    } catch {
      // Hors ligne ou service en panne : ce n'est pas ce que l'utilisateur est venu faire.
    } finally {
      running = false;
    }
  }

  function set(enabled) {
    const s = load();
    if (enabled && !s?.enabled) save({ enabled: true, instance: s?.forget || crypto.randomUUID() });
    if (!enabled) {
      const forget = s?.instance || s?.forget;
      save({ enabled: false, ...(forget && { forget, forgetUntil: s.forgetUntil || Date.now() + 30 * DAY }) });
    }
    sync();
    return status();
  }

  function start() {
    setTimeout(sync, 60_000).unref();
    setInterval(sync, 3600_000).unref();
  }

  return { status, set, sync, start };
}
