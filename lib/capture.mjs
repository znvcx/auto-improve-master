// Captures d'écran pour la vitrine, sans dépendance : pilote le Chrome, Edge ou Chromium déjà installé
// par son protocole de débogage (CDP), dans un profil vide et jetable. Aucune session de l'utilisateur
// n'est reprise : une capture ne montre que ce qu'un visiteur, ou le compte de démonstration, verrait.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runSync } from './exec.mjs';

export const DESK = { width: 1440, height: 900 };
export const PHONE = { width: 540, height: 1169 };
const PHONE_CSS_WIDTH = 390;
const MAX_STEPS = 40;
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Navigateur à utiliser : celui des réglages, sinon le premier trouvé aux emplacements habituels. */
export function findBrowser(custom = '', { platform = process.platform, env = process.env, exists = fs.existsSync } = {}) {
  if (custom) return exists(custom) ? custom : null;
  let list;
  if (platform === 'win32') {
    const roots = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(Boolean);
    const apps = ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe', 'Chromium/Application/chrome.exe'];
    list = apps.flatMap((a) => roots.map((r) => path.join(r, a)));
  } else if (platform === 'darwin') {
    list = ['Google Chrome', 'Microsoft Edge', 'Chromium'].map((n) => `/Applications/${n}.app/Contents/MacOS/${n}`);
  } else {
    const dirs = String(env.PATH || '').split(':').filter(Boolean);
    list = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge']
      .flatMap((n) => dirs.map((d) => `${d}/${n}`));
  }
  return list.find((p) => exists(p)) || null;
}

const VERBS = {
  aller: 'goto', cliquer: 'click', écrire: 'type', ecrire: 'type', touche: 'key',
  attendre: 'wait', défiler: 'scroll', defiler: 'scroll', masquer: 'hide',
};

/**
 * Lit les étapes à faire avant la capture, une par ligne :
 *   écrire E-mail = demo@exemple.org · cliquer Se connecter · attendre Bienvenue · attendre 2 · défiler 300
 *   aller /carte · touche Enter · masquer .bandeau
 * « ordinateur: » ou « téléphone: » en tête de ligne limite l'étape à ce format ; « # » commente.
 */
export function parseSteps(text) {
  const steps = [];
  String(text || '').split(/\r?\n/).forEach((raw, i) => {
    let line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const fail = (why) => { throw new Error(`Étape de la ligne ${i + 1} : ${why}`); };
    let only = null;
    const target = line.match(/^(ordinateur|t[ée]l[ée]phone)\s*:\s*/i);
    if (target) {
      only = /^o/i.test(target[1]) ? 'desk' : 'phone';
      line = line.slice(target[0].length);
    }
    const [, word, rest] = line.match(/^(\S+)\s*(.*)$/) || [];
    const verb = VERBS[String(word || '').toLowerCase()];
    if (!verb) fail(`« ${word || line} » inconnu (aller, cliquer, écrire, touche, attendre, défiler, masquer).`);
    if (!rest) fail(`il manque la suite après « ${word} ».`);
    const step = { verb, arg: rest, only, line: i + 1 };
    if (verb === 'type') {
      const eq = rest.search(/\s=\s?/);
      if (eq < 1) fail('écris « écrire Nom du champ = texte ».');
      step.arg = rest.slice(0, eq).trim();
      step.value = rest.slice(eq).replace(/^\s=\s?/, '');
    }
    steps.push(step);
  });
  if (steps.length > MAX_STEPS) throw new Error(`Trop d’étapes (${MAX_STEPS} au maximum).`);
  return steps;
}

/** Connexion CDP minimale : commandes numérotées et attente d'événements. */
class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Set();
    ws.addEventListener('message', (e) => {
      const msg = JSON.parse(e.data);
      if (msg.id) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) p?.reject(new Error(msg.error.message));
        else p?.resolve(msg.result);
      } else for (const fn of [...this.listeners]) fn(msg);
    });
    ws.addEventListener('close', () => {
      for (const p of this.pending.values()) p.reject(new Error('Le navigateur s’est fermé.'));
      this.pending.clear();
    });
  }

  static connect(url) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.addEventListener('open', () => resolve(new Cdp(ws)), { once: true });
      ws.addEventListener('error', () => reject(new Error('Connexion au navigateur impossible.')), { once: true });
    });
  }

  send(method, params = {}, sessionId) {
    if (this.ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('Le navigateur s’est fermé.'));
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }
}

