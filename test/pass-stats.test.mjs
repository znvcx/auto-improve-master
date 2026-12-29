import assert from 'node:assert/strict';
import test from 'node:test';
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
