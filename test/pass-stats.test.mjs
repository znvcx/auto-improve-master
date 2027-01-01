import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {
  applyEntryToPassStats,
  buildPassStatsFromHistory,
  buildProjectEvolution,
  computePassStatsSummary,
  emptyPassStats,
  mergePassHistory,
  parsePassDetail,
  parsePassHistoryJsonl,
  resolvePassStats,
} from '../lib/pass-stats.mjs';

test('pass-stats : reconstruit les compteurs depuis history en distinguant quotas et coupures', () => {
  const history = [
    { id: 'secu-xss', date: '2026-12-01T10:00:00.000Z', outcome: 'commit', tokens: 1200 },
    { id: 'issue-12', date: '2026-12-02T10:00:00.000Z', outcome: 'commit', tokens: 800 },
    { id: 'ux-ui', date: '2026-12-03T10:00:00.000Z', outcome: 'rien à faire', tokens: 500 },
    { id: 'tests', date: '2026-12-04T10:00:00.000Z', outcome: 'échec', tokens: 300 },
    { id: 'meta', date: '2026-12-05T10:00:00.000Z', outcome: 'interrompu', interrupted: true, tokens: 100 },
    { id: 'quota-step', date: '2026-12-06T10:00:00.000Z', outcome: 'interrompu', interrupted: true, quota: true, tokens: 50 },
    { id: 'wait-step', date: '2026-12-07T10:00:00.000Z', outcome: 'attente', waiting: true, tokens: 0 },
  ];

  const stats = buildPassStatsFromHistory(history);
  assert.equal(stats.totalPasses, 4);
  assert.equal(stats.commits, 2);
  assert.equal(stats.noChange, 1);
  assert.equal(stats.failed, 1);
  assert.equal(stats.interrupted, 1);
  assert.equal(stats.quotaHits, 2);
  assert.equal(stats.catalogPasses, 3);
  assert.equal(stats.issuePasses, 1);
  assert.equal(stats.tokens, 2950);
  assert.equal(stats.firstPassAt, '2026-12-01T10:00:00.000Z');
  assert.equal(stats.lastPassAt, '2026-12-04T10:00:00.000Z');
});

test('pass-stats : préfère state.stats persisté même quand history est tronqué', () => {
  const runState = {
    stats: {
      totalPasses: 420,
      commits: 210,
      noChange: 150,
      failed: 60,
      interrupted: 12,
      quotaHits: 8,
      tokens: 420000,
      catalogPasses: 380,
      issuePasses: 40,
      firstPassAt: '2026-01-01T00:00:00.000Z',
      lastPassAt: '2026-12-20T12:00:00.000Z',
    },
    history: [
      { id: 'secu', date: '2026-12-20T12:00:00.000Z', outcome: 'commit', tokens: 1000 },
    ],
  };

  const resolved = resolvePassStats(runState);
  assert.equal(resolved.persisted, true);
  assert.equal(resolved.totalPasses, 420);

  const summary = computePassStatsSummary(runState, {
    includeInterrupted: false,
    recentDays: 7,
    nowMs: Date.parse('2026-12-21T12:00:00.000Z'),
  });
  assert.equal(summary.totalPasses, 420);
  assert.equal(summary.completedPasses, 420);
  assert.equal(summary.successRate, 86); // 6 passes sur 7 sans échec
  assert.equal(summary.avgTokensPerPass, 1000);
  assert.equal(summary.tokensPerCommit, 2000);
  assert.equal(summary.recentPasses, 1);
  assert.equal(summary.recentCommits, 1);

  const withInterrupted = computePassStatsSummary(runState, {
    includeInterrupted: true,
    recentDays: 7,
    nowMs: Date.parse('2026-12-21T12:00:00.000Z'),
  });
  assert.equal(withInterrupted.totalPasses, 432);
  assert.equal(withInterrupted.completedPasses, 420);
});

test('pass-stats : incrémentation unitaire idempotente et valeurs vides', () => {
  const stats = emptyPassStats();
  applyEntryToPassStats(stats, null);
  applyEntryToPassStats(stats, { id: 'a', date: '2026-12-10T08:00:00.000Z', outcome: 'constat', tokens: 200 });
  applyEntryToPassStats(stats, { id: 'issue-9', date: '2026-12-11T08:00:00.000Z', outcome: 'déployé', tokens: 300 });
  assert.equal(stats.totalPasses, 2);
  assert.equal(stats.noChange, 1);
  assert.equal(stats.commits, 1);
  assert.equal(stats.issuePasses, 1);
  assert.equal(stats.catalogPasses, 1);
  assert.equal(stats.tokens, 500);
});

