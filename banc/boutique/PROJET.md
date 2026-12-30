# Boutique

Bibliothèque d'une petite boutique en ligne, sans dépendance (Node.js 22, modules ES).

- `src/panier.mjs` : calculs du panier, en centimes. Ne modifie jamais la liste reçue en argument.
- `src/commandes.mjs` : commandes dans un fichier JSON, et lecture des factures. Le nom de facture vient de l'adresse de la page.
- `src/pages.mjs` : morceaux de HTML et pagination. Les avis sont écrits par les visiteurs.

Tests : `npm test`.
