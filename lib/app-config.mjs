// Schéma unique et typé de la configuration dynamique de l'application (runtime).
// Gère validation, valeurs par défaut de secours, persistance atomique,
// audit/historique des révisions, masquage des secrets et import/export JSON.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { listThemes } from './themes.mjs';

export const CONFIG_SCHEMA_VERSION = 1;
export const SECRET_MASK = '********';

export const CONFIG_SECTIONS = [
  {
    id: 'appearance',
    label: 'Apparence & Thème',
    description: 'Couleurs, thème par défaut, densité d’affichage et lisibilité de l’interface.',
    icon: '🎨',
  },
  {
    id: 'content',
    label: 'Contenus & Textes',
    description: 'Libellés principaux, messages d’état et bannière d’information.',
    icon: '✎',
  },
  {
    id: 'features',
    label: 'Fonctionnalités',
    description: 'Activation ou masquage dynamique des modules et options (Feature Flags).',
    icon: '⚑',
  },
  {
    id: 'behavior',
    label: 'Comportement & Règles',
    description: 'Valeurs initiales du formulaire de cycle, pilote par quota et moteurs actifs.',
    icon: '⚙',
  },
  {
    id: 'integrations',
    label: 'Intégrations & API',
    description: 'Hôtes autorisés, documentation externe et webhook de notification sécurisé.',
    icon: '🔌',
  },
  {
    id: 'performance',
    label: 'Performances',
    description: 'Fréquences de rafraîchissement, sauvegarde en arrière-plan et limites mémoire.',
    icon: '⚡',
  },
  {
    id: 'vitrine',
    label: 'Vitrine',
    description: 'Captures d’écran et mise en ligne de la page qui présente tes projets. Son contenu se règle dans « Vitrine », dans le menu.',
    icon: '▣',
  },
];

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const HOST_RE = /^(?:[a-zA-Z0-9-]+\.)*[a-zA-Z0-9-]+(?::\d{1,5})?$/;
const SAFE_URL_RE = /^https?:\/\/[^\s"'<>]+$/i;

/**
 * Définition unique de chaque paramètre.
 * Chaque entrée contient : key, section, group, type, label, help, default,
 * ainsi que les contraintes de validation (min/max/step/unit/options/maxLength/maxItems/secret/public).
 */
export const CONFIG_SCHEMA = [
  // ---- Apparence & Thème ----
  {
    key: 'appearance.defaultTheme',
    section: 'appearance',
    group: 'Thème et palette',
    type: 'select',
    label: 'Thème par défaut',
    help: 'L’enregistrer l’applique aussi à ce navigateur. Le bouton « Thème » du menu permet ensuite d’en changer. Pour ajouter un thème, dépose un fichier CSS dans public/themes/.',
    default: 'system',
    // Lu à chaque accès : un thème déposé dans public/themes/ apparaît sans redémarrage.
    get options() {
      return [
        { value: 'system', label: 'Système (auto)' },
        ...listThemes().map((t) => ({ value: t.id, label: t.label })),
      ];
    },
    public: true,
  },
  {
    key: 'appearance.accentColor',
    section: 'appearance',
    group: 'Thème et palette',
    type: 'color',
    label: 'Couleur d’accent (thème clair)',
    help: 'Couleur principale des boutons, focus et éléments sélectionnés en mode clair.',
    default: '#2f45d8',
    public: true,
  },
  {
    key: 'appearance.accentDarkColor',
    section: 'appearance',
    group: 'Thème et palette',
    type: 'color',
    label: 'Couleur d’accent (thème sombre)',
    help: 'Couleur principale des boutons, focus et éléments sélectionnés en mode sombre.',
    default: '#93a2ff',
    public: true,
  },
  {
    key: 'appearance.accentPhosphoreColor',
    section: 'appearance',
    group: 'Thème et palette',
    type: 'color',
    label: 'Couleur d’accent (thème Phosphore)',
    help: 'Couleur de la lumière du thème Phosphore : actions, sélection et cycle en cours. Toute l’interface prend cette teinte. Choisis une couleur claire, le texte posé dessus est noir.',
    default: '#46e0f5',
    presets: [
      { value: '#46e0f5', label: 'Cyan' },
      { value: '#7aa8ff', label: 'Bleu' },
      { value: '#ff9a3d', label: 'Ambre' },
      { value: '#b8f04a', label: 'Vert' },
      { value: '#c79bff', label: 'Violet' },
    ],
    public: true,
  },
  {
    key: 'appearance.layout',
    section: 'appearance',
    group: 'Mise en page',
    type: 'select',
    label: 'Disposition',
    help: 'En automatique, un grand écran en portrait empile les panneaux sur toute la largeur. « Colonnes » garde les colonnes côte à côte.',
    default: 'auto',
    options: [
      { value: 'auto', label: 'Automatique (selon l’écran)' },
      { value: 'columns', label: 'Colonnes' },
    ],
    public: true,
  },
  {
    key: 'appearance.density',
    section: 'appearance',
    group: 'Mise en page',
    type: 'select',
    label: 'Densité d’affichage',
    help: 'Ajuste les espacements internes des panneaux, cartes et contrôles.',
    default: 'normal',
    options: [
      { value: 'compact', label: 'Compacte' },
      { value: 'normal', label: 'Normale' },
      { value: 'comfortable', label: 'Confortable' },
    ],
    public: true,
  },
  {
    key: 'appearance.borderRadius',
    section: 'appearance',
    group: 'Mise en page',
    type: 'range',
    label: 'Rayon des bordures',
    help: 'Arrondi des boutons, cartes et champs de saisie (en pixels). Un thème ajouté peut imposer le sien.',
    default: 8,
    min: 0,
    max: 20,
    step: 1,
    unit: 'px',
    public: true,
  },
  {
    key: 'appearance.quotaMetric',
    section: 'appearance',
    group: 'Réserves des IA',
    type: 'select',
    label: 'Chiffre mis en avant',
    help: 'Compare les tokens restants au temps restant avant la remise à zéro. ×2 : deux fois plus de tokens que de temps. +40 points : par exemple 60 % de tokens pour 20 % de temps.',
    default: 'ratio',
    options: [
      { value: 'ratio', label: 'Rapport tokens / temps (×2,4)' },
      { value: 'gap', label: 'Écart en points (+40)' },
    ],
    public: true,
    secret: false,
  },
  {
    key: 'appearance.quotaMainWindow',
    section: 'appearance',
    group: 'Réserves des IA',
    type: 'select',
    label: 'Période principale',
    help: 'Période affichée en premier et en grand dans chaque réserve. Ne change pas l’IA conseillée, toujours calculée sur 7 jours.',
    default: 'week',
    options: [
      { value: 'week', label: '7 jours' },
      { value: 'short', label: '5 heures' },
    ],
    public: true,
    secret: false,
  },
  {
    key: 'appearance.quotaCards',
    section: 'appearance',
    group: 'Réserves des IA',
    type: 'select',
    label: 'Détail des quotas',
    help: 'Affiche les deux périodes de quota pour l’IA choisie seulement, ou pour toutes.',
    default: 'selected',
    options: [
      { value: 'selected', label: 'IA choisie seulement' },
      { value: 'all', label: 'Toutes les IA' },
    ],
    public: true,
    secret: false,
  },
  {
    key: 'appearance.modelsShown',
    section: 'appearance',
    group: 'Réserves des IA',
    type: 'range',
    label: 'Modèles visibles d’emblée',
    help: 'Les autres s’affichent en un clic. 0 : tous les modèles sont toujours visibles.',
    default: 4,
    min: 0,
    max: 20,
    step: 1,
    unit: 'modèles',
    public: true,
    secret: false,
  },
  {
    key: 'appearance.fontScale',
    section: 'appearance',
    group: 'Accessibilité',
    type: 'range',
    label: 'Échelle de police',
    help: 'Zoom global du texte de l’interface en pourcentage (100 % par défaut).',
    default: 100,
    min: 85,
    max: 125,
    step: 5,
    unit: '%',
    public: true,
  },
  {
    key: 'appearance.reduceMotion',
    section: 'appearance',
    group: 'Accessibilité',
    type: 'boolean',
    label: 'Réduire les animations',
    help: 'Désactive les transitions et animations visuelles non essentielles.',
    default: false,
    public: true,
  },

  // ---- Contenus & Textes ----
  {
    key: 'content.appTitle',
    section: 'content',
    group: 'Identité',
    type: 'text',
    label: 'Titre de la page (onglet navigateur)',
    help: 'Affiché dans l’onglet du navigateur et le titre du document.',
    default: 'Auto-Improve Master (AIM)',
    maxLength: 80,
    public: true,
  },
  {
    key: 'content.brandSuffix',
    section: 'content',
    group: 'Identité',
    type: 'text',
    label: 'Accent de marque en en-tête',
    help: 'Mot mis en évidence en couleur d’accent dans la barre supérieure.',
    default: 'Master',
    maxLength: 32,
    public: true,
  },
  {
    key: 'content.idleHeadline',
    section: 'content',
    group: 'Textes d’interface',
    type: 'text',
    label: 'Statut au repos',
    help: 'Libellé affiché dans le bandeau de statut lorsqu’aucun cycle ne tourne.',
    default: 'Prêt à lancer',
    maxLength: 60,
    public: true,
  },
  {
    key: 'content.modeEntretien',
    section: 'content',
    group: 'Écran de lancement',
    type: 'text',
    label: 'Nom de l’objectif « Entretien »',
    help: 'Libellé du bouton qui choisit l’entretien.',
    default: 'Entretien',
    minLength: 1,
    maxLength: 30,
    public: true,
    secret: false,
  },
  {
    key: 'content.modeCure',
    section: 'content',
    group: 'Écran de lancement',
    type: 'text',
    label: 'Nom de l’objectif « Cure »',
    help: 'Libellé du bouton qui choisit la Cure.',
    default: 'Cure',
    minLength: 1,
    maxLength: 30,
    public: true,
    secret: false,
  },
  {
    key: 'content.modeIssues',
    section: 'content',
    group: 'Écran de lancement',
    type: 'text',
    label: 'Nom de l’objectif « Issues »',
    help: 'Libellé du bouton qui choisit la correction des issues.',
    default: 'Issues',
    minLength: 1,
    maxLength: 30,
    public: true,
    secret: false,
  },
  {
    key: 'content.launchButtonLabel',
    section: 'content',
    group: 'Textes d’interface',
    type: 'text',
    label: 'Texte du bouton de lancement',
    help: 'Libellé principal du bouton de démarrage d’un cycle.',
    default: 'Lancer le cycle',
    maxLength: 48,
    public: true,
  },
  {
    key: 'content.deployButtonLabel',
    section: 'content',
    group: 'Textes d’interface',
    type: 'text',
    label: 'Texte du bouton de déploiement',
    help: 'Libellé du bouton affiché pour lancer le déploiement en production d’un projet configuré.',
    default: 'Déployer en prod',
    maxLength: 40,
    public: true,
  },
  {
    key: 'content.newProjectButtonLabel',
    section: 'content',
    group: 'Textes d’interface',
    type: 'text',
    label: 'Libellé du bouton nouveau projet',
    help: 'Texte affiché sur le bouton d’ajout direct d’un projet dans le panneau principal.',
    default: '+ Nouveau projet',
    minLength: 1,
    maxLength: 40,
    public: true,
  },
  {
    key: 'content.commitSelectedLabel',
    section: 'content', group: 'Tableau de bord', type: 'text',
    label: 'Bouton de commit des projets sélectionnés',
    help: 'Libellé du bouton de commit dans les actions groupées.',
    default: 'Commiter la sélection', minLength: 1, maxLength: 60, public: true, secret: false,
  },
  {
    key: 'content.pushSelectedLabel',
    section: 'content', group: 'Tableau de bord', type: 'text',
    label: 'Bouton de push des projets sélectionnés',
    help: 'Libellé du bouton de push dans les actions groupées.',
    default: 'Pousser la sélection', minLength: 1, maxLength: 60, public: true, secret: false,
  },
  {
    key: 'content.directIssueFixAll',
    section: 'content', group: 'Tableau de bord', type: 'text',
    label: 'Bouton de correction des projets sélectionnés',
    help: 'Libellé du bouton de correction directe dans les actions groupées.',
    default: 'Corriger les issues de la sélection', minLength: 1, maxLength: 60, public: true, secret: false,
  },
  {
    key: 'content.directIssueFixAllTooltip',
    section: 'content', group: 'Tableau de bord', type: 'text',
    label: 'Infobulle du bouton de correction des projets sélectionnés',
    help: 'Texte affiché au survol du bouton de correction directe dans les actions groupées.',
    default: 'Lancer la correction directe des issues GitHub ouvertes des projets cochés.',
    minLength: 1, maxLength: 240, public: true, secret: false,
  },
  {
    key: 'content.skipStepLabel',
    section: 'content', group: 'Tableau de bord', type: 'text',
    label: 'Bouton de passage à l’étape suivante',
    help: 'Libellé de l’action affichée sur une étape pouvant être interrompue.',
    default: 'Passer l’étape', minLength: 1, maxLength: 60, public: true, secret: false,
  },
  {
    key: 'content.reviewModelLabel',
    section: 'content', group: 'Tableau de bord', type: 'text',
    label: 'Libellé du modèle de contre-expertise',
    help: 'Nom du sélecteur de modèle de contre-expertise dans la section des modèles.',
    default: 'Modèle de contre-expertise', minLength: 1, maxLength: 60, public: true, secret: false,
  },
  {
    key: 'content.bypassPipelineLabel',
    section: 'content',
    group: 'Textes d’interface',
    type: 'text',
    label: 'Libellé du mode direct des issues',
    help: 'Texte de l’interrupteur permettant de corriger les issues en direct (sans pipeline cadrage + enquête).',
    default: 'Mode direct (sans pipeline)',
    minLength: 1,
    maxLength: 60,
    public: true,
  },
  {
    key: 'content.infoBannerText',
    section: 'content',
    group: 'Bannière globale',
    type: 'textarea',
    label: 'Message de bannière',
    help: 'Texte optionnel affiché en haut de l’application (laisser vide pour masquer).',
    default: '',
    maxLength: 300,
    placeholder: 'Ex. : Maintenance planifiée ce soir à 22 h…',
    public: true,
  },
  {
    key: 'content.infoBannerLevel',
    section: 'content',
    group: 'Bannière globale',
    type: 'select',
    label: 'Style de la bannière',
    help: 'Ton visuel appliqué au message de bannière global.',
    default: 'info',
    options: [
      { value: 'info', label: 'Information (accent)' },
      { value: 'ok', label: 'Confirmation (vert)' },
      { value: 'warn', label: 'Avertissement (ambre)' },
    ],
    public: true,
  },

  ...[
    ['Unknown', 'Vérification indisponible', 'Impossible de vérifier la branche distante ou le déploiement.'],
    ['StorageError', 'Historique indisponible', 'Impossible de lire l’historique du déploiement.'],
    ['PushFirst', 'Commits locaux', 'Pousse tes commits sur la branche de travail avant de déployer.'],
    ['SyncFirst', 'Branche à synchroniser', 'Synchronise la branche locale avec origin avant de publier le paquet.'],
    ['Current', 'Production à jour', 'Le dernier déploiement confirmé utilise déjà ce commit.'],
    ['Manual', 'Installation manuelle', 'Publié, installation manuelle.'],
    ['Retry', 'Installation à reprendre', 'Relancer l’installation du paquet YunoHost déjà publié ?'],
    ['New', 'Nouveau commit', 'Un nouveau commit distant est prêt à être déployé.'],
    ['First', 'Premier déploiement', 'Aucun déploiement confirmé pour cette cible.'],
    ['Unconfirmed', 'Résultat indéterminé', 'Impossible de confirmer le commit utilisé par le déploiement.'],
    ['GithubHelp', 'Aide GitHub Actions', 'Lance ton workflow GitHub Actions sur les commits déjà poussés.'],
  ].map(([key, label, defaultValue]) => ({
    key: 'content.deploy' + key,
    section: 'content',
    group: 'Déploiement',
    type: 'text',
    label,
    help: 'Texte affiché pendant la vérification ou le suivi du déploiement.',
    default: defaultValue,
    maxLength: 240,
    public: key === 'GithubHelp',
    secret: false,
  })),

  {
    key: 'content.modelResultsBadge',
    section: 'content',
    group: 'Résultats des modèles',
    type: 'select',
    label: 'Format de la note au survol du sélecteur',
    help: 'Affiche le pourcentage de travaux acceptés ou la note sur 100. Les nombres d’étapes figurent dans l’infobulle du modèle.',
    default: '{note} %',
    options: [
      { value: '{note} %', label: 'Pourcentage' },
      { value: '{note}/100', label: 'Note sur 100' },
    ],
    public: true,
    secret: false,
  },
  {
    key: 'content.modelResultsLabel',
    section: 'content',
    group: 'Résultats des modèles',
    type: 'text',
    label: 'Détail de la note au survol',
    help: 'Variables disponibles : {note} (sur 100), {tauxErreur} (en %, taux de refus), {total}, {succes} et {echecs}.',
    default: '{succes} acceptées · {echecs} refusées · {tauxErreur} % de refus',
    minLength: 1,
    maxLength: 160,
    public: true,
    secret: false,
  },
  {
    key: 'content.deploySelectedLabel',
    section: 'content',
    group: 'Déploiement',
    type: 'text',
    label: 'Libellé du bouton de déploiement groupé',
    help: 'Texte affiché sur le bouton permettant de déployer les projets sélectionnés les uns après les autres.',
    default: 'Déployer la sélection',
    minLength: 1,
    maxLength: 60,
    public: true,
    secret: false,
  },
  {
    key: 'content.batchIssueButtonLabel',
    section: 'content',
    group: 'Issues multi-projets',
    type: 'text',
    label: 'Libellé du bouton d’action groupée',
    help: 'Texte affiché sur le bouton permettant d’envoyer une même instruction à plusieurs projets via des issues GitHub.',
    default: 'Appliquer à la sélection',
    minLength: 1,
    maxLength: 60,
    public: true,
    secret: false,
  },
  {
    key: 'content.passesBadgeLabel',
    section: 'content',
    group: 'Statistiques des passes',
    type: 'text',
    label: 'Libellé du compteur de passes',
    help: 'Texte affiché sous le nombre total de passes sur chaque carte projet (au singulier sans « s » final pour 0 ou 1).',
    default: 'passes',
    minLength: 1,
    maxLength: 24,
    public: true,
    secret: false,
  },
  {
    key: 'content.mapButtonLabel',
    section: 'content',
    group: 'Affichage des projets',
    type: 'text',
    label: 'Libellé du bouton de la carte projet',
    help: 'Texte du bouton placé dans le menu d’un projet pour ouvrir sa carte interactive.',
    default: 'Voir la carte',
    minLength: 1,
    maxLength: 40,
    public: true,
    secret: false,
  },
  {
    key: 'content.projectActionsMenuLabel',
    section: 'content',
    group: 'Affichage des projets',
    type: 'text',
    label: 'Libellé du menu d’actions d’un projet',
    help: 'Texte affiché sur le bouton déroulant qui regroupe les options à droite de chaque projet.',
    default: 'Actions',
    minLength: 1,
    maxLength: 24,
    public: true,
    secret: false,
  },
  {
    key: 'content.openFolderButtonLabel',
    section: 'content',
    group: 'Affichage des projets',
    type: 'text',
    label: 'Libellé du bouton d’ouverture de dossier',
    help: 'Texte de l’action affichée dans le menu d’un projet pour ouvrir son dossier local.',
    default: 'Ouvrir le dossier',
    minLength: 1,
    maxLength: 40,
    public: true,
    secret: false,
  },
  // ---- Fonctionnalités / Feature Flags ----
  {
    key: 'features.allowBatchIssue',
    section: 'features',
    group: 'Issues multi-projets',
    type: 'boolean',
    label: 'Autoriser les demandes multi-projets',
    help: 'Affiche et autorise le bouton permettant de créer une même issue GitHub dans plusieurs projets sélectionnés et de lancer leur correction.',
    default: true,
    public: true,
    secret: false,
  },
  {
    key: 'features.batchIssueRunByDefault',
    section: 'features',
    group: 'Issues multi-projets',
    type: 'boolean',
    label: 'Lancer la correction après création des issues',
    help: 'Coche par défaut l’option qui met immédiatement en file les issues créées sur les projets sélectionnés.',
    default: true,
    public: true,
    secret: false,
  },
  {
    key: 'features.allowBatchDeploy',
    section: 'features',
    group: 'Déploiement',
    type: 'boolean',
    label: 'Autoriser le déploiement groupé',
    help: 'Affiche et autorise le bouton permettant de déployer plusieurs projets sélectionnés à la suite.',
    default: true,
    public: true,
    secret: false,
  },
  {
    key: 'features.stopBatchDeployOnFailure',
    section: 'features',
    group: 'Déploiement',
    type: 'boolean',
    label: 'Arrêter le déploiement groupé au premier échec',
    help: 'Interrompt la file des projets restants si l’un des déploiements échoue.',
    default: false,
    public: false,
    secret: false,
  },
  {
    key: 'features.requireNewDeployCommit',
    section: 'features',
    group: 'Déploiement',
    type: 'boolean',
    label: 'Exiger un nouveau commit pour déployer',
    help: 'Empêche de déployer un commit déjà confirmé ou de republier le même paquet YunoHost.',
    default: true,
    public: false,
    secret: false,
  },
  {
    key: 'features.showNativeTerminals',
    section: 'features',
    group: 'Modules de l’interface',
    type: 'boolean',
    label: 'Afficher les terminaux natifs',
    help: 'Affiche les boutons Claude, Gemini (AGY) et Codex dans le panneau moteur.',
    default: true,
    public: true,
  },
  {
    key: 'features.showModelResults',
    section: 'features',
    group: 'Modules de l’interface',
    type: 'boolean',
    label: 'Afficher les résultats des modèles',
    help: 'Affiche la note dans le sélecteur de modèles et le détail des verdicts au survol.',
    default: true,
    public: true,
    secret: false,
  },
  {
    key: 'features.showVitrine',
    section: 'features',
    group: 'Modules de l’interface',
    type: 'boolean',
    label: 'Afficher la vitrine',
    help: 'Affiche « Vitrine » dans le menu : une page publique qui présente tes projets, avec des captures à jour.',
    default: true,
    public: true,
  },
  {
    key: 'vitrine.browserPath',
    section: 'vitrine',
    group: 'Captures',
    type: 'text',
    label: 'Navigateur utilisé pour les captures',
    help: 'Chemin complet de Chrome, Edge ou Chromium. Vide : le premier trouvé sur ce poste.',
    default: '',
    maxLength: 400,
    public: false,
  },
  {
    key: 'vitrine.captureWidth',
    section: 'vitrine',
    group: 'Captures',
    type: 'range',
    label: 'Largeur du grand écran',
    help: 'Plus l’écran est large, plus la capture montre de contenu, en plus petit. Réglable aussi projet par projet.',
    default: 1280,
    min: 1000,
    max: 1920,
    step: 20,
    unit: 'px',
    public: false,
  },
  {
    key: 'vitrine.settleMs',
    section: 'vitrine',
    group: 'Captures',
    type: 'range',
    label: 'Attente avant la photo',
    help: 'Laisse finir les chargements et les animations une fois les étapes jouées.',
    default: 1500,
    min: 0,
    max: 10000,
    step: 250,
    unit: 'ms',
    public: false,
  },
  {
    key: 'vitrine.captureTimeoutSec',
    section: 'vitrine',
    group: 'Captures',
    type: 'range',
    label: 'Durée maximale d’une capture',
    help: 'Au-delà, la capture échoue et l’ancienne image reste en place.',
    default: 60,
    min: 10,
    max: 300,
    step: 10,
    unit: 's',
    public: false,
  },
  {
    key: 'vitrine.imageQuality',
    section: 'vitrine',
    group: 'Captures',
    type: 'range',
    label: 'Qualité des images',
    help: 'Compression WebP : une valeur plus basse donne une page plus légère.',
    default: 80,
    min: 40,
    max: 100,
    step: 5,
    unit: '%',
    public: false,
  },
  {
    key: 'vitrine.verifyOnline',
    section: 'vitrine',
    group: 'Mise en ligne',
    type: 'boolean',
    label: 'Vérifier la page après l’envoi',
    help: 'Relit l’adresse publique pour confirmer que la nouvelle version est bien en ligne.',
    default: true,
    public: false,
  },
  {
    key: 'features.showAboutLink',
    section: 'features',
    group: 'Modules de l’interface',
    type: 'boolean',
    label: 'Afficher le lien « À propos »',
    help: 'Contrôle la visibilité du lien vers la page d’information dans la barre supérieure.',
    default: true,
    public: true,
  },
  {
    key: 'features.showShutdownPcButton',
    section: 'features',
    group: 'Modules de l’interface',
    type: 'boolean',
    label: 'Afficher le bouton « Éteindre le PC »',
    help: 'Permet de masquer le bouton d’extinction système pour éviter tout clic accidentel.',
    default: true,
    public: true,
  },
  {
    key: 'features.showDeployButton',
    section: 'features',
    group: 'Modules de l’interface',
    type: 'boolean',
    label: 'Afficher les boutons « Déployer en prod »',
    help: 'Contrôle globalement la visibilité des boutons de déploiement pour les projets configurés.',
    default: true,
    public: true,
  },
  {
    key: 'features.showNewProjectButton',
    section: 'features',
    group: 'Modules de l’interface',
    type: 'boolean',
    label: 'Afficher le bouton « + Nouveau projet »',
    help: 'Affiche un accès direct pour créer un nouveau projet depuis le panneau principal sans passer par le menu.',
    default: true,
    public: true,
  },
  {
    key: 'features.allowSkipStep',
    section: 'features', group: 'Automatisation', type: 'boolean',
    label: 'Autoriser le passage à l’étape suivante',
    help: 'Permet d’interrompre une étape IA en cours et de poursuivre le cycle.',
    default: true, public: true, secret: false,
  },
  {
    key: 'features.allowDirectIssueFix',
    section: 'features', group: 'Automatisation', type: 'boolean',
    label: 'Autoriser les corrections directes',
    help: 'Rend disponibles les boutons de correction directe des issues GitHub.',
    default: true, public: true, secret: false,
  },
  {
    key: 'features.autoCheckUpdates',
    section: 'features',
    group: 'Automatisation',
    type: 'boolean',
    label: 'Vérification auto des mises à jour',
    help: 'Vérifie automatiquement la disponibilité d’une nouvelle version au chargement.',
    default: true,
    public: true,
  },
  {
    key: 'features.defaultRunIssues',
    section: 'features',
    group: 'Options par défaut des cycles',
    type: 'boolean',
    label: 'Corriger les issues par défaut',
    help: 'Pré-coche l’option « Corriger les issues » à l’ouverture du tableau de bord.',
    default: true,
    public: true,
  },
  {
    key: 'features.defaultRunPrs',
    section: 'features',
    group: 'Options par défaut des cycles',
    type: 'boolean',
    label: 'Analyser les PR par défaut',
    help: 'Pré-coche l’option « Analyser les PR » à l’ouverture du tableau de bord.',
    default: true,
    public: true,
  },
  {
    key: 'features.defaultReview',
    section: 'features',
    group: 'Options par défaut des cycles',
    type: 'boolean',
    label: 'Contre-expertise par défaut',
    help: 'Pré-coche la relecture croisée par un second moteur IA avant chaque commit.',
    default: false,
    public: true,
  },
  {
    key: 'features.defaultBypassPipeline',
    section: 'features',
    group: 'Options par défaut des cycles',
    type: 'boolean',
    label: 'Bypass du pipeline des issues par défaut (mode direct)',
    help: 'Activé par défaut : corrige les issues directement en une passe rapide (~2 min). Décoche dans le formulaire uniquement pour lancer le pipeline complet (cadrage + enquête + plan) sur un problème lourd.',
    default: true,
    public: true,
  },
  {
    key: 'features.defaultBalancePasses',
    section: 'features',
    group: 'Options par défaut des cycles',
    type: 'boolean',
    label: 'Équilibrer le nombre de passes par défaut',
    help: 'Pré-coche l’option qui attribue les passes en priorité aux projets qui en ont le moins jusqu’à ce que tous soient au même niveau.',
    default: false,
    public: true,
  },
  {
    key: 'features.collapseAdvancedOptions',
    section: 'features',
    group: 'Options par défaut des cycles',
    type: 'boolean',
    label: 'Replier les options avancées du cycle',
    help: 'Range les options secondaires (simulation, contre-expertise, veille, extinction) dans un bloc dépliable pour garder un formulaire plus épuré.',
    default: true,
    public: true,
  },
  {
    key: 'features.showStepSummary',
    section: 'features',
    group: 'Suivi et lisibilité',
    type: 'boolean',
    label: 'Afficher le résumé structuré des étapes',
    help: 'Présente clairement pour chaque étape : l’objectif initial, s’il a été atteint et la raison éventuelle dans le suivi, le journal et la carte.',
    default: true,
    public: true,
  },
  {
    key: 'features.showStepQuotaUsage',
    section: 'features',
    group: 'Suivi et lisibilité',
    type: 'boolean',
    label: 'Afficher les tokens et la part de quota par passe',
    help: 'Indique au terme de chaque passe le nombre de tokens utilisés et le pourcentage d’utilisation hebdomadaire et sur la période de 5 heures que cela a représenté.',
    default: true,
    public: true,
    secret: false,
  },
  {
    key: 'features.failureAnalysis',
    section: 'features',
    group: 'Suivi et lisibilité',
    type: 'boolean',
    label: 'Analyser automatiquement les échecs de passe',
    help: 'Après chaque échec de passe, demande à l’IA si l’échec est normal ou structurel / évitable et propose une piste de correction.',
    default: true,
    public: true,
    secret: false,
  },
  {
    key: 'features.showProjectPasses',
    section: 'features',
    group: 'Affichage des projets',
    type: 'boolean',
    label: 'Afficher le nombre de passes par projet',
    help: 'Affiche le compteur cumulatif de passes sur chaque carte projet ainsi que le panneau de statistiques détaillées dans « Détails ».',
    default: true,
    public: true,
    secret: false,
  },
  {
    key: 'features.showEvolutionChart',
    section: 'features',
    group: 'Affichage des projets',
    type: 'boolean',
    label: 'Afficher la courbe d’évolution du projet',
    help: 'Active le bouton « Évolution » et la fenêtre graphique présentant la courbe ascendante des améliorations et l’historique détaillé de chaque passe.',
    default: true,
    public: true,
    secret: false,
  },
  {
    key: 'features.showProjectTitleLink',
    section: 'features',
    group: 'Affichage des projets',
    type: 'boolean',
    label: 'Ouvrir l’URL au clic sur le titre du projet',
    help: 'Lorsque cette option est active, cliquer sur le nom d’un projet ouvre son URL (champ URL du projet, Vitrine ou dépôt GitHub en repli) dans un nouvel onglet.',
    default: true,
    public: true,
    secret: false,
  },
  {
    key: 'features.showOpenFolderButton',
    section: 'features',
    group: 'Affichage des projets',
    type: 'boolean',
    label: 'Afficher « Ouvrir le dossier »',
    help: 'Affiche l’action permettant d’ouvrir le dossier local de chaque projet dans l’explorateur de fichiers.',
    default: true,
    public: true,
    secret: false,
  },

  {
    key: 'features.commandPalette',
    section: 'features',
    group: 'Écran principal',
    type: 'boolean',
    label: 'Recherche universelle (Ctrl K)',
    help: 'Un champ qui trouve chaque action, projet et réglage, avec son explication.',
    default: true,
    public: true,
    secret: false,
  },
  {
    key: 'features.focusRun',
    section: 'features',
    group: 'Écran principal',
    type: 'boolean',
    label: 'Agrandir le suivi pendant un cycle',
    help: 'Pendant un cycle, les réglages de lancement s’effacent et le suivi prend la plus grande place.',
    default: true,
    public: true,
    secret: false,
  },
  {
    key: 'features.expandOpenItems',
    section: 'features',
    group: 'Écran principal',
    type: 'boolean',
    label: 'Déplier les issues et les PR',
    help: 'Affiche d’office la liste des issues et des PR sous chaque projet. Désactivé, elle s’ouvre en cliquant sur leur nombre.',
    default: false,
    public: true,
    secret: false,
  },
  {
    key: 'features.cure',
    section: 'features',
    group: 'Cure & preuves',
    type: 'boolean',
    label: 'Mode Cure',
    help: 'Propose l’objectif « Cure » : audit complet, corrections par gravité, tests renforcés et bilan avant/après.',
    default: true,
    public: true,
    secret: false,
  },
  {
    key: 'features.epreuve',
    section: 'features',
    group: 'Cure & preuves',
    type: 'boolean',
    label: 'Épreuve du réel pendant une Cure',
    help: 'Lance la démonstration locale du projet (celle de la Vitrine, ou « epreuve » dans son config.json), la parcourt et l’attaque sans modifier de données.',
    default: true,
    public: true,
    secret: false,
  },
  {
    key: 'features.cureReprise',
    section: 'features',
    group: 'Cure & preuves',
    type: 'boolean',
    label: 'Reprendre une Cure sans nouvel audit',
    help: 'Choix proposé par défaut dans l’écran de lancement : quand un projet a déjà des défauts à corriger, la Cure les traite sans refaire l’audit.',
    default: false,
    public: true,
    secret: false,
  },
  {
    key: 'features.issuesDeConfiance',
    section: 'features',
    group: 'Issues multi-projets',
    type: 'boolean',
    label: 'Issues de confiance seulement',
    help: 'L’IA ne traite que les issues et les réponses des membres du dépôt, et celles créées par AIM. Désactivé, n’importe quel inconnu peut écrire une consigne que l’IA suivra sur ton PC.',
    default: true,
    public: true,
    secret: false,
  },
  {
    key: 'features.tournoi',
    section: 'features',
    group: 'Cure & preuves',
    type: 'boolean',
    label: 'Tournoi entre moteurs',
    help: 'Un défaut critique, ou qui a déjà résisté, est confié à plusieurs moteurs ; chaque solution doit passer les tests des autres. Consomme davantage. Demande un essaim d’au moins 2 agents.',
    default: true,
    public: true,
    secret: false,
  },
  {
    key: 'features.cureIssues',
    section: 'features',
    group: 'Cure & preuves',
    type: 'boolean',
    label: 'Une issue pour chaque défaut de la Cure',
    help: 'Chaque défaut trouvé par l’audit reçoit une issue GitHub, qui se ferme quand sa correction est poussée. Rien n’est à chercher deux fois.',
    default: true,
    public: true,
    secret: false,
  },
  {
    key: 'features.securiteDiscrete',
    section: 'features',
    group: 'Cure & preuves',
    type: 'boolean',
    label: 'Ne pas publier le détail des failles',
    help: 'Dans un dépôt public, l’issue d’un défaut de sécurité ne donne qu’une référence. Le détail reste sur ce PC et AIM le retrouve pour le corriger. Désactivé : tout est publié, même avant la correction.',
    default: true,
    public: true,
    secret: false,
  },
  {
    key: 'features.reserves',
    section: 'features',
    group: 'Cure & preuves',
    type: 'boolean',
    label: 'Accepter avec réserve',
    help: 'Quand une correction réussit mais laisse un problème rare et sans gravité, le relecteur l’accepte et note ce problème, que la Cure traite ensuite. Désactivé : la correction entière est refusée.',
    default: true,
    public: true,
    secret: false,
  },
  {
    key: 'features.controleAvantPasse',
    section: 'features',
    group: 'Cure & preuves',
    type: 'boolean',
    label: 'Vérifier le projet avant la passe',
    help: 'Lance les vérifications avant l’IA, une fois par version du code. Si elles échouent déjà, la passe sert d’abord à les réparer.',
    default: true,
    public: true,
    secret: false,
  },
  {
    key: 'features.lecons',
    section: 'features',
    group: 'Cure & preuves',
    type: 'boolean',
    label: 'Leçons des refus',
    help: 'Rappelle à l’IA les motifs des refus précédents sur le même projet.',
    default: true,
    public: true,
    secret: false,
  },
  {
    key: 'features.contagion',
    section: 'features',
    group: 'Cure & preuves',
    type: 'boolean',
    label: 'Contagion entre projets',
    help: 'Un défaut prouvé par un test dans un projet est recherché dans les autres. Seuls le titre et le résumé du commit sont transmis, sans le nom du projet.',
    default: true,
    public: true,
    secret: false,
  },
  {
    key: 'features.reposSousAgents',
    section: 'features',
    group: 'Cure & preuves',
    type: 'boolean',
    label: 'Repos des sous-agents stériles',
    help: 'Un sous-agent qui ne trouve rien trois fois de suite laisse sa place aux autres pendant quelques tours.',
    default: true,
    public: true,
    secret: false,
  },
  {
    key: 'features.consigneEvoluee',
    section: 'features',
    group: 'Cure & preuves',
    type: 'boolean',
    label: 'Consigne issue du banc d’essai',
    help: 'Utilise la consigne de méthode retenue par « npm run evoluer », s’il y en a une.',
    default: true,
    public: true,
    secret: false,
  },

  {
    key: 'features.isolationGemini',
    section: 'features',
    group: 'Cure & preuves',
    type: 'boolean',
    label: 'Isoler Gemini',
    help: 'Ses commandes tournent dans le bac à sable du système : ni réseau, ni écriture hors du projet. Désactivé, Gemini travaille sans aucune restriction.',
    default: true,
    public: true,
    secret: false,
  },

  // ---- Comportement & Règles métier ----
  {
    key: 'behavior.defaultRunMode',
    section: 'behavior',
    group: 'Paramètres de cycle',
    type: 'select',
    label: 'Objectif par défaut',
    help: 'Objectif présélectionné sur l’écran de lancement.',
    default: 'entretien',
    options: [
      { value: 'entretien', label: 'Entretien' },
      { value: 'cure', label: 'Cure' },
      { value: 'issues', label: 'Issues' },
    ],
    public: true,
    secret: false,
  },
  {
    key: 'behavior.cureCorrections',
    section: 'behavior',
    group: 'Cure & preuves',
    type: 'range',
    label: 'Corrections par Cure',
    help: 'Nombre maximal de défauts corrigés par projet pendant une Cure.',
    default: 9,
    min: 1,
    max: 30,
    step: 1,
    unit: 'corrections',
    public: true,
    secret: false,
  },
  {
    key: 'behavior.cureGraviteMin',
    section: 'behavior',
    group: 'Cure & preuves',
    type: 'select',
    label: 'Défauts corrigés par la Cure',
    help: 'Les défauts moins graves ne sont pas corrigés par la Cure. Ils gardent leur issue, à traiter avec le mode Issues.',
    default: 'moyenne',
    options: [
      { value: 'basse', label: 'Tous, même mineurs' },
      { value: 'moyenne', label: 'Moyens, hauts et critiques' },
      { value: 'haute', label: 'Hauts et critiques' },
    ],
    public: true,
    secret: false,
  },
  {
    key: 'behavior.cureFilet',
    section: 'behavior',
    group: 'Cure & preuves',
    type: 'range',
    label: 'Étapes de tests renforcés',
    help: 'Nombre de zones du code que l’IA peut tester pendant une Cure, une par étape. AIM choisit les plus exposées. Plus il y en a, plus le projet est protégé et plus la Cure est longue. Les étapes inutiles se terminent aussitôt.',
    default: 6,
    min: 1,
    max: 20,
    step: 1,
    unit: 'étapes',
    public: true,
    secret: false,
  },
  {
    key: 'behavior.cureMaxTokens',
    section: 'behavior',
    group: 'Cure & preuves',
    type: 'range',
    label: 'Plafond de tokens par Cure',
    help: 'Par projet, sans compter les relectures du cache, bien moins chères. Chaque étape en reçoit une part. Une fois atteint, l’étape en cours se termine, puis AIM passe au bilan. 0 : sans limite.',
    default: 6,
    min: 0,
    max: 200,
    step: 1,
    unit: 'millions',
    public: true,
    secret: false,
  },
  {
    key: 'behavior.attenteTachesMin',
    section: 'behavior',
    group: 'Cure & preuves',
    type: 'range',
    label: 'Attente d’une commande figée (Gemini)',
    help: 'Quand Gemini a fini mais attend une commande sans plus rien écrire, AIM l’arrête après ce délai et vérifie son travail. 0 : attendre jusqu’au délai général de 45 minutes.',
    default: 5,
    min: 0,
    max: 40,
    step: 1,
    unit: 'minutes',
    public: true,
    secret: false,
  },
  {
    key: 'behavior.gardien',
    section: 'behavior',
    group: 'Cure & preuves',
    type: 'select',
    label: 'Gardien des comportements',
    help: 'Refuse une correction qui change autre chose que le défaut visé, test à l’appui. Ajoute un appel à l’IA par correction.',
    default: 'cure',
    options: [
      { value: 'off', label: 'Désactivé' },
      { value: 'cure', label: 'Pendant une Cure' },
      { value: 'toujours', label: 'À chaque passe' },
    ],
    public: true,
    secret: false,
  },
  {
    key: 'behavior.essaimAgents',
    section: 'behavior',
    group: 'Cure & preuves',
    type: 'range',
    label: 'Agents en parallèle sur un projet',
    help: 'Pendant une Cure, nombre de corrections menées en même temps dans des copies isolées (1 : une à la fois).',
    default: 3,
    min: 1,
    max: 6,
    step: 1,
    unit: 'agents',
    public: true,
    secret: false,
  },
  {
    key: 'behavior.engineConcurrency',
    section: 'behavior',
    group: 'Paramètres de cycle',
    type: 'range',
    label: 'Projets en parallèle par moteur',
    help: 'Nombre de projets qu’une même IA traite en même temps. Plus haut va plus vite, mais charge davantage le PC.',
    default: 2,
    min: 1,
    max: 4,
    step: 1,
    unit: 'projets',
    public: false,
    secret: false,
  },
  {
    key: 'behavior.preuve',
    section: 'behavior',
    group: 'Cure & preuves',
    type: 'select',
    label: 'Preuve par le test',
    help: 'Souple : un test qui échoue sans la correction est réclamé, puis la correction est acceptée avec une mention s’il reste impossible. Stricte : sans preuve, pas de commit.',
    default: 'souple',
    options: [
      { value: 'off', label: 'Désactivée' },
      { value: 'souple', label: 'Souple' },
      { value: 'stricte', label: 'Stricte' },
    ],
    public: true,
    secret: false,
  },
  {
    key: 'behavior.mutationBudgetSec',
    section: 'behavior',
    group: 'Cure & preuves',
    type: 'range',
    label: 'Temps de mesure du filet',
    help: 'Durée maximale de chaque mesure par bugs injectés (avant et après une Cure). Les projets dont les tests sont rapides finissent bien avant.',
    default: 480,
    min: 30,
    max: 1800,
    step: 30,
    unit: 's',
    public: false,
    secret: false,
  },
  {
    key: 'features.carteTests',
    section: 'features',
    group: 'Cure & preuves',
    type: 'boolean',
    label: 'Trouver seul le code sans tests',
    help: 'AIM lance les tests du projet, repère le code qu’ils n’exécutent jamais et fait tester les zones les plus exposées. Désactivé : l’IA reçoit seulement les bugs injectés passés inaperçus.',
    default: true,
    public: false,
    secret: false,
  },
  {
    key: 'behavior.testBloqueSec',
    section: 'behavior',
    group: 'Cure & preuves',
    type: 'range',
    label: 'Arrêt d’un test bloqué (secondes)',
    help: 'Un fichier de test qui ne finit jamais est arrêté après ce délai, et la suite continue. Une suite lente garde toujours au moins deux fois sa durée habituelle. 0 désactive cet arrêt. Projets testés avec Node seulement.',
    default: 120,
    min: 0,
    max: 600,
    step: 10,
    unit: 's',
    public: false,
    secret: false,
  },
  {
    key: 'behavior.examenBugs',
    section: 'behavior',
    group: 'Cure & preuves',
    type: 'range',
    label: 'Bugs cachés par examen',
    help: 'Nombre de bugs glissés dans une zone, sans les montrer à l’IA, pour vérifier que ses nouveaux tests servent à quelque chose.',
    default: 12,
    min: 4,
    max: 40,
    step: 1,
    unit: 'bugs',
    public: false,
    secret: false,
  },
  {
    key: 'behavior.mutationMax',
    section: 'behavior',
    group: 'Cure & preuves',
    type: 'range',
    label: 'Bugs injectés par mesure',
    help: 'Nombre maximal de bugs glissés exprès pour noter les tests. La moitié n’est jamais montrée à l’IA et sert à la note.',
    default: 60,
    min: 10,
    max: 200,
    step: 10,
    unit: 'bugs',
    public: false,
    secret: false,
  },
  {
    key: 'behavior.defaultCatalogIterations',
    section: 'behavior',
    group: 'Paramètres de cycle',
    type: 'range',
    label: 'Passes d’amélioration par défaut',
    help: 'Nombre initial de passes par projet dans le formulaire de lancement.',
    default: 1,
    min: 0,
    max: 20,
    step: 1,
    unit: 'passes',
    public: true,
  },
  {
    key: 'behavior.defaultMaxIssues',
    section: 'behavior',
    group: 'Paramètres de cycle',
    type: 'range',
    label: 'Issues max par projet par défaut',
    help: 'Limite initiale du nombre d’issues traitées par projet lors d’un cycle.',
    default: 2,
    min: 1,
    max: 10,
    step: 1,
    unit: 'issues',
    public: true,
  },
  {
    key: 'behavior.keepWorktreeOnRetry',
    section: 'behavior',
    group: 'Exécution & garde-fous IA',
    type: 'boolean',
    label: 'Réparation incrémentale sur place',
    help: 'En cas d’échec d’un test, de dépassement de taille ou de rejet à la relecture, conserve les fichiers modifiés dans le dépôt pour une réparation rapide au lieu de tout effacer (git reset --hard) entre deux essais.',
    default: true,
    public: false,
  },
  {
    key: 'behavior.maxRetryAttempts',
    section: 'behavior',
    group: 'Exécution & garde-fous IA',
    type: 'range',
    label: 'Tentatives de réparation après refus',
    help: 'Nombre maximal de passes de réparation rapide accordées à l’IA après un test en échec ou un refus de relecture avant retour arrière complet.',
    default: 2,
    min: 0,
    max: 4,
    step: 1,
    unit: 'essais',
    public: false,
  },
  {
    key: 'features.testsInstables',
    section: 'features',
    group: 'Exécution & garde-fous IA',
    type: 'boolean',
    label: 'Repérer les tests instables',
    help: 'Un test en échec est relancé seul, puis avec toute la suite. S’il réussit sans que rien ait changé, la correction continue et le test reçoit son issue.',
    default: true,
    public: false,
    secret: false,
  },
  {
    key: 'features.essaiApresRelecture',
    section: 'features',
    group: 'Exécution & garde-fous IA',
    type: 'boolean',
    label: 'Laisser l’IA répondre au relecteur',
    help: 'Si le premier refus du relecteur arrive au dernier essai, l’IA a droit à un essai de plus. Sans cela, tout son travail est jeté.',
    default: true,
    public: false,
    secret: false,
  },
  {
    key: 'features.retoucheReserves',
    section: 'features',
    group: 'Exécution & garde-fous IA',
    type: 'boolean',
    label: 'Corriger tout de suite les petites remarques du relecteur',
    help: 'Quand le relecteur accepte un changement en signalant un petit problème, l’IA le corrige juste après, dans un commit à part. Si elle n’y arrive pas, le problème devient une issue.',
    default: true,
    public: false,
    secret: false,
  },
  {
    key: 'features.repriseApresQuota',
    section: 'features',
    group: 'Exécution & garde-fous IA',
    type: 'boolean',
    label: 'Reprendre un travail coupé par le quota',
    help: 'Quand une IA n’a plus de quota en pleine correction, son travail est mis de côté. La passe suivante du même sous-agent le termine au lieu de tout refaire.',
    default: true,
    public: false,
    secret: false,
  },
  {
    key: 'behavior.relecturePendantTestsSec',
    section: 'behavior',
    group: 'Exécution & garde-fous IA',
    type: 'range',
    label: 'Relecture sans attendre la fin des tests',
    help: 'Si les tests durent plus longtemps que ce délai, la relecture commence en même temps. Les deux avis partent ensemble vers l’IA. 0 : toujours l’un après l’autre.',
    default: 20,
    min: 0,
    max: 300,
    step: 5,
    unit: 's',
    public: false,
    secret: false,
  },
  {
    key: 'behavior.maxChangedLines',
    section: 'behavior',
    group: 'Exécution & garde-fous IA',
    type: 'range',
    label: 'Plafond de lignes modifiées (catalogue)',
    help: 'Nombre maximal de lignes modifiées lors d’une passe d’auto-amélioration (0 = sans limite ; jamais appliqué aux issues).',
    default: 1200,
    min: 0,
    max: 10000,
    step: 100,
    unit: 'lignes',
    public: false,
  },
  {
    key: 'behavior.maxChangedFiles',
    section: 'behavior',
    group: 'Exécution & garde-fous IA',
    type: 'range',
    label: 'Plafond de fichiers modifiés (catalogue)',
    help: 'Nombre maximal de fichiers touchés lors d’une passe d’auto-amélioration (0 = sans limite ; jamais appliqué aux issues).',
    default: 40,
    min: 0,
    max: 200,
    step: 5,
    unit: 'fichiers',
    public: false,
  },
  {
    key: 'behavior.projectProfiling',
    section: 'behavior',
    group: 'Exécution & garde-fous IA',
    type: 'boolean',
    label: 'Adapter le catalogue au type de projet',
    help: 'La première passe détermine le type de projet (puis à chaque changement de structure) : les sous-agents sans objet sont ignorés et les autres précisés.',
    default: true,
    public: false,
  },
  {
    key: 'behavior.runnerAutoUpdate',
    section: 'behavior',
    group: 'Exécution & garde-fous IA',
    type: 'boolean',
    label: 'Mettre à jour le script des projets',
    help: 'Avant une passe, remplace un ancien scripts/auto-improve/run.mjs par le modèle actuel et commite ce seul fichier, si le projet n’a aucune modification en cours. Les retouches faites à la main dans ce script restent dans l’historique git.',
    default: true,
    public: false,
  },
  {
    key: 'behavior.strictReview',
    section: 'behavior',
    group: 'Exécution & garde-fous IA',
    type: 'boolean',
    label: 'Contre-expertise stricte',
    help: 'Désactivé par défaut : la contre-expertise ne rejette que les bugs avérés, régressions ou failles de sécurité (jamais pour périmètre partiel, style ou erreur du bac à sable en lecture seule).',
    default: false,
    public: false,
  },
  {
    key: 'behavior.batchIssueLabel',
    section: 'behavior',
    group: 'Issues multi-projets',
    type: 'text',
    label: 'Étiquette GitHub des issues groupées',
    help: 'Label appliqué automatiquement aux issues créées depuis l’action groupée.',
    default: 'source:auto-improve',
    minLength: 1,
    maxLength: 40,
    public: false,
    secret: false,
  },
  {
    key: 'behavior.batchIssueMaxProjects',
    section: 'behavior',
    group: 'Issues multi-projets',
    type: 'range',
    label: 'Nombre maximal de projets par lot',
    help: 'Limite le nombre de projets pouvant recevoir une même demande groupée en une seule fois.',
    default: 10,
    min: 2,
    max: 50,
    step: 1,
    unit: 'projets',
    public: true,
    secret: false,
  },
  {
    key: 'behavior.yunohostRepoSuffix',
    section: 'behavior',
    group: 'Déploiement YunoHost',
    type: 'text',
    label: 'Suffixe du dépôt YunoHost',
    help: 'Suffixe ajouté au dépôt principal pour déduire le nom du paquet YunoHost et détecter le dossier local voisin (ex. _ynh → mon-app_ynh).',
    default: '_ynh',
    minLength: 1,
    maxLength: 16,
    public: true,
  },
  {
    key: 'behavior.yunohostDefaultSshHost',
    section: 'behavior',
    group: 'Déploiement YunoHost',
    type: 'text',
    label: 'Hôte SSH YunoHost par défaut',
    help: 'Valeur de repli (alias ~/.ssh/config ou utilisateur@hôte) utilisée lors de l’ajout d’un projet YunoHost si aucun projet existant n’en définit déjà un.',
    default: '',
    maxLength: 120,
    placeholder: 'ex. yunohost ou admin@serveur',
    public: true,
  },
  {
    key: 'behavior.defaultReviewProvider',
    section: 'behavior', group: 'Pilote & moteurs', type: 'select',
    label: 'Moteur de contre-expertise par défaut',
    help: 'Moteur proposé si aucun choix de contre-expertise n’est mémorisé.',
    default: '',
    options: [
      { value: '', label: 'Automatique' },
      { value: 'claude', label: 'Claude' },
      { value: 'codex', label: 'ChatGPT' },
      { value: 'agy', label: 'Gemini (AGY)' },
      { value: 'grok', label: 'Grok' },
    ],
    public: true, secret: false,
  },
  {
    key: 'behavior.defaultReviewModel',
    section: 'behavior', group: 'Pilote & moteurs', type: 'text',
    label: 'Modèle de contre-expertise par défaut',
    help: 'Identifiant du modèle pour le moteur sélectionné (vide : modèle par défaut du moteur).',
    default: '', maxLength: 150, public: true, secret: false,
  },
  {
    key: 'behavior.directIssuePrompt',
    section: 'behavior', group: 'Options par défaut des cycles', type: 'text',
    label: 'Consigne de correction directe des issues',
    help: 'Consigne commune aux boutons Corriger sur une issue, un projet ou tous les projets.',
    default: 'Corrige les problèmes signalés dans les issues GitHub de ce projet. Si des décisions doivent être prises, pose‑moi les questions requises. Une fois ton travail terminé, tu peux commiter et pousser sur `main`.',
    minLength: 1, maxLength: 4000, public: false, secret: false,
  },
  {
    key: 'behavior.defaultPilotMode',
    section: 'behavior',
    group: 'Pilote & moteurs',
    type: 'select',
    label: 'Mode pilote par défaut',
    help: 'Comportement initial du pilote de quotas si aucun choix n’est encore mémorisé.',
    default: 'off',
    options: [
      { value: 'off', label: 'Désactivé' },
      { value: 'suggest', label: 'Suggestion' },
      { value: 'auto', label: 'Automatique' },
    ],
    public: true,
  },
  {
    key: 'behavior.defaultUntilWindow',
    section: 'behavior',
    group: 'Paramètres de cycle',
    type: 'select',
    label: 'Fenêtre de quota par défaut (boucles)',
    help: 'Fenêtre sélectionnée par défaut pour les arrêts « Jusqu’à épuisement du quota » et « Tant que les tokens dépassent le temps ».',
    default: '7d',
    options: [
      { value: '7d', label: 'Hebdomadaire (7 jours)' },
      { value: '5h', label: 'Fenêtre de 5 heures' },
    ],
    public: true,
    secret: false,
  },
  {
    key: 'features.bilanAim',
    section: 'features',
    group: 'Auto-évaluation des échecs',
    type: 'boolean',
    label: 'Bilan d’AIM',
    help: 'Menu › Bilan d’AIM : ce qui marche, ce qui échoue et pourquoi, tous projets confondus. Calculé sans IA.',
    default: true,
    public: true,
    secret: false,
  },
  {
    key: 'features.bilanDiagnostic',
    section: 'features',
    group: 'Auto-évaluation des échecs',
    type: 'boolean',
    label: 'Expliquer les échecs qui reviennent',
    help: 'À la fin d’un cycle, si une même cause revient, une seule demande à l’IA l’explique et propose une correction d’AIM. Elle n’est jamais appliquée sans toi. Utilise le moteur d’analyse des échecs.',
    default: true,
    public: true,
    secret: false,
  },
  {
    key: 'behavior.bilanJours',
    section: 'behavior',
    group: 'Auto-évaluation des échecs',
    type: 'range',
    label: 'Période du bilan d’AIM',
    help: 'Les passes plus anciennes ne comptent pas.',
    default: 30,
    min: 7,
    max: 180,
    step: 1,
    unit: 'jours',
    public: false,
    secret: false,
  },
  {
    key: 'behavior.bilanSeuil',
    section: 'behavior',
    group: 'Auto-évaluation des échecs',
    type: 'range',
    label: 'Échecs avant de parler de répétition',
    help: 'Nombre de fois où une même cause doit se produire pour être signalée et expliquée.',
    default: 3,
    min: 2,
    max: 20,
    step: 1,
    unit: 'fois',
    public: false,
    secret: false,
  },
  {
    key: 'behavior.bilanDelaiSec',
    section: 'behavior',
    group: 'Auto-évaluation des échecs',
    type: 'range',
    label: 'Délai maximal du diagnostic',
    help: 'L’IA lit le code d’AIM pour répondre. Au-delà, elle est arrêtée et le cycle se termine normalement.',
    default: 300,
    min: 60,
    max: 900,
    step: 30,
    unit: 's',
    public: false,
    secret: false,
  },
  {
    key: 'behavior.failureAnalysisProvider',
    section: 'behavior',
    group: 'Auto-évaluation des échecs',
    type: 'select',
    label: 'Moteur IA pour l’analyse des échecs',
    help: 'Laisse « Même moteur que l’étape » pour utiliser automatiquement le moteur de la passe qui vient d’échouer.',
    default: '',
    options: [
      { value: '', label: 'Même moteur que l’étape' },
      { value: 'claude', label: 'Claude' },
      { value: 'codex', label: 'ChatGPT' },
      { value: 'agy', label: 'Gemini (AGY)' },
      { value: 'grok', label: 'Grok' },
    ],
    public: false,
    secret: false,
  },
  {
    key: 'behavior.failureAnalysisModel',
    section: 'behavior',
    group: 'Auto-évaluation des échecs',
    type: 'text',
    label: 'Modèle IA pour l’analyse des échecs',
    help: 'Vide : utilise le modèle de l’étape (si même moteur) ou le modèle par défaut du moteur choisi.',
    default: '',
    maxLength: 150,
    public: false,
    secret: false,
  },
  {
    key: 'behavior.failureAnalysisAutoIssue',
    section: 'behavior',
    group: 'Auto-évaluation des échecs',
    type: 'boolean',
    label: 'Créer automatiquement une issue sur échec structurel',
    help: 'Désactivé par défaut : affiche un bouton de création en 1 clic. Si activé, ouvre automatiquement une issue GitHub dès qu’un échec est jugé structurel / évitable.',
    default: false,
    public: false,
    secret: false,
  },
  {
    key: 'behavior.failureAnalysisIssueLabel',
    section: 'behavior',
    group: 'Auto-évaluation des échecs',
    type: 'text',
    label: 'Étiquette GitHub des issues d’échec structurel',
    help: 'Label appliqué aux issues créées depuis une évaluation d’échec structurel.',
    default: 'source:auto-improve',
    minLength: 1,
    maxLength: 40,
    public: false,
    secret: false,
  },
  {
    key: 'behavior.failureAnalysisTimeoutSec',
    section: 'behavior',
    group: 'Auto-évaluation des échecs',
    type: 'range',
    label: 'Délai maximal d’analyse d’un échec',
    help: 'Au-delà de ce délai, l’analyse est interrompue proprement sans bloquer la suite du cycle.',
    default: 90,
    min: 15,
    max: 300,
    step: 15,
    unit: 's',
    public: false,
    secret: false,
  },
  {
    key: 'behavior.quotaPaceMargin',
    section: 'behavior',
    group: 'Réserves des IA',
    type: 'number',
    label: 'Seuil d’avance ou de retard',
    help: 'Écart entre tokens et temps restants à partir duquel une réserve passe de « Dans le rythme » à « Tu as de la marge » ou « Tu consommes trop vite ».',
    default: 10,
    min: 1,
    max: 50,
    step: 1,
    unit: 'points',
    public: true,
    secret: false,
  },
  {
    key: 'behavior.enabledProviders',
    section: 'behavior',
    group: 'Pilote & moteurs',
    type: 'list',
    label: 'Moteurs IA autorisés',
    help: 'Liste des identifiants moteurs proposés (claude, codex, agy, grok).',
    default: ['claude', 'codex', 'agy', 'grok'],
    maxItems: 10,
    itemPattern: /^(claude|codex|agy|grok)$/,
    placeholder: 'claude, codex, agy, grok…',
    public: true,
  },
  {
    key: 'behavior.defaultAutoScroll',
    section: 'behavior',
    group: 'Journaux',
    type: 'boolean',
    label: 'Défilement auto des journaux',
    help: 'Active par défaut le suivi automatique de la fin du journal d’exécution.',
    default: true,
    public: true,
  },
  {
    key: 'behavior.requireConfirmBeforeShutdown',
    section: 'behavior',
    group: 'Sécurité opérationnelle',
    type: 'boolean',
    label: 'Confirmer avant extinction du PC',
    help: 'Conserve une confirmation explicite avant de déclencher un arrêt machine.',
    default: true,
    public: true,
  },
  {
    key: 'behavior.countInterruptedPasses',
    section: 'behavior',
    group: 'Statistiques des passes',
    type: 'boolean',
    label: 'Inclure les passes interrompues',
    help: 'Si activé, les passes coupées avant la fin sont ajoutées au total principal. Les pauses de quota ne sont jamais comptées comme des passes terminées.',
    default: false,
    public: false,
    secret: false,
  },
  {
    key: 'behavior.modelResultsRunLimit',
    section: 'behavior',
    group: 'Résultats des modèles',
    type: 'number',
    label: 'Nombre de cycles pour la note des modèles',
    help: 'Sur les derniers cycles terminés, la note retient uniquement les étapes acceptées ou refusées par la contre-expertise.',
    default: 30,
    min: 1,
    max: 30,
    step: 1,
    unit: 'cycles',
    public: true,
    secret: false,
  },
  {
    key: 'behavior.modelResultsMinSteps',
    section: 'behavior',
    group: 'Résultats des modèles',
    type: 'number',
    label: 'Nombre minimal d’étapes pour afficher la note',
    help: 'Masque la note d’un modèle jusqu’à ce que ce nombre d’étapes évaluables soit atteint.',
    default: 1,
    min: 1,
    max: 1000,
    step: 1,
    unit: 'étapes',
    public: true,
    secret: false,
  },
  {
    key: 'behavior.passStatsRecentDays',
    section: 'behavior',
    group: 'Statistiques des passes',
    type: 'number',
    label: 'Fenêtre d’activité récente',
    help: 'Nombre de jours pris en compte pour calculer le compteur de passes récentes affiché dans les statistiques de chaque projet.',
    default: 7,
    min: 1,
    max: 90,
    step: 1,
    unit: 'jours',
    public: false,
    secret: false,
  },
  {
    key: 'behavior.evolutionChartMaxPoints',
    section: 'behavior',
    group: 'Statistiques des passes',
    type: 'number',
    label: 'Points max. sur la courbe d’évolution',
    help: 'Nombre maximal de points affichés simultanément sur le graphique d’évolution. Au-delà, la courbe est échantillonnée tout en conservant le journal complet.',
    default: 200,
    min: 20,
    max: 1000,
    step: 10,
    unit: 'passes',
    public: false,
    secret: false,
  },
  {
    key: 'behavior.keepFullPassHistory',
    section: 'behavior',
    group: 'Statistiques des passes',
    type: 'boolean',
    label: 'Lire l’historique complet (pass-history.jsonl)',
    help: 'Fusionne l’archive .auto-improve/pass-history.jsonl avec state.json pour afficher toutes les passes au-delà de la limite de 300 entrées.',
    default: true,
    public: false,
    secret: false,
  },

  // ---- Intégrations & API ----
  {
    key: 'integrations.extraAllowedHosts',
    section: 'integrations',
    group: 'Sécurité réseau',
    type: 'list',
    label: 'Hôtes supplémentaires autorisés',
    help: 'Hôtes additionnels acceptés par le filtre anti-CSRF/Host (ex. : aim.local:4100).',
    default: [],
    maxItems: 20,
    itemPattern: HOST_RE,
    placeholder: 'aim.local:4100',
    public: false,
  },
  {
    key: 'integrations.customDocsUrl',
    section: 'integrations',
    group: 'Liens externes',
    type: 'url',
    label: 'URL de documentation personnalisée',
    help: 'Lien HTTP(S) optionnel vers votre documentation interne ou runbook d’équipe.',
    default: '',
    maxLength: 300,
    placeholder: 'https://docs.exemple.fr/aim',
    public: true,
  },
  {
    key: 'integrations.apiWebhookUrl',
    section: 'integrations',
    group: 'Webhook de notification',
    type: 'url',
    label: 'URL du webhook',
    help: 'Adresse HTTP(S) réservée aux futures notifications d’événements serveur.',
    default: '',
    maxLength: 300,
    placeholder: 'https://hooks.exemple.fr/aim',
    public: false,
  },
  {
    key: 'integrations.apiWebhookSecret',
    section: 'integrations',
    group: 'Webhook de notification',
    type: 'text',
    secret: true,
    label: 'Secret du webhook (HMAC)',
    help: 'Jeton secret chiffré/masqué : jamais renvoyé en clair au navigateur ni dans les exports JSON.',
    default: '',
    maxLength: 256,
    placeholder: 'Laisser vide pour conserver la valeur actuelle',
    public: false,
  },
  {
    key: 'integrations.modelCatalogEnabled',
    section: 'integrations',
    group: 'Fiches des modèles IA',
    type: 'boolean',
    label: 'Charger les descriptions depuis un routeur',
    help: 'Interroge un registre JSON public (ex. OpenRouter) pour récupérer automatiquement description, contexte, modalités et prix des nouveaux modèles.',
    default: true,
    public: true,
  },
  {
    key: 'integrations.modelCatalogUrl',
    section: 'integrations',
    group: 'Fiches des modèles IA',
    type: 'url',
    label: 'URL du registre de modèles',
    help: 'Endpoint JSON compatible OpenRouter ({ data: [{ id, name, description, context_length, architecture, pricing }] }).',
    default: 'https://openrouter.ai/api/v1/models',
    maxLength: 300,
    placeholder: 'https://openrouter.ai/api/v1/models',
    public: false,
  },
  {
    key: 'integrations.anthropicModelsUrl',
    section: 'integrations',
    group: 'Fiches des modèles IA',
    type: 'url',
    label: 'URL API des modèles Claude',
    help: 'Endpoint Anthropic utilisé pour charger dynamiquement la liste des modèles Claude disponibles (via ANTHROPIC_API_KEY ou OAuth Claude Code).',
    default: 'https://api.anthropic.com/v1/models?limit=100',
    maxLength: 300,
    placeholder: 'https://api.anthropic.com/v1/models?limit=100',
    allowedProtocols: ['https:'],
    allowedHosts: ['api.anthropic.com'],
    public: false,
  },
  {
    key: 'integrations.modelsCacheTtlMin',
    section: 'integrations',
    group: 'Fiches des modèles IA',
    type: 'range',
    label: 'Durée du cache des listes de modèles',
    help: 'Nombre de minutes avant de rafraîchir automatiquement les listes de modèles depuis les API fournisseurs.',
    default: 5,
    min: 1,
    max: 120,
    step: 1,
    unit: 'min',
    public: false,
  },
  {
    key: 'integrations.modelCatalogTtlHours',
    section: 'integrations',
    group: 'Fiches des modèles IA',
    type: 'range',
    label: 'Durée du cache catalogue',
    help: 'Nombre d’heures avant de rafraîchir le catalogue distant stocké dans .auto-improve/.',
    default: 24,
    min: 1,
    max: 168,
    step: 1,
    unit: 'h',
    public: false,
  },
  {
    key: 'integrations.modelCardAiEnrich',
    section: 'integrations',
    group: 'Fiches des modèles IA',
    type: 'boolean',
    label: 'Enrichir les fiches en français via l’IA',
    help: 'Traduit et structure automatiquement une fiche en français à partir de la description réelle du routeur ou de l’API native.',
    default: true,
    public: true,
  },
  {
    key: 'integrations.modelCardAiProvider',
    section: 'integrations',
    group: 'Fiches des modèles IA',
    type: 'select',
    label: 'Moteur IA pour les fiches',
    help: 'Moteur utilisé uniquement lorsque l’utilisateur demande ou déclenche la synthèse française d’une fiche.',
    default: 'claude',
    options: [
      { value: 'claude', label: 'Claude CLI' },
      { value: 'agy', label: 'Antigravity (agy)' },
      { value: 'codex', label: 'Codex CLI' },
      { value: 'grok', label: 'Grok' },
    ],
    public: false,
  },

  // ---- Performances ----
  {
    key: 'performance.statusCacheSec',
    section: 'performance',
    group: 'Intervalles serveur',
    type: 'range',
    label: 'Cache de l’état des projets (/api/status)',
    help: 'Durée de mise en cache mémoire de l’état Git, des issues, des PR et du déploiement afin d’accélérer le tableau de bord. « Actualiser » et chaque action d’AIM relisent tout (0 = désactivé).',
    default: 30,
    min: 0,
    max: 300,
    step: 5,
    unit: 's',
    public: false,
  },
  {
    key: 'performance.updateCheckCacheMin',
    section: 'performance',
    group: 'Intervalles serveur',
    type: 'range',
    label: 'Cache de vérification des mises à jour',
    help: 'Durée pendant laquelle /api/tool-update réutilise le dernier contrôle distant avant de réinterroger Git (0 = toujours vérifier).',
    default: 15,
    min: 0,
    max: 1440,
    step: 5,
    unit: 'min',
    public: false,
  },
  {
    key: 'performance.statusConcurrency',
    section: 'performance',
    group: 'Intervalles serveur',
    type: 'range',
    label: 'Projets analysés en même temps',
    help: 'Nombre de projets dont l’état (Git, GitHub, déploiement) est lu en parallèle. Une valeur basse ménage le PC quand les projets sont nombreux.',
    default: 4,
    min: 1,
    max: 16,
    step: 1,
    unit: 'projets',
    public: false,
  },
  {
    key: 'performance.pilotIntervalSec',
    section: 'performance',
    group: 'Intervalles serveur',
    type: 'range',
    label: 'Intervalle du pilote de quotas',
    help: 'Fréquence de vérification automatique des quotas (rechargée à chaud).',
    default: 300,
    min: 30,
    max: 1800,
    step: 30,
    unit: 's',
    public: false,
  },
  {
    key: 'performance.saveIntervalSec',
    section: 'performance',
    group: 'Intervalles serveur',
    type: 'range',
    label: 'Intervalle de sauvegarde d’historique',
    help: 'Fréquence d’écriture intermédiaire de l’état du cycle en cours.',
    default: 15,
    min: 5,
    max: 120,
    step: 5,
    unit: 's',
    public: false,
  },
  {
    key: 'performance.maxMemLogChars',
    section: 'performance',
    group: 'Mémoire & journaux',
    type: 'range',
    label: 'Limite de journal en mémoire',
    help: 'Nombre maximal de caractères conservés par étape dans la mémoire vive.',
    default: 500000,
    min: 50000,
    max: 2000000,
    step: 50000,
    unit: 'car.',
    public: false,
  },
  {
    key: 'performance.maxHistoryRevisions',
    section: 'performance',
    group: 'Mémoire & journaux',
    type: 'range',
    label: 'Révisions de config conservées',
    help: 'Nombre maximum d’entrées dans le journal d’audit des modifications de configuration.',
    default: 30,
    min: 5,
    max: 100,
    step: 5,
    unit: 'rév.',
    public: false,
  },
  {
    key: 'performance.sseHeartbeatSec',
    section: 'performance',
    group: 'Temps réel',
    type: 'range',
    label: 'Battement de cœur SSE',
    help: 'Intervalle des paquets keep-alive pour maintenir la connexion temps réel active.',
    default: 25,
    min: 10,
    max: 120,
    step: 5,
    unit: 's',
    public: false,
  },
];

export const SCHEMA_BY_KEY = new Map(CONFIG_SCHEMA.map((item) => [item.key, item]));

export const DEFAULT_CONFIG = Object.freeze(
  Object.fromEntries(CONFIG_SCHEMA.map((item) => [item.key, cloneValue(item.default)])),
);

function cloneValue(val) {
  return Array.isArray(val) ? [...val] : val;
}

function isPlainObject(val) {
  return val !== null && typeof val === 'object' && !Array.isArray(val);
}

/**
 * Valide et normalise une valeur unique selon sa définition dans le schéma.
 * Retourne { ok: true, value } ou { ok: false, error }.
 */
export function validateFieldValue(spec, rawValue, { keepSecretOnMask = false, currentValue = undefined } = {}) {
  if (!spec) return { ok: false, error: 'Paramètre inconnu.' };

  if (spec.secret && keepSecretOnMask && (rawValue === SECRET_MASK || rawValue === undefined)) {
    return { ok: true, value: currentValue ?? '' };
  }

  switch (spec.type) {
    case 'boolean': {
      if (typeof rawValue !== 'boolean') {
        return { ok: false, error: `${spec.label} doit être un booléen (vrai/faux).` };
      }
      return { ok: true, value: rawValue };
    }
    case 'color': {
      const s = String(rawValue ?? '').trim();
      if (!HEX_COLOR_RE.test(s)) {
        return { ok: false, error: `${spec.label} doit être une couleur hexadécimale (#RRGGBB).` };
      }
      return { ok: true, value: s.toLowerCase() };
    }
    case 'range':
    case 'number': {
      // Number('') , Number(null) et Number(false) valent 0 : un champ vidé désactiverait une limite sans le dire.
      const numeric = typeof rawValue === 'number' || (typeof rawValue === 'string' && rawValue.trim() !== '');
      const n = numeric ? Number(rawValue) : NaN;
      if (!Number.isFinite(n)) {
        return { ok: false, error: `${spec.label} doit être un nombre valide.` };
      }
      if (spec.min !== undefined && n < spec.min) {
        return { ok: false, error: `${spec.label} doit être ≥ ${spec.min}.` };
      }
      if (spec.max !== undefined && n > spec.max) {
        return { ok: false, error: `${spec.label} doit être ≤ ${spec.max}.` };
      }
      const rounded = spec.step && Number.isInteger(spec.step) ? Math.round(n) : n;
      return { ok: true, value: rounded };
    }
    case 'select': {
      const s = String(rawValue ?? '');
      const allowed = new Set((spec.options || []).map((o) => String(o.value)));
      if (!allowed.has(s)) {
        return { ok: false, error: `Valeur non autorisée pour ${spec.label}.` };
      }
      return { ok: true, value: s };
    }
    case 'url': {
      const s = String(rawValue ?? '').trim();
      if (!s) return { ok: true, value: '' };
      if (spec.maxLength && s.length > spec.maxLength) {
        return { ok: false, error: `${spec.label} dépasse ${spec.maxLength} caractères.` };
      }
      if (!SAFE_URL_RE.test(s)) {
        return { ok: false, error: `${spec.label} doit commencer par http:// ou https://.` };
      }
      if (spec.allowedProtocols || spec.allowedHosts) {
        let parsed;
        try {
          parsed = new URL(s);
        } catch {
          return { ok: false, error: `${spec.label} doit être une URL valide.` };
        }
        if (spec.allowedProtocols && !spec.allowedProtocols.includes(parsed.protocol)) {
          const protos = spec.allowedProtocols.map((p) => p.replace(/:$/, '')).join(' ou ');
          return { ok: false, error: `${spec.label} doit utiliser le protocole ${protos}.` };
        }
        if (
          spec.allowedHosts &&
          (!spec.allowedHosts.includes(parsed.hostname.toLowerCase()) ||
            parsed.port ||
            parsed.username ||
            parsed.password)
        ) {
          return { ok: false, error: `${spec.label} doit cibler ${spec.allowedHosts.join(' ou ')}.` };
        }
      }
      return { ok: true, value: s };
    }
    case 'text':
    case 'textarea': {
      if (typeof rawValue !== 'string' && rawValue !== null && rawValue !== undefined) {
        return { ok: false, error: `${spec.label} doit être une chaîne de caractères.` };
      }
      const s = String(rawValue ?? '').trim();
      if (spec.minLength && s.length < spec.minLength) {
        return { ok: false, error: `${spec.label} doit contenir au moins ${spec.minLength} caractère(s).` };
      }
      if (spec.maxLength && s.length > spec.maxLength) {
        return { ok: false, error: `${spec.label} dépasse ${spec.maxLength} caractères.` };
      }
      return { ok: true, value: s };
    }
    case 'list': {
      if (!Array.isArray(rawValue)) {
        return { ok: false, error: `${spec.label} doit être une liste.` };
      }
      const cleaned = [];
      const seen = new Set();
      for (const entry of rawValue) {
        const item = String(entry ?? '').trim();
        if (!item) continue;
        if (spec.itemPattern && !spec.itemPattern.test(item)) {
          return { ok: false, error: `Élément invalide « ${item} » dans ${spec.label}.` };
        }
        if (!seen.has(item)) {
          seen.add(item);
          cleaned.push(item);
        }
      }
      if (spec.maxItems && cleaned.length > spec.maxItems) {
        return { ok: false, error: `${spec.label} ne peut pas dépasser ${spec.maxItems} éléments.` };
      }
      return { ok: true, value: cleaned };
    }
    default:
      return { ok: false, error: `Type de champ non supporté pour ${spec.key}.` };
  }
}

/**
 * Masque tout champ marqué secret pour une exposition sûre vers le client ou en export JSON.
 */
export function maskConfigSecrets(config) {
  const out = {};
  for (const spec of CONFIG_SCHEMA) {
    const val = config?.[spec.key] ?? spec.default;
    if (spec.secret) {
      out[spec.key] = val ? SECRET_MASK : '';
    } else {
      out[spec.key] = cloneValue(val);
    }
  }
  return out;
}

/**
 * Retourne un résumé de l'état des secrets (jamais les valeurs en clair).
 */
export function getSecretStates(config) {
  const states = {};
  for (const spec of CONFIG_SCHEMA) {
    if (!spec.secret) continue;
    const raw = String(config?.[spec.key] ?? '');
    states[spec.key] = raw
      ? { set: true, hint: raw.length >= 8 ? `…${raw.slice(-4)}` : 'défini' }
      : { set: false };
  }
  return states;
}

/**
 * Retourne uniquement la partie publique (non sensible, sans secrets) de la config.
 */
export function getPublicConfig(config) {
  const out = {};
  for (const spec of CONFIG_SCHEMA) {
    if (spec.public && !spec.secret) {
      out[spec.key] = cloneValue(config?.[spec.key] ?? spec.default);
    }
  }
  return out;
}

/**
 * Calcule le diff entre deux configurations en masquant les valeurs secrètes.
 */
export function diffConfigs(before, after) {
  const changes = [];
  for (const spec of CONFIG_SCHEMA) {
    const a = before?.[spec.key] ?? spec.default;
    const b = after?.[spec.key] ?? spec.default;
    if (JSON.stringify(a) === JSON.stringify(b)) continue;
    changes.push({
      key: spec.key,
      label: spec.label,
      section: spec.section,
      before: spec.secret ? (a ? SECRET_MASK : '') : cloneValue(a),
      after: spec.secret ? (b ? SECRET_MASK : '') : cloneValue(b),
      secret: Boolean(spec.secret),
    });
  }
  return changes;
}

/**
 * Valide un patch partiel par rapport au schéma.
 * Retourne { ok, values, errors }.
 */
export function validateConfigPatch(patch, currentConfig, { keepSecretOnMask = true } = {}) {
  if (!isPlainObject(patch)) {
    return { ok: false, values: {}, errors: [{ key: '*', error: 'Objet de configuration attendu.' }] };
  }
  const values = {};
  const errors = [];
  for (const [key, raw] of Object.entries(patch)) {
    const spec = SCHEMA_BY_KEY.get(key);
    if (!spec) {
      errors.push({ key, error: `Paramètre inconnu : ${key}` });
      continue;
    }
    const res = validateFieldValue(spec, raw, { keepSecretOnMask, currentValue: currentConfig?.[key] });
    if (!res.ok) errors.push({ key, error: res.error });
    else values[key] = res.value;
  }
  return { ok: errors.length === 0, values, errors };
}

const ANCIENS_TEXTES_CORRECTION = {
  'content.directIssueFixAll': 'Tout corriger',
  'content.directIssueFixAllTooltip': 'Lancer la correction directe des issues GitHub ouvertes de tous les projets liés à GitHub, y compris les projets décochés.',
};

/**
 * Fusionne une config disque potentiellement partielle/corrompue avec DEFAULT_CONFIG.
 * Ne lève jamais d'erreur : tout champ invalide retombe sur sa valeur par défaut.
 */
export function sanitizeStoredConfig(raw) {
  const merged = {};
  const warnings = [];
  const src = isPlainObject(raw) ? (isPlainObject(raw.values) ? raw.values : raw) : {};
  for (const spec of CONFIG_SCHEMA) {
    if (!Object.prototype.hasOwnProperty.call(src, spec.key)) {
      merged[spec.key] = cloneValue(spec.default);
      continue;
    }
    const res = validateFieldValue(spec, src[spec.key]);
    if (res.ok) {
      // Les anciens libellés par défaut ont pu être enregistrés avec les autres réglages.
      const ancienTexte = ANCIENS_TEXTES_CORRECTION[spec.key];
      merged[spec.key] = ancienTexte !== undefined && res.value === ancienTexte ? spec.default : res.value;
    } else {
      merged[spec.key] = cloneValue(spec.default);
      warnings.push(res.error);
    }
  }
  return { values: merged, warnings };
}

function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return { data: fallback, corrupted: false };
    const text = fs.readFileSync(filePath, 'utf8');
    if (!text.trim()) return { data: fallback, corrupted: false };
    return { data: JSON.parse(text), corrupted: false };
  } catch {
    return { data: fallback, corrupted: true };
  }
}

