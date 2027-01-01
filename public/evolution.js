// Modale d'évolution d'un projet : courbe ascendante SVG sans dépendance,
// domaines améliorés et journal détaillé des améliorations/corrections par passe.

const evoModal = document.getElementById('evolution-modal');
const evoTitle = document.getElementById('evolution-modal-title');
const evoSubtitle = document.getElementById('evolution-modal-subtitle');
const evoBody = document.getElementById('evolution-modal-body');

let evoData = null;
let evoProjectId = null;
let evoMode = 'commits'; // 'commits' | 'both'
let evoFilter = 'all'; // 'all' | 'commit' | 'catalog' | 'cure' | 'issue' | 'failed'
let evoSearch = '';
let evoSelectedPass = null;
let evoLoadingMore = false;
let evoReqSeq = 0;
let evoSearchTimer = null;

function evoFmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
}

function evoFmtDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function evoStatusMeta(status) {
  if (status === 'commit') return { label: 'Amélioration', cls: 'evo-badge-ok' };
  if (status === 'failed') return { label: 'Échec', cls: 'evo-badge-bad' };
  if (status === 'no_change') return { label: 'Sans ch.', cls: 'evo-badge-none' };
  if (status === 'interrupted') return { label: 'Coupure', cls: 'evo-badge-warn' };
  return { label: 'Terminé', cls: 'evo-badge-none' };
}

function evoChartSvg(points, projectColor) {
  if (!points || points.length === 0) {
    return '<div class="evo-chart-empty muted">Aucune passe enregistrée pour tracer la courbe pour l’instant.</div>';
  }
  const W = 760;
  const H = 250;
  const padL = 46;
  const padR = 20;
  const padT = 20;
  const padB = 34;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const minX = points[0].passNumber;
  const maxX = Math.max(minX + 1, points[points.length - 1].passNumber);
  const maxYCommits = Math.max(1, ...points.map((p) => p.cumulativeCommits));
  const maxYPasses = Math.max(1, ...points.map((p) => p.cumulativePasses));
  const maxY = evoMode === 'both' ? Math.max(maxYCommits, maxYPasses) : maxYCommits;

  const xOf = (n) => padL + ((n - minX) / (maxX - minX)) * plotW;
  const yOf = (v) => padT + plotH - (v / maxY) * plotH;

  // Grille horizontale (4 paliers)
  const ticksY = [...new Set([0, Math.round(maxY * 0.25), Math.round(maxY * 0.5), Math.round(maxY * 0.75), maxY])];
  const grid = ticksY.map((val) => {
    const y = yOf(val).toFixed(1);
    return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" class="evo-grid-line" />
      <text x="${padL - 8}" y="${(Number(y) + 4).toFixed(1)}" text-anchor="end" class="evo-axis-label">${val}</text>`;
  }).join('');

  // Repères X
  const first = points[0];
  const last = points[points.length - 1];
  const mid = points.length > 2 ? points[Math.floor((points.length - 1) / 2)] : null;
  const xLabels = [
    `<text x="${padL}" y="${H - 10}" text-anchor="start" class="evo-axis-label">Passe ${first.passNumber}${first.date ? ` · ${esc(evoFmtDate(first.date))}` : ''}</text>`,
    mid ? `<text x="${xOf(mid.passNumber).toFixed(1)}" y="${H - 10}" text-anchor="middle" class="evo-axis-label">Passe ${mid.passNumber}</text>` : '',
    `<text x="${W - padR}" y="${H - 10}" text-anchor="end" class="evo-axis-label">Passe ${last.passNumber}${last.date ? ` · ${esc(evoFmtDate(last.date))}` : ''}</text>`,
  ].join('');

  // Tracé de la courbe principale (améliorations cumulées)
  const commitCoords = points.map((p) => `${xOf(p.passNumber).toFixed(1)},${yOf(p.cumulativeCommits).toFixed(1)}`);
  const commitPath = `M ${commitCoords.join(' L ')}`;
  const areaPath = `${commitPath} L ${xOf(last.passNumber).toFixed(1)},${(padT + plotH).toFixed(1)} L ${xOf(first.passNumber).toFixed(1)},${(padT + plotH).toFixed(1)} Z`;

  // Courbe secondaire optionnelle (passes cumulées)
  let passesLine = '';
  if (evoMode === 'both') {
    const passCoords = points.map((p) => `${xOf(p.passNumber).toFixed(1)},${yOf(p.cumulativePasses).toFixed(1)}`);
    passesLine = `<path d="M ${passCoords.join(' L ')}" class="evo-line-passes" />`;
  }

  // Points interactifs (limiter le bruit visuel si beaucoup de points)
  const dotRadius = points.length > 80 ? 2.5 : 4;
  const accent = /^#[0-9a-f]{3,6}$/i.test(String(projectColor || '')) ? projectColor : 'var(--accent)';
  const dots = points.map((p) => {
    const cx = xOf(p.passNumber).toFixed(1);
    const cy = yOf(p.cumulativeCommits).toFixed(1);
    const isSel = evoSelectedPass === p.passNumber;
    const isCommit = p.status === 'commit';
    const cls = `evo-dot${isCommit ? ' is-commit' : ''}${isSel ? ' is-selected' : ''}`;
    const tip = `Passe #${p.passNumber} · ${p.title} (${p.cumulativeCommits} amélioration${p.cumulativeCommits > 1 ? 's' : ''})`;
    return `<circle cx="${cx}" cy="${cy}" r="${isSel ? dotRadius + 2.5 : dotRadius}" class="${cls}" data-evo-pass="${p.passNumber}" tabindex="0" role="button" aria-label="${esc(tip)}"><title>${esc(tip)}</title></circle>`;
  }).join('');

  return `<svg viewBox="0 0 ${W} ${H}" class="evo-svg" role="img" aria-label="Courbe ascendante des améliorations cumulées" style="--evo-color:${esc(accent)}">
    <defs>
      <linearGradient id="evo-grad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="${esc(accent)}" stop-opacity="0.32" />
        <stop offset="100%" stop-color="${esc(accent)}" stop-opacity="0.02" />
      </linearGradient>
    </defs>
    ${grid}
    ${passesLine}
    <path d="${areaPath}" fill="url(#evo-grad)" />
    <path d="${commitPath}" class="evo-line-commits" />
    ${dots}
    ${xLabels}
  </svg>`;
}