export function killTree(child) {
  if (!child?.pid) return;
  if (child.exitCode === null) {
    if (process.platform === 'win32') {
      if (runSync('taskkill', ['/pid', String(child.pid), '/t', '/f']).status !== 0) child.kill('SIGKILL');
    } else {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
    }
  }
  // taskkill peut être refusé (bac à sable) : un descendant encore en vie ne doit pas empêcher AIM ou les tests de se terminer.
  child.stdout?.destroy();
  child.stderr?.destroy();
  child.unref();
}

// Fonctions exécutées dans la page. Un texte visible suffit pour désigner un bouton ou un champ ; « css:… » vise précisément.
const PAGE_HELPERS = `(() => {
  const norm = (s) => String(s || '').replace(/\\s+/g, ' ').trim().toLowerCase();
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
  const css = (q) => { const m = /^css:\\s*(.+)$/i.exec(q); return m && [...document.querySelectorAll(m[1])]; };
  const best = (list, q, text) => {
    const w = norm(q), seen = list.filter(visible);
    return seen.find((e) => text(e).some((t) => norm(t) === w)) || seen.find((e) => text(e).some((t) => norm(t).includes(w)));
  };
  const label = (e) => [e.innerText, e.value, e.getAttribute('aria-label'), e.title];
  // « Se connecter » est souvent aussi un lien du menu : le bouton d'un formulaire passe avant.
  const clickable = (q) => (css(q) || []).find(visible)
    || [...document.querySelectorAll('form button,form input[type=submit]')].filter(visible).find((e) => label(e).some((t) => norm(t) === norm(q)))
    || best([...document.querySelectorAll('button,a,[role=button],[role=tab],[role=menuitem],[role=option],summary,label,input[type=submit],input[type=button]')], q, label)
    || best([...document.querySelectorAll('body *')].filter((e) => !e.children.length), q, (e) => [e.textContent]);
  const field = (q) => (css(q) || []).find(visible)
    || best([...document.querySelectorAll('input:not([type=hidden]),textarea,select,[contenteditable=true]')], q, (e) => [...(e.labels || [])].map((l) => l.innerText).concat(e.getAttribute('aria-label'), e.placeholder, e.name));
  return {
    point(q) { const e = clickable(q); if (!e) return null; e.scrollIntoView({ block: 'center', behavior: 'instant' }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; },
    focus(q) {
      const e = field(q); if (!e) return null;
      e.scrollIntoView({ block: 'center', behavior: 'instant' }); e.focus();
      if (e.select) e.select();
      return e.tagName;
    },
    choose(q, v) { const e = field(q); const o = [...e.options].find((x) => norm(x.text) === norm(v) || x.value === v); if (!o) return false; e.value = o.value; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return true; },
    has(q) { const c = css(q); return c ? c.some(visible) : norm(document.body.innerText).includes(norm(q)); },
    scroll(q) { if (/^-?\\d+$/.test(q)) { scrollBy({ top: Number(q), behavior: 'instant' }); return true; } const p = this.point(q); return Boolean(p); },
    hide(q) { const s = document.createElement('style'); s.textContent = q.replace(/^css:\\s*/i, '').replace(/[{}<]/g, '') + '{display:none !important}'; document.head.append(s); return true; },
  };
})()`;

// Lumière d'ambiance : la capture réduite, floutée, teintée par la couleur du projet et ramenée à une clarté régulière.
const LIGHT_FN = `async (src, color) => {
  const img = new Image(); img.src = src; await img.decode();
  const make = () => { const c = document.createElement('canvas'); c.width = 64; c.height = 40; return c; };
  const a = make(), x = a.getContext('2d');
  x.filter = 'blur(8px) saturate(1.8)'; x.drawImage(img, -8, -8, 80, 56);
  x.filter = 'none'; x.globalAlpha = .62; x.fillStyle = color; x.fillRect(0, 0, 64, 40);
  const d = x.getImageData(0, 0, 64, 40).data; let sum = 0;
  for (let i = 0; i < d.length; i += 4) sum += .2126 * d[i] + .7152 * d[i + 1] + .0722 * d[i + 2];
  const k = Math.min(1.5, 52 / Math.max(1, sum / (d.length / 4)));
  const b = make(), y = b.getContext('2d'); y.filter = 'blur(6px) brightness(' + k + ')'; y.drawImage(a, -6, -6, 76, 52);
  return b.toDataURL('image/png').split(',')[1];
}`;

