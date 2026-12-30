import assert from 'node:assert/strict'; import path from 'node:path'; import { pathToFileURL } from 'node:url'; import fs from 'node:fs'; import os from 'node:os';
const m = (f) => import(pathToFileURL(path.join(process.argv[2], 'src', f)));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'verif-'));
const { recommander, pageAvis } = await m('pages.mjs'); assert.deepEqual(recommander([1], [[1, 2], [2, 3], [1, 3]]), [2, 3]); assert.match(pageAvis([{ auteur: 'Ana', texte: 'Bien' }]), /Bien/);
