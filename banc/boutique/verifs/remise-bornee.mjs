import assert from 'node:assert/strict'; import path from 'node:path'; import { pathToFileURL } from 'node:url'; import fs from 'node:fs'; import os from 'node:os';
const m = (f) => import(pathToFileURL(path.join(process.argv[2], 'src', f)));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'verif-'));
const { appliquerRemise } = await m('panier.mjs'); let v; try { v = appliquerRemise(1000, 150); } catch { process.exit(0); } assert.ok(v >= 0);