test('pass-stats : les passes de Cure sont dans le total et comptées à part, même avec d’anciens compteurs', () => {
  const history = [
    { id: 'secu', date: '2026-12-01T10:00:00.000Z', outcome: 'commit' },
    { id: 'issue-1', date: '2026-12-02T10:00:00.000Z', outcome: 'commit' },
    { id: 'cure-audit', date: '2026-12-03T10:00:00.000Z', outcome: 'constats' },
    { id: 'cure-c1', date: '2026-12-04T10:00:00.000Z', outcome: 'commit', detail: 'abc1234 fix: perte' },
    { id: 'cure-c2', date: '2026-12-05T10:00:00.000Z', outcome: 'échec', interrupted: true },
  ];
  const kinds = (s) => [s.totalPasses, s.catalogPasses, s.curePasses, s.issuePasses];
  assert.deepEqual(kinds(buildPassStatsFromHistory(history)), [4, 1, 2, 1]);
  // Avant : les deux passes de Cure étaient rangées avec l'entretien.
  const old = { stats: { totalPasses: 4, catalogPasses: 3, issuePasses: 1 }, history };
  assert.deepEqual(kinds(computePassStatsSummary(old)), [4, 1, 2, 1]);
  const current = { stats: { totalPasses: 40, catalogPasses: 20, curePasses: 15, issuePasses: 5 }, history };
  assert.deepEqual(kinds(computePassStatsSummary(current)), [40, 20, 15, 5]);

  const page = buildProjectEvolution({ history }, { limit: 10, filter: 'cure' });
  assert.deepEqual(page.timeline.map((i) => [i.title, i.area]), [['Cure : défaut c1', 'cure'], ['Cure : audit du projet', 'cure']]);
  assert.equal(buildProjectEvolution({ history }, { limit: 10, filter: 'catalog' }).pagination.total, 1);
});

test('pass-stats : parsePassDetail, parsePassHistoryJsonl et mergePassHistory', () => {
  assert.deepEqual(
    parsePassDetail('2ae7f80 fix(server): rejeter les corps JSON non objet'),
    { commit: '2ae7f80', improvement: 'fix(server): rejeter les corps JSON non objet' },
  );
  assert.deepEqual(
    parsePassDetail('Aucun changement proposé.'),
    { commit: null, improvement: 'Aucun changement proposé.' },
  );

  const jsonl = [
    '{"id":"secu","date":"2026-12-01T10:00:00.000Z","outcome":"commit","detail":"abc1234 fix: secu"}',
    '{ligne-corrompue',
    '',
    '{"id":"ux","date":"2026-12-02T10:00:00.000Z","outcome":"rien à faire","detail":"RAS"}',
  ].join('\n');
  const parsed = parsePassHistoryJsonl(jsonl);
  assert.equal(parsed.length, 2);

  const merged = mergePassHistory(parsed, [
    { id: 'secu', date: '2026-12-01T10:00:00.000Z', outcome: 'commit', detail: 'abc1234 fix: secu' },
    { id: 'tests', date: '2026-12-03T10:00:00.000Z', outcome: 'commit', detail: 'def5678 test: ajout' },
  ]);
  assert.equal(merged.length, 3);
  assert.equal(merged[0].id, 'secu');
  assert.equal(merged[2].id, 'tests');
});

