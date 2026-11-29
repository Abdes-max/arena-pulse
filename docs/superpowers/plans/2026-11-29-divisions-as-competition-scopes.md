# Plan : compétitions séparées par division

## But
Ajouter un mode facultatif où chaque couple catégorie/division possède sa structure propre dans l'éditeur web. Les inscriptions, frais et capacités restent portés par la catégorie réelle. En mode désactivé, préserver le comportement existant.

## Étapes

1. **Modèle et persistance**
   - Modifier `apps/api/prisma/schema.prisma` : booléen `Tournament.divisionsAsSeparateCompetitions` à `false` par défaut, champ nullable `CompetitionPhase.divisionId`, relation vers `Division` et index/contrainte adaptés à la portée catégorie/division.
   - Créer une migration Prisma dans `apps/api/prisma/migrations/` et régénérer le client si le dépôt l'exige.
   - Propager le réglage dans les DTO, services et modèles web de tournoi (`apps/api/src/tournaments/`, `apps/web/src/app/admin/core/models.ts`, `apps/web/src/app/admin/core/services/tournaments.service.ts`). Refuser le changement de mode si une structure existante rend le changement ambigu.

2. **API de structure scindée**
   - Ajouter le filtre de division à la création/liste des phases et à la liste des équipes de structure, dans `apps/api/src/tournaments/phases.*`, `teams.*` et contrôleurs associés.
   - Dans `apps/api/src/tournaments/structure-presets.*`, ne sélectionner que les équipes non affectées correspondant à la division (incluant `null` pour « Sans division ») et créer toutes les phases avec cette portée.
   - Valider côté serveur qu'une équipe affectée à un groupe a la même catégorie et division que sa phase. Appliquer la même règle aux qualifications entre phases.
   - Empêcher le changement de division d'une équipe engagée dans une structure existante et la suppression d'une division utilisée par une phase; préserver les phases et matchs existants.
   - Garder la génération des rencontres limitée aux équipes des groupes concernés.

3. **Interface Structure web**
   - Modifier `apps/web/src/app/admin/pages/structure/structure.page.html` et `.ts` pour ajouter la case avant le sélecteur de catégorie.
   - Mode activé : construire les choix catégorie/division, dont « Sans division » lorsqu'il y a des équipes non affectées; transmettre `divisionId` aux chargements et opérations de structure.
   - Afficher le nom de division à côté de celui de la catégorie et présenter un message clair lorsque le changement de mode est bloqué.
   - Ajouter les traductions nécessaires aux fichiers de locale web existants (`apps/web/src/assets/i18n/`).

4. **Cohérence des opérations de structure**
   - Vérifier tous les flux de création de phases, poules, tableaux, affectation de groupes, règles de qualification et suppression/réinitialisation dans la page Structure et ses services API.
   - S'assurer que les anciens événements, les catégories sans division et les équipes sans division conservent un parcours utilisable.

5. **Revue finale**
   - Examiner le diff, les migrations, les contrats API et les erreurs TypeScript/lint disponibles sans ajouter ni lancer de tests, conformément aux consignes de session.
   - Confirmer que seuls les fichiers de la fonctionnalité sont inclus; préserver les fichiers non suivis de l'utilisateur.

## Invariants
- `divisionId = null` représente « Sans division » en mode séparé et reste la portée historique d'une catégorie en mode non séparé; le réglage tournoi désambiguïse ces deux cas.
- Aucun changement de mode, déplacement d'équipe ou retrait de division ne supprime automatiquement matchs, scores ou phases.
- Aucune équipe d'une autre division ne peut être ajoutée à une poule, même via un appel direct à l'API.
- V1 limitée à l'éditeur web Structure; l'affectation des divisions reste dans l'écran Équipes.

## Risques à surveiller
- Les phases historiques ont toutes `divisionId = null`; elles restent valides en mode historique. L'activation du mode séparé est bloquée si des phases existent dans une catégorie divisée.
- La contrainte unique actuelle `[categoryId, name]` ne peut pas représenter des noms de phases réutilisés entre divisions; adapter le schéma de façon compatible avec PostgreSQL et Prisma.
- Les opérations preset, qualifications, tableaux et listes publiques ne doivent pas réintroduire un mélange de divisions.
