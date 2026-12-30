/* La vitrine : des écrans sur un mur courbe. Le défilement déplace la caméra :
   l'accueil d'abord, puis la vue d'ensemble, puis un arrêt devant chaque projet. */
/* Un script classique, sans module : AIM photographie la page depuis le disque, où les modules sont bloqués. */
(() => {
  'use strict';

  /* ---------- Calculs, sans page : testés dans test/vitrine.test.mjs ---------- */

  const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
  const mix = (a, b, k) => a + (b - a) * k;
  const smooth = x => x * x * (3 - 2 * x);

  /**
   * Calcule la position de chaque écran dans la vue d'ensemble.
   */
  function computeWallLayout({
    count,
    vw,
    vh,
    screenWidth,
    cy,
    headHeight,
    narrow,
    freePad = narrow ? 150 : 185,
    topOffset = narrow ? 62 : 78,
    sideRatio = narrow ? .05 : .06,
    maxWidth = 1248,
  }) {
    if (!count || count <= 0 || vw <= 0 || vh <= 0 || screenWidth <= 0) return [];

    const free = Math.max(0, vh - headHeight - freePad);
    const side = Math.max(vw * sideRatio, (vw - maxWidth) / 2);

    /* le nombre de colonnes qui donne les plus grands écrans, quel que soit le nombre de projets */
    let cols = 1, cellW = 0;
    for (let k = 1; k <= count; k++) {
      const w = Math.min((vw - 2 * side) / (k - .12), free / Math.ceil(count / k) / .78, screenWidth * .8);
      if (w > cellW + 1) { cols = k; cellW = w; }
    }
    const rows = Math.ceil(count / cols);
    const rowH = Math.min(free / rows, cellW * .76);
    const w = cellW * .88;
    const mid = topOffset + free / 2;

    return Array.from({ length: count }, (_, i) => {
      const line = Math.floor(i / cols);
      const inLine = line === rows - 1 ? count - line * cols : cols; /* dernière rangée centrée */
      const c = i % cols - (inLine - 1) / 2;
      const r = line - (rows - 1) / 2;
      return {
        x: c * cellW,
        y: mid - cy + r * rowH - w * .03,
        s: screenWidth > 0 ? w / screenWidth : 0,
        ry: narrow ? 0 : -c * 9,
        z: narrow ? 0 : Math.abs(c) ** 2 * 34,
      };
    });
  }

  /**
   * Place de l'écran quand il est à `o` écrans du projet regardé.
   */
  function walk(o, screenWidth, narrow) {
    const a = Math.abs(o), d = Math.sign(o), near = smooth(Math.min(a, 1)), far = Math.max(a - 1, 0);
    return {
      x: d * (near * screenWidth * (narrow ? .96 : .86) + far * screenWidth * .5),
      y: 0,
      s: 1,
      ry: (-d * near * 46) || 0,
      z: (-near * screenWidth * .3 - far * screenWidth * .22) || 0,
    };
  }

  /**
   * Place de l'écran regardé, à côté du texte. `dx`, `dy` : décalage ; `s` : taille ; `push` : recul du voisin de gauche, qui passerait sous le texte.
   * Le téléphone dépasse de l'écran : une marge lui est gardée à droite.
   */
  function besideText({ vw, screenWidth, cy, beside, text }) {
    if (!beside || !text || screenWidth <= 0) return { dx: 0, dy: 0, s: 1, push: 0, tilt: 0 };
    const left = text.right + vw * .035;
    const right = vw - Math.max(vw * .03, 26);
    const wide = screenWidth * 1.1;
    const s = clamp(Math.min((right - left) / wide, text.height * .86 / (screenWidth * .625)), .3, 1.15);
    const dx = (left + right - screenWidth * s * .1) / 2 - vw / 2;
    return { dx, dy: text.top + text.height / 2 - cy, s, push: dx * 1.5, tilt: -6 };
  }

  /**
   * Filtre d'inertie molette / pavé tactile : retourne -1, 0 ou 1.
   */
  function createWheelFilter({ cooldownMs = 650, gapMs = 160, minDelta = 3, burstThreshold = 40 } = {}) {
    let free = 0, seen = 0, force = 0;
    return (deltaX, deltaY, timeStamp) => {
      const d = Math.abs(deltaY) > Math.abs(deltaX) ? deltaY : deltaX;
      const a = Math.abs(d);
      const fresh = timeStamp - seen > gapMs || a >= Math.max(force, burstThreshold);
      seen = timeStamp;
      force = a;
      if (timeStamp < free || !fresh || a < minDelta) return 0;
      free = timeStamp + cooldownMs;
      return Math.sign(d);
    };
  }

  /* ---------- Scène ---------- */

  const sections = [...document.querySelectorAll('main > section')];
  const homeSection = sections[0];
  const room = document.querySelector('.room');
  const navLinks = [...document.querySelectorAll('.index a')];
  const sheet = document.querySelector('.sheet');
  const still = matchMedia('(prefers-reduced-motion: reduce)');

  /* Indexation par id pour éviter tout couplage positionnel entre <main> et <nav class="index">. */
  const sectionIndexById = new Map();
  sections.forEach((s, i) => {
    if (s.id) sectionIndexById.set(s.id, i);
  });

  const hashToId = href => (href && href.startsWith('#') && href.length > 1 ? href.slice(1) : '');
  const linkById = new Map();
  for (const a of navLinks) {
    const id = hashToId(a.getAttribute('href'));
    if (id) linkById.set(id, a);
  }

  const projectSections = sections.slice(1).filter(s => s.querySelector('.screen'));
  const items = projectSections.map(s => {
    const screen = s.querySelector('.screen');
    const light = document.createElement('i');
    room?.append(light);
    const deskSrc = s.querySelector('.desk')?.getAttribute('src') || '';
    let reflect = null;
    if (deskSrc) {
      reflect = document.createElement('span');
      reflect.className = 'reflect';
      screen.append(reflect);
    }
    const lightSrc = s.dataset.light ? `url(${s.dataset.light})` : `radial-gradient(${s.dataset.color || 'transparent'}, transparent)`;
    const reflectSrc = deskSrc ? `url(${deskSrc})` : '';
    const sectionIdx = s.id ? (sectionIndexById.get(s.id) ?? -1) : sections.indexOf(s);

    return {
      id: s.id || '',
      sectionIdx,
      screen,
      light,
      lightSrc,
      lightLoaded: false,
      reflect,
      reflectSrc,
      reflectLoaded: false,
      phone: s.querySelector('.phone'),
      sv: '', op: '', zi: '', dim: '', tag: '', ph: '', pv: '', lo: '', lv: '',
    };
  });

  if (sections.length > 0 && items.length > 0) {
    const rootEl = document.documentElement;
    const maxIndex = sections.length - 1;
    let W = 0, vw = 0, vh = 0, cy = 0, narrow = false, beside = true, walls = [], spot = besideText({ beside: false });
    let pos = 0, last = 0, queued = false, active = -1, pendingFocus = -1;
    let intro = still.matches ? 1 : 0, lastRe = '', initialized = false;
    const mouse = { x: 0, y: 0 }, look = { x: 0, y: 0 };

    const readCssNum = (cs, name, fallback) => {
      const val = parseFloat(cs.getPropertyValue(name));
      return Number.isFinite(val) ? val : fallback;
    };

    function measure() {
      vw = innerWidth;
      vh = homeSection?.offsetHeight || 0;
      const cs = getComputedStyle(rootEl);
      narrow = readCssNum(cs, '--stage-narrow', vw <= 820 ? 1 : 0) === 1;
      beside = readCssNum(cs, '--stage-beside', narrow ? 0 : 1) === 1;
      if (!items.length) { W = 0; cy = 0; walls = []; return; }
      W = items[0].screen.offsetWidth;
      cy = items[0].screen.offsetTop + items[0].screen.offsetHeight / 2;

      const box = projectSections[0].querySelector('.info')?.getBoundingClientRect();
      spot = besideText({ vw: rootEl.clientWidth, screenWidth: W, cy, beside, text: box && { right: box.right, top: box.top, height: box.height } });

      const headHeight = document.querySelector('.wall .info')?.offsetHeight || 0;
      const freePad = readCssNum(cs, '--wall-free-pad', narrow ? 150 : 185);
      const topOffset = readCssNum(cs, '--wall-top-offset', narrow ? 62 : 78);
      const sideRatio = readCssNum(cs, '--wall-side-ratio', narrow ? .05 : .06);
      const maxWidth = readCssNum(cs, '--stage-max-px', 1248);

      walls = computeWallLayout({
        count: items.length,
        vw,
        vh,
        screenWidth: W,
        cy,
        headHeight,
        narrow,
        freePad,
        topOffset,
        sideRatio,
        maxWidth,
      });
    }

    function focusHeading(n) {
      const heading = sections[n]?.querySelector('h1, h2');
      if (heading) heading.focus({ preventScroll: true });
    }

    const target = () => (vh > 0 ? clamp(scrollY / vh, 0, maxIndex) : 0);
    const goto = i => scrollTo({ top: clamp(i, 0, maxIndex) * vh, behavior: still.matches ? 'auto' : 'smooth' });

    function syncHash(n) {
      const id = sections[n]?.id;
      if (!id) return;
      const nextHash = `#${id}`;
      if (location.hash !== nextHash) {
        history.replaceState(null, '', nextHash);
      }
    }

    function draw(now) {
      queued = false;
      const dt = Math.min(now - last, 50) / 1000 || .016;
      last = now;
      const goal = target(), calm = still.matches;
      if (calm) { pos = Math.round(goal); look.x = look.y = 0; intro = 1; }
      else {
        const k = 1 - Math.exp(-dt * 9), l = 1 - Math.exp(-dt * 5);
        pos = Math.abs(goal - pos) < .0004 ? goal : mix(pos, goal, k);
        look.x = mix(look.x, mouse.x, l); look.y = mix(look.y, mouse.y, l);
        intro = Math.min(1, intro + dt / 1.7);
      }
      /* Avant le premier projet vient la vue d'ensemble ; les écrans n'apparaissent qu'en quittant l'accueil. */
      const first = items[0].sectionIdx;
      const enter = smooth(clamp(pos - (first - 1), 0, 1)), P = W * 1.9;
      const reveal = first > 1 ? smooth(clamp(pos, 0, 1)) : 1;
      const re = smooth(clamp(enter * 2 - 1, 0, 1)), reStr = re.toFixed(3);
      if (reStr !== lastRe) {
        lastRe = reStr;
        rootEl.style.setProperty('--re', reStr);
        rootEl.classList.toggle('has-re', reStr !== '0.000');
      }

      items.forEach((it, i) => {
        const o = it.sectionIdx - Math.max(pos, first), a = Math.abs(o);
        const A = walls[i];
        if (!A) return;
        const B = walk(o, W * spot.s, narrow && !beside);
        B.x += spot.dx - (o < 0 ? smooth(Math.min(a, 1)) * spot.push : 0);
        B.y = spot.dy;
        B.s = spot.s;
        B.ry += spot.tilt * (1 - smooth(Math.min(a, 1)));
        /* arrivée : les écrans s'allument l'un après l'autre */
        const lit = smooth(clamp(Math.min(intro, reveal) * 2.1 - i * Math.min(.14, 1.1 / items.length), 0, 1));
        const x = mix(A.x, B.x, enter), y = mix(A.y, B.y, enter), s = mix(A.s, B.s, enter);
        const z = mix(A.z - (1 - lit) * 160, B.z, enter), ry = mix(A.ry, B.ry, enter);
        const front = (1 - Math.min(a, 1)) * enter;
        const seen = reveal > .001 && (enter < .5 || a < 2.6);
        const sv = seen ? 'visible' : 'hidden';
        if (sv !== it.sv) { it.sv = sv; it.screen.style.visibility = sv; }
        if (seen) {
          if (it.reflect && !it.reflectLoaded && re > .001) {
            it.reflectLoaded = true;
            it.reflect.style.backgroundImage = it.reflectSrc;
          }
          const st = it.screen.style;
          const op = Math.min(1, reveal * 1.6).toFixed(3);
          if (op !== it.op) { it.op = op; st.opacity = op; }
          st.transform =
            `translate3d(${x.toFixed(2)}px,${y.toFixed(2)}px,0) perspective(${P.toFixed(0)}px) translateZ(${z.toFixed(2)}px) ` +
            `rotateY(${(ry + look.x * mix(3, 5, front)).toFixed(3)}deg) rotateX(${(-look.y * 3).toFixed(3)}deg) scale(${s.toFixed(4)})`;
          const zi = String(20 - Math.round(a * 4 * enter));
          if (zi !== it.zi) { it.zi = zi; st.zIndex = zi; }
          const dim = mix(1 - lit, clamp(a, 0, 1) * .5 + clamp(a - 1, 0, 1.4) * .32, enter).toFixed(3);
          if (dim !== it.dim) { it.dim = dim; st.setProperty('--dim', dim); }
          const tag = ((1 - clamp(enter * 3, 0, 1)) * lit).toFixed(3);
          if (tag !== it.tag) { it.tag = tag; st.setProperty('--tag', tag); }
          if (it.phone) {
            const ph = smooth(clamp(front * 2 - .9, 0, 1));
            const pv = ph > .0005 ? '' : 'hidden';
            if (pv !== it.pv) { it.pv = pv; it.phone.style.visibility = pv; }
            if (pv === '') {
              const phStr = ph.toFixed(3);
              if (phStr !== it.ph) { it.ph = phStr; st.setProperty('--ph', phStr); }
              it.phone.style.transform = `translate3d(${(look.x * W * .02).toFixed(2)}px,${((1 - ph) * W * .05 + look.y * W * .012).toFixed(2)}px,${(W * .06).toFixed(1)}px)`;
            }
          }
        }
        /* sur l'accueil, seule la lueur des écrans les annonce */
        const lo = mix(intro * .17, clamp(1 - a, 0, 1), enter);
        const lv = lo > .0005 ? 'visible' : 'hidden';
        if (lv !== it.lv) { it.lv = lv; it.light.style.visibility = lv; }
        if (lv === 'visible') {
          if (!it.lightLoaded) {
            it.lightLoaded = true;
            it.light.style.backgroundImage = it.lightSrc;
          }
          const loStr = lo.toFixed(3);
          if (loStr !== it.lo) { it.lo = loStr; it.light.style.opacity = loStr; }
        }
      });

      const n = clamp(Math.round(pos), 0, maxIndex);
      if (n !== active) {
        active = n;
        const activeId = sections[n]?.id || '';
        sections.forEach((s, i) => s.classList.toggle('on', i === n));
        for (const [id, link] of linkById) {
          if (id === activeId) link.setAttribute('aria-current', 'true');
          else link.removeAttribute('aria-current');
        }
        const nav = navLinks[0]?.parentElement;
        const here = activeId ? linkById.get(activeId) : null;
        if (nav && nav.scrollWidth > nav.clientWidth) {
          nav.scrollLeft = here ? here.offsetLeft - (nav.clientWidth - here.offsetWidth) / 2 : 0;
        }
        if (initialized) syncHash(n);
        if (pendingFocus === n) { focusHeading(n); pendingFocus = -1; }
      }
      const moving = pos !== goal || intro < 1 || Math.abs(look.x - mouse.x) + Math.abs(look.y - mouse.y) > .002;
      if (moving && !calm) request();
    }

    function request() { if (!queued) { queued = true; requestAnimationFrame(draw); } }

    addEventListener('scroll', request, { passive: true });
    addEventListener('resize', () => { measure(); request(); });
    addEventListener('pointermove', e => {
      if (e.pointerType !== 'mouse') return;
      mouse.x = vw > 0 ? e.clientX / vw * 2 - 1 : 0;
      mouse.y = vh > 0 ? e.clientY / vh * 2 - 1 : 0;
      request();
    }, { passive: true });

    /* Un écran éloigné s'approche ; l'écran regardé ouvre le projet. */
    items.forEach(it => it.screen.addEventListener('click', e => {
      if (active !== it.sectionIdx && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        goto(it.sectionIdx);
      }
    }));

    /* Navigation unifiée pour les ancres internes (#accueil et .index a). */
    document.addEventListener('click', e => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button !== 0) return;
      const anchor = e.target?.closest?.('a[href^="#"]');
      if (!anchor) return;
      const id = hashToId(anchor.getAttribute('href'));
      const idx = sectionIndexById.get(id);
      if (idx === undefined) return;
      e.preventDefault();
      if (active === idx) {
        syncHash(idx);
        focusHeading(idx);
      } else {
        pendingFocus = idx;
        goto(idx);
      }
    });

    addEventListener('hashchange', () => {
      const id = hashToId(location.hash);
      const idx = sectionIndexById.get(id);
      if (idx === undefined || idx === active) return;
      pendingFocus = idx;
      goto(idx);
    });

    addEventListener('keydown', e => {
      if (e.altKey || e.ctrlKey || e.metaKey || sheet?.open) return;
      const d = { ArrowRight: 1, ArrowDown: 1, PageDown: 1, ArrowLeft: -1, ArrowUp: -1, PageUp: -1 }[e.key];
      if (d) {
        e.preventDefault();
        const next = clamp(Math.round(target()) + d, 0, maxIndex);
        pendingFocus = next !== active ? next : -1;
        goto(next);
      }
    });

    /* Molette : un cran ou un geste avance d'un seul projet. L'élan du pavé
       tactile (valeurs qui décroissent) est ignoré. */
    const wheelStep = createWheelFilter();
    addEventListener('wheel', e => {
      if (e.ctrlKey || sheet?.open) return;
      e.preventDefault();
      pendingFocus = -1;
      const step = wheelStep(e.deltaX, e.deltaY, e.timeStamp);
      if (step) goto(clamp(Math.round(target()) + step, 0, maxIndex));
    }, { passive: false });

    let touch = null;
    addEventListener('touchstart', e => {
      if (sheet?.open || e.target?.closest?.('.index')) { touch = null; return; }
      pendingFocus = -1;
      touch = e.touches.length === 1 ? [e.touches[0].clientX, e.touches[0].clientY] : null;
    }, { passive: true });
    addEventListener('touchend', e => {
      if (!touch) return;
      const dx = e.changedTouches[0].clientX - touch[0];
      const dy = e.changedTouches[0].clientY - touch[1];
      touch = null;
      if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.6) {
        goto(clamp(Math.round(target()) - Math.sign(dx), 0, maxIndex));
      }
    }, { passive: true });
    addEventListener('touchcancel', () => { touch = null; }, { passive: true });

    /* Petit écran : l'explication s'ouvre dans un volet qui défile seul, sans changer de projet. */
    if (sheet?.showModal) {
      for (const s of projectSections) {
        const details = s.querySelector('.details'), links = s.querySelector('.links');
        if (!details || !links) continue;
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'more';
        more.textContent = sheet.dataset.more;
        more.addEventListener('click', () => {
          const title = document.createElement('p');
          title.className = 'sheet-title';
          title.textContent = s.querySelector('h2')?.textContent || '';
          const close = document.createElement('button');
          close.type = 'button';
          close.className = 'sheet-close';
          close.textContent = sheet.dataset.close;
          close.addEventListener('click', () => sheet.close());
          const head = document.createElement('div');
          head.className = 'sheet-head';
          head.append(title, close);
          const body = [...s.querySelectorAll('.lead, .details, .links, .work')].map(el => el.cloneNode(true));
          body.forEach(el => el.querySelector('.more')?.remove());
          sheet.setAttribute('aria-label', title.textContent);
          sheet.replaceChildren(head, ...body);
          sheet.onclose = () => more.focus({ preventScroll: true });
          sheet.showModal();
          sheet.scrollTop = 0;
        });
        links.querySelector('.go')?.after(more);
      }
      sheet.addEventListener('click', e => { if (e.target === sheet) sheet.close(); });
    }

    const scrim = document.createElement('div');
    scrim.className = 'scrim';
    room?.after(scrim);

    /* La scène ne s'active qu'ici : si le script échoue avant, la page reste une liste lisible. */
    rootEl.classList.add('js');
    measure();

    const initialId = hashToId(location.hash);
    const initialIdx = sectionIndexById.get(initialId);
    if (initialIdx !== undefined && initialIdx > 0 && vh > 0) {
      scrollTo({ top: initialIdx * vh, behavior: 'auto' });
    }
    pos = target();
    if (pos > .5) intro = 1;
    document.fonts?.ready?.then(() => { measure(); request(); }, () => {});
    request();
    initialized = true;
  }
})();
