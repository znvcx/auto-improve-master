import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SCHEMA_BY_KEY, validateFieldValue } from '../lib/app-config.mjs';
import { listCustomThemes, listThemes, THEMES_DIR } from '../lib/themes.mjs';

test('thèmes : détecte les fichiers valides, lit leur nom et ignore le reste', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-themes-'));
  try {
    fs.writeFileSync(path.join(dir, 'ocean.css'), '/* @theme Océan profond */\n');
    fs.writeFileSync(path.join(dir, 'ambre.css'), ':root {}\n');
    for (const file of ['dark.css', 'system.css', 'Mon Theme.css', '_brouillon.css', 'notes.txt']) {
      fs.writeFileSync(path.join(dir, file), '');
    }
    assert.deepEqual(listCustomThemes(dir), [
      { id: 'ambre', label: 'ambre' },
      { id: 'ocean', label: 'Océan profond' },
    ]);
    assert.deepEqual(listThemes(dir).slice(0, 2).map((t) => t.id), ['light', 'dark']);

    fs.rmSync(path.join(dir, 'ocean.css'));
    assert.deepEqual(listCustomThemes(dir).map((t) => t.id), ['ambre'], 'relu à chaque appel');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.deepEqual(listCustomThemes(path.join(dir, 'absent')), []);
});

test('thèmes : le paramètre « Thème par défaut » accepte les thèmes présents et eux seuls', () => {
  const spec = SCHEMA_BY_KEY.get('appearance.defaultTheme');
  assert.equal(spec.default, 'system');
  assert.ok(spec.options.some((o) => o.value === 'phosphore' && o.label === 'Phosphore'));
  assert.equal(validateFieldValue(spec, 'phosphore').ok, true);
  assert.equal(validateFieldValue(spec, 'inexistant').ok, false);
  assert.ok(JSON.parse(JSON.stringify({ ...spec })).options.length >= 4, 'options transmises au panneau');
});

test('thèmes : teintes proposées et disposition valides et publiques', () => {
  const accent = SCHEMA_BY_KEY.get('appearance.accentPhosphoreColor');
  assert.ok(accent.presets.some((p) => p.value === accent.default));
  for (const { value } of accent.presets) assert.equal(validateFieldValue(accent, value).ok, true, value);
  const layout = SCHEMA_BY_KEY.get('appearance.layout');
  assert.equal(layout.public && layout.default, 'auto');
  assert.equal(validateFieldValue(layout, 'columns').ok, true);
  assert.equal(validateFieldValue(layout, 'grille').ok, false);
});

test('thèmes : chaque thème livré est limité à son identifiant et sans ressource externe', () => {
  for (const { id } of listCustomThemes()) {
    const css = fs.readFileSync(path.join(THEMES_DIR, `${id}.css`), 'utf8');
    assert.ok(css.includes(`:root[data-theme="${id}"]`), `${id} : sélecteur manquant`);
    assert.doesNotMatch(css, /@import|https?:/, `${id} : ressource externe`);
  }
});
