# Organizer Competition Scopes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Web and mobile organizer Structure, Calendar/finals, Classement, and Scores consistently respect or visibly identify category/division competitions.

**Architecture:** Reuse the existing tournament separation flag, `CompetitionPhase.divisionId`, and organizer API filters. Structure, Calendar, and Classement show a single effective competition at a time when multiple scopes exist; day-of Scores keep every match visible but group score rotations by category/division.

**Tech Stack:** Angular, Ionic, TypeScript, NestJS, shared-models, Transloco.

**Spec:** `docs/superpowers/specs/2026-11-30-competition-scope-all-clients-design.md`

**Dependency:** Mobile category/division models and organizer endpoint helpers come from `2026-11-30-mobile-multicategory-wizard.md`; the Web Structure and Calendar scope behavior already exists and is preserved.

## Global Constraints

- The competition identity is category plus optional division; do not create duplicate categories for divisions.
- With separation off, a division is descriptive and teams in the same category may meet.
- With separation on, phases, teams, standings, brackets, qualification links, and generated matches remain within one category/division scope.
- A selector appears only when more than one effective scope exists; a sole scope is shown directly.
- In separated mode, offer the unassigned/null-division scope only when a category has at least one team with no division; a category with no configured divisions still has one null-division scope.
- Calendar final-phase generation processes all knockout tiers in the selected scope, never another division.
- Scores keep all matches visible, grouped by competition scope, with category/division clearly shown.
- Changing views or scopes never deletes or regenerates data; API validation remains the security boundary.

---

### Task 1: Add one option builder contract for organizer selectors

**Files:**
- Add: `libs/shared-models/src/lib/competition-scopes.ts`
- Add: `libs/shared-models/src/lib/competition-scopes.spec.ts`
- Modify: `libs/shared-models/src/public-api.ts`
- Modify: `apps/web/src/app/admin/core/models.ts`
- Modify: `apps/mobile/src/app/organizer/core/models.ts`
- Modify: `apps/web/src/app/admin/core/competition-formats.service.ts`
- Modify: `apps/web/src/app/admin/core/teams.service.ts`
- Modify: `apps/mobile/src/app/organizer/core/structure.service.ts`
- Modify: `apps/mobile/src/app/organizer/core/tournament-creation.service.ts`

**Interfaces:**
- Organizer category shapes include the ordered divisions returned by the API.
- Phase listing and team listing accept optional `divisionId`; encode null scope as `divisionId=none`.
- Scope option values use `${categoryId}|${divisionId ?? 'none'}`.

- [x] Check each service against the current controller query parameters; keep existing category-only calls unchanged when no division is supplied.
- [x] Export and test a shared pure option builder that applies the category/division/null-scope rules and keys each option as `${categoryId}|${divisionId ?? 'none'}`.
- [x] Add division arrays to mobile organizer category types and add optional division filters to mobile structure, creation, and team services.
- [x] Keep Web service methods’ existing division support and update only signatures that lack a filter.
- [x] Check `git diff --check`; rely on PR CI for build validation.

### Task 2: Filter mobile Structure by competition

**Files:**
- Modify: `apps/mobile/src/app/organizer/pages/structure/structure.page.ts`
- Modify: `apps/mobile/src/app/organizer/pages/structure/structure.page.html`
- Modify: `apps/mobile/src/app/organizer/pages/structure/structure.page.scss`
- Modify: `apps/mobile/public/i18n/de.json`
- Modify: `apps/mobile/public/i18n/en.json`
- Modify: `apps/mobile/public/i18n/es.json`
- Modify: `apps/mobile/public/i18n/fr.json`
- Modify: `apps/mobile/public/i18n/it.json`
- Modify: `apps/mobile/public/i18n/pt.json`

**Interfaces:**
- Keep selected scope as `{ categoryId, divisionId }` in page-local signals.
- `loadStructure()` loads phases and teams filtered by category and, when separation is enabled, division.

- [x] Load the tournament separation flag and categories/divisions during page initialization.
- [x] Render one compact selector for multiple effective scopes and no selector for a sole scope.
- [x] Filter phases and teams to the selected scope; include “Sans division” only when that category has unassigned teams (a category with no divisions remains a single null-division scope).
- [x] Ensure phase creation sends the selected `divisionId` when separation is on; this mobile Structure page has no separate preset-save API.
- [x] Clear pending team assignments, phase selection, and rule editors when scope changes.
- [x] Add translations in all six locales and check JSON syntax plus `git diff --check`.

### Task 3: Complete Web Standings scope support

**Files:**
- Modify: `apps/web/src/app/admin/pages/standings/standings.page.ts`
- Modify: `apps/web/src/app/admin/pages/standings/standings.page.html`
- Modify: `apps/web/src/app/admin/pages/standings/standings.page.scss`
- Modify: `apps/web/public/i18n/de.json`
- Modify: `apps/web/public/i18n/en.json`
- Modify: `apps/web/public/i18n/es.json`
- Modify: `apps/web/public/i18n/fr.json`
- Modify: `apps/web/public/i18n/it.json`
- Modify: `apps/web/public/i18n/pt.json`

**Interfaces:**
- The standings phase loader calls `CompetitionFormatsService.listPhases(organizationId, tournamentId, categoryId, divisionId?)`.
- All existing raw maps remain keyed by `phase.id` inside the selected scope.