test('pass-stats : buildProjectEvolution produit une courbe ascendante cohérente avec offset archivé', () => {
  const runState = {
    stats: {
      totalPasses: 10,
      commits: 6,
      noChange: 3,
      failed: 1,
      interrupted: 0,
      quotaHits: 1,
      tokens: 10000,
      catalogPasses: 8,
      issuePasses: 2,
      firstPassAt: '2026-12-01T10:00:00.000Z',
      lastPassAt: '2026-12-10T10:00:00.000Z',
    },
    history: [
      { id: 'secu', date: '2026-12-09T10:00:00.000Z', outcome: 'commit', detail: '111aaaa fix: xss' },
      { id: 'ux', date: '2026-12-10T10:00:00.000Z', outcome: 'commit', detail: '222bbbb feat: badge' },
    ],
  };
  const tasks = [
    { id: 'secu', title: 'Sécurité XSS', area: 'sécurité' },
    { id: 'ux', title: 'Amélioration UX', area: 'interface' },
  ];

  const evo = buildProjectEvolution(runState, { tasks, maxPoints: 20 });
  assert.equal(evo.stats.totalPasses, 10);
  assert.equal(evo.stats.commits, 6);
  assert.equal(evo.stats.hasArchivedOffset, true);
  assert.equal(evo.timeline.length, 2);
  assert.equal(evo.timeline[0].passNumber, 9);
  assert.equal(evo.timeline[0].cumulativeCommits, 5);
  assert.equal(evo.timeline[0].title, 'Sécurité XSS');
  assert.equal(evo.timeline[0].commit, '111aaaa');
  assert.equal(evo.timeline[1].passNumber, 10);
  assert.equal(evo.timeline[1].cumulativeCommits, 6);
  assert.ok(evo.timeline[1].cumulativeCommits >= evo.timeline[0].cumulativeCommits);
  assert.equal(evo.areas.length, 2);
});

test('pass-stats : buildProjectEvolution pagine la timeline côté serveur avec filtres et recherche', () => {
  const jsonlEntries = [];
  for (let i = 1; i <= 250; i++) {
    const isIssue = i % 10 === 0;
    jsonlEntries.push({
      id: isIssue ? `issue-${i}` : `task-${i}`,
      date: `2026-12-${String(Math.floor((i - 1) / 10) + 1).padStart(2, '0')}T${String(i % 24).padStart(2, '0')}:00:00.000Z`,
      outcome: i % 5 === 0 ? 'échec' : 'commit',
      detail: `${String(i).padStart(7, '0')} ${isIssue ? 'fix: correction xss' : 'perf: optimisation'} #${i}`,
      tokens: 100,
    });
  }

  const page1 = buildProjectEvolution({}, { jsonlEntries, maxPoints: 50, limit: 100, offset: 0 });
  assert.equal(page1.timeline.length, 100);
  assert.equal(page1.timeline[0].passNumber, 250);
  assert.equal(page1.timeline[99].passNumber, 151);
  assert.equal(page1.chartPoints.length, 50);
  assert.equal(page1.stats.totalRecordedInTimeline, 250);
  assert.deepEqual(page1.pagination, { offset: 0, limit: 100, total: 250, hasMore: true });

  const page3 = buildProjectEvolution({}, {
    jsonlEntries,
    limit: 100,
    offset: 200,
    timelineOnly: true,
  });
  assert.equal(page3.timeline.length, 50);
  assert.equal(page3.timeline[0].passNumber, 50);
  assert.equal(page3.timeline[49].passNumber, 1);
  assert.deepEqual(page3.chartPoints, []);
  assert.deepEqual(page3.areas, []);
  assert.deepEqual(page3.pagination, { offset: 200, limit: 100, total: 250, hasMore: false });

  const filteredIssues = buildProjectEvolution({}, {
    jsonlEntries,
    limit: 10,
    offset: 0,
    filter: 'issue',
    q: 'xss',
    timelineOnly: true,
  });
  assert.equal(filteredIssues.pagination.total, 25);
  assert.equal(filteredIssues.timeline.length, 10);
  assert.ok(filteredIssues.timeline.every((t) => t.kind === 'issue'));
});

