# Auto-Improve Master (AIM)

**Tes projets s'améliorent pendant que tu fais autre chose.** Coche tes projets, choisis une IA (Claude, ChatGPT, Gemini ou Grok) et lance un cycle. AIM corrige un bug, ferme une faille, ajoute un test ou accélère une page, un petit changement à la fois. Tes propres tests vérifient chaque changement, et **rien n'est poussé sur GitHub sans ton accord**.

![L'écran de lancement : l'objectif, les projets et l'IA à gauche, le programme et les protections à droite](docs/cycle.webp)

*Captures faites avec des projets inventés.*

## Pourquoi tu vas l'aimer

- **Tes tokens ne se perdent plus.** Ton abonnement se remet à zéro, que tu l'aies utilisé ou non. AIM compare les tokens et le temps qu'il te reste, te conseille l'IA à utiliser et peut relancer un cycle avant la remise à zéro.
- **Quatre IA dans une seule page.** Claude, ChatGPT, Gemini et Grok se partagent le travail. L'une peut relire ce que l'autre a écrit avant le commit.
- **Une Cure pour un projet entier.** Audit complet, corrections des défauts les plus graves, tests renforcés, puis un bilan avant / après. [Voir comment](#la-cure).
- **Des corrections prouvées.** AIM demande un test qui échoue sans la correction et passe avec elle, et il le vérifie lui-même.
- **Des sous-agents spécialisés.** Sécurité, bugs, performance, interface, tests, documentation : chacun a sa mission, et ceux qui n'ont pas de sens pour ton projet sont ignorés.
- **Tes issues GitHub se corrigent d'un clic.** L'IA lit l'issue, corrige, teste et raconte ce qu'elle a fait. S'il lui manque une décision, elle te pose la question.
- **Tu gardes la main.** Un changement trop gros, qui casse un test ou qui touche un fichier protégé est annulé. Tu peux le relire dans « Correctifs refusés ».
- **Ta journée se termine en un bouton.** « Fin de journée » met à jour, vérifie, commite, pousse et déploie tous tes projets, dans le bon ordre, après t'avoir montré son plan.
- **Rien à installer en plus.** Aucune dépendance, aucun compte à créer, aucun serveur : la page tourne sur ton ordinateur.

| La carte d'un projet : ce qui a été tenté, réussi ou refusé | Une Cure en cours, dans le thème Phosphore |
| --- | --- |
| ![La carte des passes d'un projet, regroupées par sous-agent](docs/carte.webp) | ![Le suivi d'une Cure dans le thème Phosphore : les corrections menées en parallèle se séparent puis se rejoignent, comme des branches Git](docs/phosphore.webp) |

## Un gage de qualité

Faire un prototype avec une IA prend un week-end. Le rendre fiable, rapide et sûr demande un travail de fond, celui que personne ne voit et que beaucoup sautent.

J'ai une formation de développeur et une expérience professionnelle du métier. **Tous mes projets passent par AIM**, y compris AIM lui-même. Ses agents y reviennent en continu et cherchent ce qui peut être amélioré :

- **la sécurité** : entrées non vérifiées, droits d'accès, secrets, dépendances ;
- **le code** : bugs, doublons, code mort, lenteurs ;
- **la structure** : tests manquants, documentation qui ne correspond plus ;
- **l'usage** : accessibilité, messages d'erreur, parcours sur téléphone.

Une idée n'est retenue que si elle passe les vérifications du projet. Les autres sont annulées, et beaucoup de passages se terminent sans changement : c'est bon signe. Tu peux voir le résultat, avec les chiffres de chaque projet, sur [zrx.one](https://zrx.one).

AIM fabrique aussi une [vitrine publique de tes projets](#6-vitrine-facultatif), avec des captures à jour. La mienne est faite avec.

> **Positionnement — Maintenance en arrière-plan uniquement**
>
> Cet outil n'est **pas destiné au développement actif de nouvelles fonctionnalités** : le développement de nouvelles fonctionnalités ne doit pas passer par Auto-Improve Master.
> Il sert uniquement à la **maintenance en arrière-plan**, lorsque tu as été occupé ailleurs et qu'il te reste des tokens. Cela évite la perte de tokens inutilisés, permet de les réinvestir dans tes projets et d'améliorer passivement tes dépôts sur des tâches simples.

---

## Démarrage

### 1. Ce qu'il faut sur ton ordinateur

| Quoi | Pourquoi | Obligatoire ? |
|---|---|---|
| [Node.js](https://nodejs.org) 22 ou plus récent (version LTS) | fait tourner l'outil | oui |
| [git](https://git-scm.com/downloads), avec ton nom et ton e-mail configurés | chaque amélioration est un commit | oui |
| **Au moins une IA** parmi les quatre ci-dessous, connectée avec ton compte | c'est elle qui travaille | oui |
| [GitHub CLI](https://cli.github.com) (`gh`), connecté | issues, pull requests, idées, déploiement | conseillé |

Les IA, au choix :

| IA | Installation | Connexion (une seule fois) | Compte nécessaire |
|---|---|---|---|
| Claude | `npm install -g @anthropic-ai/claude-code` | lancer `claude`, suivre les instructions, quitter avec `/exit` | abonnement Claude (Pro ou Max), ou clé d'API |
| ChatGPT | `npm install -g @openai/codex` | `codex login` | abonnement ChatGPT, ou clé d'API |
| Gemini | Google Antigravity (fournit la commande `agy`) | lancer `agy` une fois | compte Google |
| Grok | Grok Build : `irm https://x.ai/cli/install.ps1 \| iex` (Windows) ou `curl -fsSL https://x.ai/cli/install.sh \| bash` | `grok login` | compte xAI, ou clé d'API |

> Grok ne communique pas son quota : sa carte l'indique, et le pilote ne peut ni le conseiller ni prévoir son épuisement. S'il s'arrête faute de quota, la passe est traitée comme pour les autres moteurs.

> Pas besoin de tout installer d'avance : l'assistant de configuration vérifie ton poste et t'indique, pour chaque élément manquant, la commande exacte à copier.

### 2. Récupérer et lancer l'outil

```bash
git clone https://github.com/znvcx/auto-improve-master.git
cd auto-improve-master
npm start
```

Aucune installation de paquets : l'outil n'a pas de dépendance. Ta page s'ouvre toute seule dans le navigateur (sinon : http://127.0.0.1:4100).

Sous Windows, tu peux ensuite simplement double-cliquer sur **`Auto-Improve Master.bat`**.

### 3. Suivre l'assistant

Au premier lancement, l'assistant **Configuration** s'ouvre de lui-même (il reste accessible en haut à droite) :

1. **Prérequis** : ce qui est prêt (✓), ce qui manque (✕) et la commande pour l'installer.
2. **Projets** : « Ajouter un projet ». Choisis le dossier avec « Parcourir… » ; l'outil devine les technologies et les tests, tu choisis **la branche sur laquelle il travaille**, tu relis, tu enregistres. Il commite lui-même ses fichiers dans ton projet.
3. **Clés et réglages** (facultatif) : clés d'API, jeton GitHub, port.
4. **Approuver chaque projet dans Claude Code** (si tu utilises Claude) : pour chaque projet ajouté, ouvre un terminal dans son dossier, lance `claude` une fois, accepte « faire confiance à ce dossier » (*Yes, I trust this folder*), puis quitte avec `/exit`. **Sans cette étape, Claude Code ignore les réglages du projet (`.claude/settings.json`) en mode automatique et des passes échouent.** L'assistant affiche un avertissement orange sur les projets concernés, et `npm run doctor` le signale aussi. Inutile avec Codex et Antigravity.
5. **Comment ça marche** : chaque option expliquée, et les messages d'erreur courants avec leur solution.

### 4. Premier cycle

L'écran de lancement pose trois questions, puis résume ta réponse en une phrase au-dessus du bouton **Lancer** :

- **Que veux-tu faire ?** Trois objectifs, décrits plus bas. Seuls les réglages utiles à l'objectif choisi restent visibles ; le reste est dans « Réglages détaillés ».
- **Sur quels projets ?** Chaque projet signale ce qui l'attend (commits à pousser, question de l'IA, correctif refusé). Clique sur le signal pour agir, ou sur « 2 issues » pour ouvrir la liste. Le menu « Agir sur les projets cochés » commite, pousse, déploie ou corrige les issues en une fois.
- **Avec quelle IA ?** L'IA conseillée est celle dont les tokens risquent le plus d'être perdus. « Relecture, répartition et pilote » contient la contre-expertise, le partage du travail entre plusieurs IA et la surveillance des quotas.

À droite, **Ce qui va se passer** montre le programme exact avant de lancer, étape par étape. Clique sur une étape pour en savoir plus. En dessous, « Ce qui protège ton code » donne l'état de chaque garde-fou ; clique sur l'un d'eux pour le régler. Pendant le cycle, ce panneau devient le suivi en direct.

**Tu cherches quelque chose ?** `Ctrl K` (`⌘ K` sur Mac) ouvre la recherche : actions, projets et réglages, avec l'explication de chacun.

| Objectif | Quand le choisir |
|---|---|
| **Entretien** | de petites améliorations régulières, un sous-agent à la fois |
| **Cure** | remettre un projet à niveau en une fois : audit, corrections par gravité, tests, bilan |
| **Issues** | corriger les issues GitHub ouvertes par AIM, la plus ancienne d'abord |

Pour commencer, garde **Entretien**, ferme l'assistant, puis :

1. coche ton projet ;
2. choisis une IA, garde **1 passe** et active **Simulation** (dans « Réglages détaillés ») : tu vois quel sous-agent serait appelé, sans rien modifier ;
3. décoche Simulation et lance. Le résultat s'affiche en direct à droite ;
4. relis le commit (`git log -p -1` dans ton projet), puis clique sur **Pousser** quand tu es d'accord.

**Reprendre dans l’outil natif.** Dans « Avec quelle IA ? », clique sur le terminal du moteur, choisis le dossier et confirme le mode. Sous Windows, une nouvelle fenêtre PowerShell reste ouverte après la sortie du moteur. Sur macOS et Linux, le dialogue fournit la commande à exécuter dans un terminal.

Claude et Antigravity peuvent activer le contrôle distant de leur session interactive. Claude exige un compte claude.ai éligible pour ce mode. Le contrôle distant expérimental de Codex démarre au premier plan et le projet se choisit dans le client distant. Grok n'a pas de contrôle distant. Les quatre moteurs proposent une session locale dans le dossier choisi. Ferme la session native avant de relancer un cycle dans le même espace de travail.

### 5. Fin de journée

Le bouton **Fin de journée**, en haut à droite, remet tous tes projets d'aplomb. Il commence par afficher ce qu'il va faire, projet par projet. Tu décoches ce que tu ne veux pas, puis tu cliques sur **Tout faire**. Pour chaque projet, toujours dans cet ordre :

1. récupérer les commits arrivés sur GitHub (avance rapide seulement) ;
2. mettre à jour le script d'amélioration, dans un commit séparé ;
3. commiter tes modifications avec le message que tu as choisi (la liste des fichiers est affichée ; décoche si ton travail n'est pas prêt) ;
4. lancer les vérifications du projet (lint, tests) : si l'une échoue, rien n'est poussé ni déployé ;
5. pousser sur ta branche de travail ;
6. mettre en production, si tu l'as coché. La case est cochée d'office quand un déploiement ou un push est prévu. AIM vérifie la branche distante après le push et indique dans le suivi pourquoi un déploiement est sauté. Pour une nouvelle publication YunoHost, la version est proposée et modifiable.

Un problème sur un projet n'arrête que ce projet. Le bouton ne force jamais rien : pas de push forcé ni de fusion, et pas de changement de branche. Si ta branche a divergé de GitHub ou si tu n'es pas sur la bonne branche, il te le dit et te laisse faire. Coche « Éteindre le PC à la fin » si tu pars.

### 6. Vitrine (facultatif)

**Vitrine**, dans le **Menu** en haut à droite, fabrique une page publique qui présente tes projets, avec des captures d'écran à jour. C'est un simple dossier de fichiers (HTML, CSS, images), sans serveur à installer.

1. **La page** : le nom du site, le titre et le dossier où l'écrire sur ton PC.
2. **Projets** : ajoute ceux que tu veux montrer. L'accroche est toujours visible ; l'explication s'affiche à côté de l'écran, ou s'ouvre avec « En savoir plus » sur téléphone. La « Signature des projets » ajoute les chiffres d'AIM, tenus à jour. Pour chacun, AIM peut photographier l'écran tout seul (il ouvre l'adresse dans un Chrome ou un Edge vierge, en version ordinateur et téléphone), ou garder une image que tu choisis.
3. **Mise en ligne** : ton serveur par SSH (YunoHost compris), un dépôt git (GitHub Pages, Netlify…), ta propre commande, ou rien si tu envoies le dossier toi-même.

Ensuite, quand un projet a changé, il est coché d'office : **Refaire les captures**, compare l'ancienne et la nouvelle, puis mets en ligne. Une capture n'est jamais publiée sans ton accord, et si elle échoue, l'ancienne reste en place.

Pour un écran derrière une connexion, décris les étapes, une par ligne, avec un **compte de démonstration** :

```
écrire E-mail = demo@exemple.org
écrire Mot de passe = demo
cliquer Se connecter
attendre Bienvenue
téléphone: aller /agenda
```

AIM n'écrit que `index.html` et `assets/`, et n'efface rien sur le serveur. Pour adapter le style, crée `assets/perso.css` dans le dossier du site. Pour mesurer l'audience (Matomo ou autre), crée `assets/suivi.js` : il est chargé juste avant `</head>`. Pour retirer cette entrée du menu : **Menu**, **Paramètres**, « Afficher la vitrine ».

---

## La Cure

La Cure s'adresse à un projet que tu veux rendre nettement plus solide en une fois. Coche-le, choisis **Cure**, fixe le nombre maximal de corrections et lance. AIM enchaîne :

1. **Épreuve du réel**, si le projet a une démonstration locale : AIM la lance, parcourt ses pages dans un navigateur, saisit des valeurs piégées et envoie des requêtes hostiles. Il relève les erreurs, les failles visibles et les pages lentes. Seule une adresse de ton ordinateur est acceptée, et les requêtes d'écriture du navigateur sont bloquées.
2. **Audit** : quatre auditeurs en lecture seule (sécurité, bugs, données, performance) travaillent en parallèle. Un contre-enquêteur essaie ensuite de réfuter chaque constat. Ce qui ne tient pas est écarté, les doublons sont retirés.
   Chaque défaut confirmé reçoit aussitôt une **issue GitHub**, corrigé ou non : rien n'est à chercher deux fois. Elle se ferme quand la correction est poussée. Les défauts mineurs ne sont pas corrigés par la Cure : le mode **Issues** s'en charge plus tard (réglage « Défauts corrigés par la Cure »). Dans un dépôt public, l'issue d'une faille ne donne qu'une référence ; le détail reste sur ton PC jusqu'à la correction.
3. **Mesure des tests** : AIM injecte de petits bugs dans une copie du projet et compte ceux que tes tests attrapent.
4. **Corrections**, des plus graves aux moins graves, chacune dans son commit avec sa preuve.
5. **Tests renforcés** : AIM lance toute la suite, repère le code que les tests n'exécutent jamais et découpe le projet en zones, des plus exposées aux moins exposées. À chaque étape, l'IA écrit les tests d'une zone. Un **examen caché** les note : AIM glisse dans la zone des bugs qu'il ne montre pas à l'IA, et refuse des tests qui n'en attrapent aucun de plus. Une zone déjà protégée est passée sans appeler l'IA. Les vrais bugs découverts en chemin deviennent des issues. Il y a six étapes au plus (réglage « Étapes de tests renforcés », jusqu'à 20). Le code exécuté se mesure en JavaScript lancé directement par Node ; ailleurs (PHP, Python, C#, Jest, Vitest), l'examen caché choisit seul.
6. **Nouvelle épreuve et bilan** : défauts corrigés, prouvés, restants, et part des bugs injectés attrapés avant et après, calculée sur les bugs que l'IA n'a pas vus. Cette note juge les tests du projet, dans le code JavaScript, PHP, Python et C# seulement. Les fichiers C# qui pilotent le matériel, Windows ou le réseau ne reçoivent jamais de bug ; `mutationExclure` en écarte d'autres. Si aucune vérification du projet ne lance de tests pour le code concerné, le bilan indique « non mesuré » et cite les tests que rien ne lance.

**Reprise.** Une Cure s'est arrêtée avant d'avoir tout corrigé ? Coche **Reprendre les défauts déjà trouvés** dans les Réglages détaillés : elle s'attaque directement aux défauts restants, sans refaire l'audit.

Le bilan s'ouvre depuis **Actions › Bilan de la Cure**. Il est aussi écrit dans `.auto-improve/cure-bilan.md`.

**Essaim.** Plusieurs corrections avancent en même temps, chacune dans une copie isolée du projet (un « worktree » Git). Elles sont ensuite intégrées une par une, et les vérifications sont relancées à chaque fois. Une correction qui ne peut pas être intégrée est gardée dans « Correctifs refusés », et son défaut reste à traiter. Un projet qui utilise les workspaces npm est corrigé un défaut à la fois.

**Tournoi.** Si plusieurs IA sont activées et qu'au moins deux agents travaillent, un défaut critique, ou qui a déjà résisté, est confié à deux ou trois d'entre elles pendant que les autres agents avancent sur les défauts suivants. Chaque solution doit passer les tests écrits par les autres. La meilleure est gardée. S'il reste des agents libres, ils prennent d'autres défauts des mêmes fichiers ; en cas de conflit, la correction est refaite sans compter d'essai.

Pour l'épreuve du réel, AIM reprend la démonstration réglée dans la [vitrine](#6-vitrine-facultatif). Sans vitrine, ajoute ceci au `scripts/auto-improve/config.json` du projet :

```json
"epreuve": { "commande": "npm run demo", "url": "http://localhost:3000/", "etapes": "" }
```

Utilise une démonstration avec des données fictives : la commande est lancée telle quelle, et les requêtes hostiles sont envoyées pour de vrai à cette adresse.

Une Cure consomme bien plus de tokens qu'une passe d'entretien. Commence par un seul projet.

## Le bilan d'AIM

**Menu › Bilan d'AIM** rassemble ce qui s'est passé dans tous tes projets : passes réussies, tokens perdus, résultats des Cures et, surtout, les **causes d'échec qui reviennent**. Ce comptage est fait sans IA.

Quand une même cause se répète (3 fois par défaut), AIM pose **une seule question** à l'IA à la fin du cycle : pourquoi, et que corriger dans AIM ? La réponse s'affiche dans le bilan, avec son niveau de confiance. Une proposition qui rendrait un contrôle moins sévère est signalée.

Rien n'est appliqué sans toi. Une fois la cause traitée, clique sur **Marquer comme réglé** : si elle se reproduit, elle revient d'elle-même dans la liste.

Réglages : Paramètres › « Auto-évaluation des échecs ».

## Thèmes

**Menu**, **Paramètres**, « Thème par défaut » : système, clair, sombre ou **Phosphore** (terminal rétrofuturiste : toute l'interface prend la teinte choisie dans « Couleur d'accent (thème Phosphore) »). Le bouton **Thème** du menu passe de l'un à l'autre.

Un grand écran en portrait empile les panneaux sur toute la largeur. Pour garder les colonnes : « Disposition », « Colonnes ».

Quatre réglages pour adapter l'écran à tes habitudes :

| Réglage | Effet |
|---|---|
| Détail des quotas | la jauge complète pour l'IA choisie seulement, ou pour toutes |
| Modèles visibles d’emblée | les autres s'affichent en un clic |
| Agrandir le suivi pendant un cycle | masque les choix de lancement tant que le cycle tourne |
| Déplier les issues et les PR | ouvre d'office la liste sous chaque projet |

Pour ajouter ton propre thème, dépose un fichier `public/themes/mon-theme.css` (minuscules, chiffres et tirets). Il apparaît dans la liste sans redémarrage :

```css
/* @theme Mon thème */
:root[data-theme="mon-theme"] {
  color-scheme: dark;
  --ground: #14100c;      /* fond de page */
  --surface: #1e1812;     /* panneaux */
  --sunken: #18130e;      /* zones en creux */
  --line: #3d3226;        /* bordures */
  --ink: #f3e9dc;         /* texte */
  --muted: #b3a28c;       /* texte secondaire */
  --accent: #ffb454;      /* actions et sélection */
  --accent-ink: #1e1200;  /* texte posé sur l'accent */
  --accent-soft: #3a2a14; /* fond d'un élément sélectionné */
}
```

Une variable absente garde sa valeur du thème clair : ajoute aussi `--ok`, `--warn`, `--bad` et `--time` pour un thème sombre. La liste complète est en haut de `public/style.css`, et `public/themes/phosphore.css` montre comment aller plus loin que les couleurs. Ton fichier n'empêche pas les mises à jour de l'outil.

## Ce que l'outil ajoute dans ton projet

| Fichier | Rôle | À commiter ? |
|---|---|---|
| `scripts/auto-improve/run.mjs` | le script qui pilote l'IA et vérifie son travail | oui (l'assistant le fait) |
| `scripts/auto-improve/config.json` | tes réglages : technologies, règles, vérifications, fichiers protégés, branche | oui |
| `scripts/auto-improve/tasks.json` | le catalogue des sous-agents, commun à tous les projets : il s’adapte tout seul (voir ci-dessous) | oui |
| `.auto-improve/` | état, journaux, correctifs refusés (ajouté au `.gitignore`) | non |

**Adaptation automatique.** À la première passe, l’outil détermine le type du projet (site statique, application avec serveur, bibliothèque…) et l’enregistre dans `.auto-improve/profile.json`. Les sous-agents sans objet sont ignorés, les autres reçoivent une précision adaptée. Le profil est refait quand la structure du projet change (nouveau dossier, type de fichier ou dépendance). Sans commande de vérification configurée, la syntaxe des fichiers JavaScript et PHP modifiés est tout de même contrôlée. Un ancien script de projet est mis à jour et commité seul avant la passe, si aucune modification n’est en cours. Ces deux automatismes se désactivent dans les réglages.

## Les garde-fous

- L'IA ne travaille que sur la **branche de travail** choisie, sur un projet sans modification en cours.
- Un changement trop gros, qui touche un **fichier protégé** ou qui fait échouer **tes vérifications** est entièrement annulé. Il reste consultable dans « Correctifs refusés ».
- **Projet déjà en échec** : les vérifications sont lancées avant l'IA, une fois par version du code. Si elles échouent, la passe sert d'abord à les réparer.
- **Preuve par le test** : pour un bug, une faille ou une lenteur, AIM retire la correction, relance le test et vérifie qu'il échoue. Le résultat est écrit dans le commit. En mode souple (par défaut), une correction sans preuve est redemandée une fois, puis acceptée avec une mention. En mode strict, elle est refusée.
- **Gardien des comportements** : pendant une Cure, une IA cherche ce que la correction aurait changé en dehors du défaut visé et l'écrit sous forme de test. AIM lance ce test sur l'ancien et le nouveau code. Si l'écart est réel, la correction est renvoyée à son auteur, puis refusée s'il persiste. Un écart mineur, comme un message ajouté, est noté dans le commit sans rien bloquer. Un écart indispensable doit être annoncé (« Changement voulu ») et il est écrit dans le commit. Le gardien ne voit que ce qu'il pense à tester : relis quand même les commits.
- **Tests affaiblis** : un changement qui supprime ou désactive un test est refusé.
- Option **Contre-expertise** : une seconde IA relit le changement avant le commit. Si elle le refuse (ou si tes vérifications échouent), l'auteur reprend son travail en connaissant la raison de chaque refus reçu (y compris lors des passes précédentes), deux fois au plus par défaut. Si le premier refus du relecteur arrive au dernier essai, il a droit à un essai de plus. Si elle l'accepte en signalant un petit problème, l'auteur le corrige aussitôt dans un second commit ; s'il n'y arrive pas, le problème devient une issue.
- **Moins d'essais perdus** : quand tes tests durent plus de 20 secondes, la relecture commence sans attendre leur fin, et les deux avis partent ensemble. Un test qui échoue puis réussit sans que rien ait changé n'accuse plus la correction : il reçoit sa propre issue.
- **Plafond de tokens** : une Cure s'arrête à 6 millions de tokens par projet (réglable), sans compter les relectures du cache, bien moins chères. Le budget est partagé entre les étapes, pour qu'une seule correction difficile n'emporte pas tout. L'étape en cours se termine, donc le total peut dépasser un peu le plafond, puis AIM fait le bilan.
- **Issues de confiance** : l'IA ne suit que les issues et les réponses des membres du dépôt, et les issues créées par AIM. Pour autoriser celle d'une autre personne, relis-la puis donne-lui le label `source:auto-improve` sur GitHub.
- **Ton travail pendant une passe** : si tu modifies un fichier pendant que l'IA travaille, il est sauvegardé dans `.auto-improve/sauvegardes/` avant tout retour arrière, et la commande pour le remettre s'affiche. Tes commits restent sur la branche.
- **IA isolée** : voir ci-dessous.
- Quota d'un moteur épuisé : la tâche est arrêtée **sans compter comme un échec**, et les étapes suivantes de ce moteur sont sautées au lieu d'échouer une à une. Le travail commencé est mis de côté : la passe suivante du même sous-agent le termine, sans tout refaire (réglage « Reprendre un travail coupé par le quota »). Un audit coupé après avoir écrit ses constats compte comme terminé.
- **Pousser** et **Fin de journée** envoient les commits locaux. Un déploiement GitHub Actions utilise le code déjà poussé. Une publication YunoHost ajoute le commit de version et son tag.

### Ce que chaque IA peut faire sur ton ordinateur

| IA | Fichiers modifiables | Commandes |
|---|---|---|
| **ChatGPT (Codex)** | le projet | dans son bac à sable, sans réseau |
| **Gemini (Antigravity)** | le projet et le dossier temporaire | dans le bac à sable du système : ni réseau, ni écriture ailleurs |
| **Claude** | le projet | une liste fermée (tests, lint, lecture) ; pas de bac à sable sous Windows |
| **Grok** | le projet et le dossier temporaire sous Linux et macOS ; sous Windows, rien ne l'empêche d'écrire ailleurs | la même liste fermée que Claude, sans recherche web ; bac à sable en plus sous Linux et macOS |

- Sous Windows, le bac à sable de Gemini demande Windows 11 24H2 à jour. Sans lui, ses commandes sont refusées et AIM lance les vérifications lui-même.
- Le moteur ne reçoit ni le jeton GitHub, ni celui de npm, ni les clés des autres IA. Il peut lire les fichiers du projet, y compris son `.env`.
- Un hook ou un réglage Git dangereux ajouté par l'IA est retiré et la passe annulée.
- **Limite à connaître** : AIM lance ensuite les tests du projet hors du bac à sable, y compris ceux que l'IA vient d'écrire. Pour un dépôt dont tu ne connais pas les auteurs, travaille dans une machine virtuelle.

## Tes données restent chez toi

Les réglages propres à ton poste ne sont **jamais commités** dans le dépôt de l'outil :

| Fichier | Contenu |
|---|---|
| `projects.json` | la liste de tes projets (modèle : `projects.example.json`) |
| `vitrine.json` | le contenu de ta vitrine, avec les étapes de capture en clair |
| `.env` | tes clés d'API et réglages (modèle : `.env.example`) |

Les clés ne sont jamais réaffichées dans l'interface (seulement leurs 4 derniers caractères). Le serveur n'écoute que ta machine (`127.0.0.1`).

Si d'autres personnes utilisent ton ordinateur, règle `AIM_ADMIN_TOKEN` dans `.env`, quitte AIM (**Menu › Quitter**), puis relance-le depuis le terminal avec `npm start` (**Redémarrer** garderait l'ancien jeton) : ce jeton est alors exigé pour agir (lancer, commiter, pousser, changer un réglage) et pour ouvrir la vitrine. Saisis-le dans **Menu › Paramètres** ; il est redemandé à chaque nouvel onglet.

Au premier lancement, AIM demande s'il peut te compter parmi ses utilisateurs. Sans ton accord, rien n'est envoyé. Avec, il envoie une fois par semaine au plus à [ping.zrx.one](https://ping.zrx.one/) son nom, sa version et un numéro tiré au hasard : ni tes projets, ni leur nombre, ni les IA que tu utilises. Le choix se change à tout moment dans **Menu › Participation** ; ton installation est alors retirée des chiffres.

## Questions fréquentes

**Puis-je utiliser cet outil pour développer de nouvelles fonctionnalités ?** Non. Auto-Improve Master n'est pas destiné au développement actif de nouvelles fonctionnalités, qui ne doit pas passer par cet outil. Il sert uniquement à la maintenance en arrière-plan lorsque tu as été occupé ailleurs et qu'il te reste des tokens : cela évite de les perdre, permet de les réinvestir dans tes projets et de les améliorer passivement sur des tâches simples.

**Combien ça coûte ?** L'outil est gratuit. L'IA utilise ton abonnement (son quota s'affiche dans « Avec quelle IA ? ») ou ta clé d'API, facturée à l'usage.

**Mon projet n'utilise pas `main`.** Choisis sa branche dans Configuration › Projets › Modifier. Tu peux aussi créer une branche dédiée (`git switch -c auto-improve`) pour relire les changements avant de les fusionner.

**J'ai installé un outil, mais il reste « non installé ».** Ferme l'outil (fenêtre du serveur, ou Ctrl+C) et relance-le : il ne voit les nouveaux programmes qu'au démarrage. Puis Configuration › Prérequis › « Revérifier ».

**Le port 4100 est déjà pris.** Dans le fichier `.env` à la racine de l'outil (crée-le si besoin), règle `PORT` sur un port libre, par exemple `PORT=4101`. Relance avec `npm start`, puis ouvre `http://127.0.0.1:4101` si tu as choisi ce port.

**Mon projet est en Python, Go, Rust, PHP…** Ça marche : l'assistant reconnaît `package.json`, `composer.json`, `pyproject.toml`, `Cargo.toml` et `go.mod`. Pour le reste, indique tes commandes de test à l'étape « Comment vérifier un changement ».

**macOS ou Linux ?** Oui : `npm start`. Sous macOS, le quota d'abonnement Claude peut ne pas s'afficher (identifiants dans le trousseau), les cycles fonctionnent quand même.

**Mes passes échouent avec Claude (« code 1 », « Ignoring … permissions.allow entries »).** Deux causes fréquentes. 1) Le dossier du projet n'a jamais été approuvé : lance `claude` une fois dedans et accepte la confiance. 2) Le quota (« You've hit your 5-hour limit ») est épuisé : l'outil le détecte, marque la passe « quota épuisé » et reprend la tâche au prochain cycle.

**Vérifier son poste en ligne de commande ?** `npm run doctor` affiche les mêmes contrôles que l'assistant.

## Mettre à jour l'outil

```bash
git pull
```

Puis relance. Si le script d'un projet est d'une ancienne version, Configuration › Projets affiche « Mettre à jour » à côté du projet.

## Pour les curieux : commandes

| Commande | Effet |
|---|---|
| `npm start` | lance l'interface |
| `npm run doctor` | vérifie le poste et les projets |
| `npm run add-project -- <chemin> [--branch nom]` | ajoute un projet sans passer par l'interface |
| `npm run sync-runners` | met à jour le script de tous les projets (`-- --check` pour comparer seulement) |
| `npm test` | tests de l'outil |
| `npm run banc` | mesure AIM sur un projet aux défauts connus (consomme des tokens) |
| `npm run evoluer` | cherche une meilleure consigne et la garde si le banc le confirme (consomme beaucoup de tokens) |

Dans un projet, la Cure se lance aussi à la main : `node scripts/auto-improve/run.mjs --cure audit`, puis `--cure suivant` (une correction), `--cure filet` et `--cure bilan`.

### Banc d'essai

`npm run banc` copie un petit projet aux douze défauts connus (`banc/boutique`) dans un dossier jetable, y lance une Cure, puis exécute des vérifications que l'IA ne voit pas. Il compte les défauts corrigés, ce qui a été cassé, les tokens et le temps. Tes projets ne sont pas touchés. Les résultats s'ajoutent à `.auto-improve/banc.jsonl`.

Options, après `--` : `--provider`, `--model`, `--review`, `--agents`, `--corrections`, `--garder` (conserve la copie). `banc/README.md` explique comment ajouter un défaut.

`npm run evoluer` mesure la consigne actuelle, demande à l'IA d'en proposer une autre et la mesure à son tour (deux essais chacune, réglable avec `--essais`). La nouvelle est adoptée si elle corrige plus de défauts sans casser davantage. Seule cette consigne change, jamais le code d'AIM ni ses garde-fous. Elle est gardée dans `.auto-improve/consigne.json` ; supprime ce fichier pour revenir au départ.

Dans `projects.json`, un projet peut aussi déclarer un déploiement : `deployType` vaut `none`, `github-workflow` (avec `workflow`) ou `yunohost` (avec `ynhAppName`, `ynhPath`, `ynhSshHost`, `ynhRepoUrl`, `githubRepo`, `ynhBranch`). L'assistant règle tout ça à l'étape « Déploiement ».

**Déployer en prod** compare la tête d’`origin` sur la branche de travail (`main` par défaut) au dernier commit confirmé pour la cible. Utilise **Pousser** pour les commits locaux et **Actualiser** après un push externe. Le motif et le SHA connu figurent dans **Détails**. AIM conserve ses confirmations dans le dossier `aim-deployments` des métadonnées Git locales. L’option d’administration **Exiger un nouveau commit pour déployer** est active par défaut. Le bouton **Déployer la sélection** permet de déployer à la suite tous les projets cochés, propres, sur leur branche de travail et éligibles (configurable via **Autoriser le déploiement groupé** et **Arrêter le déploiement groupé au premier échec**).

- **GitHub Actions** utilise le dernier succès du workflow sur cette branche comme référence initiale. AIM lit ensuite le SHA du run attribué au lancement et le conserve après sa réussite. Utilise une version de GitHub CLI qui rend l’URL du run. Sans cette URL, AIM affiche un résultat indéterminé et conserve la référence précédente. Le workflow reste responsable du code effectivement installé.
- **YunoHost** enregistre le SHA du tag applicatif dès la publication du paquet. En SSH, AIM cible la révision publiée du paquet et lit `current_revision` avec `sudo -n /usr/bin/yunohost app setting <app> current_revision` après la mise à jour. Un échec permet de reprendre l’installation du paquet publié si la branche applicative est toujours sur le même commit. Sans SSH, le suivi affiche « Publié, installation manuelle ».

## Référence des options

- **Page de nouveautés** : avec `"changelog": true` dans `scripts/auto-improve/config.json`, chaque commit automatique ajoute une phrase via `scripts/changelog.mjs` du projet.

- **Tokens face au temps** : dans « Avec quelle IA ? », chaque réserve affiche sur une même règle les tokens et le temps restants, avec leur rapport en grand (×3 : trois fois plus de tokens que de temps, donc à utiliser avant la remise à zéro). Les 7 jours passent en premier ; le chiffre, la période principale et le seuil d'alerte se règlent dans **Paramètres**.
- **IA conseillée** : dans « Avec quelle IA ? », l'IA qui a le plus de tokens restants sur la fenêtre de 7 jours, au regard du temps avant sa remise à zéro, avec un bouton pour la choisir.
- **Répartition** : ajoute au moins deux modèles (« Répartir ») et les étapes du cycle leur sont confiées à tour de rôle. Une étape reste traitée par un seul modèle.
- **Pilote par quota** (désactivé / suggère / automatique) : les moteurs sont utilisés jusqu'à 0 %. Un sous-agent coupé par le quota est refait avec un autre moteur. Quand un quota va être remis à zéro (dans l'heure pour 5 h, dans la journée pour 7 jours) avec des tokens restants, propose ou relance le dernier cycle, tant qu'il en consomme. Il n'agit que tant que le serveur tourne.
- **Durée du cycle** : nombre de passes fixe, ou tours successifs (une passe par projet, plus les issues ; les PR au premier tour) :
  - jusqu'à une date et heure : aucune étape n'est lancée après, et un quota vide est attendu s'il revient à temps ;
  - jusqu'à 0 % sur 5 heures ;
  - jusqu'à 0 % sur la semaine, en attendant chaque remise à zéro de la fenêtre de 5 heures.

  Un quota visé qui est remis à zéro avant d'être vide termine aussi le cycle, de même qu'un tour qui ne consomme aucun token. Le pilote par quota ne change pas de moteur pendant ces cycles.
- **Carte** : un clic sur le nom d’un projet ouvre en plein écran la carte de ses étapes et de leurs passes (réussite, échec, résumé, points à relever) d’après les 30 derniers cycles. Glisser, molette et pincement pour s’y déplacer.
- **Leçons** : les raisons des refus précédents sont rappelées à l'IA sur le même projet (`.auto-improve/lecons.json`).
- **Contagion** : un défaut prouvé par un test dans un projet est recherché dans les autres. Seuls le titre et le résumé du commit sont transmis, sans le nom du projet. Ces textes sont gardés dans `.auto-improve/motifs.json` de l'outil et arrivent dans la consigne envoyée à l'IA des autres projets. À désactiver si tes projets doivent rester étanches.
- **Repos** : un sous-agent qui ne trouve rien trois fois de suite laisse sa place aux autres pendant quelques tours.
- **Anti-doublons** : le moteur reçoit la liste des constats déjà signalés, et le catalogue passe au sous-agent suivant après deux échecs d'affilée.
- **Contre-expertise** (désactivée par défaut) : un autre moteur relit le diff avant le commit. Codex fonctionne très bien comme relecteur. En cas de refus ou de test en échec, les modifications sont **conservées sur place** dans le dépôt pour une réparation incrémentale rapide (au lieu de repartir de zéro), puis annulées seulement si l'échec persiste. Relecteur muet après deux essais : le changement est validé par tes vérifications seules, sauf en zone sensible (refusé).
- **Correction des issues (mode direct par défaut, pipeline optionnel)** : par défaut, l'interrupteur **Mode direct (sans pipeline)** est activé pour corriger chaque issue directement en une seule passe rapide (~2 min). Si tu décoches cette option pour un problème complexe et conséquent (ou passes `--pipeline` / `"issuePipeline": { "enabled": true }`), le **pipeline complet** s'active et publie un **commentaire lisible** à chaque étape :
  1. **Cadrage** : un « questionneur » (en lecture seule, de préférence le moteur de la contre-expertise, pour ne pas partager les mêmes angles morts) cherche *les bonnes questions à se poser*, sans y répondre. Aucune liste prédéfinie : il remet en cause le cadrage de l'issue (symptôme, cause supposée, solution imposée) et ne garde que les questions dont la réponse changerait l'action. Il estime aussi la taille et le risque.
  2. **Modèle** : la difficulté estimée choisit un palier (Claude : haiku, sonnet, opus ; Codex et Grok : effort bas, moyen, haut). Un modèle que tu as choisi à la main n'est jamais remplacé, il est seulement recommandé.
  3. **Enquête et plan** : un « enquêteur » répond aux questions dans le code (*répondu*, *hypothèse*, ou *décision humaine*), puis décide : corriger, déjà corrigé, doublon, ne pas faire, ou découper. Pour corriger, il écrit un plan, un test qui échoue d'abord pour un bug reproductible, et des critères d'acceptation.
  4. **Correction** avec ce dossier, puis les garde-fous habituels (vérifications, contre-expertise) et un commentaire de résultat.

  L'outil vise l'automatisation : par défaut, l'IA répond ou pose une hypothèse écrite dans le commentaire. Seule une décision qui change fortement le résultat, impossible à déduire du code, est posée à l'humain, une seule fois. L'issue reçoit alors le label `ai:needs-info` et est **mise de côté sans bloquer le cycle** ; elle est reprise dès que tu réponds en commentaire. Une issue sans objet (`ai:no-fix`) ou découpée (`ai:split`, avec des sous-issues créées) reste ouverte : c'est toi qui la fermes. Une issue triviale et claire saute l'enquête.

  **Tout se fait depuis l'interface** : dans la liste des issues d'un projet, **Dossier** ouvre le fil complet (description, cadrage, enquête, plan, questions, résultat, tes réponses). Une issue qui attend une décision porte la mention « Question en attente de ta réponse » et le bouton **Répondre** : une zone de réponse par question, avec « Prendre l'hypothèse » pour valider d'un clic ce que l'IA propose. **Envoyer** publie ta réponse en commentaire (avec ton compte `gh`) ; **Envoyer et corriger maintenant** relance aussitôt la correction. Aller sur GitHub reste possible, mais jamais nécessaire.

  Réglages dans `scripts/auto-improve/config.json` (tous facultatifs) :

  ```json
  "issuePipeline": { "interaction": "critical", "modelRouting": "auto", "models": { "claude": { "simple": "haiku", "moyenne": "sonnet", "difficile": "opus" } } }
  ```

  `interaction` : `critical` (défaut) ou `none` (aucune question, sauf risque élevé). `modelRouting` : `auto` (défaut) ou `suggest` (recommandation seulement). `"issuePipeline": false` revient à l'ancien comportement, tout comme `--no-pipeline` en ligne de commande. L'analyse est gardée dans `.auto-improve/issues/<n>.json` ; le journal d'historique note la taille, le risque, le palier et la décision de chaque issue.
- **Correctifs refusés** : conservés dans `<projet>/.auto-improve/patches` (20 au plus), à relire, retenter ou supprimer depuis l'interface.
- **Réglages de la Cure et des preuves** : tous dans **Menu › Paramètres**, groupe « Cure & preuves », pris en compte sans redémarrage.

  | Réglage | Par défaut |
  |---|---|
  | Objectif présélectionné | Entretien |
  | Corrections par Cure | 9 (1 à 30) |
  | Agents en parallèle sur un projet | 3 (1 à 6) |
  | Projets en parallèle par moteur | 2 (1 à 4) |
  | Plafond de tokens par Cure | 6 millions, hors cache (0 : sans limite) |
  | Reprendre une Cure sans nouvel audit | désactivé (se coche aussi au lancement) |
  | Gardien des comportements | pendant une Cure (ou désactivé, à chaque passe) |
  | Isoler Gemini | activé |
  | Attente d'une commande figée (Gemini) | 5 minutes (0 : jamais arrêté avant 45 minutes) |
  | Preuve par le test | souple (ou désactivée, stricte) |
  | Temps maximal de chaque mesure des tests | 480 s |
  | Bugs injectés par mesure | 60 |
  | Étapes de tests renforcés | 6 (1 à 20) |
  | Trouver seul le code sans tests | activé |
  | Bugs cachés par examen | 12 |
  | Arrêt d'un test bloqué (0 = jamais) | 120 s |
  | Accepter avec réserve | activé : un problème rare et sans gravité est noté et traité ensuite, la correction n'est pas perdue |
  | Épreuve du réel, tournoi, vérification avant la passe, leçons, contagion, repos, consigne du banc | activés |

  Un projet peut fixer ses propres valeurs dans son `config.json` : `preuve`, `baseline`, `lecons`, `repos`, `mutationSec`, `mutationMax`, `mutationExclure` (motifs de chemins), `reserves`, `gardien`, `isolation`, `attenteTachesMin`, `maxTokensPerRun` (au-delà, pas de nouvelle tentative dans la même passe). `testCible` donne la commande qui lance seulement certains tests, avec `{fichiers}` à la place de leur liste.
- **Coupure** : l'historique est écrit au fil du cycle ; Windows ne se met pas en veille automatiquement pendant l'exécution.

## Licence

MIT : tu peux utiliser, modifier et redistribuer l'outil librement. Voir [LICENSE](LICENSE). La police de la vitrine, Geologica, est sous [licence OFL](templates/vitrine/geologica-OFL.txt).
