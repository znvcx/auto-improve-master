import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_MODELS } from './agy-usage.mjs';
import { PROVIDERS } from './pilot.mjs';

const SCRIPTS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');

/** Ligne écrite par run.mjs quand un moteur n'a plus de quota : « __AIM_QUOTA__ {"provider","message"} ». */
export const QUOTA_MARKER = '__AIM_QUOTA__ ';

/** Lit cette ligne ; null si elle est absente ou mal formée. */
export function parseQuotaMarkerLine(line) {
  const at = String(line).indexOf(QUOTA_MARKER);
  if (at < 0) return null;
  try {
    const data = JSON.parse(line.slice(at + QUOTA_MARKER.length));
    if (!Object.hasOwn(DEFAULT_MODELS, data?.provider)) return null;
    return { provider: data.provider, message: String(data.message ?? '').slice(0, 300) };
  } catch {
    return null;
  }
}

function normalizeProvider(raw) {
  return Object.hasOwn(DEFAULT_MODELS, raw) ? raw : 'claude';
}

function normalizeModel(raw, provider) {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  return trimmed || DEFAULT_MODELS[provider];
}

/** Le relecteur doit être un autre moteur que l'auteur. */
function reviewerFor(provider, wanted, allowed) {
  if (Object.hasOwn(DEFAULT_MODELS, wanted) && wanted !== provider && allowed.includes(wanted)) return wanted;
  return allowed.find((p) => p !== provider) ?? null;
}

function engineArgsFor(provider, model, review, reviewModel) {
  return [
    '--provider', provider, '--model', model,
    ...(review ? ['--review', review, '--review-model', reviewModel] : []),
  ];
}

function assignEngine(step, provider, model, wantedReviewer, wantedModel, allowed) {
  // La revue des PR n'a ni contre-expertise ni arguments à réécrire.
  const review = wantedReviewer !== null && step.kind !== 'prs' ? reviewerFor(provider, wantedReviewer, allowed) : null;
  const reviewModel = review ? normalizeModel(review === wantedReviewer ? wantedModel : null, review) : null;
  const at = step.args.indexOf('--provider');
  if (at >= 0) {
    const tail = step.args.includes('--dry') ? ['--dry'] : [];
    step.args = [...step.args.slice(0, at), ...engineArgsFor(provider, model, review, reviewModel), ...tail];
  }
  Object.assign(step, { provider, model, review });
  if (review) step.reviewModel = reviewModel;
  else delete step.reviewModel;
}

/** Change le moteur d'une étape pas encore lancée. */
export function switchEngine(step, provider, allowed = PROVIDERS) {
  assignEngine(step, provider, DEFAULT_MODELS[provider], step.review || null, step.reviewModel, allowed);
}

