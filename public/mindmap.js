/* Carte d'un projet, ouverte par un clic sur son nom : projet au centre, une branche par étape, une feuille par passe.
   Plan libre comme la carte des tâches de LexPol.ch : glisser, molette, pincer, les nœuds rejoignent leur place en douceur. */

const mapModal = $('map-modal');
const mapStage = $('map-stage');
const mapLayer = $('map-layer');
const mapDetail = $('map-detail');

const MAP_SIZE = { root: { w: 210, h: 104 }, stage: { w: 236, h: 68 }, pass: { w: 246, h: 58 }, more: { w: 246, h: 40 } };
const MAP_SHOWN = 6; // passes visibles par étape avant « les plus anciennes »
const MAP_MARKS = { ok: '✓', bad: '✕', none: '–', now: '…' };
const MAP_STILL = window.matchMedia('(prefers-reduced-motion: reduce)');
const mapClamp = (v, min, max) => Math.max(min, Math.min(max, v));

let mapData = null;
let mapProjectId = null;
let mapSelected = null; // id de la passe ouverte
const mapOpen = new Set(); // étapes dépliées
const mapFull = new Set(); // étapes qui montrent toutes leurs passes
let mapNodes = new Map(); // id → { el, link, pulse, parent, type, x, y, vx, vy, tx, ty }
let mapView = { x: 0, y: 0, k: 1 };
let mapGoal = null; // vue visée par une animation
let mapRaf = 0;

const fmtDay = (d) => new Date(d).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;

/* ---------- Disposition ---------- */

/* Étapes repliées sur une couronne en quinconce, étapes dépliées plus loin, leurs passes au-delà. */
function mapLayout() {
  const places = [{ id: 'root', type: 'root', x: 0, y: 0 }];
  const stages = mapData.stages.map((stage, index) => {
    const open = mapOpen.has(index);
    const shown = open ? stage.attempts.slice(0, mapFull.has(index) ? undefined : MAP_SHOWN) : [];
    const more = open && stage.attempts.length > MAP_SHOWN;
    return { stage, index, open, shown, more, rows: shown.length + (more ? 1 : 0), weight: open ? 1.6 + shown.length * 0.35 : 1 };
  });
  const total = stages.reduce((n, s) => n + s.weight, 0);
  // Beaucoup d’étapes : trois couronnes au lieu de deux, pour rester compact.
  const rings = stages.length > 24 ? 3 : stages.length > 9 ? 2 : 1;
  const ring = Math.max(250, total * (rings === 3 ? 15 : 22));
  let cursor = 0;
  stages.forEach((s, i) => {
    const angle = -Math.PI / 2 + (Math.PI * 2 * (cursor + s.weight / 2)) / total;
    cursor += s.weight;
    const r = s.open ? ring + rings * 100 : ring + (i % rings) * 115;
    const x = r * Math.cos(angle) * 1.3;
    const y = r * Math.sin(angle) * 0.85;
    const id = `s${s.index}`;
    places.push({ id, type: 'stage', parent: 'root', x, y, data: s });
    const dir = x >= -1 ? 1 : -1;
    const gap = MAP_SIZE.pass.h + 12;
    for (let row = 0; row < s.rows; row++) {
      const pass = s.shown[row];
      places.push({
        id: pass ? `p${s.index}:${row}` : `m${s.index}`,
        type: pass ? 'pass' : 'more',
        parent: id,
        x: x + dir * 310,
        y: y + (row - (s.rows - 1) / 2) * gap,
        data: s,
        pass,
      });
    }
  });
  mapSeparate(places);
  return places;
}