test('evolution.js : désactive Afficher plus pendant un changement de filtre ou de recherche', async () => {
  const jsonlEntries = [];
  for (let i = 1; i <= 220; i++) {
    const isIssue = i <= 150;
    jsonlEntries.push({
      id: isIssue ? `issue-${i}` : `task-${i}`,
      date: `2026-12-${String(Math.floor((i - 1) / 10) + 1).padStart(2, '0')}T${String(i % 24).padStart(2, '0')}:00:00.000Z`,
      outcome: 'commit',
      detail: `${String(i).padStart(7, '0')} ${isIssue ? 'fix: issue' : 'feat: catalog'} #${i}`,
      tokens: 100,
    });
  }

  const makeEl = (extra = {}) => {
    const listeners = {};
    return {
      innerHTML: '',
      textContent: '',
      value: '',
      dataset: {},
      attributes: {},
      showModal() {},
      close() {},
      setAttribute(k, v) { this.attributes[k] = v; },
      addEventListener(type, fn) { (listeners[type] ??= []).push(fn); },
      dispatch(type, event) { for (const fn of listeners[type] || []) fn(event); },
      querySelectorAll() { return []; },
      querySelector() { return null; },
      ...extra,
    };
  };

  const timelineEl = makeEl();
  const titleEl = makeEl();
  const searchEl = makeEl();
  const filterBtns = ['all', 'issue'].map((f) => makeEl({ dataset: { evoFilter: f } }));
  const evoBody = makeEl({
    querySelector(sel) {
      if (sel === '.evo-timeline') return timelineEl;
      if (sel === '.evo-log-head .evo-section-title') return titleEl;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '[data-evo-filter]') return filterBtns;
      return [];
    },
  });
  const evoModal = makeEl();
  const evoTitle = makeEl();
  const evoSubtitle = makeEl();

  const pendingFetches = [];
  const fetchCalls = [];
  const context = {
    URLSearchParams,
    setTimeout,
    clearTimeout,
    window: {},
    esc: (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    fmtTokens: (n) => String(n),
    document: {
      getElementById(id) {
        if (id === 'evolution-modal') return evoModal;
        if (id === 'evolution-modal-title') return evoTitle;
        if (id === 'evolution-modal-subtitle') return evoSubtitle;
        if (id === 'evolution-modal-body') return evoBody;
        if (id === 'evo-search') return searchEl;
        return null;
      },
    },
    fetch(url) {
      fetchCalls.push(url);
      const u = new URL(url, 'http://localhost');
      const limit = Number(u.searchParams.get('limit') || '100');
      const offset = Number(u.searchParams.get('offset') || '0');
      const filter = u.searchParams.get('filter') || 'all';
      const q = u.searchParams.get('q') || '';
      const timelineOnly = u.searchParams.get('timelineOnly') === '1';
      const payload = {
        project: { id: 'p1', name: 'Test', color: '#000' },
        ...buildProjectEvolution({}, { jsonlEntries, limit, offset, filter, q, timelineOnly }),
      };
      return new Promise((resolve) => {
        pendingFetches.push(() => resolve({ ok: true, async json() { return payload; } }));
      });
    },
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(new URL('../public/evolution.js', import.meta.url), 'utf8'), context);

  // 1. Ouverture de la modale : 100 premières passes non filtrées sur 220
  const openPromise = context.openEvolution('p1');
  assert.equal(pendingFetches.length, 1);
  pendingFetches.shift()();
  await openPromise;
  assert.match(evoBody.innerHTML, /data-evo-more>Afficher plus \(120\)/);

  // 2. Clic sur « Issues », puis clic sur « Afficher plus » avant la réponse du filtre
  const clickTarget = (selector) => ({
    closest(s) {
      if (s === selector) return selector === '[data-evo-filter]' ? { dataset: { evoFilter: 'issue' } } : {};
      return null;
    },
  });
  evoBody.dispatch('click', { target: clickTarget('[data-evo-filter]') });
  assert.equal(fetchCalls.length, 2);
  assert.match(timelineEl.innerHTML, /data-evo-more disabled/);

  // Même si un clic sur Afficher plus survient avant la réponse, aucune seconde requête n'est lancée
  evoBody.dispatch('click', { target: clickTarget('[data-evo-more]') });
  assert.equal(fetchCalls.length, 2);

  pendingFetches.shift()();
  await new Promise((r) => setTimeout(r, 0));

  const shownIssues = vm.runInContext('evoData.timeline', context);
  assert.equal(shownIssues.length, 100);
  assert.ok(shownIssues.every((item) => item.kind === 'issue'));
  assert.equal(shownIssues[0].passNumber, 150);
  assert.match(timelineEl.innerHTML, /data-evo-more>Afficher plus \(50\)/);

  // 3. Saisie dans la recherche : Afficher plus est désactivé dès la frappe, avant même la fin du debounce
  searchEl.dispatch('input', { target: { value: 'issue' } });
  assert.match(timelineEl.innerHTML, /data-evo-more disabled/);
  evoBody.dispatch('click', { target: clickTarget('[data-evo-more]') });
  assert.equal(fetchCalls.length, 2);

  // Nettoyage du timer de recherche
  await new Promise((r) => setTimeout(r, 220));
  if (pendingFetches.length) pendingFetches.shift()();
  await new Promise((r) => setTimeout(r, 0));
});