/** Arguments pour refaire une étape coupée. */
export function resumeArgs(previous, logText = '') {
  const args = [...previous];
  const patch = logText.match(/\.auto-improve\/patches\/([A-Za-z0-9_-]+)\.patch/)?.[1];
  const issue = logText.match(/=== .*: issue #(\d+) ===/)?.[1];
  const at = args.findIndex((a) => ['--issues', '--issue', '--task', '--retry'].includes(a));
  const width = args[at] === '--issues' ? 1 : 2;
  // Reprendre le travail entamé ; à défaut, viser la même issue (« --issues » passerait à la suivante).
  if (patch) args.splice(at < 0 ? 1 : at, at < 0 ? 0 : width, '--retry', patch);
  else if (issue && args[at] === '--issues') args.splice(at, 1, '--issue', issue);
  return args;
}

/** Copie d'une étape coupée par le quota, à refaire avec un autre moteur. */
export function redoStep(step, provider, logText = '', allowed) {
  const issue = Number(logText.match(/=== .*: issue #(\d+) ===/)?.[1]) || step.issueNumber;
  const redo = {
    ...step, id: `${step.id}-bis`, label: `${step.label} (reprise)`, args: [...step.args],
    ...(issue ? { issueNumber: issue } : {}),
    status: 'pending', outcome: null, detail: '', durationMs: 0, tokenUsage: undefined,
    // Un seul essai par moteur : deux compteurs presque vides ne doivent pas se renvoyer la tâche.
    triedEngines: [...(step.triedEngines || []), step.provider],
  };
  redo.args = resumeArgs(redo.args, logText);
  switchEngine(redo, provider, allowed);
  return redo;
}

/**
 * Étapes d'une Cure, dans l'ordre : épreuve du réel (si le projet a une démonstration), audit, corrections, filet, bilan.
 * settings : { corrections, agents, filet, tournoi: [moteurs], epreuves: [ids de projets] }.
 */
function cureSteps(project, settings, engine, engineArgs, dryRun) {
  const corrections = Math.max(1, Math.min(30, Number(settings.corrections) || 9));
  const agents = Math.max(1, Math.min(6, Number(settings.agents) || 1));
  const nets = Math.max(1, Math.min(20, Number(settings.filet) || 1));
  const tail = [...engineArgs, ...(dryRun ? ['--dry'] : [])];
  const runner = 'scripts/auto-improve/run.mjs';
  const step = (label, args, extra = {}) => ({
    projectId: project.id, projectName: project.name, projectPath: project.path, kind: 'cure', label, ...engine, args: [...args, ...tail], dryRun,
    status: 'pending', outcome: null, detail: '', durationMs: 0, ...extra,
  });
  const trial = (phase, label) => (settings.epreuves?.includes(project.id)
    ? [step(label, [path.join(SCRIPTS_DIR, 'epreuve.mjs'), '--projet', project.id, '--phase', phase], { sansIA: true })] : []);
  const waves = agents > 1 ? Math.ceil(corrections / agents) : corrections;
  return [
    // Reprise : les défauts déjà trouvés sont corrigés sans payer un nouvel audit.
    ...(settings.reprises?.includes(project.id) ? [] : [
      ...trial('avant', 'Cure : épreuve du réel'),
      step('Cure : audit complet', [runner, '--cure', 'audit']),
    ]),
    ...Array.from({ length: waves }, (_, i) => (agents > 1
      ? step(`Cure : corrections (vague ${i + 1}/${waves})`, [path.join(SCRIPTS_DIR, 'essaim.mjs'), '--agents', String(agents),
        ...(settings.tournoi?.length ? ['--tournoi', settings.tournoi.join(',')] : [])], { swarm: true })
      : step(`Cure : correction (${i + 1}/${waves})`, [runner, '--cure', 'suivant']))),
    ...Array.from({ length: nets }, (_, i) => step(`Cure : tests renforcés${nets > 1 ? ` (${i + 1}/${nets})` : ''}`, [runner, '--cure', 'filet'])),
    ...trial('apres', 'Cure : nouvelle épreuve'),
    step('Cure : bilan', [runner, '--cure', 'bilan'], { sansIA: true }),
  ];
}

export function buildQueue(params, projectsList) {
  const allowed = params.enabledProviders ?? PROVIDERS;
  const selectedIds = Array.isArray(params.projects) ? params.projects : [];
  const defaultCatalog = Math.max(0, Math.min(20, Number(params.catalogIterations) || 0));
  const defaultRunIssues = Boolean(params.runIssues);
  const defaultMaxIssues = Math.max(1, Math.min(10, Number(params.maxIssues) || 1));
  const defaultRunPrs = Boolean(params.runPrs);
  const defaultProvider = normalizeProvider(params.provider);
  const defaultModel = normalizeModel(params.model, defaultProvider);
  const dryRun = Boolean(params.dryRun);
  const defaultSpecificIssue = params.specificIssue ? Number(params.specificIssue) : null;
  const defaultBypassPipeline = params.bypassPipeline !== undefined ? Boolean(params.bypassPipeline) : true;
  const fixPr = Number.isInteger(Number(params.fixPr)) && Number(params.fixPr) > 0 ? Number(params.fixPr) : null;
  const specificTask = params.specificTask ? String(params.specificTask).trim() : null;
  const retryPatch = /^[A-Za-z0-9_-]+$/.test(params.retryPatch || '') ? params.retryPatch : null;
  const perProject = params.perProject && typeof params.perProject === 'object' ? params.perProject : {};
  const balancePasses = Boolean(params.balancePasses);
  const passCounts = params.passCounts && typeof params.passCounts === 'object' ? params.passCounts : null;
  const basePassCount = (pid) => {
    const n = Number(passCounts?.[pid]);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  };
  const balancedCatalog = new Map();
  if (balancePasses && passCounts && params.mode !== 'cure' && !retryPatch && !specificTask && !params.directIssueFix) {
    const eligible = [];
    let totalBudget = 0;
    for (const pid of selectedIds) {
      if (!projectsList.some((p) => p.id === pid)) continue;
      const ov = perProject[pid] || {};
      const iters = ov.catalogIterations !== undefined
        ? Math.max(0, Math.min(20, Number(ov.catalogIterations) || 0))
        : defaultCatalog;
      if (iters > 0) {
        eligible.push(pid);
        balancedCatalog.set(pid, 0);
        totalBudget += iters;
      }
    }
    for (let i = 0; i < totalBudget; i++) {
      let bestPid = eligible[0];
      let bestScore = basePassCount(bestPid) + balancedCatalog.get(bestPid);
      for (let j = 1; j < eligible.length; j++) {
        const pid = eligible[j];
        const score = basePassCount(pid) + balancedCatalog.get(pid);
        if (score < bestScore) {
          bestScore = score;
          bestPid = pid;
        }
      }
      balancedCatalog.set(bestPid, balancedCatalog.get(bestPid) + 1);
    }
  }

  const perProjectQueues = [];
  // Répartition : à partir de deux moteurs choisis, les étapes sont confiées à chacun à tour de rôle.
  const engines = (Array.isArray(params.engines) ? params.engines : []).map((e) => {
    const provider = normalizeProvider(e?.provider);
    return { provider, model: normalizeModel(e?.model, provider) };
  });

  for (const pid of selectedIds) {
    const project = projectsList.find((p) => p.id === pid);
    if (!project) continue;

    const projectQueue = [];
    const overrides = perProject[pid] || {};
    const catalogIterations = balancedCatalog.has(project.id)
      ? balancedCatalog.get(project.id)
      : (overrides.catalogIterations !== undefined
        ? Math.max(0, Math.min(20, Number(overrides.catalogIterations) || 0))
        : defaultCatalog);
    const runIssues = overrides.runIssues !== undefined ? Boolean(overrides.runIssues) : defaultRunIssues;
    const maxIssues = overrides.maxIssues !== undefined
      ? Math.max(1, Math.min(10, Number(overrides.maxIssues) || 1))
      : defaultMaxIssues;
    const runPrs = overrides.runPrs !== undefined ? Boolean(overrides.runPrs) : defaultRunPrs;
    const specificIssue = overrides.specificIssue !== undefined
      ? (Number.isSafeInteger(Number(overrides.specificIssue)) && Number(overrides.specificIssue) > 0
        ? Number(overrides.specificIssue)
        : null)
      : defaultSpecificIssue;
    const provider = overrides.provider !== undefined ? normalizeProvider(overrides.provider) : defaultProvider;
    const model = overrides.model !== undefined
      ? normalizeModel(overrides.model, provider)
      : (overrides.provider !== undefined && overrides.provider !== defaultProvider
        ? DEFAULT_MODELS[provider]
        : defaultModel);
    const review = params.review ? reviewerFor(provider, params.reviewProvider, allowed) : null;
    const reviewModel = review ? normalizeModel(review === params.reviewProvider ? params.reviewModel : null, review) : null;
    const bypassPipeline = overrides.bypassPipeline !== undefined ? Boolean(overrides.bypassPipeline) : defaultBypassPipeline;
    const issuePipelineFlag = bypassPipeline ? '--no-pipeline' : '--pipeline';
    const engineArgs = engineArgsFor(provider, model, review, reviewModel);

    if (retryPatch) {
      projectQueue.push({
        projectId: project.id,
        projectName: project.name,
        projectPath: project.path,
        kind: 'retry',
        label: 'Nouvelle tentative sur un correctif refusé',
        provider,
        model,
        review,
        ...(review && { reviewModel }),
        args: ['scripts/auto-improve/run.mjs', '--retry', retryPatch, ...engineArgs, ...(dryRun ? ['--dry'] : [])],
        dryRun,
        status: 'pending',
        outcome: null,
        detail: '',
        durationMs: 0,
      });
      perProjectQueues.push(projectQueue);
      continue;
    }

    if (specificTask) {
      projectQueue.push({
        projectId: project.id,
        projectName: project.name,
        projectPath: project.path,
        kind: 'task',
        label: `Sous-agent ${specificTask}`,
        provider,
        model,
        review,
        ...(review && { reviewModel }),
        args: ['scripts/auto-improve/run.mjs', '--task', specificTask, ...engineArgs, ...(dryRun ? ['--dry'] : [])],
        dryRun,
        status: 'pending',
        outcome: null,
        detail: '',
        durationMs: 0,
      });
      perProjectQueues.push(projectQueue);
      continue;
    }

    if (params.mode === 'cure') {
      projectQueue.push(...cureSteps(project, params.cure ?? {}, { provider, model, review, ...(review && { reviewModel }) }, engineArgs, dryRun));
      perProjectQueues.push(projectQueue);
      continue;
    }

    for (let i = 1; i <= catalogIterations; i++) {
      projectQueue.push({
        projectId: project.id,
        projectName: project.name,
        projectPath: project.path,
        kind: 'catalog',
        label: `Catalogue (${i}/${catalogIterations})`,
        provider,
        model,
        review,
        ...(review && { reviewModel }),
        args: ['scripts/auto-improve/run.mjs', ...engineArgs, ...(dryRun ? ['--dry'] : [])],
        dryRun,
        status: 'pending',
        outcome: null,
        detail: '',
        durationMs: 0,
      });
    }

    const issueNumbers = params.directIssueFix ? (overrides.issueNumbers ?? []) : (specificIssue ? [specificIssue] : []);
    for (const issueNumber of issueNumbers) {
      projectQueue.push({
        projectId: project.id,
        projectName: project.name,
        projectPath: project.path,
        kind: 'issue',
        issueNumber,
        bypassPipeline: params.directIssueFix || bypassPipeline,
        ...(params.directIssueFix && { directIssueFix: true }),
        label: `Issue GitHub #${issueNumber}`,
        provider,
        model,
        review,
        ...(review && { reviewModel }),
        args: ['scripts/auto-improve/run.mjs', '--issue', String(issueNumber), params.directIssueFix ? '--no-pipeline' : issuePipelineFlag, ...engineArgs, ...(dryRun ? ['--dry'] : [])],
        dryRun,
        status: 'pending',
        outcome: null,
        detail: '',
        durationMs: 0,
      });
    }
    if (issueNumbers.length === 0 && runIssues && !params.directIssueFix) {
      for (let i = 1; i <= maxIssues; i++) {
        projectQueue.push({
          projectId: project.id,
          projectName: project.name,
          projectPath: project.path,
          kind: 'issues',
          bypassPipeline,
          label: `Issues GitHub (${i}/${maxIssues})`,
          provider,
          model,
          review,
          ...(review && { reviewModel }),
          args: ['scripts/auto-improve/run.mjs', '--issues', issuePipelineFlag, ...engineArgs, ...(dryRun ? ['--dry'] : [])],
          dryRun,
          status: 'pending',
          outcome: null,
          detail: '',
          durationMs: 0,
        });
      }
    }

    if (fixPr) {
      projectQueue.push({
        projectId: project.id,
        projectName: project.name,
        projectPath: project.path,
        kind: 'prs',
        prFix: fixPr,
        label: `Correction de la PR #${fixPr}`,
        provider,
        model,
        args: [],
        dryRun,
        status: 'pending',
        outcome: null,
        detail: '',
        durationMs: 0,
      });
    }

    if (runPrs && !fixPr) {
      projectQueue.push({
        projectId: project.id,
        projectName: project.name,
        projectPath: project.path,
        kind: 'prs',
        label: 'Revue des Pull Requests GitHub',
        provider,
        model,
        args: [],
        dryRun,
        status: 'pending',
        outcome: null,
        detail: '',
        durationMs: 0,
      });
    }

    if (projectQueue.length > 0) {
      perProjectQueues.push(projectQueue);
    }
  }

  // Interleave steps: when balancePasses is enabled with passCounts, always pick the project
  // with the lowest virtual pass count; otherwise round-robin across projects.
  const queue = [];
  let seq = 1;
  let turn = 0;
  if (balancePasses && passCounts && params.mode !== 'cure' && perProjectQueues.length > 0) {
    const cursors = perProjectQueues.map(() => 0);
    const virtualCounts = perProjectQueues.map((pq) => basePassCount(pq[0].projectId));
    const totalSteps = perProjectQueues.reduce((sum, pq) => sum + pq.length, 0);
    for (let i = 0; i < totalSteps; i++) {
      let bestIdx = -1;
      let bestScore = Infinity;
      for (let j = 0; j < perProjectQueues.length; j++) {
        if (cursors[j] >= perProjectQueues[j].length) continue;
        if (virtualCounts[j] < bestScore) {
          bestScore = virtualCounts[j];
          bestIdx = j;
        }
      }
      if (bestIdx < 0) break;
      const step = { id: `step-${seq++}`, ...perProjectQueues[bestIdx][cursors[bestIdx]++] };
      virtualCounts[bestIdx] += 1;
      const own = perProject[step.projectId];
      if (engines.length > 1 && own?.provider === undefined && own?.model === undefined) {
        const { provider, model } = engines[turn++ % engines.length];
        assignEngine(step, provider, model, params.review ? params.reviewProvider : null, params.reviewModel, allowed);
      }
      queue.push(step);
    }
  } else {
    const maxLen = perProjectQueues.reduce((max, pq) => Math.max(max, pq.length), 0);
    for (let round = 0; round < maxLen; round++) {
      // Décalage d'un cran à chaque tour : avec autant de projets que de moteurs, aucun projet ne garde le même.
      if (engines.length > 1 && perProjectQueues.length % engines.length === 0 && round > 0) turn++;
      for (const pq of perProjectQueues) {
        if (round < pq.length) {
          const step = { id: `step-${seq++}`, ...pq[round] };
          // Un moteur imposé à un projet l'emporte sur la répartition.
          const own = perProject[step.projectId];
          if (engines.length > 1 && own?.provider === undefined && own?.model === undefined) {
            const { provider, model } = engines[turn++ % engines.length];
            assignEngine(step, provider, model, params.review ? params.reviewProvider : null, params.reviewModel, allowed);
          }
          queue.push(step);
        }
      }
    }
  }

  return queue;
}

/**
 * Étapes à lancer maintenant : au plus `limit` par moteur, une seule par projet et toujours dans l'ordre de son projet
 * (une Cure ne corrige pas avant d'avoir audité). Un essaim occupe à lui seul toutes les places de son moteur.
 */
export function nextSteps(queue, limit = 1) {
  const load = new Map();
  const busy = new Set();
  const weight = (step) => (step.swarm ? limit : 1);
  const key = (step) => step.provider || 'default';
  for (const step of queue) {
    if (step.status !== 'running') continue;
    busy.add(step.projectId);
    load.set(key(step), (load.get(key(step)) ?? 0) + weight(step));
  }
  const ready = [];
  for (const step of queue) {
    if (step.status !== 'pending' || busy.has(step.projectId)) continue;
    if ((load.get(key(step)) ?? 0) + weight(step) > limit) {
      if (step.kind === 'cure') busy.add(step.projectId);
      continue;
    }
    busy.add(step.projectId);
    load.set(key(step), (load.get(key(step)) ?? 0) + weight(step));
    ready.push(step);
  }
  return ready;
}

/** Tokens réellement traités, sans les relectures du cache. Gemini ne les compte pas dans son total, les autres si. */
export function freshTokens(usage) {
  const n = (k) => Number(usage?.[k]) || 0;
  const total = n('totalTokens');
  const cached = n('cacheReadTokens');
  return total >= cached + n('inputTokens') + n('outputTokens') ? total - cached : total;
}

const SEVERITIES = ['critique', 'haute', 'moyenne', 'basse'];
/** Vrai si la Cure corrige ce défaut ; les moins graves que `min` restent dans leur issue. */
export const cureTreats = (c, min = 'moyenne') => SEVERITIES.indexOf(c?.gravite) <= SEVERITIES.indexOf(SEVERITIES.includes(min) ? min : 'moyenne');

/** Tokens encore disponibles pour la Cure d'un projet (`cap` = 0 : sans limite, rend Infinity). */
export function cureTokensLeft(queue, projectId, cap) {
  if (!(cap > 0)) return Infinity;
  const used = queue.filter((s) => s.kind === 'cure' && s.projectId === projectId)
    .reduce((n, s) => n + Object.values(s.tokenUsage ?? {}).reduce((m, u) => m + freshTokens(u), 0), 0);
  return Math.max(0, cap - used);
}

/** Part d'une étape : le reste est partagé avec les étapes à venir, pour que la première vague n'emporte pas tout. L'audit, qui lit tout le projet, peut en prendre la moitié. */
export function cureStepBudget(queue, step, left) {
  if (!Number.isFinite(left)) return left;
  if (step.args?.includes('audit')) return Math.max(1, Math.ceil(left / 2));
  // Une vague corrige plusieurs défauts avec relecture : elle pèse trois fois plus qu'une étape de tests renforcés.
  const weight = (s) => (s.args?.includes('filet') ? 1 : 3);
  const coming = queue.filter((s) => s !== step && s.kind === 'cure' && s.projectId === step.projectId && s.status === 'pending' && !s.sansIA)
    .reduce((n, s) => n + weight(s), 0);
  return Math.max(1, Math.ceil((left * weight(step)) / (coming + weight(step))));
}

/** Le résultat est écrit en début de ligne, à la toute fin : un extrait de test cité dans le journal n'en est pas un. */
export function finalResult(logText) {
  const last = [...String(logText).matchAll(/^=== Résultat : ([^\n=]+) ===[ \t\r]*$/gm)].at(-1);
  return last ? { outcome: last[1].trim(), rest: String(logText).slice(last.index + last[0].length) } : null;
}

export function parseStepOutcome(logText, exitCode, dryRun) {
  if (dryRun && exitCode === 0) return { outcome: 'simulation', detail: 'Simulation terminée' };
  const result = finalResult(logText);
  if (result) {
    const lines = result.rest
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !/^Journal\s*:/.test(l) && !/^Commit créé sur /.test(l));
    const detail = lines.find((l) => !/^(?:Deuxième échec d'affilée|Troisième coupure d'affilée)\b/i.test(l)) || lines[0] || '';
    return { outcome: result.outcome, detail };
  }
  if (/Aucune issue auto-improve à corriger/i.test(logText)) {
    return { outcome: 'rien à faire', detail: 'Aucune issue ouverte à traiter' };
  }
  const errMatch = logText.match(/Erreur\s*:\s*([^\n]+)/);
  if (errMatch) {
    return { outcome: exitCode === 0 ? 'terminé' : 'échec', detail: errMatch[1].trim() };
  }
  const firstLine = logText.trim().split('\n').find((l) => l.trim());
  return {
    outcome: exitCode === 0 ? 'terminé' : 'échec',
    detail: exitCode === 0 ? (firstLine || '') : (firstLine || `Code de sortie ${exitCode}`),
  };
}
