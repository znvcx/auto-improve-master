/* La vitrine : des écrans sur un mur courbe. Le défilement déplace la caméra :
   vue d'ensemble d'abord, puis un arrêt devant chaque projet. */
(() => {
  'use strict';
  const root = document.documentElement;
  const sections = [...document.querySelectorAll('main > section')];
  const projects = sections.slice(1);
  const links = [...document.querySelectorAll('.index a')];
  const room = document.querySelector('.room');
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
  const mix = (a, b, k) => a + (b - a) * k;
  const smooth = x => x * x * (3 - 2 * x);

  const items = projects.map(s => {
    const screen = s.querySelector('.screen');
    const light = document.createElement('i');
    light.style.backgroundImage = s.dataset.light ? `url(${s.dataset.light})` : `radial-gradient(${s.dataset.color}, transparent)`;
    room.append(light);
    const reflect = document.createElement('span');
    reflect.className = 'reflect';
    reflect.style.backgroundImage = `url(${s.querySelector('.desk').getAttribute('src')})`;
    screen.append(reflect);
    return { screen, light, phone: s.querySelector('.phone') };
  });

  let W = 0, vw = 0, vh = 0, cy = 0, narrow = false;
  let pos = 0, last = 0, queued = false, active = -1, intro = still.matches ? 1 : 0;
  const mouse = { x: 0, y: 0 }, look = { x: 0, y: 0 };

  function measure() {
    vw = innerWidth; vh = sections[0].offsetHeight;
    W = items[0].screen.offsetWidth;
    cy = items[0].screen.offsetTop + items[0].screen.offsetHeight / 2;
    narrow = vw <= 820;
  }
  const target = () => clamp(scrollY / vh, 0, projects.length);
  const goto = i => scrollTo({ top: i * vh, behavior: still.matches ? 'auto' : 'smooth' });

  /* Place de l'écran i dans la vue d'ensemble. */
  function wall(i) {
    const head = document.querySelector('.home .info').offsetHeight;
    const free = vh - head - (narrow ? 150 : 185);            /* hauteur disponible */
    const side = Math.max(vw * (narrow ? .05 : .06), (vw - 1248) / 2);
    /* le nombre de colonnes qui donne les plus grands écrans, quel que soit le nombre de projets */
    const n = items.length;
    let cols = 1, cellW = 0;
    for (let k = 1; k <= n; k++) {
      const w = Math.min((vw - 2 * side) / (k - .12), free / Math.ceil(n / k) / .78, W * .8);
      if (w > cellW + 1) { cols = k; cellW = w; }
    }
    const rows = Math.ceil(n / cols), line = Math.floor(i / cols);
    const inLine = line === rows - 1 ? n - line * cols : cols;  /* dernière rangée centrée */
    const c = i % cols - (inLine - 1) / 2, r = line - (rows - 1) / 2;
    const rowH = Math.min(free / rows, cellW * .76);
    const w = cellW * .88, mid = (narrow ? 62 : 78) + free / 2;
    return {
      x: c * cellW, y: mid - cy + r * rowH - w * .03,
      s: w / W, ry: narrow ? 0 : -c * 9, z: narrow ? 0 : Math.abs(c) ** 2 * 34,
    };
  }
  /* Place de l'écran quand il est à `o` écrans du projet regardé. */
  function walk(o) {
    const a = Math.abs(o), d = Math.sign(o), near = smooth(Math.min(a, 1)), far = Math.max(a - 1, 0);
    return { x: d * (near * W * (narrow ? .96 : .86) + far * W * .5), y: 0, s: 1, ry: -d * near * 46, z: -near * W * .3 - far * W * .22 };
  }

  function draw(now) {
    queued = false;
    const dt = Math.min(now - last, 50) / 1000 || .016; last = now;
    const goal = target(), calm = still.matches;
    if (calm) { pos = Math.round(goal); look.x = look.y = 0; intro = 1; }
    else {
      const k = 1 - Math.exp(-dt * 9), l = 1 - Math.exp(-dt * 5);
      pos = Math.abs(goal - pos) < .0004 ? goal : mix(pos, goal, k);
      look.x = mix(look.x, mouse.x, l); look.y = mix(look.y, mouse.y, l);
      intro = Math.min(1, intro + dt / 1.7);
    }
    const enter = smooth(clamp(pos, 0, 1)), P = W * 1.9;

    items.forEach((it, i) => {
      const o = i + 1 - Math.max(pos, 1), a = Math.abs(o);
      const A = wall(i), B = walk(o);
      /* arrivée : les écrans s'allument l'un après l'autre */
      const lit = smooth(clamp(intro * 2.1 - i * Math.min(.14, 1.1 / items.length), 0, 1));
      const x = mix(A.x, B.x, enter), y = mix(A.y, B.y, enter), s = mix(A.s, B.s, enter);
      const z = mix(A.z - (1 - lit) * 160, B.z, enter), ry = mix(A.ry, B.ry, enter);
      const front = (1 - Math.min(a, 1)) * enter;
      const seen = enter < .5 || a < 2.6;
      it.screen.style.visibility = seen ? 'visible' : 'hidden';
      if (seen) {
        it.screen.style.transform =
          `translate3d(${x.toFixed(2)}px,${y.toFixed(2)}px,0) perspective(${P.toFixed(0)}px) translateZ(${z.toFixed(2)}px) ` +
          `rotateY(${(ry + look.x * mix(3, 5, front)).toFixed(3)}deg) rotateX(${(-look.y * 3).toFixed(3)}deg) scale(${s.toFixed(4)})`;
        it.screen.style.zIndex = 20 - Math.round(a * 4 * enter);
        const st = it.screen.style;
        st.setProperty('--dim', mix(1 - lit, clamp(a, 0, 1) * .5 + clamp(a - 1, 0, 1.4) * .32, enter).toFixed(3));
        st.setProperty('--tag', ((1 - clamp(enter * 3, 0, 1)) * lit).toFixed(3));
        st.setProperty('--re', smooth(clamp(enter * 2 - 1, 0, 1)).toFixed(3));
        if (it.phone) {
          const ph = smooth(clamp(front * 2 - .9, 0, 1));
          st.setProperty('--ph', ph.toFixed(3));
          it.phone.style.transform = `translate3d(${(look.x * W * .02).toFixed(2)}px,${((1 - ph) * W * .05 + look.y * W * .012).toFixed(2)}px,${(W * .06).toFixed(1)}px)`;
        }
      }
      it.light.style.opacity = mix(lit * .17, clamp(1 - a, 0, 1), enter).toFixed(3);
    });

    const n = clamp(Math.round(pos), 0, projects.length);
    if (n !== active) {
      active = n;
      sections.forEach((s, i) => s.classList.toggle('on', i === n));
      links.forEach((l, i) => i + 1 === n ? l.setAttribute('aria-current', 'true') : l.removeAttribute('aria-current'));
      const nav = links[0].parentElement, here = links[n - 1];
      if (nav.scrollWidth > nav.clientWidth) nav.scrollLeft = here ? here.offsetLeft - (nav.clientWidth - here.offsetWidth) / 2 : 0;
    }
    const moving = pos !== goal || intro < 1 || Math.abs(look.x - mouse.x) + Math.abs(look.y - mouse.y) > .002;
    if (moving && !calm) request();
  }
  function request() { if (!queued) { queued = true; requestAnimationFrame(draw); } }

  addEventListener('scroll', request, { passive: true });
  addEventListener('resize', () => { measure(); request(); });
  addEventListener('pointermove', e => {
    if (e.pointerType !== 'mouse') return;
    mouse.x = e.clientX / vw * 2 - 1; mouse.y = e.clientY / vh * 2 - 1;
    request();
  }, { passive: true });

  /* Un écran éloigné s'approche ; l'écran regardé ouvre le projet. */
  items.forEach((it, i) => it.screen.addEventListener('click', e => {
    if (active !== i + 1 && !e.ctrlKey && !e.metaKey) { e.preventDefault(); goto(i + 1); }
  }));
  addEventListener('keydown', e => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (d) { e.preventDefault(); goto(clamp(Math.round(target()) + d, 0, projects.length)); }
  });
  /* Molette : un cran ou un geste avance d'un seul projet. L'élan du pavé
     tactile (valeurs qui décroissent) est ignoré. */
  let free = 0, seen = 0, force = 0;
  addEventListener('wheel', e => {
    if (e.ctrlKey) return;
    e.preventDefault();
    const d = Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX, a = Math.abs(d), t = e.timeStamp;
    const fresh = t - seen > 160 || a >= Math.max(force, 40);
    seen = t; force = a;
    if (t < free || !fresh || a < 3) return;
    free = t + 650;
    goto(clamp(Math.round(target()) + Math.sign(d), 0, projects.length));
  }, { passive: false });
  let touch = null;
  addEventListener('touchstart', e => { touch = e.touches.length === 1 ? [e.touches[0].clientX, e.touches[0].clientY] : null; }, { passive: true });
  addEventListener('touchend', e => {
    if (!touch) return;
    const dx = e.changedTouches[0].clientX - touch[0], dy = e.changedTouches[0].clientY - touch[1];
    if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.6) goto(clamp(Math.round(target()) - Math.sign(dx), 0, projects.length));
  }, { passive: true });

  measure();
  pos = target();
  if (pos > .5) intro = 1;
  document.fonts?.ready.then(() => { measure(); request(); });
  request();
})();