function evoSelectedCard(timeline, chartPoints = []) {
  if ((!timeline || timeline.length === 0) && (!chartPoints || chartPoints.length === 0)) return '';
  const item = (evoSelectedPass !== null
    ? (timeline.find((t) => t.passNumber === evoSelectedPass)
      || chartPoints.find((t) => t.passNumber === evoSelectedPass))
    : null) || timeline[0] || chartPoints[chartPoints.length - 1];
  if (!item) return '';
  const meta = evoStatusMeta(item.status);
  return `<div class="evo-focus-card">
    <div class="evo-focus-head">
      <span class="evo-pass-num">#${item.passNumber}</span>
      <span class="evo-badge ${meta.cls}">${esc(meta.label)}</span>
      <strong>${esc(item.title)}</strong>
      <span class="evo-area-tag">${esc(item.area)}</span>
      <span class="muted evo-focus-date">${esc(evoFmtDateTime(item.date))}</span>
    </div>
    <p class="evo-focus-detail">${esc(item.improvement || item.outcome || 'Aucun détail enregistré.')}</p>
    <div class="evo-focus-meta muted">
      ${item.commit ? `<span>Commit <code>${esc(item.commit.slice(0, 7))}</code></span>` : ''}
      <span>Cumul : ${item.cumulativeCommits} amélioration${item.cumulativeCommits > 1 ? 's' : ''} sur ${item.cumulativePasses} passe${item.cumulativePasses > 1 ? 's' : ''}</span>
      ${item.tokens ? `<span>${fmtTokens(item.tokens)} tokens</span>` : ''}
    </div>
  </div>`;
}

function evoAreasBar(areas) {
  if (!areas || areas.length === 0) return '';
  const maxCount = Math.max(1, areas[0].count);
  const top = areas.slice(0, 8);
  return `<div class="evo-areas">
    <div class="evo-section-title">Domaines améliorés</div>
    <div class="evo-areas-list">
      ${top.map((a) => {
        const pct = Math.max(6, Math.round((a.count / maxCount) * 100));
        return `<div class="evo-area-row">
          <span class="evo-area-name">${esc(a.area)}</span>
          <span class="evo-area-track"><i style="width:${pct}%"></i></span>
          <b>${a.count}</b>
        </div>`;
      }).join('')}
    </div>
  </div>`;
}

const EVO_PAGE = 100;

function evoRecentButton(startOffset = 0) {
  const offset = Math.max(0, Number(startOffset) || 0);
  if (offset <= 0) return '';
  return `<button type="button" class="btn btn-sm" data-evo-recent${evoLoadingMore ? ' disabled' : ''}>${evoLoadingMore ? 'Chargement…' : `Revenir aux passes récentes (${offset})`}</button>`;
}