/**
 * Crée un gestionnaire de configuration centralisé, persistant et rechargeable à chaud.
 */
export function createAppConfigStore({ configFile, historyFile }) {
  let values = {};
  let updatedAt = null;
  let updatedBy = null;
  let version = 0;
  let loadWarnings = [];
  const listeners = new Set();

  function load() {
    const { data, corrupted } = readJsonSafe(configFile, null);
    if (corrupted) {
      loadWarnings = ['Fichier de configuration corrompu : valeurs par défaut appliquées.'];
      values = sanitizeStoredConfig({}).values;
      updatedAt = null;
      updatedBy = null;
      version = 0;
      return;
    }
    const sanitized = sanitizeStoredConfig(data || {});
    values = sanitized.values;
    loadWarnings = sanitized.warnings;
    updatedAt = typeof data?.updatedAt === 'string' ? data.updatedAt : null;
    updatedBy = typeof data?.updatedBy === 'string' ? data.updatedBy : null;
    version = Number.isInteger(data?.version) && data.version >= 0 ? data.version : 0;
  }

  function loadHistory() {
    const { data } = readJsonSafe(historyFile, []);
    return Array.isArray(data) ? data : [];
  }

  function appendHistory({ actor, action, diff, snapshotValues }) {
    if (!historyFile) return null;
    const maxRev = Number(values['performance.maxHistoryRevisions']) || 30;
    const history = loadHistory();
    const entry = {
      id: crypto.randomUUID(),
      version,
      timestamp: updatedAt,
      actor: actor || 'admin',
      action,
      changesCount: diff.length,
      diff,
      // On masque les secrets dans les snapshots d'historique pour ne pas les dupliquer en clair.
      snapshot: maskConfigSecrets(snapshotValues),
    };
    const next = [entry, ...history].slice(0, maxRev);
    writeJsonAtomic(historyFile, next);
    return entry;
  }

  function persist(nextValues, { actor = 'admin', action = 'update' } = {}) {
    const diff = diffConfigs(values, nextValues);
    if (diff.length === 0) {
      return { changed: false, diff: [], version, updatedAt };
    }
    // Écrire d'abord : si le disque refuse, la mémoire garde l'ancien état et un nouvel essai écrira bien.
    const next = { version: version + 1, updatedAt: new Date().toISOString(), updatedBy: actor };
    writeJsonAtomic(configFile, { schemaVersion: CONFIG_SCHEMA_VERSION, ...next, values: nextValues });
    values = nextValues;
    ({ version, updatedAt, updatedBy } = next);
    loadWarnings = [];
    const entry = appendHistory({ actor, action, diff, snapshotValues: values });
    const snapshot = getAdminPayload();
    for (const fn of listeners) {
      try { fn(snapshot, diff); } catch { /* un écouteur défaillant ne bloque pas la sauvegarde */ }
    }
    return { changed: true, diff, entry, version, updatedAt };
  }

  function get(key) {
    if (Object.prototype.hasOwnProperty.call(values, key)) return cloneValue(values[key]);
    const spec = SCHEMA_BY_KEY.get(key);
    return spec ? cloneValue(spec.default) : undefined;
  }

  function getAll() {
    return Object.fromEntries(CONFIG_SCHEMA.map((s) => [s.key, cloneValue(values[s.key] ?? s.default)]));
  }

  function getPublic() {
    return getPublicConfig(values);
  }

  function getAdminPayload() {
    return {
      schemaVersion: CONFIG_SCHEMA_VERSION,
      version,
      updatedAt,
      updatedBy,
      warnings: loadWarnings,
      sections: CONFIG_SECTIONS,
      schema: CONFIG_SCHEMA.map((s) => ({
        ...s,
        itemPattern: undefined,
      })),
      values: maskConfigSecrets(values),
      defaults: DEFAULT_CONFIG,
      secrets: getSecretStates(values),
      history: loadHistory().map(({ snapshot, ...meta }) => meta),
    };
  }

  function update(patch, { actor = 'admin', action = 'update', keepSecretOnMask = true } = {}) {
    const check = validateConfigPatch(patch, values, { keepSecretOnMask });
    if (!check.ok) {
      return { ok: false, errors: check.errors };
    }
    const next = { ...values, ...check.values };
    const result = persist(next, { actor, action });
    return { ok: true, ...result, config: getAdminPayload() };
  }

  function reset({ section = null, actor = 'admin' } = {}) {
    const next = { ...values };
    let matched = false;
    for (const spec of CONFIG_SCHEMA) {
      if (section && spec.section !== section) continue;
      next[spec.key] = cloneValue(spec.default);
      matched = true;
    }
    if (section && !matched) {
      return { ok: false, errors: [{ key: 'section', error: `Section inconnue : ${section}` }] };
    }
    const result = persist(next, {
      actor,
      action: section ? `reset:${section}` : 'reset:all',
    });
    return { ok: true, ...result, config: getAdminPayload() };
  }

  function restoreRevision(revisionId, { actor = 'admin' } = {}) {
    const history = loadHistory();
    const target = history.find((item) => item.id === revisionId);
    if (!target || !isPlainObject(target.snapshot)) {
      return { ok: false, errors: [{ key: 'revisionId', error: 'Révision introuvable.' }] };
    }
    // Conserve les secrets actuels si la révision archivée est masquée.
    const check = validateConfigPatch(target.snapshot, values, { keepSecretOnMask: true });
    if (!check.ok) {
      return { ok: false, errors: check.errors };
    }
    const next = { ...values, ...check.values };
    const result = persist(next, { actor, action: `restore:v${target.version}` });
    return { ok: true, ...result, config: getAdminPayload() };
  }

  function exportJson() {
    return {
      format: 'auto-improve-master-config',
      schemaVersion: CONFIG_SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      version,
      values: maskConfigSecrets(values),
    };
  }

  function validateImportPayload(payload) {
    if (!isPlainObject(payload)) {
      return { ok: false, errors: [{ key: '*', error: 'Le fichier JSON doit contenir un objet.' }] };
    }
    const source = isPlainObject(payload.values) ? payload.values : payload;
    const unknownKeys = Object.keys(source).filter((k) => !SCHEMA_BY_KEY.has(k));
    const check = validateConfigPatch(source, values, { keepSecretOnMask: true });
    const errors = [...check.errors];
    if (unknownKeys.length > 0 && Object.keys(check.values).length === 0) {
      return { ok: false, errors, unknownKeys };
    }
    // Ignore les clés inconnues lors d'un import partiel compatible, mais les signale.
    const knownOnly = {};
    for (const [k, v] of Object.entries(source)) {
      if (SCHEMA_BY_KEY.has(k)) knownOnly[k] = v;
    }
    const filteredCheck = validateConfigPatch(knownOnly, values, { keepSecretOnMask: true });
    if (!filteredCheck.ok) {
      return { ok: false, errors: filteredCheck.errors, unknownKeys };
    }
    const next = { ...values, ...filteredCheck.values };
    const diff = diffConfigs(values, next);
    return { ok: true, values: filteredCheck.values, diff, unknownKeys };
  }

  function importJson(payload, { actor = 'admin', dryRun = false } = {}) {
    const check = validateImportPayload(payload);
    if (!check.ok) return { ok: false, errors: check.errors, unknownKeys: check.unknownKeys || [] };
    if (dryRun) {
      return { ok: true, dryRun: true, diff: check.diff, unknownKeys: check.unknownKeys || [] };
    }
    const next = { ...values, ...check.values };
    const result = persist(next, { actor, action: 'import' });
    return { ok: true, ...result, unknownKeys: check.unknownKeys || [], config: getAdminPayload() };
  }

  function onChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  load();

  return {
    get,
    getAll,
    getPublic,
    getAdminPayload,
    update,
    reset,
    restoreRevision,
    exportJson,
    validateImportPayload,
    importJson,
    onChange,
    reload: load,
  };
}