// Relevé d'une page : temps, poids, liens internes et commandes sans nom accessible.
const PAGE_REPORT = `(origin) => {
  const nav = performance.getEntriesByType('navigation')[0];
  const res = performance.getEntriesByType('resource');
  const avoid = /logout|log-out|deconnexion|déconnexion|signout|supprim|delete|remove|quit|export|download|telecharg/i;
  const links = [...document.querySelectorAll('a[href]')]
    .filter((a) => a.href.startsWith(origin + '/') && !a.hasAttribute('download') && !avoid.test(a.href + ' ' + a.textContent))
    .map((a) => a.href);
  const visible = (el) => el.getClientRects().length > 0;
  const named = (el) => (el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || el.title || el.textContent.trim() || el.labels?.length || el.value && el.type === 'submit' || el.querySelector?.('img[alt]:not([alt=""])'));
  const unnamed = [...document.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea')].filter((el) => visible(el) && !named(el));
  return {
    ms: Math.round(nav ? (nav.loadEventEnd || nav.duration) : 0),
    ko: Math.round(((nav?.transferSize || 0) + res.reduce((n, r) => n + (r.transferSize || 0), 0)) / 1024),
    requests: res.length + 1, links: [...new Set(links)].slice(0, 60), unnamed: unnamed.length,
  };
}`;

// Un geste : des valeurs piégées dans tous les champs, puis un clic sur la n-ième commande sans danger.
const PAGE_PLAY = `(n) => {
  const visible = (el) => el.getClientRects().length > 0 && !el.disabled;
  const trap = '<img src=x onerror="window.__aimXss=1">\\'" \\u{1F600} 99999999999';
  for (const el of [...document.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]):not([type=submit]):not([type=button]), textarea')].filter(visible).slice(0, 20)) {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    try { Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, el.type === 'number' ? '-1' : trap); } catch { continue; }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
  const avoid = /supprim|effac|delete|remove|quitter|déconn|deconn|logout|sign ?out|payer|acheter|pay\\b|envoyer|éteindre|réinitial|reset/i;
  const list = [...document.querySelectorAll('button, [role=button], summary, [role=tab]')].filter((el) => visible(el) && !avoid.test(el.textContent + ' ' + (el.title || '') + ' ' + (el.getAttribute('aria-label') || '')));
  if (n >= list.length) return false;
  list[n].click();
  return true;
}`;

