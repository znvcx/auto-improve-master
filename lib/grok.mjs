// Grok Build, l'outil en ligne de commande de xAI : arguments, modèles et événements.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runAsync } from './exec.mjs';

const MODELS_CACHE_TTL_MS = 5 * 60_000;
const EFFORTS = { low: 'Low', medium: 'Medium', high: 'High' };

const withEfforts = (name) => Object.entries(EFFORTS).map(([effort, label]) => ({
  id: `${name}:${effort}`, label: `${name.replace(/^grok-/, 'Grok ')} (${label})`,
}));

export const FALLBACK_GROK_MODELS = ['grok-4.7', 'grok-4.6', 'grok-4.5', 'grok-4.3'].flatMap(withEfforts);

let cachedModels = null;
let cachedModelsAt = 0;

/** Dossier de Grok Build : réglages, connexion et programme. */
export const grokHome = () => process.env.GROK_HOME || path.join(os.homedir(), '.grok');

/** Chemin de Grok Build : son installeur n'est pas toujours dans le PATH du serveur. */
export function resolveGrokCommand() {
  const candidate = path.join(grokHome(), 'bin', process.platform === 'win32' ? 'grok.exe' : 'grok');
  return fs.existsSync(candidate) ? candidate : 'grok';
}

/**
 * Arguments de Grok sans interface. Il ne lit pas l'entrée standard : la consigne passe par un fichier.
 * Un modèle s'écrit « nom:effort ». Sans `allow`, seuls les outils de lecture existent ; avec, tout ce qui n'est
 * pas dans la liste est refusé. Le bac à sable n'existe pas sous Windows.
 */
export function grokArgs(modelId, promptFile, { allow = null, sandbox = true, platform = process.platform } = {}) {
  const [model, effort] = String(modelId).split(':');
  return [
    '--prompt-file', promptFile,
    '--output-format', 'streaming-json',
    '--model', model,
    ...(effort ? ['--effort', effort] : []),
    '--permission-mode', 'dontAsk',
    '--no-auto-update', '--no-subagents', '--disable-web-search',
    ...(allow ? allow.flatMap((rule) => ['--allow', rule]) : ['--tools', 'read_file,grep,list_dir']),
    ...(sandbox && platform !== 'win32' ? ['--sandbox', allow ? 'workspace' : 'read-only'] : []),
  ];
}

/** Écrit la consigne dans un fichier privé, le temps de `fn(fichier)`. */
export async function withPromptFile(prompt, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-grok-'));
  try {
    const file = path.join(dir, 'consigne.txt');
    fs.writeFileSync(file, prompt, { mode: 0o600 });
    return await fn(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

/** Modèles cités par `grok models`, un par effort pour ceux qui raisonnent. */
export function parseGrokModels(stdout) {
  const names = [...new Set(String(stdout || '').match(/\bgrok-[a-z0-9]+(?:[.-][a-z0-9]+)*/gi) || [])];
  return names.flatMap((name) => (/^grok-[4-9](\.\d+)?$/.test(name) ? withEfforts(name) : [{ id: name, label: name.replace(/^grok-/, 'Grok ') }]));
}

export async function getGrokModels({ force = false, ttlMs = MODELS_CACHE_TTL_MS, run = runAsync } = {}) {
  const now = Date.now();
  if (!force && cachedModels && now - cachedModelsAt < ttlMs) return cachedModels;
  const res = await run(resolveGrokCommand(), ['models'], os.tmpdir(), { timeoutMs: 12_000 });
  const models = res.status === 0 ? parseGrokModels(res.stdout) : [];
  // L'échec est gardé aussi : sans Grok installé, inutile de le relancer à chaque lecture.
  cachedModels = models.length ? models : FALLBACK_GROK_MODELS;
  cachedModelsAt = now;
  return cachedModels;
}

/** Grok Build ne publie pas son quota : il est dit inconnu, jamais estimé. */
export async function getGrokUsage() {
  return { available: false, unsupported: true, error: 'Grok ne communique pas son quota.', fetchedAt: new Date().toISOString() };
}
