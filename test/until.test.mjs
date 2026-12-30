import assert from 'node:assert/strict';
import test from 'node:test';
import { checkReadable, parseUntil, UntilRun } from '../lib/until.mjs';

const NOW = Date.parse('2026-12-14T22:00:00Z');
const HOUR = 3600_000;
const PROJECTS = [{ id: 'a', name: 'A', path: '/tmp/a' }];
const PARAMS = { projects: ['a'], provider: 'claude', runPrs: true };

const usage = (five, seven, fiveReset = 3 * HOUR, sevenReset = 72 * HOUR) => ({
  claude: {
    available: true,
    fiveHour: { usedPercent: five, resetsAt: new Date(NOW + fiveReset).toISOString() },
    sevenDay: { usedPercent: seven, resetsAt: new Date(NOW + sevenReset).toISOString() },
  },
});

function begin(until, params = PARAMS) {
  const run = new UntilRun(until, params, PROJECTS);
  return { run, queue: run.start() };
}

const finish = (run, step, usages, extra = {}, log = '') => {
  Object.assign(step, { status: 'done', tokenUsage: { m: {} } }, extra);
  run.afterStep(step, usages, log, NOW);
};

test('parseUntil : valide la date et la fenêtre', () => {
  assert.equal(parseUntil(undefined, NOW), null);
  assert.equal(parseUntil({ type: 'count' }, NOW), null);
  assert.ok(parseUntil({ type: 'time', at: new Date(NOW - 1).toISOString() }, NOW).error);
  assert.ok(parseUntil({ type: 'time', at: new Date(NOW + 9 * 24 * HOUR).toISOString() }, NOW).error);
  assert.equal(parseUntil({ type: 'time', at: new Date(NOW + HOUR).toISOString() }, NOW).until.at, NOW + HOUR);
  assert.ok(parseUntil({ type: 'quota', window: 'x' }, NOW).error);
  assert.ok(checkReadable({ type: 'quota', window: '5h' }, [{ provider: 'claude' }], { claude: { available: false } }));
});

test('les tours s’enchaînent jusqu’à l’heure de fin, les PR au premier seulement', () => {
  const { run, queue } = begin({ type: 'time', at: NOW + HOUR });
  assert.deepEqual(queue.map((s) => s.kind), ['catalog', 'prs']);
  const usages = usage(10, 10);
  for (let i = 0; i < 3; i++) {
    assert.equal(run.prepare(queue, i, usages, NOW).action, 'run');
    finish(run, queue[i], usages);
  }
  assert.deepEqual(queue.map((s) => [s.kind, s.round]), [['catalog', 1], ['prs', 1], ['catalog', 2]]);
  assert.equal(new Set(queue.map((s) => s.id)).size, 3);
  assert.equal(run.prepare(queue, 3, usages, NOW + 2 * HOUR).action, 'end');
  assert.equal(queue.length, 3);
});

test('quota 5 h : s’arrête à 0, ou à la remise à zéro de la fenêtre visée', () => {
  const empty = begin({ type: 'quota', window: '5h' });
  assert.equal(empty.run.prepare(empty.queue, 0, usage(100, 40), NOW).action, 'end');
  assert.equal(empty.queue.length, 0);

  const reset = begin({ type: 'quota', window: '5h' });
  assert.equal(reset.run.prepare(reset.queue, 0, usage(10, 10), NOW).action, 'run');
  assert.equal(reset.run.prepare(reset.queue, 0, usage(1, 10, 8 * HOUR), NOW + 4 * HOUR).action, 'end');
});

test('quota hebdomadaire : attend la fenêtre de 5 h, reprend la tâche coupée, finit à 0', () => {
  const { run, queue } = begin({ type: 'quota', window: '7d' }, { ...PARAMS, runPrs: false });
  assert.equal(run.prepare(queue, 0, usage(90, 40), NOW).action, 'run');
  const log = 'usage limit reached\nCorrectif refusé conservé : .auto-improve/patches/p1.patch';
  finish(run, queue[0], usage(100, 50), { status: 'failed' }, log);

  const wait = run.prepare(queue, 1, usage(100, 50), NOW);
  assert.equal(wait.action, 'wait');
  assert.equal(wait.at, NOW + 3 * HOUR + 60_000);

  assert.equal(run.prepare(queue, 1, usage(0, 50, 8 * HOUR), wait.at).action, 'run');
  assert.ok(queue[1].args.includes('p1'));
  finish(run, queue[1], usage(20, 60));
  assert.equal(run.prepare(queue, 2, usage(20, 100), wait.at).action, 'end');
});