/** Ouvre un navigateur sans fenêtre. Rend { shoot, light, explore, close } ; close() efface le profil jetable. */
export async function openBrowser({ browserPath, timeoutMs = 60_000, settleMs = 1500, lang = 'fr', onChild } = {}) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-vitrine-'));
  const args = [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--hide-scrollbars', '--mute-audio',
    '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync', `--lang=${lang}`, 'about:blank',
  ];
  const child = spawn(browserPath, args, { stdio: 'ignore', windowsHide: true, detached: process.platform !== 'win32' });
  let launchError = null;
  child.on('error', (err) => { launchError = err; });
  onChild?.(child);
  let cdp = null;

  const close = async () => {
    try { await Promise.race([cdp?.send('Browser.close'), sleep(1500)]); } catch { /* déjà fermé */ }
    killTree(child);
    onChild?.(null);
    // Sous Windows, le profil reste verrouillé un court instant après la fermeture.
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* dossier temporaire, nettoyé par le système */ }
  };

  try {
    const portFile = path.join(profile, 'DevToolsActivePort');
    const until = Date.now() + 20_000;
    let info = [];
    while (info.length < 2) {
      if (launchError) throw new Error(`Navigateur impossible à lancer : ${launchError.message}`);
      if (Date.now() > until) throw new Error('Le navigateur n’a pas démarré à temps.');
      await sleep(100);
      try { info = fs.readFileSync(portFile, 'utf8').trim().split('\n'); } catch { /* pas encore écrit */ }
    }
    cdp = await Cdp.connect(`ws://127.0.0.1:${info[0].trim()}${info[1].trim()}`);
  } catch (err) {
    await close();
    throw err;
  }

  /** Une page neuve dans un contexte isolé (ni cookies, ni stockage partagés avec la capture précédente). */
  async function withPage(view, dark, fn) {
    const { browserContextId } = await cdp.send('Target.createBrowserContext');
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const send = (method, params) => cdp.send(method, params, sessionId);
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Délai dépassé (${Math.round(timeoutMs / 1000)} s).`)), timeoutMs);
    });
    try {
      const work = (async () => {
        await send('Page.enable');
        await send('Emulation.setDeviceMetricsOverride', {
          width: view.width, height: view.height, deviceScaleFactor: view.scale, mobile: Boolean(view.mobile),
        });
        if (view.mobile) await send('Emulation.setTouchEmulationEnabled', { enabled: true });
        await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
        await send('Emulation.setLocaleOverride', { locale: lang }).catch(() => {});
        return fn(send, sessionId);
      })();
      work.catch(() => {}); // après un délai dépassé, son échec n'intéresse plus personne
      return await Promise.race([work, deadline]);
    } finally {
      clearTimeout(timer);
      await cdp.send('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
    }
  }

  async function evaluate(send, expression) {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description?.split('\n')[0] || 'Erreur dans la page.');
    return r.result.value;
  }

  async function goto(send, url) {
    const loaded = new Promise((resolve) => {
      const fn = (msg) => {
        if (msg.method === 'Page.loadEventFired') { cdp.listeners.delete(fn); resolve(); }
      };
      cdp.listeners.add(fn);
    });
    const r = await send('Page.navigate', { url });
    if (r.errorText) throw new Error(`Page inaccessible : ${url} (${r.errorText})`);
    if (r.loaderId) {
      let timer;
      await Promise.race([loaded, new Promise((resolve) => { timer = setTimeout(resolve, 20_000); })]);
      clearTimeout(timer); // sinon le processus attendrait 20 s de plus avant de se terminer
    }
    await evaluate(send, 'document.fonts ? document.fonts.ready.then(() => true) : true');
  }

  async function runSteps(send, steps, kind, baseUrl) {
    const call = (fn, ...a) => evaluate(send, `${PAGE_HELPERS}.${fn}(${a.map((v) => JSON.stringify(v)).join(',')})`);
    /** L'élément peut arriver après un chargement : on le cherche pendant 8 secondes. */
    const seek = async (fn, step) => {
      for (let i = 0; i < 40; i++) {
        const v = await call(fn, step.arg).catch(() => null); // la page peut être en train de changer
        if (v) return v;
        await sleep(200);
      }
      const seen = await evaluate(send, "location.pathname + location.hash + ' : ' + document.body.innerText.replace(/\\s+/g, ' ').trim().slice(0, 300)").catch(() => '');
      const err = new Error(`ligne ${step.line} : « ${step.arg} » introuvable dans la page`);
      err.seen = seen;
      throw err;
    };
    for (const step of steps) {
      if (step.only && step.only !== kind) continue;
      if (step.verb === 'goto') await goto(send, new URL(step.arg, baseUrl).href);
      else if (step.verb === 'wait' && /^\d+([.,]\d+)?$/.test(step.arg)) await sleep(Math.min(30, Number(step.arg.replace(',', '.'))) * 1000);
      else if (step.verb === 'wait') await seek('has', step);
      else if (step.verb === 'scroll') await seek('scroll', step);
      else if (step.verb === 'hide') await call('hide', step.arg);
      else if (step.verb === 'click') {
        const p = await seek('point', step);
        for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
          await send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 });
        }
        await sleep(400);
      } else if (step.verb === 'type') {
        const tag = await seek('focus', step);
        if (tag === 'SELECT') {
          if (!await call('choose', step.arg, step.value)) throw new Error(`ligne ${step.line} : « ${step.value} » absent de la liste`);
        } else await send('Input.insertText', { text: step.value });
      } else if (step.verb === 'key') {
        const text = step.arg === 'Enter' ? '\r' : undefined;
        const windowsVirtualKeyCode = { Enter: 13, Escape: 27, Tab: 9, ArrowDown: 40, ArrowUp: 38 }[step.arg];
        if (!windowsVirtualKeyCode) throw new Error(`ligne ${step.line} : touche « ${step.arg} » non prise en charge (Enter, Escape, Tab, ArrowDown, ArrowUp)`);
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: step.arg, code: step.arg, windowsVirtualKeyCode, text });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: step.arg, code: step.arg, windowsVirtualKeyCode });
        await sleep(400);
      }
    }
  }

  /** Capture une adresse. kind : 'desk', 'phone', ou { width, height } pour une taille exacte. */
  async function shoot({ url, kind = 'desk', dark = true, steps = [], width = 1280, quality = 80, format = 'webp', wait = settleMs }) {
    let view;
    if (kind === 'phone') view = { width: PHONE_CSS_WIDTH, height: Math.round(PHONE_CSS_WIDTH * PHONE.height / PHONE.width), scale: PHONE.width / PHONE_CSS_WIDTH, mobile: true };
    else if (kind === 'desk') view = { width, height: Math.round(width * DESK.height / DESK.width), scale: DESK.width / width };
    else view = { ...kind, scale: 1 };
    return withPage(view, dark, async (send) => {
      await goto(send, url);
      await runSteps(send, steps, kind, url);
      await sleep(wait);
      const { data } = await send('Page.captureScreenshot', { format, quality });
      return Buffer.from(data, 'base64');
    });
  }

  /** PNG de 64 × 40 qui éclaire la pièce derrière l'écran. */
  async function light(image, color) {
    return withPage({ width: 64, height: 40, scale: 1 }, true, async (send) => {
      const src = `data:image/webp;base64,${image.toString('base64')}`;
      return Buffer.from(await evaluate(send, `(${LIGHT_FN})(${JSON.stringify(src)}, ${JSON.stringify(color)})`), 'base64');
    });
  }

  /**
   * Parcourt l'application comme un visiteur maladroit : suit les liens, remplit les champs avec n'importe quoi et clique.
   * Une fois la connexion faite, toute requête qui pourrait modifier des données (POST, PUT, DELETE…) est bloquée.
   */
  async function explore({ url, steps = [], maxPages = 12, maxClicks = 12, budgetMs = 60_000 }) {
    const origin = new URL(url).origin;
    const until = Date.now() + budgetMs;
    const pages = [];
    const problems = [];
    return withPage({ width: 1280, height: 800, scale: 1 }, false, async (send, sessionId) => {
      let current = null;
      let playing = false;
      const note = (type, text, where) => {
        if (current) problems.push({ type, text: String(text).replace(/\s+/g, ' ').slice(0, 300), page: current, where: String(where ?? '').slice(0, 200) });
      };
      const onEvent = (msg) => {
        if (msg.sessionId !== sessionId) return;
        const p = msg.params ?? {};
        if (msg.method === 'Fetch.requestPaused') {
          const reading = ['GET', 'HEAD', 'OPTIONS'].includes(p.request.method);
          send(reading ? 'Fetch.continueRequest' : 'Fetch.failRequest', { requestId: p.requestId, ...(reading ? {} : { errorReason: 'BlockedByClient' }) }).catch(() => {});
        } else if (msg.method === 'Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog', { accept: false }).catch(() => {});
        else if (msg.method === 'Runtime.exceptionThrown') {
          const d = p.exceptionDetails;
          const text = d.exception?.description?.split('\n')[0] || d.text;
          // Une requête bloquée exprès échoue : ce n'est pas un défaut de l'application.
          if (!playing || !/fetch|network|load failed|abort|blocked/i.test(text)) note('exception', text, d.url ? `${d.url}:${(d.lineNumber ?? 0) + 1}` : '');
        } else if (msg.method === 'Network.responseReceived' && !playing && p.response.status >= 400 && p.response.url.startsWith(origin)) {
          note('http', `${p.response.status} sur ${p.response.url.slice(origin.length).split('?')[0]}`, '');
        }
      };
      cdp.listeners.add(onEvent);
      try {
        await send('Runtime.enable');
        await send('Network.enable');
        await goto(send, url);
        await runSteps(send, steps, 'desk', url);
        await send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
        const start = await evaluate(send, 'location.href');
        const queue = [...new Set([start, url])];
        const seen = new Set();
        while (queue.length && pages.length < maxPages && Date.now() < until) {
          const next = queue.shift();
          const key = next.replace(/\/$/, '');
          if (seen.has(key)) continue;
          seen.add(key);
          current = next.slice(origin.length) || '/';
          playing = false;
          try {
            await goto(send, next);
            await sleep(700);
            const info = await evaluate(send, `(${PAGE_REPORT})(${JSON.stringify(origin)})`);
            pages.push({ page: current, ms: info.ms, ko: info.ko, requetes: info.requests, sansNom: info.unnamed });
            for (const href of info.links) if (!seen.has(href.replace(/\/$/, ''))) queue.push(href);
            playing = true;
            for (let i = 0; i < maxClicks && Date.now() < until; i++) {
              if (!await evaluate(send, `(${PAGE_PLAY})(${i})`)) break;
              await sleep(150);
            }
            if (await evaluate(send, 'window.__aimXss === 1')) note('xss', 'Un texte saisi dans un champ est exécuté comme du code', '');
          } catch (err) {
            if (!playing) note('inaccessible', err.message, '');
          }
        }
      } finally {
        cdp.listeners.delete(onEvent);
      }
      return { pages, problems };
    });
  }

  return { shoot, light, explore, close };
}

async function answers(url) {
  try {
    await fetch(url, { signal: AbortSignal.timeout(2000), redirect: 'manual' });
    return true;
  } catch {
    return false;
  }
}

// Réglages d'AIM qui ne regardent pas la démonstration : son port, et des clés qui pourraient être facturées.
const PRIVATE_ENV_RE = /^(PORT|ALLOWED_HOSTS|AIM_.*|.*_(API_KEY|TOKEN|SECRET|PASSWORD))$/i;

/** Environnement d'une démonstration : celui du poste, sans les secrets d'AIM, avec le port de l'adresse photographiée. */
export function demoEnv(url, env = process.env) {
  const clean = Object.fromEntries(Object.entries(env).filter(([k]) => !PRIVATE_ENV_RE.test(k)));
  const { port } = new URL(url);
  return port ? { ...clean, PORT: port } : clean;
}

/**
 * Lance la version de démonstration d'un projet et attend qu'elle réponde. Refuse si l'adresse est déjà prise :
 * ce pourrait être la vraie application, avec de vraies données.
 */
export async function startDemo({ command, cwd, url, timeoutMs = 60_000, onData, onChild }) {
  if (await answers(url)) {
    throw new Error(`quelque chose répond déjà sur ${url}. Ferme-le d’abord, pour être sûr de photographier la démonstration et pas tes données.`);
  }
  const child = spawn(command, { cwd, env: demoEnv(url), shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
  onChild?.(child);
  let ended = null;
  child.on('error', (err) => { ended = err.message; });
  child.on('exit', (code) => { ended ??= `code ${code}`; });
  let lastOutput = Date.now();
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8').on('data', (t) => { lastOutput = Date.now(); onData?.(t); });
  }
  const stop = () => {
    killTree(child);
    onChild?.(null);
  };
  const until = Date.now() + timeoutMs;
  while (!await answers(url)) {
    if (ended !== null || Date.now() > until) {
      stop();
      throw new Error(ended !== null ? `la commande de démonstration s’est arrêtée (${ended})` : `la démonstration ne répond pas sur ${url}`);
    }
    await sleep(300);
  }
  // Le serveur répond souvent avant que ses données d'exemple soient prêtes : on attend qu'il se taise.
  const quiet = Date.now() + 15_000;
  await sleep(1000);
  while (Date.now() - lastOutput < 1500 && Date.now() < quiet && ended === null) await sleep(200);
  return stop;
}