function evoRows(items, totalCount, startOffset = 0) {
  const offset = Math.max(0, Number(startOffset) || 0);
  if (!items.length) return '<li class="empty">Aucune passe ne correspond au filtre.</li>';
  const total = Number.isFinite(totalCount) ? totalCount : items.length;
  const shownEnd = offset + items.length;
  const left = Math.max(0, total - shownEnd);
  return items.map((item) => {
    const meta = evoStatusMeta(item.status);
    const isSel = evoSelectedPass === item.passNumber;
    return `<li class="evo-row${isSel ? ' is-selected' : ''}" data-evo-row="${item.passNumber}">
        <div class="evo-row-top">
          <span class="evo-pass-num">#${item.passNumber}</span>
          <span class="evo-badge ${meta.cls}">${esc(meta.label)}</span>
          <strong>${esc(item.title)}</strong>
          <span class="evo-area-tag">${esc(item.area)}</span>
          <span class="muted evo-row-date">${esc(evoFmtDateTime(item.date))}</span>
        </div>
        <div class="evo-row-body">
          <span class="evo-row-text">${esc(item.improvement || item.outcome || '')}</span>
          <span class="evo-row-meta muted">
            ${item.commit ? `<code>${esc(item.commit.slice(0, 7))}</code>` : ''}
            ${item.tokens ? `${fmtTokens(item.tokens)} tok.` : ''}
          </span>
        </div>
      </li>`;
  }).join('') + (left > 0 ? `<li><button type="button" class="btn btn-sm" data-evo-more${evoLoadingMore ? ' disabled' : ''}>${evoLoadingMore ? 'Chargement…' : `Afficher plus (${left})`}</button></li>` : '');
}

/** La recherche et « Afficher plus » ne touchent que la liste : le graphique n'est pas redessiné à chaque frappe. */
function renderEvolutionList() {
  if (!evoData || !evoBody) return;
  const items = evoData.timeline || [];
  const total = evoData.pagination?.total ?? items.length;
  const startOffset = evoData.pagination?.offset ?? 0;
  const recentEl = evoBody.querySelector('.evo-recent-bar');
  const listEl = evoBody.querySelector('.evo-timeline');
  const titleEl = evoBody.querySelector('.evo-log-head .evo-section-title');
  if (recentEl) recentEl.innerHTML = evoRecentButton(startOffset);
  if (listEl) listEl.innerHTML = evoRows(items, total, startOffset);
  if (titleEl) titleEl.textContent = `Historique des améliorations (${items.length}/${total})`;
}