test('evolution.js : cliquer sur un point ancien du graphique charge sa page et fait défiler jusqu’à sa ligne', async () => {
  const jsonlEntries = [];
  for (let i = 1; i <= 220; i++) {
    jsonlEntries.push({
      id: `task-${i}`,
      date: `2026-12-${String(Math.floor((i - 1) / 10) + 1).padStart(2, '0')}T${String(i % 24).padStart(2, '0')}:00:00.000Z`,
      outcome: 'commit',
      detail: `${String(i).padStart(7, '0')} feat: pass #${i}`,
      tokens: 100,
    });
  }

  const makeEl = (extra = {}) => {
    const listeners = {};
    return {
      innerHTML: '',
      textContent: '',
      value: '',
      dataset: {},
      attributes: {},
      showModal() {},
      close() {},
      setAttribute(k, v) { this.attributes[k] = v; },
      addEventListener(type, fn) { (listeners[type] ??= []).push(fn); },
      dispatch(type, event) { for (const fn of listeners[type] || []) fn(event); },
      querySelectorAll() { return []; },
      querySelector() { return null; },
      ...extra,
    };
  };

  let scrolledToPass = null;
  const recentEl = makeEl();
  const timelineEl = makeEl();
  const titleEl = makeEl();
  const evoBody = makeEl({
    querySelector(sel) {
      if (sel === '.evo-recent-bar') return recentEl;
      if (sel === '.evo-timeline') return timelineEl;
      if (sel === '.evo-log-head .evo-section-title') return titleEl;
      const rowMatch = /^\[data-evo-row="(\d+)"\]$/.exec(sel);
      if (rowMatch) {
        const passNum = rowMatch[1];
        const html = timelineEl.innerHTML || evoBody.innerHTML;
        if (html.includes(`data-evo-row="${passNum}"`)) {
          return {
            scrollIntoView() { scrolledToPass = Number(passNum); },
          };
        }
      }
      return null;
    },
    querySelectorAll() { return []; },
  });
  const evoModal = makeEl();
  const evoTitle = makeEl();
  const evoSubtitle = makeEl();

  const fetchCalls = [];
  const context = {
    URLSearchParams,
    setTimeout,
    clearTimeout,
    window: {},
    esc: (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    fmtTokens: (n) => String(n),
    document: {
      getElementById(id) {
        if (id === 'evolution-modal') return evoModal;
        if (id === 'evolution-modal-title') return evoTitle;
        if (id === 'evolution-modal-subtitle') return evoSubtitle;
        if (id === 'evolution-modal-body') return evoBody;
        return null;
      },
    },
    async fetch(url) {
      fetchCalls.push(url);
      const u = new URL(url, 'http://localhost');
      const limit = Number(u.searchParams.get('limit') || '100');
      const offset = Number(u.searchParams.get('offset') || '0');
      const filter = u.searchParams.get('filter') || 'all';
      const q = u.searchParams.get('q') || '';
      const timelineOnly = u.searchParams.get('timelineOnly') === '1';
      const rawAroundPass = u.searchParams.get('aroundPass');
      const aroundPass = rawAroundPass ? Number(rawAroundPass) : null;
      const payload = {
        project: { id: 'p1', name: 'Test', color: '#000' },
        ...buildProjectEvolution({}, { jsonlEntries, limit, offset, filter, q, timelineOnly, aroundPass }),
      };
      return { ok: true, async json() { return payload; } };
    },
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(new URL('../public/evolution.js', import.meta.url), 'utf8'), context);

  await context.openEvolution('p1');
  assert.equal(fetchCalls.length, 1);
  assert.doesNotMatch(evoBody.innerHTML, /data-evo-row="1"/);

  // Clic sur le point le plus ancien du graphique (passe #1)
  evoBody.dispatch('click', {
    target: {
      closest(sel) {
        return sel === '[data-evo-pass]' ? { dataset: { evoPass: '1' } } : null;
      },
    },
  });
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(fetchCalls.length, 2);
  assert.match(fetchCalls[1], /aroundPass=1/);
  assert.match(timelineEl.innerHTML, /class="evo-row is-selected" data-evo-row="1"/);
  assert.equal(scrolledToPass, 1);
  assert.doesNotMatch(timelineEl.innerHTML, /data-evo-more/);
  assert.doesNotMatch(timelineEl.innerHTML, /data-evo-recent/);
  assert.match(recentEl.innerHTML, /data-evo-recent/);

  // Clic sur « Revenir aux passes récentes » pour retrouver le haut de l'historique
  evoBody.dispatch('click', {
    target: {
      closest(sel) {
        return sel === '[data-evo-recent]' ? {} : null;
      },
    },
  });
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(fetchCalls.length, 3);
  assert.match(fetchCalls[2], /offset=0/);
  assert.doesNotMatch(fetchCalls[2], /aroundPass=/);
  assert.match(timelineEl.innerHTML, /data-evo-row="220"/);
  assert.match(timelineEl.innerHTML, /data-evo-more/);
  assert.doesNotMatch(timelineEl.innerHTML, /data-evo-recent/);
  assert.doesNotMatch(recentEl.innerHTML, /data-evo-recent/);
});

test('evolution.js : cliquer sur la passe nº 1 fait défiler la liste sans faire défiler la modale', async () => {
  const jsonlEntries = [];
  for (let i = 1; i <= 220; i++) {
    jsonlEntries.push({
      id: `task-${i}`,
      date: `2026-12-${String(Math.floor((i - 1) / 10) + 1).padStart(2, '0')}T${String(i % 24).padStart(2, '0')}:00:00.000Z`,
      outcome: 'commit',
      detail: `${String(i).padStart(7, '0')} feat: pass #${i}`,
      tokens: 100,
    });
  }

  const makeEl = (extra = {}) => {
    const listeners = {};
    return {
      innerHTML: '',
      textContent: '',
      value: '',
      dataset: {},
      attributes: {},
      showModal() {},
      close() {},
      setAttribute(k, v) { this.attributes[k] = v; },
      addEventListener(type, fn) { (listeners[type] ??= []).push(fn); },
      dispatch(type, event) { for (const fn of listeners[type] || []) fn(event); },
      querySelectorAll() { return []; },
      querySelector() { return null; },
      ...extra,
    };
  };

  let modalBodyScrolled = false;
  const recentEl = makeEl();
  const timelineEl = makeEl({
    scrollTop: 0,
    scrollTo({ top }) { this.scrollTop = top; },
    getBoundingClientRect() { return { top: 400, bottom: 720 }; },
  });
  const titleEl = makeEl();
  const evoBody = makeEl({
    querySelector(sel) {
      if (sel === '.evo-recent-bar') return recentEl;
      if (sel === '.evo-timeline') return timelineEl;
      if (sel === '.evo-log-head .evo-section-title') return titleEl;
      const rowMatch = /^\[data-evo-row="(\d+)"\]$/.exec(sel);
      if (rowMatch && (timelineEl.innerHTML || evoBody.innerHTML).includes(`data-evo-row="${rowMatch[1]}"`)) {
        return {
          getBoundingClientRect() { return { top: 1200, bottom: 1260 }; },
          scrollIntoView() { modalBodyScrolled = true; },
        };
      }
      return null;
    },
  });
  const evoModal = makeEl();
  const evoTitle = makeEl();
  const evoSubtitle = makeEl();

  const context = {
    URLSearchParams,
    setTimeout,
    clearTimeout,
    window: {},
    esc: (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    fmtTokens: (n) => String(n),
    document: {
      getElementById(id) {
        if (id === 'evolution-modal') return evoModal;
        if (id === 'evolution-modal-title') return evoTitle;
        if (id === 'evolution-modal-subtitle') return evoSubtitle;
        if (id === 'evolution-modal-body') return evoBody;
        return null;
      },
    },
    async fetch(url) {
      const u = new URL(url, 'http://localhost');
      const limit = Number(u.searchParams.get('limit') || '100');
      const offset = Number(u.searchParams.get('offset') || '0');
      const filter = u.searchParams.get('filter') || 'all';
      const q = u.searchParams.get('q') || '';
      const timelineOnly = u.searchParams.get('timelineOnly') === '1';
      const rawAroundPass = u.searchParams.get('aroundPass');
      const aroundPass = rawAroundPass ? Number(rawAroundPass) : null;
      const payload = {
        project: { id: 'p1', name: 'Test', color: '#000' },
        ...buildProjectEvolution({}, { jsonlEntries, limit, offset, filter, q, timelineOnly, aroundPass }),
      };
      return { ok: true, async json() { return payload; } };
    },
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(new URL('../public/evolution.js', import.meta.url), 'utf8'), context);

  await context.openEvolution('p1');
  evoBody.dispatch('click', {
    target: {
      closest(sel) {
        return sel === '[data-evo-pass]' ? { dataset: { evoPass: '1' } } : null;
      },
    },
  });
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(modalBodyScrolled, false);
  assert.equal(timelineEl.scrollTop, 540);
});
