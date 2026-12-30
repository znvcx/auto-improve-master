import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Commandes } from '../src/commandes.mjs';
import { pageAvis } from '../src/pages.mjs';
import { sousTotal, total } from '../src/panier.mjs';

test('sous-total et total', () => {
  assert.equal(sousTotal([{ prix: 1000, quantite: 2 }]), 2000);
  assert.equal(total([{ prix: 10_000, quantite: 1 }], 10), 9000);
});

test('une commande ajoutée est relue', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'boutique-'));
  const commandes = new Commandes(path.join(dir, 'c.json'));
  const id = commandes.ajouter({ auteur: 'ana', date: '2026-01-02' });
  assert.equal(commandes.voir(id, 'ana').auteur, 'ana');
  fs.rmSync(dir, { recursive: true });
});

test('la page des avis cite l’auteur', () => {
  assert.match(pageAvis([{ auteur: 'Ana', texte: 'Bien' }]), /Ana/);
});
