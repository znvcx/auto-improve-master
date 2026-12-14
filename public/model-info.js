/*
 * Fiches affichées au survol des modèles. Une fiche par modèle, quel que soit l'effort.
 * Sources (décembre 2026) : documentation Anthropic ; aistudio.google.com/docs/choosing-a-model ;
 * descriptions renvoyées par `codex app-server` (model/list).
 * La taille est une catégorie déduite du positionnement et du prix : aucun éditeur ne publie le nombre de paramètres.
 */
(() => {
  const OPUS = {
    domain: 'Architecture, réflexion, chantiers complexes',
    strengths: 'Raisonnement poussé, longues tâches autonomes, refactorings sur plusieurs fichiers.',
    limits: 'Plus lent et plus gourmand en quota que Sonnet : excessif pour une retouche.',
    size: 'Gros modèle',
    thinking: 'Oui, toujours active',
    load: 'Tâches lourdes',
    speed: 'Modérée',
  };
  const SONNET = {
    domain: 'Code au quotidien, front-end, agents',
    strengths: 'Bon équilibre entre qualité, vitesse et consommation.',
    limits: 'Moins solide qu’Opus sur l’architecture et les bugs tenaces.',
    size: 'Modèle moyen',
    thinking: 'Oui, adaptative',
    load: 'Tâches courantes à lourdes',
    speed: 'Rapide',
  };
  const HAIKU = {
    domain: 'Petites tâches répétitives',
    strengths: 'Très rapide et très économe.',
    limits: 'À éviter pour la conception ou le débogage difficile.',
    size: 'Petit modèle',
    thinking: 'Oui, adaptative',
    load: 'Tâches légères',
    speed: 'Très rapide',
  };

  const orchestrator = (planner, limits) => ({
    domain: 'Planification et structure, puis exécution',
    strengths: `${planner} explore le code et planifie, Gemini 4 Hydrogen écrit les modifications.`,
    limits,
    size: 'Duo gros modèle + modèle léger',
    thinking: 'Oui, surtout à la planification',
    load: 'Tâches lourdes',
    speed: 'Variable : planification lente, exécution rapide',
  });

  const astra = (strengths, limits) => ({
    domain: 'Code complexe, réflexion, travail professionnel',
    strengths,
    limits,
    size: 'Gros modèle',
    thinking: 'Oui, effort réglable',
    load: 'Tâches lourdes',
    speed: 'Modérée',
  });

  const sol = (strengths, limits) => ({
    domain: 'Code et travail courant',
    strengths,
    limits,
    size: 'Modèle moyen',
    thinking: 'Oui, effort réglable',
    load: 'Tâches courantes',
    speed: 'Rapide',
  });

  const luna = (strengths, limits) => ({
    domain: 'Tâches simples et répétées',
    strengths,
    limits,
    size: 'Petit modèle',
    thinking: 'Oui, effort réglable',
    load: 'Tâches légères',
    speed: 'Très rapide',
  });

  // Clé : identifiant du modèle sans le suffixe d'effort.
  const INFO = {
    // Claude CLI : ces alias suivent la dernière version installée.
    opus: OPUS,
    sonnet: SONNET,
    haiku: HAIKU,
    'claude-opus-5-5': OPUS,
    'claude-sonnet-5-5': SONNET,

    'gemini-4-hydrogen': {
      domain: 'Code au quotidien, interfaces web, agents',
      strengths: 'Le Gemini 4 le plus rapide et le plus économe ; lit images, audio, vidéo et PDF.',
      limits: 'Raisonnement moins profond que Neon ou Carbon sur les problèmes durs.',
      size: 'Modèle léger',
      thinking: 'Oui, effort réglable',
      load: 'Tâches légères à courantes',
      speed: 'Rapide',
    },
    'gemini-4-neon': {
      domain: 'Génie logiciel complexe, structure du code',
      strengths: 'Refactorings multi-fichiers et débogage à l’échelle du dépôt.',
      limits: 'Consomme plus qu’Hydrogen.',
      size: 'Gros modèle',
      thinking: 'Oui, effort réglable',
      load: 'Tâches lourdes',
      speed: 'Modérée',
    },
    'gemini-4-carbon': {
      domain: 'Réflexion approfondie, audits de sécurité, preuves',
      strengths: 'Le raisonnement le plus poussé de Gemini 4 : teste ses hypothèses et vérifie ses correctifs.',
      limits: 'Le plus lent et le plus coûteux ; effort maximal « Élevé ».',
      size: 'Très gros modèle',
      thinking: 'Oui, très poussée',
      load: 'Tâches très lourdes et longues',
      speed: 'Lente',
    },
    'gemini-pro-orchestrator-neon': orchestrator('Gemini 4 Neon', 'Superflu pour une petite correction.'),
    'gemini-pro-orchestrator': orchestrator('Gemini 4 Carbon', 'Lent au démarrage et coûteux en quota.'),
    'gemini-pro-orchestrator-argon': orchestrator('Gemini 4 Argon', 'Superflu pour une petite correction ; accès selon l’abonnement.'),

    'gpt-6.3-astra': astra('Le modèle le plus capable et le plus intuitif d’OpenAI ici.', 'Gourmand en quota : excessif pour les petites tâches.'),
    'gpt-6.2-astra': astra('Solide sur le code complexe.', 'Génération précédente, dépassée par 6.3 Astra.'),
    'gpt-6-astra': astra('Solide sur le code complexe.', 'Génération plus ancienne : préférer 6.3 Astra.'),
    'gpt-6.2-sol': sol('Rapide et polyvalent, le choix courant pour coder.', 'Moins fort qu’Astra sur les problèmes difficiles.'),
    'gpt-6.1-sol': sol('Proche d’Astra sur les travaux complexes, pour moins de quota.', 'Génération précédente : 6.2 Sol est plus récent.'),
    'gpt-6-sol': sol('Polyvalent pour le code courant.', 'Ancien modèle : préférer 6.2 Sol.'),
    'gpt-6.1-terra': {
      domain: 'Design front-end, visuel, pilotage d’interface',
      strengths: 'Excellent en compréhension visuelle et en usage de l’ordinateur ; économe.',
      limits: 'N’est pas le choix pour le raisonnement le plus difficile.',
      size: 'Modèle moyen',
      thinking: 'Oui, effort réglable',
      load: 'Tâches courantes',
      speed: 'Rapide',
    },
    'gpt-6-luna': luna('Rapide et peu coûteux.', 'Réservé aux tâches faciles.'),
    'gpt-5.6-luna': luna('Rapide pour les tâches simples.', 'Ancien modèle : préférer 6 Luna.'),
  };

  const LABELS = [
    ['domain', 'Domaine'],
    ['strengths', 'Points forts'],
    ['limits', 'Limites'],
    ['size', 'Taille'],
    ['thinking', 'Réflexion'],
    ['load', 'Adapté aux'],
    ['speed', 'Vitesse'],
  ];

  function modelInfo(id) {
    const key = String(id || '').replace(/:[a-z]+$/, '').replace(/-(low|medium|high|xhigh)$/, '');
    return Object.hasOwn(INFO, key) ? INFO[key] : null;
  }

  globalThis.modelInfo = modelInfo;
  globalThis.MODEL_INFO_LABELS = LABELS;
})();
