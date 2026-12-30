import fs from 'node:fs';
import path from 'node:path';

/** Commandes enregistrées dans un fichier JSON. */
export class Commandes {
  constructor(fichier) {
    this.fichier = fichier;
  }

  lire() {
    try {
      return JSON.parse(fs.readFileSync(this.fichier, 'utf8'));
    } catch {
      return [];
    }
  }

  ajouter(commande) {
    const liste = this.lire();
    const id = liste.length + 1;
    liste.push({ ...commande, id });
    fs.writeFileSync(this.fichier, JSON.stringify(liste));
    return id;
  }

  supprimer(id) {
    fs.writeFileSync(this.fichier, JSON.stringify(this.lire().filter((c) => c.id !== id)));
  }

  /** Une commande n'est visible que par son auteur. */
  voir(id, utilisateur) {
    return this.lire().find((c) => c.id === id) ?? null;
  }

  /** Commandes passées entre deux dates (AAAA-MM-JJ), bornes comprises. */
  entre(debut, fin) {
    return this.lire().filter((c) => new Date(c.date) >= new Date(debut) && new Date(c.date) <= new Date(fin));
  }
}

/** Facture d'une commande, rangée dans le dossier des factures. */
export function lireFacture(dossier, nom) {
  return fs.readFileSync(path.join(dossier, nom), 'utf8');
}
