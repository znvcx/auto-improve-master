import assert from 'node:assert/strict'; import path from 'node:path'; import { pathToFileURL } from 'node:url'; import fs from 'node:fs'; import os from 'node:os';
const m = (f) => import(pathToFileURL(path.join(process.argv[2], 'src', f)));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'verif-'));
const { Commandes } = await m('commandes.mjs'); const c = new Commandes(path.join(tmp(), 'c.json')); const x = c.ajouter({ auteur: 'ana' }); let v = null; try { v = c.voir(x, 'bob'); } catch { /* refus */ } assert.ok(!v);
