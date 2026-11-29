# Divisions comme catégories de compétition

**Statut :** conception proposée, à relire avant implémentation.

## Objectif

Permettre à l’organisateur de gérer séparément les tableaux, poules et matchs de chaque division d’une catégorie. Une équipe U8 Elite ne doit jamais rencontrer une équipe U8 Débutant. Les inscriptions, tarifs et capacités restent rattachés à la catégorie U8.

## État actuel

- `Category` porte le nom, les places et les frais d’inscription.
- `Division` est déjà rattachée à une catégorie.
- `Team` porte `categoryId` et un `divisionId` facultatif. La page web Équipes permet déjà à l’organisateur d’affecter une équipe à une division.
- `CompetitionPhase` ne porte aujourd’hui que `categoryId`. Les écrans et API de structure chargent donc toutes les équipes de la catégorie ensemble.
- La pré-inscription ne demande pas de division; l’organisateur affecte la division après l’inscription.

## Approche retenue

Garder une seule catégorie réelle et représenter une compétition par le couple **catégorie + division**. Ne pas créer de catégories U8 dupliquées : cela dupliquerait les réglages de places, de frais et d’inscription qui appartiennent à U8.

## Parcours organisateur

- Ajouter dans l’éditeur web Structure une case « Séparer les compétitions par division », juste avant le sélecteur de catégorie.
- Case décochée : conserver le comportement actuel, avec une structure unique par catégorie.
- Case cochée : présenter les divisions comme des options distinctes dans le sélecteur, par exemple « U8 – Elite » et « U8 – Débutant ».
- Les catégories sans division configurée restent sélectionnables comme aujourd’hui.
- Si une catégorie divisée contient des équipes sans division, proposer également « U8 – Sans division » pour qu’elles restent accessibles dans la structure.
- L’organisateur continue d’affecter les équipes aux divisions dans l’onglet Équipes. Le responsable ne choisit pas la division pendant la pré-inscription.

## Modèle et règles de compétition

- Ajouter au tournoi un booléen `divisionsAsSeparateCompetitions`, désactivé par défaut pour préserver les événements existants. La case web lit et met à jour ce réglage; son état persiste entre les visites.
- Ajouter un `divisionId` facultatif à `CompetitionPhase`. En mode séparé, chaque phase est rattachée à la catégorie et à la division sélectionnées; `divisionId = null` désigne alors les équipes « Sans division ».
- Les phases et leurs noms restent indépendants dans chaque couple catégorie/division.
- Les équipes affectées à un groupe doivent avoir le même `categoryId` et le même `divisionId` que la phase. Cette validation doit être faite côté API.
- Les qualifications entre phases doivent rester dans le même couple catégorie/division. Refuser toute règle qui ferait passer une équipe d’une division vers une autre.
- La génération des matchs utilise uniquement les équipes des groupes de la phase; aucune rencontre interdivision ne peut être produite.
- Les statistiques et classements restent calculés par groupes de phase; l’affichage conserve le nom de la catégorie et celui de la division.

## Compatibilité et changements de mode

- Les événements existants démarrent en mode catégorie, sans migration des équipes ni de leurs matchs.
- Aucun changement de mode ne supprime automatiquement une structure, un calendrier ou un score.
- Refuser le passage d’un mode à l’autre tant qu’une phase existe dans une catégorie qui possède des divisions. L’interface explique que l’organisateur doit d’abord supprimer ou réinitialiser explicitement les structures concernées. Aucun calendrier ni score n’est effacé par le changement de case.
- Empêcher le déplacement d’une équipe vers une autre division tant qu’elle est affectée à un groupe ou que des matchs existants dépendent de cette structure; demander d’abord la réinitialisation de la structure concernée.
- Empêcher la suppression d’une division encore utilisée par une phase; demander à l’organisateur de retirer sa structure d’abord.

## Portée

Cette première version couvre l’éditeur web Structure et s’appuie sur l’affectation de division déjà disponible dans la page web Équipes. L’interface Structure mobile n’est pas incluse dans cette version. Le formulaire de pré-inscription et les tarifs restent au niveau de la catégorie parente.

## Vérification attendue

- Une structure de catégorie U8 existante conserve son comportement avant activation du mode division.
- En mode séparé, le sélecteur propose Elite et Débutant et charge uniquement les équipes et phases correspondantes.
- Une équipe Elite ne peut pas être ajoutée à un groupe Débutant, et inversement, y compris en appelant l’API directement.
- Les phases de poules, les tableaux éliminatoires, les qualifications et les matchs restent dans leur division.
- Les équipes sans division sont accessibles dans « U8 – Sans division ».
- Les changements de mode, de division ou la suppression de division ne détruisent pas silencieusement des matchs ou des scores.
