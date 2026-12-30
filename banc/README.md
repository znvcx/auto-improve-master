# Banc d'essai

Chaque dossier est un petit projet avec des défauts plantés exprès. `npm run banc` en fait une copie jetable, y lance une Cure, puis exécute des vérifications que l'IA ne voit jamais.

- `src/` : le code, avec ses défauts.
- `essais/` : les tests visibles du projet (copiés dans `test/`). Ils passent malgré les défauts.
- `verifs/` : une vérification par défaut, plus celles qui doivent rester vraies (`ok-*.mjs`). Jamais copiées avant la fin.

Pour ajouter un défaut : casse quelque chose dans `src/`, ajoute `verifs/<nom>.mjs` qui échoue tant que ce n'est pas corrigé (code de sortie différent de 0) et reçoit le dossier du projet en argument.