test('arrêt si un tour ne consomme rien, ou si le quota revient après l’heure de fin', () => {
  const idle = begin({ type: 'time', at: NOW + HOUR }, { ...PARAMS, runPrs: false });
  assert.equal(idle.run.prepare(idle.queue, 0, usage(10, 10), NOW).action, 'run');
  finish(idle.run, idle.queue[0], usage(10, 10), { status: 'failed', tokenUsage: undefined });
  assert.equal(idle.run.prepare(idle.queue, 1, usage(10, 10), NOW).action, 'end');

  const late = begin({ type: 'time', at: NOW + HOUR });
  assert.equal(late.run.prepare(late.queue, 0, usage(100, 10), NOW).action, 'end');
});

test('UntilRun équilibre les passes tour par tour jusqu’à égalité', () => {
  const projects = [
    { id: 'a', name: 'A', path: '/a' },
    { id: 'b', name: 'B', path: '/b' },
    { id: 'c', name: 'C', path: '/c' },
  ];
  const run = new UntilRun(
    { type: 'quota', window: '5h' },
    {
      projects: ['a', 'b', 'c'],
      provider: 'claude',
      catalogIterations: 1,
      runIssues: false,
      runPrs: false,
      balancePasses: true,
      passCounts: { a: 10, b: 7, c: 8 },
    },
    projects,
  );
  assert.deepEqual(run.start().map((s) => s.projectId), ['b']);
  assert.deepEqual(run.buildRound(2).map((s) => s.projectId), ['b', 'c']);
  assert.deepEqual(run.buildRound(3).map((s) => s.projectId), ['b', 'c']);
  assert.deepEqual(run.buildRound(4).map((s) => s.projectId), ['a', 'b', 'c']);
  assert.deepEqual(run.buildRound(5).map((s) => s.projectId), ['a', 'b', 'c']);
});

test('pace : continue tant que tokens restants > temps restant et s’arrête quand tokens ≤ temps', () => {
  assert.deepEqual(parseUntil({ type: 'pace', window: '7d' }, NOW), { until: { type: 'pace', window: '7d' } });
  assert.ok(parseUntil({ type: 'pace', window: 'invalid' }, NOW).error);

  const usageWithTime = (fiveUsed, fiveTimeLeft, sevenUsed, sevenTimeLeft, fiveReset = 3 * HOUR, sevenReset = 72 * HOUR) => ({
    claude: {
      available: true,
      fiveHour: { usedPercent: fiveUsed, timeRemainingPercent: fiveTimeLeft, resetsAt: new Date(NOW + fiveReset).toISOString() },
      sevenDay: { usedPercent: sevenUsed, timeRemainingPercent: sevenTimeLeft, resetsAt: new Date(NOW + sevenReset).toISOString() },
    },
  });

  // Vérification de lisibilité du temps restant
  assert.ok(checkReadable(
    { type: 'pace', window: '7d' },
    [{ provider: 'claude' }],
    usage(20, 30), // sans timeRemainingPercent
  ));
  assert.equal(checkReadable(
    { type: 'pace', window: '7d' },
    [{ provider: 'claude' }],
    usageWithTime(20, 50, 30, 50),
  ), null);

  // tokens 70% > temps 50% -> continue
  const { run, queue } = begin({ type: 'pace', window: '7d' }, { ...PARAMS, runPrs: false });
  assert.equal(run.prepare(queue, 0, usageWithTime(20, 50, 30, 50), NOW).action, 'run');
  finish(run, queue[0], usageWithTime(20, 50, 30, 50));

  // tokens 50% === temps 50% -> arrêt
  const stoppedEq = run.prepare(queue, 1, usageWithTime(20, 50, 50, 50), NOW);
  assert.equal(stoppedEq.action, 'end');
  assert.match(stoppedEq.reason, /50 %.*50 %/);

  // tokens 40% < temps 60% -> arrêt immédiat
  const lower = begin({ type: 'pace', window: '5h' }, { ...PARAMS, runPrs: false });
  const stoppedLow = lower.run.prepare(lower.queue, 0, usageWithTime(60, 60, 10, 50), NOW);
  assert.equal(stoppedLow.action, 'end');
  assert.match(stoppedLow.reason, /40 %.*60 %/);
});