- [x] Load tournament detail alongside categories and expose the same category/division labels used by Web Structure and Calendar.
- [x] Show one scope at a time when multiple effective scopes exist; default to the first scope and hide the selector for a sole scope. Include a null-division option only when teams are unassigned in that category.
- [x] Pass `divisionId` to phase loading and reset selected phase, ties, standings, brackets, and final ranking before every scope reload.
- [x] Verify knockout tier options and the final ranking are built only from loaded phases.
- [x] Add translations in all six locales and check `git diff --check`.

### Task 4: Keep Web Calendar finals within the selected scope

**Files:**
- Inspect/modify: `apps/web/src/app/admin/pages/schedule/schedule.page.ts`
- Inspect/modify: `apps/web/src/app/admin/pages/schedule/schedule.page.html`
- Inspect/modify: `apps/web/src/app/admin/core/competition-formats.service.ts`
- Inspect/modify: `apps/web/src/app/admin/core/schedule.service.ts`
- Modify: `apps/web/public/i18n/de.json`
- Modify: `apps/web/public/i18n/en.json`
- Modify: `apps/web/public/i18n/es.json`
- Modify: `apps/web/public/i18n/fr.json`
- Modify: `apps/web/public/i18n/it.json`
- Modify: `apps/web/public/i18n/pt.json`

**Interfaces:**
- `loadPhases` continues to pass `(categoryId, divisionId)` to the phase endpoint.
- `generateAllKnockoutMatches` receives only knockout phases from the loaded selected scope.

- [x] Trace the selected scope through phase loading, knockout phase discovery, match generation, and match listing. Offer “Sans division” only if teams are unassigned in that category.
- [x] Keep all knockout tiers for the current scope together in final generation; ensure no phase from another division can enter the request.
- [x] Keep category/division in visible phase and match labels; omit the null-division option when all category teams have a division, while retaining it for categories without configured divisions.
- [x] Change code only where a scope is lost; preserve existing division-aware Web Calendar behavior otherwise.
- [x] Correct the `admin.schedule.categoryDivisionLabel` translation in all six locales; check locale JSON and `git diff --check`; rely on PR CI for build validation.

### Task 5: Group Web live Scores by competition scope

**Files:**
- Modify: `apps/web/src/app/admin/pages/live/live.page.ts`
- Modify: `apps/web/src/app/admin/pages/live/live.page.html`
- Modify: `apps/web/src/app/admin/pages/live/live.page.scss`
- Modify: `apps/web/src/app/admin/core/models.ts`
- Modify: `apps/web/public/i18n/de.json`
- Modify: `apps/web/public/i18n/en.json`
- Modify: `apps/web/public/i18n/es.json`
- Modify: `apps/web/public/i18n/fr.json`
- Modify: `apps/web/public/i18n/it.json`
- Modify: `apps/web/public/i18n/pt.json`

**Interfaces:**
- Build group/bracket-to-phase lookups, then a map from match ID to `{ competitionKey, categoryName, divisionName }`.
- Group score rotations by competition identity and start time; retain every match in `matches`.

- [x] Build the phase-to-scope label map while loading phases across the tournament.
- [x] Extend the rotation grouping helper with an optional competition key; when omitted by the public TV page, preserve its current start-time-only behavior.
- [x] Pass a match-to-scope key from the live page so same-time matches in different competitions become separate groups. Compute current/next rotation within each competition and keep all competitions visible.
- [x] Display the category/division label on each score group without filtering out matches.
- [x] Keep score drafts, validation, forfeits, shootouts, and set entry keyed by match ID.
- [x] Add translations and check `git diff --check`.

### Task 6: Group mobile live Scores by competition scope

**Files:**
- Modify: `apps/mobile/src/app/organizer/pages/live/live.page.ts`
- Modify: `apps/mobile/src/app/organizer/pages/live/live.page.html`
- Modify: `apps/mobile/src/app/organizer/pages/live/live.page.scss`
- Modify: `apps/mobile/src/app/organizer/core/rotations.ts`
- Modify: `apps/mobile/src/app/organizer/core/models.ts`
- Modify: `apps/mobile/public/i18n/de.json`
- Modify: `apps/mobile/public/i18n/en.json`
- Modify: `apps/mobile/public/i18n/es.json`
- Modify: `apps/mobile/public/i18n/fr.json`
- Modify: `apps/mobile/public/i18n/it.json`
- Modify: `apps/mobile/public/i18n/pt.json`

**Interfaces:**
- Mobile score loading creates the same phase-to-scope map as Web.
- Rotation groups carry `competitionKey`, `categoryName`, and optional `divisionName` in addition to `startTime` and `matches`.

- [x] Load category divisions and phases, retaining a phase-to-category/division lookup.
- [x] Extend `groupRotations` to accept an optional competition key; preserve the existing time-only grouping when the key is absent.
- [x] Pass the scope key for each match so simultaneous rotations in different competitions cannot appear as one unlabeled rotation; compute current/next state per competition.
- [x] Render the scope label above each rotation while preserving score entry for every match.
- [x] Keep rotation selection, live/future state, score validation, and realtime refresh behavior intact.
- [x] Add translations and check JSON syntax plus `git diff --check`.

### Task 7: Prepare the Organizer Web/mobile PR

- [ ] Review the Web and mobile flows against the same scope rules, confirming that Structure/Classement are filtered, final scheduling stays scoped, and Scores show all matches grouped.
- [ ] Open the PR against `master`; let the repository’s configured CI run, fix any reported failure, and merge only after required checks are green.
