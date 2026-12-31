import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { CONFIG_SCHEMA, DEFAULT_CONFIG } from '../lib/app-config.mjs';

/** Exécute plan.js avec une page minimale et renvoie de quoi lire le programme affiché. */
function loadPlan(overrides = {}, settings = {}) {
  const elements = {};
  const element = () => ({ dataset: {}, children: [], innerHTML: '', textContent: '', hidden: false, addEventListener() {}, querySelectorAll: () => [] });
  const context = {
    $: (id) => (elements[id] ??= element()),
    esc: (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    window: {},
    document: { body: { classList: { toggle() {} } } },
    runMode: 'entretien', pool: 'claude', allowedPools: ['claude', 'codex', 'agy'], perProjectOverrides: {}, isRunning: false, queue: [],
    reviewInput: { checked: false, disabled: false }, dryRunInput: { checked: false }, untilTypeInput: { value: 'count' },
    catalogInput: { value: '2' }, cureInput: { value: '9' }, cureResumeInput: { checked: false }, maxIssuesInput: { value: '3' },
    runIssuesInput: { checked: true }, runPrsInput: { checked: true }, bypassPipelineInput: { checked: true },
    selectedProjects: () => [{ id: 'a', name: 'Boutique', hasTrial: true }],
    ...overrides,
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(new URL('../public/plan.js', import.meta.url), 'utf8'), context);
  context.applyPlanConfig({ ...DEFAULT_CONFIG, ...settings });
  const html = elements.plan.innerHTML;
  return { html, titles: [...html.matchAll(/<strong>(.*?)<\/strong>/g)].map((m) => m[1]), context };
}

test('programme : chaque objectif annonce ses propres étapes', () => {
  assert.deepEqual(loadPlan().titles, ['Contrôle de départ', '2 passes d’amélioration', 'Preuve par le test', 'Commit sur ton PC', 'Issues ouvertes par AIM', 'Pull requests']);
  assert.deepEqual(loadPlan({ runMode: 'cure' }).titles, ['Épreuve du réel', 'Audit complet', 'Jusqu’à 9 corrections', 'Tests renforcés', 'Nouvelle épreuve', 'Bilan']);
  assert.deepEqual(loadPlan({ runMode: 'issues' }).titles, ['Choix de l’issue', 'Correction directe', 'Preuve par le test', 'Commit sur ton PC']);
});

test('programme : il suit les réglages au lieu de promettre ce qui est désactivé', () => {
  const off = loadPlan({ reviewInput: { checked: true, disabled: false } }, { 'features.controleAvantPasse': false, 'behavior.preuve': 'off' });
  assert.deepEqual(off.titles.slice(0, 3), ['2 passes d’amélioration', 'Contre-expertise', 'Commit sur ton PC']);
  const noDemo = loadPlan({ runMode: 'cure', selectedProjects: () => [{ id: 'a', name: 'Boutique', hasTrial: false }] });
  assert.ok(!noDemo.titles.includes('Nouvelle épreuve'));
  assert.match(noDemo.html, /Sautée : aucun projet coché/);
  const nothing = loadPlan({ catalogInput: { value: '0' }, runIssuesInput: { checked: false }, runPrsInput: { checked: false } });
  assert.match(nothing.html, /Rien à faire avec ces réglages/);
});

test('les scripts de la page ne déclarent pas deux fois le même nom : le second ne se chargerait pas', () => {
  const read = (f) => fs.readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8');
  const owners = new Map();
  for (const [, file] of read('index.html').matchAll(/<script[^>]*src="\/([\w-]+\.js)"/g)) {
    for (const [, name] of read(file).matchAll(/^(?:const|let|class|(?:async )?function) (\w+)/gm)) {
      assert.ok(!owners.has(name), `${name} : ${owners.get(name)} et ${file}`);
      owners.set(name, file);
    }
  }
  assert.ok(owners.size > 100);
});

test('programme : une Cure reprise annonce que l’audit est sauté, seulement s’il reste des défauts', () => {
  const resume = (projects) => loadPlan({ runMode: 'cure', cureResumeInput: { checked: true }, selectedProjects: () => projects });
  const a = { id: 'a', name: 'Boutique', hasTrial: false, openFindings: 12 };
  const all = resume([a]);
  assert.deepEqual(all.titles.slice(0, 2), ['Audit complet', 'Jusqu’à 9 corrections']);
  assert.match(all.html, /Sauté : 12 défauts déjà trouvés/);
  const some = resume([a, { id: 'b', name: 'Blog', openFindings: 0 }]);
  assert.match(some.html, /Sans nouvel audit pour Boutique/);
  assert.match(some.html, /Quatre auditeurs/);
  assert.doesNotMatch(resume([{ ...a, openFindings: 0 }]).html, /Sauté : 0/);
});

test('programme : le graphe se divise en autant de travaux que l’essaim', () => {
  const { html } = loadPlan({ runMode: 'cure' }, { 'behavior.essaimAgents': 3 });
  const forks = [...html.matchAll(/<span class="rail is-forked".*?<\/span>/g)].map((m) => m[0].match(/rail-dot/g).length);
  assert.deepEqual(forks, [4, 3]);
  assert.ok(!/<strong>Jusqu’à 9 corrections<\/strong><span>[^<]*à la fois dans/.test(loadPlan({ runMode: 'cure' }, { 'behavior.essaimAgents': 1 }).html));
});

test('programme : chaque protection cliquable ouvre un réglage existant', () => {
  const labels = new Set(CONFIG_SCHEMA.map((f) => f.label));
  for (const pool of ['claude', 'codex', 'agy']) {
    for (const [, search] of loadPlan({ runMode: 'cure', pool }).html.matchAll(/data-open-setting="(.*?)"/g)) {
      assert.ok([...labels].some((l) => l.includes(search)), `Réglage introuvable : ${search}`);
    }
  }
});

test('programme : le nom d’un projet ou d’un sous-agent est échappé', () => {
  const projects = [{ id: 'a', name: '<img src=x>', hasTrial: true }, { id: 'b', name: 'B' }];
  assert.ok(!loadPlan({ runMode: 'cure', selectedProjects: () => projects }).html.includes('<img'));
  assert.ok(!loadPlan({ selectedProjects: () => [{ id: 'a', name: 'A', nextTask: { title: '<img src=x>' } }] }).html.includes('<img'));
});