/* Écarte les boîtes qui se chevauchent ; le projet reste au centre. */
function mapSeparate(places) {
  for (let turn = 0; turn < 120; turn++) {
    let moved = false;
    for (let i = 0; i < places.length; i++) {
      for (let j = i + 1; j < places.length; j++) {
        const a = places[i];
        const b = places[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const ox = (MAP_SIZE[a.type].w + MAP_SIZE[b.type].w) / 2 + 24 - Math.abs(dx);
        const oy = (MAP_SIZE[a.type].h + MAP_SIZE[b.type].h) / 2 + 12 - Math.abs(dy);
        if (ox <= 0 || oy <= 0) continue;
        moved = true;
        const share = a.type === 'root' ? 0 : 0.5;
        const axis = ox < oy ? 'x' : 'y';
        const push = (Math.sign(axis === 'x' ? dx : dy) || 1) * Math.min(ox, oy);
        a[axis] -= push * share;
        b[axis] += push * (1 - share);
      }
    }
    if (!moved) return;
  }
}

/* ---------- Dessin ---------- */

function mapRing(attempts) {
  let at = 0;
  const parts = Object.entries({ ok: '--ok', bad: '--bad', now: '--accent', none: '--time' }).map(([tone, color]) => {
    const from = at;
    at += (attempts.filter((a) => a.tone === tone).length / attempts.length) * 360;
    return `var(${color}) ${from}deg ${at}deg`;
  });
  return `conic-gradient(${parts.join(',')})`;
}

function mapNodeContent(place) {
  if (place.type === 'root') {
    const { totals, project } = mapData;
    return `<strong>${esc(project.name)}</strong><span>${plural(totals.passes, 'passe')}</span>
      <span><b class="ok">${totals.ok} ✓</b> <b class="bad">${totals.bad} ✕</b> <b>${totals.none} –</b></span>`;
  }
  const { stage, open, index } = place.data;
  if (place.type === 'more') {
    const rest = stage.attempts.length - MAP_SHOWN;
    return mapFull.has(index) ? 'Masquer les plus anciennes' : `+ ${plural(rest, 'passe')} plus ancienne${rest > 1 ? 's' : ''}`;
  }
  if (place.type === 'stage') {
    const ok = stage.attempts.filter((a) => a.tone === 'ok').length;
    const bad = stage.attempts.filter((a) => a.tone === 'bad').length;
    return `<span class="map-ring" style="background:${mapRing(stage.attempts)}"><i>${stage.attempts.length}</i></span>
      <span class="map-text"><strong>${esc(stage.title)}</strong>
      <span>${esc(stage.area)} · <b class="ok">${ok} ✓</b> <b class="bad">${bad} ✕</b> ${open ? '▾' : '▸'}</span></span>`;
  }
  const a = place.pass;
  const s = a.summary;
  const text = s
    ? (s.reason || s.objective || a.detail || a.label)
    : (a.tone === 'bad' ? (a.failureReason || a.detail || a.label) : (a.summary || a.detail || a.label));
  const achievedTag = s ? ` · ${s.achievedLabel}` : '';
  return `<span class="map-when"><i>${MAP_MARKS[a.tone]}</i> ${esc(a.outcome)}${esc(achievedTag)} · ${esc(fmtDay(a.date))}${a.points.length ? ` · ★ ${a.points.length}` : ''}</span>
    <span class="map-summary">${esc(text)}</span>`;
}

function mapTone(place) {
  if (place.type === 'pass') return place.pass.tone;
  return place.type === 'stage' ? place.data.stage.attempts[0].tone : 'none';
}

function mapSvg() {
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  $('map-links').append(path);
  return path;
}

/* Met le plan à jour : les nouveaux nœuds naissent sur leur parent, les autres glissent. */
function renderMap() {
  const next = new Map();
  for (const place of mapLayout()) {
    let node = mapNodes.get(place.id);
    if (!node) {
      const from = next.get(place.parent) || { x: 0, y: 0 };
      const el = document.createElement('button');
      el.type = 'button';
      el.dataset.id = place.id;
      el.style.width = `${MAP_SIZE[place.type].w}px`;
      el.style.height = `${MAP_SIZE[place.type].h}px`;
      mapLayer.append(el);
      node = { el, type: place.type, x: from.x, y: from.y, vx: 0, vy: 0 };
      if (place.parent) {
        node.link = mapSvg();
        node.pulse = mapSvg();
        node.pulse.style.animationDelay = `${-Math.random() * 3}s`;
      }
    }
    const tone = mapTone(place);
    Object.assign(node, { parent: place.parent, tx: place.x, ty: place.y });
    node.el.className = `map-node map-${place.type} tone-${tone}`;
    node.el.innerHTML = mapNodeContent(place);
    if (place.type === 'stage') {
      const st = place.data.stage;
      node.el.title = st.focus ? `${st.title}\n${st.focus}` : st.title;
      node.el.setAttribute('aria-expanded', String(place.data.open));
    }
    if (place.type === 'pass') node.el.setAttribute('aria-pressed', String(place.id === mapSelected));
    if (node.link) {
      node.link.setAttribute('class', `map-link tone-${tone} to-${node.type}`);
      node.pulse.setAttribute('class', `map-pulse tone-${tone}`);
    }
    next.set(place.id, node);
  }
  for (const [id, node] of mapNodes) {
    if (next.has(id)) continue;
    node.el.remove();
    node.link?.remove();
    node.pulse?.remove();
  }
  mapNodes = next;
  mapKick();
}

/* Courbe d'un lien, en S horizontal ou vertical selon la direction (comme dans LexPol.ch). */
function mapCurve(a, b) {
  if (Math.abs(b.x - a.x) >= Math.abs(b.y - a.y)) {
    const mx = (a.x + b.x) / 2;
    return `M${a.x},${a.y} C${mx},${a.y} ${mx},${b.y} ${b.x},${b.y}`;
  }
  const my = (a.y + b.y) / 2;
  return `M${a.x},${a.y} C${a.x},${my} ${b.x},${my} ${b.x},${b.y}`;
}

function applyMapView() {
  const { x, y, k } = mapView;
  mapLayer.style.transform = `translate(${x}px, ${y}px) scale(${k})`;
  mapStage.style.backgroundSize = `${26 * k}px ${26 * k}px`;
  mapStage.style.backgroundPosition = `${x}px ${y}px`;
  $('map-zoom').textContent = `${Math.round(k * 100)} %`;
}

/* Une image d'animation : ressort amorti pour les nœuds, glissement pour la vue. */
function mapFrame() {
  mapRaf = 0;
  const still = MAP_STILL.matches;
  let busy = false;
  if (mapGoal) {
    const rate = still ? 1 : 0.16;
    for (const key of ['x', 'y', 'k']) mapView[key] += (mapGoal[key] - mapView[key]) * rate;
    if (Math.abs(mapGoal.x - mapView.x) < 0.5 && Math.abs(mapGoal.y - mapView.y) < 0.5 && Math.abs(mapGoal.k - mapView.k) < 0.002) {
      mapView = { ...mapGoal };
      mapGoal = null;
    } else busy = true;
    applyMapView();
  }
  for (const node of mapNodes.values()) {
    node.vx = (node.vx + (node.tx - node.x) * 0.12) * 0.74;
    node.vy = (node.vy + (node.ty - node.y) * 0.12) * 0.74;
    node.x += node.vx;
    node.y += node.vy;
    if (still || (Math.abs(node.tx - node.x) < 0.3 && Math.abs(node.ty - node.y) < 0.3 && Math.abs(node.vx) + Math.abs(node.vy) < 0.1)) {
      Object.assign(node, { x: node.tx, y: node.ty, vx: 0, vy: 0 });
    } else busy = true;
    node.el.style.translate = `calc(${node.x}px - 50%) calc(${node.y}px - 50%)`;
  }
  for (const node of mapNodes.values()) {
    if (!node.link) continue;
    const d = mapCurve(mapNodes.get(node.parent), node);
    node.link.setAttribute('d', d);
    node.pulse.setAttribute('d', d);
  }
  if (busy) mapKick();
}

function mapKick() {
  if (!mapRaf) mapRaf = requestAnimationFrame(mapFrame);
}

/* ---------- Vue ---------- */

/* Cadre les nœuds donnés, au zoom borné. */
function frameMap(nodes, minK, maxK) {
  if (!nodes.length) return;
  const { clientWidth: w, clientHeight: h } = mapStage;
  const xs = nodes.flatMap((n) => [n.tx - MAP_SIZE[n.type].w / 2, n.tx + MAP_SIZE[n.type].w / 2]);
  const ys = nodes.flatMap((n) => [n.ty - MAP_SIZE[n.type].h / 2, n.ty + MAP_SIZE[n.type].h / 2]);
  const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const k = mapClamp(Math.min((w - 80) / (right - left), (h - 160) / (bottom - top)), minK, maxK);
  mapGoal = { k, x: w / 2 - ((left + right) / 2) * k, y: h / 2 - ((top + bottom) / 2) * k };
  mapKick();
}

const frameAll = (minK = 0.1) => frameMap([...mapNodes.values()], minK, 1);

/* Zoom autour d'un point du cadre : ce qui est sous le curseur y reste. */
function zoomMapAt(sx, sy, factor, smooth = false) {
  const { x, y, k } = (smooth && mapGoal) || mapView;
  const nk = mapClamp(k * factor, 0.1, 2.2);
  const to = { k: nk, x: sx - (sx - x) * (nk / k), y: sy - (sy - y) * (nk / k) };
  mapGoal = smooth ? to : null;
  if (!smooth) mapView = to;
  applyMapView();
  mapKick();
}

const zoomMapBy = (factor) => zoomMapAt(mapStage.clientWidth / 2, mapStage.clientHeight / 2, factor, true);

function panMap(dx, dy) {
  mapGoal = null;
  mapView = { ...mapView, x: mapView.x + dx, y: mapView.y + dy };
  applyMapView();
}

/* ---------- Détail d'une passe ---------- */

function markSelected() {
  for (const [id, node] of mapNodes) if (node.type === 'pass') node.el.setAttribute('aria-pressed', String(id === mapSelected));
}

function stageIssueLink(stage) {
  const m = stage?.key?.match(/^issue-(\d+)$/);
  const url = m ? issueGithubUrl(mapProjectId, Number(m[1])) : null;
  return url ? `<a class="btn btn-sm" href="${esc(url)}" target="_blank" rel="noreferrer" title="Ouvrir l’issue #${esc(m[1])} sur GitHub">Issue #${esc(m[1])} ↗</a>` : '';
}

function showStage(index) {
  const stage = mapData.stages[index];
  if (!stage) return;
  mapSelected = null;
  markSelected();
  const ok = stage.attempts.filter((a) => a.tone === 'ok').length;
  const bad = stage.attempts.filter((a) => a.tone === 'bad').length;
  const none = stage.attempts.length - ok - bad;
  const meta = [
    stage.area,
    stage.scope === 'report' ? 'Audit en lecture seule' : stage.scope === 'fix' ? 'Correction' : '',
    stage.sensitive ? 'Zone sensible' : '',
  ].filter(Boolean).join(' · ');
  const latest = stage.attempts[0];
  mapDetail.className = `map-detail tone-${latest?.tone || 'none'}`;
  mapDetail.innerHTML = `<div class="map-detail-head"><h3>${esc(stage.title)}</h3><span class="row-actions">${stageIssueLink(stage)}<button type="button" class="btn btn-sm" data-detail-close>Masquer</button></span></div>
    <p class="muted">${esc(meta)} · ${plural(stage.attempts.length, 'passe')} (<b class="ok">${ok} ✓</b>, <b class="bad">${bad} ✕</b>, ${none} –)</p>
    <h4>Tâche prévue</h4>
    <p class="map-planned">${esc(stage.focus || 'Aucun résumé de tâche prévue disponible.')}</p>
    ${latest?.tone === 'bad' ? `<h4>Dernier échec (${esc(fmtDay(latest.date))})</h4>
    <p class="map-failure">${esc(latest.failureReason || latest.detail || 'Aucune raison enregistrée.')}</p>` : ''}`;
  mapDetail.hidden = false;
}

function showPass(id) {
  const [s, i] = id.slice(1).split(':').map(Number);
  const stage = mapData.stages[s];
  const a = stage.attempts[i];
  mapSelected = id;
  markSelected();
  const facts = [fmtDay(a.date), a.model, fmtDuration(a.durationMs), a.tokens ? `${fmtTokens(a.tokens)} tokens` : ''].filter(Boolean).join(' · ');
  const summary = a.summary || {
    objective: stage.focus || a.label || 'Exécuter l’étape',
    achieved: a.tone === 'bad' ? 'no' : (a.tone === 'ok' ? 'yes' : (a.tone === 'now' ? 'running' : 'none')),
    achievedLabel: a.tone === 'bad' ? 'Non' : (a.tone === 'ok' ? 'Oui' : (a.tone === 'now' ? 'En cours' : 'Sans changement')),
    reason: a.tone === 'bad' ? (a.failureReason || a.detail || 'Aucune raison enregistrée.') : (a.tone === 'ok' ? '' : (a.detail || '')),
  };
  const extraDetail = a.detail && summary.reason && !summary.reason.includes(a.detail) ? `<p class="muted">${esc(a.detail)}</p>` : '';
  mapDetail.className = `map-detail tone-${a.tone}`;
  mapDetail.innerHTML = `<div class="map-detail-head"><h3>${esc(stage.title)}</h3><span class="row-actions">${stageIssueLink(stage)}<button type="button" class="btn btn-sm" data-detail-close>Masquer</button></span></div>
    <p class="map-outcome">${MAP_MARKS[a.tone]} ${esc(a.outcome)}</p>
    <p class="muted">${esc(a.label)} · ${esc(facts)}</p>
    <h4>Objectif initial</h4>
    <p class="map-planned">${esc(summary.objective)}</p>
    <h4>Objectif atteint ?</h4>
    <p><span class="achieved-badge is-${esc(summary.achieved)}">${esc(summary.achievedLabel)}</span></p>
    ${summary.reason ? `<h4>Raison</h4><p class="${summary.achieved === 'no' ? 'map-failure' : ''}">${esc(summary.reason)}</p>${extraDetail}` : ''}
    ${!summary.reason && a.detail ? `<h4>Ce qui a été fait</h4><p>${esc(a.detail)}</p>` : ''}
    ${a.body ? `<p class="map-body">${esc(a.body)}</p>` : ''}
    ${a.points.length ? `<h4>À relever</h4><ul>${a.points.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}
    ${a.logTail ? `<details><summary>Fin du journal</summary><pre class="log">${esc(a.logTail)}</pre></details>` : ''}`;
  mapDetail.hidden = false;
}

function hidePass() {
  mapDetail.hidden = true;
  mapSelected = null;
  markSelected();
}

/* ---------- Ouverture ---------- */

function mapMessage(text) {
  $('map-empty').textContent = text;
  $('map-empty').hidden = !text;
}

async function openMap(projectId) {
  mapData = null;
  mapProjectId = projectId;
  mapNodes = new Map();
  mapOpen.clear();
  mapFull.clear();
  hidePass();
  mapLayer.innerHTML = '<svg id="map-links" aria-hidden="true"></svg>';
  $('map-title').textContent = projectsData.find((p) => p.id === projectId)?.name || 'Carte';
  $('map-expand').textContent = 'Tout déplier';
  mapMessage('Lecture de l’historique…');
  mapModal.showModal();
  mapStage.focus();
  let data;
  try {
    const res = await fetch(`/api/map?projectId=${encodeURIComponent(projectId)}`);
    data = await res.json();
    if (!res.ok || !data.stages) throw new Error(data.error);
  } catch {
    mapMessage('Impossible de lire l’historique. Si le serveur n’a pas été redémarré depuis la mise à jour, redémarre-le.');
    return;
  }
  if (!mapModal.open) return;
  if (data.stages.length === 0) {
    mapMessage('Aucune passe enregistrée pour ce projet dans les 30 derniers cycles.');
    return;
  }
  mapMessage('');
  mapData = data;
  // Les étapes les plus récentes sont dépliées d'emblée.
  for (let i = 0; i < Math.min(3, data.stages.length); i++) mapOpen.add(i);
  mapView = { x: mapStage.clientWidth / 2, y: mapStage.clientHeight / 2, k: 0.8 };
  applyMapView();
  renderMap();
  // Ouverture lisible : le projet et les dernières étapes. « Tout voir » donne l'ensemble.
  frameMap([...mapNodes].filter(([id]) => /^(root|[spm][012](:|$))/.test(id)).map(([, node]) => node), 0.6, 1);
}

function tapMap(id) {
  if (id === 'root') return frameAll();
  if (id.startsWith('p')) return showPass(id);
  const index = Number(id.slice(1));
  const set = id.startsWith('m') ? mapFull : mapOpen;
  if (!set.delete(index)) set.add(index);
  if (id.startsWith('s')) showStage(index);
  renderMap();
  // La vue suit la branche touchée.
  const branch = [mapNodes.get(`s${index}`), ...[...mapNodes.values()].filter((n) => n.parent === `s${index}`)];
  frameMap(branch, Math.min(mapView.k, 0.7), Math.max(mapView.k, 0.7));
}

/* ---------- Gestes ---------- */

const mapPointers = new Map();
let mapGesture = null; // { id: nœud visé, moved, dist, mid }

function mapSpread() {
  const [a, b] = [...mapPointers.values()];
  return { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
}

mapStage.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'mouse' && e.button > 1) return;
  mapStage.setPointerCapture(e.pointerId);
  mapPointers.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY });
  mapGoal = null;
  if (mapPointers.size === 1) mapGesture = { id: e.target.closest('[data-id]')?.dataset.id, moved: false };
  else if (mapPointers.size === 2) Object.assign(mapGesture, mapSpread(), { moved: true });
});

mapStage.addEventListener('pointermove', (e) => {
  const point = mapPointers.get(e.pointerId);
  if (!point) return;
  const dx = e.clientX - point.x;
  const dy = e.clientY - point.y;
  point.x = e.clientX;
  point.y = e.clientY;
  if (mapPointers.size === 2) {
    const { dist, mid } = mapSpread();
    const box = mapStage.getBoundingClientRect();
    panMap(mid.x - mapGesture.mid.x, mid.y - mapGesture.mid.y);
    zoomMapAt(mid.x - box.left, mid.y - box.top, dist / mapGesture.dist);
    Object.assign(mapGesture, { dist, mid });
  } else if (mapGesture.moved) {
    panMap(dx, dy);
  } else if (Math.hypot(e.clientX - point.sx, e.clientY - point.sy) >= 5) {
    mapGesture.moved = true;
    mapStage.classList.add('is-dragging');
    panMap(e.clientX - point.sx, e.clientY - point.sy);
  }
});

for (const type of ['pointerup', 'pointercancel']) {
  mapStage.addEventListener(type, (e) => {
    if (!mapPointers.delete(e.pointerId) || mapPointers.size) return;
    mapStage.classList.remove('is-dragging');
    if (type === 'pointerup' && !mapGesture.moved && mapGesture.id) tapMap(mapGesture.id);
  });
}

/* Clavier sur un nœud (Entrée, Espace) : la souris et le doigt passent par les gestes ci-dessus. */
mapStage.addEventListener('click', (e) => {
  const node = e.target.closest('[data-id]');
  if (node && e.detail === 0) tapMap(node.dataset.id);
});

/* Molette de souris ou pincement du pavé tactile : zoom. Défilement à deux doigts : déplacement. */
mapStage.addEventListener('wheel', (e) => {
  e.preventDefault();
  const pinch = e.ctrlKey || e.metaKey;
  const lines = e.deltaMode === 1 ? 33 : 1;
  const wheel = e.deltaMode !== 0 || (e.deltaX === 0 && Math.abs(e.deltaY) >= 40 && Number.isInteger(e.deltaY));
  if (pinch || wheel) {
    const box = mapStage.getBoundingClientRect();
    zoomMapAt(e.clientX - box.left, e.clientY - box.top, Math.exp(-e.deltaY * lines * (pinch ? 0.01 : 0.0018)));
  } else panMap(-e.deltaX, -e.deltaY);
}, { passive: false });

mapStage.addEventListener('keydown', (e) => {
  const moves = { ArrowLeft: [80, 0], ArrowRight: [-80, 0], ArrowUp: [0, 80], ArrowDown: [0, -80] };
  if (moves[e.key]) panMap(...moves[e.key]);
  else if (e.key === '+' || e.key === '=') zoomMapBy(1.25);
  else if (e.key === '-') zoomMapBy(0.8);
  else if (e.key === '0') frameAll();
  else return;
  e.preventDefault();
});

/* Le navigateur ne doit pas faire défiler le cadre pour montrer un nœud focalisé : c'est la vue qui bouge. */
mapStage.addEventListener('scroll', () => { mapStage.scrollTo(0, 0); });
mapStage.addEventListener('focusin', (e) => {
  const node = mapNodes.get(e.target.dataset?.id);
  if (node && e.target.matches(':focus-visible')) frameMap([node], mapView.k, mapView.k);
});

mapDetail.addEventListener('click', (e) => { if (e.target.closest('[data-detail-close]')) hidePass(); });
$('map-zoom-out').addEventListener('click', () => zoomMapBy(0.8));
$('map-zoom-in').addEventListener('click', () => zoomMapBy(1.25));
$('map-fit').addEventListener('click', () => frameAll());
$('map-expand').addEventListener('click', () => {
  if (!mapData) return;
  const all = mapOpen.size < mapData.stages.length;
  mapOpen.clear();
  mapFull.clear();
  if (all) mapData.stages.forEach((_, i) => mapOpen.add(i));
  $('map-expand').textContent = all ? 'Tout replier' : 'Tout déplier';
  renderMap();
  frameAll();
});
mapModal.querySelector('[data-close]').addEventListener('click', () => mapModal.close());
mapModal.addEventListener('close', () => {
  cancelAnimationFrame(mapRaf);
  mapRaf = 0;
  mapData = null;
  mapNodes = new Map();
  mapPointers.clear();
  mapLayer.innerHTML = '';
});
