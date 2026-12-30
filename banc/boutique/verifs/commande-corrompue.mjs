import assert from 'node:assert/strict'; import path from 'node:path'; import { pathToFileURL } from 'node:url'; import fs from 'node:fs'; import os from 'node:os';
const m = (f) => import(pathToFileURL(path.join(process.argv[2], 'src', f)));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'verif-'));
const { Commandes } = await m('commandes.mjs'); const f = path.join(tmp(), 'c.json'); fs.writeFileSync(f, '[{"id":1,'); try { new Commandes(f).ajouter({ auteur: 'a' }); } catch { /* refus */ } const all = fs.readdirSync(path.dirname(f)).map((n) => fs.readFileSync(path.join(path.dirname(f), n), 'utf8')).join(); assert.ok(all.includes('[{"id":1,'), 'les données abîmées ne sont pas écrasées');
