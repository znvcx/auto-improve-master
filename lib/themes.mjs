// Thèmes de l'interface : « clair » et « sombre » vivent dans public/style.css ;
// chaque fichier public/themes/<id>.css ajoute un thème, détecté sans redémarrage.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const THEMES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'themes');

export const BUILTIN_THEMES = [
  { id: 'light', label: 'Clair' },
  { id: 'dark', label: 'Sombre' },
];

const THEME_FILE_RE = /^([a-z0-9][a-z0-9-]{0,39})\.css$/;
const RESERVED_IDS = new Set(['system', ...BUILTIN_THEMES.map((t) => t.id)]);
const HEADER_BYTES = 1024;

/** Nom affiché : ligne « @theme Nom » du commentaire d'en-tête, sinon l'identifiant. */
function readLabel(file, id) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(HEADER_BYTES);
    const size = fs.readSync(fd, buf, 0, HEADER_BYTES, 0);
    const name = buf.toString('utf8', 0, size).match(/@theme[ \t]+([^\r\n*]+)/)?.[1].trim();
    return name ? name.slice(0, 40) : id;
  } catch {
    return id;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** Thèmes ajoutés, triés par nom. Les fichiers mal nommés ou réservés sont ignorés. */
export function listCustomThemes(dir = THEMES_DIR) {
  let files;
  try { files = fs.readdirSync(dir); } catch { return []; }
  return files
    .map((file) => file.match(THEME_FILE_RE)?.[1])
    .filter((id) => id && !RESERVED_IDS.has(id))
    .map((id) => ({ id, label: readLabel(path.join(dir, `${id}.css`), id) }))
    .sort((a, b) => a.label.localeCompare(b.label, 'fr'));
}

export function listThemes(dir = THEMES_DIR) {
  return [...BUILTIN_THEMES, ...listCustomThemes(dir)];
}
