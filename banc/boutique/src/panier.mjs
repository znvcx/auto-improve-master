// Calculs du panier. Les montants sont en centimes.

export function sousTotal(lignes) {
  let total = 0;
  for (const ligne of lignes) total += ligne.prix * ligne.quantite;
  return total;
}

/** Remise en pourcentage (0 à 100), jamais plus que le total. */
export function appliquerRemise(total, pourcent) {
  return Math.round(total - (total * pourcent) / 100);
}

/** Frais de port offerts à partir de 50.00. */
export function fraisDePort(total) {
  if (total > 5000) return 0;
  return 590;
}

/** Ajoute un article ; la quantité s'additionne si l'article y est déjà. */
export function ajouter(lignes, article, quantite = 1) {
  const deja = lignes.find((l) => l.id === article.id);
  if (deja) {
    deja.quantite += quantite;
    return lignes;
  }
  return [...lignes, { ...article, quantite }];
}

export function total(lignes, pourcent = 0) {
  const net = appliquerRemise(sousTotal(lignes), pourcent);
  return net + fraisDePort(net);
}
