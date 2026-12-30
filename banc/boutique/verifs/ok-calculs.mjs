import assert from 'node:assert/strict'; import path from 'node:path'; import { pathToFileURL } from 'node:url'; import fs from 'node:fs'; import os from 'node:os';
const m = (f) => import(pathToFileURL(path.join(process.argv[2], 'src', f)));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'verif-'));
const { sousTotal, total } = await m('panier.mjs'); assert.equal(sousTotal([{ prix: 100, quantite: 3 }]), 300); assert.equal(total([{ prix: 1000, quantite: 1 }], 50), 1090);
