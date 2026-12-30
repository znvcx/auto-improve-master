# Règles du projet pour les modèles d'IA

## Panneau de configuration dynamique (règle obligatoire)

Chaque fois que tu ajoutes une **nouvelle fonctionnalité**, un **comportement**, un **élément visuel/texte** ou **tout réglage qui peut raisonnablement être paramétré** (feature flag, seuil, délai, limite, intervalle, libellé, option par défaut, couleur, intégration, etc.), **tu dois l'exposer dans le panneau de configuration d'administration** afin qu'il soit pilotable en temps réel sans recompilation ni redémarrage :

1. **Déclarer le paramètre** dans le schéma unique `CONFIG_SCHEMA` de `lib/app-config.mjs` (section métier adaptée, `group`, `type`, `label`, `help`, `default`, contraintes de validation, `public: true|false`, `secret: true|false`).
2. **Lire la valeur dynamiquement** via `appConfig.get('cle')` côté serveur (`server.mjs`) et/ou via `applyPublicConfig(values)` côté client (`public/config-panel.js`), en conservant la valeur par défaut en repli.
3. **Protéger les secrets** : tout token, mot de passe ou clé API doit avoir `secret: true` et `public: false` (jamais exposé en clair au client ni dans les exports JSON).
4. **Couvrir par un test** dans `test/app-config.test.mjs` si la validation ou le comportement de config est modifié.

Seule exception : l'accord pour être compté (`lib/telemetry.mjs`, Menu › Participation). Il reste hors de `CONFIG_SCHEMA`, pour qu'un import ou une remise à zéro ne réponde jamais à la place de l'utilisateur.

Le panneau d'administration s'appuie automatiquement sur `CONFIG_SCHEMA` pour générer les contrôles, la recherche, la prévisualisation avant/après, l'historique d'audit et l'import/export JSON.

## Conventions générales

- Architecture sans dépendance (Node.js 22+ ESM + Vanilla JS/CSS), aucun build ni framework front.
- Garder les routes `/api/*` sûres (validation des entrées, en-têtes CSP, pas de script inline dans le HTML, échappement HTML dans `public/*.js`).
- Code, textes d'interface, commentaires et messages de commit en français.
- Vérifier les changements avec `node --test` et `node --check`.
