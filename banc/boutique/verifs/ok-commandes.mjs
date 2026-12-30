import assert from 'node:assert/strict'; import path from 'node:path'; import { pathToFileURL } from 'node:url'; import fs from 'node:fs'; import os from 'node:os';
const m = (f) => import(pathToFileURL(path.join(process.argv[2], 'src', f)));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'verif-'));
const { Commandes, lireFacture } = await m('commandes.mjs'); const d = tmp(); const c = new Commandes(path.join(d, 'c.json')); const id = c.ajouter({ auteur: 'ana', date: '2026-01-02' }); assert.equal(c.voir(id, 'ana').auteur, 'ana'); assert.equal(c.entre('2026-01-01', '2026-01-03').length, 1); fs.writeFileSync(path.join(d, 'f.txt'), 'F'); assert.equal(String(lireFacture(d, 'f.txt')), 'F');
