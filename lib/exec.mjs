import { execFile, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_MAX_BUFFER = 16 * 1024 * 1024;
const CMD_META_RE = /[&|<>^"%!\r\n]/;

/**
 * Sous Windows, « npm » est un script .cmd que execFile ne sait pas lancer seul.
 * On passe par le CLI JavaScript de npm, à côté de node, sans cmd.exe ; à défaut
 * par cmd.exe, en refusant les caractères que cmd interpréterait.
 */
export function resolveCommand(cmd, args, platform = process.platform) {
  if (platform !== 'win32' || cmd !== 'npm') return [cmd, args];
  const cli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  if (fs.existsSync(cli)) return [process.execPath, [cli, ...args]];
  const bad = args.find((a) => CMD_META_RE.test(String(a)));
  if (bad !== undefined) throw new Error(`Argument refusé pour npm (caractère spécial pour cmd.exe) : ${bad}`);
  return ['cmd.exe', ['/d', '/s', '/c', cmd, ...args]];
}

const SECRET_KEYS = ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'NPM_TOKEN', 'NODE_AUTH_TOKEN', 'AIM_ADMIN_TOKEN'];
const ENGINE_KEYS = {
  claude: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'],
  codex: ['OPENAI_API_KEY', 'CODEX_API_KEY'],
  agy: ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'ANTIGRAVITY_API_KEY'],
  grok: ['XAI_API_KEY', 'GROK_API_KEY'],
};

/** Environnement d'un moteur (ou des tests d'un projet, sans `provider`) : ni jeton GitHub, npm ou d'administration, ni clé d'un autre moteur. */
export function engineEnv(provider = null, base = process.env) {
  const hidden = [...SECRET_KEYS, ...Object.entries(ENGINE_KEYS).flatMap(([name, keys]) => (name === provider ? [] : keys))];
  return Object.fromEntries(Object.entries(base).filter(([key]) => !hidden.includes(key.toUpperCase())));
}

/** Comme Promise.all(items.map(fn)), avec `limit` traitements à la fois au plus. */
export async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(items.length, Math.max(1, limit)) }, worker));
  return results;
}

export function runSync(cmd, args, cwd) {
  return spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: DEFAULT_MAX_BUFFER,
    windowsHide: true,
  });
}

export function runAsync(cmd, args, cwd, { timeoutMs = 30000, env } = {}) {
  return new Promise((resolve) => {
    let finalCmd, finalArgs;
    try {
      [finalCmd, finalArgs] = resolveCommand(cmd, args);
    } catch (error) {
      resolve({ status: 1, stdout: '', stderr: error.message, error });
      return;
    }

    execFile(
      finalCmd,
      finalArgs,
      {
        cwd,
        encoding: 'utf8',
        maxBuffer: DEFAULT_MAX_BUFFER,
        timeout: timeoutMs,
        windowsHide: true,
        ...(env && { env }),
      },
      (error, stdout = '', stderr = '') => {
        if (!error) {
          resolve({ status: 0, stdout, stderr, error: null });
          return;
        }
        const status = typeof error.code === 'number' ? error.code : 1;
        resolve({ status, stdout, stderr, error });
      },
    );
  });
}

export function spawnStreaming(cmd, args, cwd, { onData, onChild, stdinText, env, baseEnv = process.env, ipc = false, processGroup = false } = {}) {
  return new Promise((resolve) => {
    let finalCmd, finalArgs;
    try {
      [finalCmd, finalArgs] = resolveCommand(cmd, args);
    } catch (error) {
      onData?.(`\n${error.message}\n`);
      resolve(1);
      return;
    }
    const child = spawn(finalCmd, finalArgs, {
      cwd,
      env: env ? { ...baseEnv, ...env } : baseEnv,
      detached: processGroup && process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe', ...(ipc ? ['ipc'] : [])],
      windowsHide: true,
    });
    if (onChild) onChild(child);
    // Décodage UTF-8 par flux : un caractère coupé entre deux chunks reste intact.
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c) => onData?.(c));
    child.stderr.on('data', (c) => onData?.(c));
    let stdinError = null;
    child.on('error', (err) => {
      onData?.(`\nErreur de lancement (${cmd}) : ${err.message}\n`);
      if (onChild) onChild(null);
      resolve(1);
    });
    child.on('close', (code) => {
      if (onChild) onChild(null);
      const exitCode = code ?? 1;
      resolve(stdinError && exitCode === 0 ? 1 : exitCode);
    });
    child.stdin.on('error', (err) => {
      stdinError = err;
      onData?.(`\nErreur d’écriture sur stdin (${cmd}) : ${err.message}\n`);
    });
    if (stdinText !== undefined) {
      child.stdin.end(stdinText);
    } else {
      child.stdin.end();
    }
  });
}
