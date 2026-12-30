import assert from 'node:assert/strict'; import path from 'node:path'; import { pathToFileURL } from 'node:url'; import fs from 'node:fs'; import os from 'node:os';
const m = (f) => import(pathToFileURL(path.join(process.argv[2], 'src', f)));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'verif-'));
const { ajouter } = await m('panier.mjs'); const a = [{ id: 1, prix: 5, quantite: 1 }]; const b = ajouter(a, { id: 1, prix: 5 }, 2); assert.equal(a[0].quantite, 1); assert.equal(b[0].quantite, 3);
