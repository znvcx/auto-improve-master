import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Retourne la commande et les arguments natifs permettant d’ouvrir un dossier
 * dans l’explorateur de fichiers du système, sans passer par un shell.
 */
export function resolveOpenFolderCommand(dirPath, platform = process.platform) {
  if (platform === 'win32') return { cmd: 'explorer.exe', args: [dirPath] };
  if (platform === 'darwin') return { cmd: 'open', args: [dirPath] };
  return { cmd: 'xdg-open', args: [dirPath] };
}

function isValidLocalPath(dirPath, platform = process.platform) {
  if (typeof dirPath !== 'string' || !dirPath.trim() || dirPath.includes('\0')) return false;
  if (!path.isAbsolute(dirPath)) return false;
  if (platform === 'win32' && !/^[a-z]:[/\\]/i.test(dirPath)) return false;
  return true;
}

/**
 * Vérifie que le chemin pointe vers un dossier local existant puis l’ouvre
 * dans l’explorateur de fichiers natif.
 */
export async function openLocalFolder(dirPath, {
  platform = process.platform,
  spawnImpl = spawn,
  realpath = fs.promises.realpath,
  stat = fs.promises.stat,
} = {}) {
  if (!isValidLocalPath(dirPath, platform)) {
    const err = new Error('Le chemin du dossier local est invalide.');
    err.status = 400;
    throw err;
  }

  let realPath;
  try {
    realPath = await realpath(dirPath);
    const info = await stat(realPath);
    if (!info.isDirectory()) throw new Error('not-a-directory');
  } catch {
    const err = new Error('Le dossier local est introuvable ou inaccessible.');
    err.status = 400;
    throw err;
  }

  const { cmd, args } = resolveOpenFolderCommand(realPath, platform);
  await new Promise((resolve, reject) => {
    let settled = false;
    const child = spawnImpl(cmd, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    });
    const onError = (err) => {
      if (settled) return;
      settled = true;
      const wrapped = new Error(`Impossible d’ouvrir le dossier local (${err?.message || 'erreur système'}).`);
      wrapped.status = 502;
      reject(wrapped);
    };
    child.once('error', onError);
    // Sur Windows, explorer.exe peut renvoyer le code 1 même en cas d’ouverture réussie.
    // On détache le processus et on confirme dès le lancement sans erreur synchrone.
    queueMicrotask(() => {
      if (settled) return;
      settled = true;
      child.removeListener('error', onError);
      try { child.unref?.(); } catch { /* ignore */ }
      resolve();
    });
  });

  return { ok: true, path: realPath };
}
