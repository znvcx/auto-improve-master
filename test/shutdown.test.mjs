import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import test from 'node:test';
import { cancelPcShutdown, schedulePcShutdown } from '../lib/shutdown.mjs';

test('arrêt du PC : planification, annulation et remontée des erreurs', (t) => {
  let resultat = { status: 0 };
  const commande = t.mock.method(childProcess, 'spawnSync', () => resultat);
  try {
    syncBuiltinESMExports();
    assert.deepEqual(schedulePcShutdown(), { ok: true, error: null });
    assert.deepEqual(cancelPcShutdown(), { ok: true, error: null });

    const appels = commande.mock.calls.map(({ arguments: args }) => args);
    if (process.platform === 'win32') {
      assert.deepEqual(appels, [
        [
          'shutdown',
          ['/s', '/t', '15', '/c', 'Auto-Improve Master : processus terminé, extinction du PC dans 15 secondes.'],
          { windowsHide: true, encoding: 'utf8' },
        ],
        ['shutdown', ['/a'], { windowsHide: true, encoding: 'utf8' }],
      ]);
    } else {
      assert.deepEqual(appels, [
        ['shutdown', ['-h', '+1'], { encoding: 'utf8' }],
        ['shutdown', ['-c'], { encoding: 'utf8' }],
      ]);
    }

    for (const action of [schedulePcShutdown, cancelPcShutdown]) {
      resultat = { status: null, error: new Error('Commande introuvable') };
      assert.deepEqual(action(), { ok: false, error: 'Commande introuvable' });

      resultat = { status: 1, stderr: 'Accès refusé\r\n' };
      assert.deepEqual(action(), { ok: false, error: 'Accès refusé' });

      resultat = { status: 1, stdout: 'Aucun arrêt en cours\r\n' };
      assert.deepEqual(action(), { ok: false, error: 'Aucun arrêt en cours' });

      resultat = { status: 2 };
      assert.deepEqual(action(), { ok: false, error: 'Code 2' });
    }
  } finally {
    commande.mock.restore();
    syncBuiltinESMExports();
  }
});