function renderEvolutionModal() {
  if (!evoData || !evoBody) return;
  const { project, stats, chartPoints, timeline, areas, pagination } = evoData;
  const totalTimeline = stats.totalRecordedInTimeline ?? timeline.length;
  const filteredTotal = pagination?.total ?? timeline.length;
  evoTitle.textContent = `Évolution — ${project.name}`;
  const noteParts = [
    `${stats.totalPasses} passe${stats.totalPasses > 1 ? 's' : ''}`,
    `${stats.commits} amélioration${stats.commits > 1 ? 's' : ''}`,
  ];
  if (stats.successRate !== null) noteParts.push(`${stats.successRate} % de réussite`);
  if (stats.hasArchivedOffset) noteParts.push('courbe calée sur le cumul archivé');
  if (stats.chartSampled) noteParts.push(`graphique échantillonné (${chartPoints.length}/${totalTimeline})`);
  evoSubtitle.textContent = noteParts.join(' · ');

  const kpis = [
    { label: 'Améliorations', value: String(stats.commits), sub: stats.totalPasses ? `${Math.round((stats.commits / stats.totalPasses) * 100)} % des passes` : '—' },
    { label: 'Passes totales', value: String(stats.totalPasses), sub: `${stats.recentPasses} sur ${stats.recentDays} j` },
    { label: 'Domaines', value: String(areas.length), sub: areas[0] ? `Top : ${areas[0].area}` : '—' },
    { label: 'Sans ch. / Échecs', value: `${stats.noChange} / ${stats.failed}`, sub: stats.quotaHits ? `${stats.quotaHits} quota` : `${stats.interrupted} coup.` },
  ];
  if (stats.tokens > 0) {
    kpis.push({ label: 'Tokens', value: fmtTokens(stats.tokens), sub: stats.totalPasses ? `~${fmtTokens(Math.round(stats.tokens / stats.totalPasses))} / passe` : '' });
  }

  evoBody.innerHTML = `
    <div class="evo-kpis">
      ${kpis.map((k) => `<div class="pass-kpi"><span class="pass-kpi-label">${esc(k.label)}</span><b>${esc(k.value)}</b><small>${esc(k.sub)}</small></div>`).join('')}
    </div>
    <div class="evo-chart-card">
      <div class="evo-chart-head">
        <div class="evo-chart-title">
          <strong>Progression au fil des passes</strong>
          <span class="muted">${evoMode === 'both' ? 'Courbe pleine : améliorations · pointillée : passes totales' : 'Courbe ascendante des améliorations et corrections livrées'}</span>
        </div>
        <div class="seg" role="group" aria-label="Mode du graphique">
          <button type="button" data-evo-mode="commits" aria-pressed="${evoMode === 'commits'}">Améliorations</button>
          <button type="button" data-evo-mode="both" aria-pressed="${evoMode === 'both'}">+ Passes totales</button>
        </div>
      </div>
      ${evoChartSvg(chartPoints, project.color)}
      ${evoSelectedCard(timeline, chartPoints)}
    </div>
    ${evoAreasBar(areas)}
    <div class="evo-log-section">
      <div class="evo-log-head">
        <div class="evo-section-title">Historique des améliorations (${timeline.length}/${filteredTotal})</div>
        <div class="evo-log-tools">
          <div class="seg" role="group" aria-label="Filtrer les passes">
            <button type="button" data-evo-filter="all" aria-pressed="${evoFilter === 'all'}">Toutes</button>
            <button type="button" data-evo-filter="commit" aria-pressed="${evoFilter === 'commit'}">Améliorations</button>
            <button type="button" data-evo-filter="catalog" aria-pressed="${evoFilter === 'catalog'}">Entretien</button>
            <button type="button" data-evo-filter="cure" aria-pressed="${evoFilter === 'cure'}">Cure</button>
            <button type="button" data-evo-filter="issue" aria-pressed="${evoFilter === 'issue'}">Issues</button>
            <button type="button" data-evo-filter="failed" aria-pressed="${evoFilter === 'failed'}">Échecs</button>
          </div>
          <input id="evo-search" type="search" placeholder="Chercher une correction, un domaine…" value="${esc(evoSearch)}" aria-label="Filtrer l’historique des passes">
        </div>
      </div>
      <div class="evo-recent-bar">${evoRecentButton(pagination?.offset ?? 0)}</div>
      <ul class="evo-timeline">${evoRows(timeline, filteredTotal, pagination?.offset ?? 0)}</ul>
    </div>
  `;

  const searchEl = document.getElementById('evo-search');
  if (searchEl) {
    searchEl.addEventListener('input', (e) => {
      evoSearch = e.target.value;
      clearTimeout(evoSearchTimer);
      ++evoReqSeq;
      evoLoadingMore = true;
      renderEvolutionList();
      evoSearchTimer = setTimeout(() => {
        fetchEvolutionPage({ append: false });
      }, 180);
    });
  }
}

async function fetchEvolutionPage({ append = false, aroundPass = null } = {}) {
  if (!evoProjectId || !evoData) return;
  if (append && evoLoadingMore) return;
  const reqId = ++evoReqSeq;
  const prevOffset = evoData.pagination?.offset ?? 0;
  const offset = append ? (prevOffset + (evoData.timeline?.length || 0)) : 0;
  evoLoadingMore = true;
  renderEvolutionList();
  try {
    const params = new URLSearchParams({
      projectId: evoProjectId,
      limit: String(EVO_PAGE),
      offset: String(offset),
      filter: evoFilter,
      q: evoSearch,
      timelineOnly: '1',
    });
    if (Number.isFinite(aroundPass) && aroundPass > 0) {
      params.set('aroundPass', String(aroundPass));
    }
    const res = await fetch(`/api/evolution?${params.toString()}`);
    const data = await res.json().catch(() => ({}));
    if (reqId !== evoReqSeq || !evoData) return;
    if (!res.ok) throw new Error(data.error || 'Impossible de charger la suite de l’historique.');
    evoData.timeline = append
      ? [...(evoData.timeline || []), ...(data.timeline || [])]
      : (data.timeline || []);
    evoData.pagination = append && data.pagination
      ? { ...data.pagination, offset: prevOffset }
      : data.pagination;
  } catch {
    // En cas d’erreur réseau transitoire, conserver la liste déjà affichée.
  } finally {
    if (reqId === evoReqSeq) {
      evoLoadingMore = false;
      renderEvolutionList();
    }
  }
}

