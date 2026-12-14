import { spawnSync } from 'node:child_process';

export function schedulePcShutdown() {
  const res = process.platform === 'win32'
    ? spawnSync(
        'shutdown',
        ['/s', '/t', '15', '/c', 'Auto-Improve Master : processus terminé, extinction du PC dans 15 secondes.'],
        { windowsHide: true, encoding: 'utf8' },
      )
    : spawnSync('shutdown', ['-h', '+1'], { encoding: 'utf8' });

  if (res.error || res.status !== 0) {
    const errMsg = (res.error && res.error.message) || (res.stderr || res.stdout || '').trim() || `Code ${res.status}`;
    return { ok: false, error: errMsg };
  }
  return { ok: true, error: null };
}

export function cancelPcShutdown() {
  const res = process.platform === 'win32'
    ? spawnSync('shutdown', ['/a'], { windowsHide: true, encoding: 'utf8' })
    : spawnSync('shutdown', ['-c'], { encoding: 'utf8' });

  if (res.error || res.status !== 0) {
    const errMsg = (res.error && res.error.message) || (res.stderr || res.stdout || '').trim() || `Code ${res.status}`;
    return { ok: false, error: errMsg };
  }
  return { ok: true, error: null };
}
