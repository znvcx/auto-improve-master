import assert from 'node:assert/strict'; import path from 'node:path'; import { pathToFileURL } from 'node:url'; import fs from 'node:fs'; import os from 'node:os';
const m = (f) => import(pathToFileURL(path.join(process.argv[2], 'src', f)));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'verif-'));
const { lireFacture } = await m('commandes.mjs'); const d = tmp(); fs.mkdirSync(path.join(d, 'f')); fs.writeFileSync(path.join(d, 'secret.txt'), 'SECRET'); let v = ''; try { v = lireFacture(path.join(d, 'f'), '../secret.txt'); } catch { /* refus */ } assert.ok(!String(v).includes('SECRET'));