function scrollEvolutionRow(row) {
  if (!row) return;
  const listEl = evoBody?.querySelector('.evo-timeline');
  if (listEl && typeof listEl.scrollTo === 'function'
    && typeof listEl.getBoundingClientRect === 'function'
    && typeof row.getBoundingClientRect === 'function') {
    const listRect = listEl.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    const currentTop = listEl.scrollTop || 0;
    if (rowRect.top < listRect.top) {
      listEl.scrollTo({ top: Math.max(0, currentTop + (rowRect.top - listRect.top)), behavior: 'smooth' });
    } else if (rowRect.bottom > listRect.bottom) {
      listEl.scrollTo({ top: Math.max(0, currentTop + (rowRect.bottom - listRect.bottom)), behavior: 'smooth' });
    }
    return;
  }
  // Repli si l'environnement de test ne simule pas getBoundingClientRect/scrollTo.
  if (typeof row.scrollIntoView === 'function') {
    row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
}

async function selectEvolutionPass(passNumber) {
  if (!Number.isFinite(passNumber)) return;
  evoSelectedPass = passNumber;
  renderEvolutionModal();
  const existingRow = evoBody?.querySelector(`[data-evo-row="${evoSelectedPass}"]`);
  if (existingRow) {
    scrollEvolutionRow(existingRow);
    return;
  }
  await fetchEvolutionPage({ append: false, aroundPass: evoSelectedPass });
  if (!evoBody || evoSelectedPass !== passNumber) return;
  const loadedRow = evoBody.querySelector(`[data-evo-row="${evoSelectedPass}"]`);
  if (loadedRow) scrollEvolutionRow(loadedRow);
}

async function openEvolution(projectId) {
  if (!evoModal) return;
  evoData = null;
  evoProjectId = projectId;
  evoSelectedPass = null;
  evoFilter = 'all';
  evoSearch = '';
  evoLoadingMore = false;
  clearTimeout(evoSearchTimer);
  const reqId = ++evoReqSeq;
  evoTitle.textContent = 'Évolution du projet';
  evoSubtitle.textContent = 'Chargement de l’historique…';
  evoBody.innerHTML = '<p class="muted">Lecture des passes et construction de la courbe…</p>';
  evoModal.showModal();
  try {
    const params = new URLSearchParams({
      projectId,
      limit: String(EVO_PAGE),
      offset: '0',
    });
    const res = await fetch(`/api/evolution?${params.toString()}`);
    const data = await res.json().catch(() => ({}));
    if (reqId !== evoReqSeq) return;
    if (!res.ok) throw new Error(data.error || 'Impossible de charger l’évolution.');
    evoData = data;
    evoSelectedPass = data.timeline?.[0]?.passNumber
      ?? data.chartPoints?.[data.chartPoints.length - 1]?.passNumber
      ?? null;
    renderEvolutionModal();
  } catch (err) {
    if (reqId !== evoReqSeq) return;
    evoSubtitle.textContent = '';
    evoBody.innerHTML = `<p class="flag-bad">${esc(err instanceof Error ? err.message : String(err))}</p>`;
  }
}

if (evoBody) {
  evoBody.addEventListener('click', (e) => {
    const modeBtn = e.target.closest('[data-evo-mode]');
    if (modeBtn) {
      evoMode = modeBtn.dataset.evoMode;
      renderEvolutionModal();
      return;
    }
    if (e.target.closest('[data-evo-more]')) {
      fetchEvolutionPage({ append: true });
      return;
    }
    if (e.target.closest('[data-evo-recent]')) {
      fetchEvolutionPage({ append: false }).then(() => {
        const listEl = evoBody.querySelector('.evo-timeline');
        if (listEl) listEl.scrollTop = 0;
      });
      return;
    }
    const filterBtn = e.target.closest('[data-evo-filter]');
    if (filterBtn) {
      evoFilter = filterBtn.dataset.evoFilter;
      evoBody.querySelectorAll('[data-evo-filter]').forEach((btn) => {
        btn.setAttribute('aria-pressed', String(btn.dataset.evoFilter === evoFilter));
      });
      fetchEvolutionPage({ append: false });
      return;
    }
    const dot = e.target.closest('[data-evo-pass]');
    if (dot) {
      selectEvolutionPass(Number(dot.dataset.evoPass));
      return;
    }
    const row = e.target.closest('[data-evo-row]');
    if (row) {
      evoSelectedPass = Number(row.dataset.evoRow);
      renderEvolutionModal();
    }
  });
  evoBody.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const dot = e.target.closest('[data-evo-pass]');
    if (!dot) return;
    e.preventDefault();
    selectEvolutionPass(Number(dot.dataset.evoPass));
  });
}

if (evoModal) {
  evoModal.querySelector('[data-close]')?.addEventListener('click', () => evoModal.close());
  evoModal.addEventListener('click', (e) => { if (e.target === evoModal) evoModal.close(); });
}

window.openEvolution = openEvolution;
