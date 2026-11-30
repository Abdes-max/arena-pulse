# Mobile Multi-Category Tournament Wizard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let mobile organizers create and edit events with multiple categories and divisions, and configure each category/division through the existing wizard.

**Architecture:** Keep the five existing wizard steps. Replace the implicit category with an editable category/division list in Infos, then reuse a competition-scope selector in Équipes, Structure, and Calendrier. Persist successful create IDs so retries resume instead of creating duplicate events or categories.

**Tech Stack:** Angular, Ionic, TypeScript, Transloco, existing NestJS organizer endpoints.

**Spec:** `docs/superpowers/specs/2026-11-30-competition-scope-all-clients-design.md`

**Dependency:** Uses the shared `CompetitionScope` identifier introduced in `2026-11-30-public-competition-scopes.md`; mobile-local labels and draft keys remain owned by the wizard.

## Global Constraints

- The competition identity is category plus optional division; do not create duplicate categories for divisions.
- Registration, category fee, and capacity remain attached to the parent category.
- With separation off, there is one scope per category and a team’s division does not restrict opponents.
- With separation on, each category/division pair is a distinct competition; unassigned teams use the null-division scope.
- Existing single-category mobile events retain their current default and five-step flow.
- Scope changes never delete or migrate teams, phases, matches, or scores.
- Team assignment and phase creation continue to rely on server-side validation.

---

### Task 1: Add mobile category/division models and API operations

**Files:**
- Modify: `apps/mobile/src/app/organizer/core/models.ts`
- Modify: `apps/mobile/src/app/organizer/core/tournaments.service.ts`
- Modify: `apps/mobile/src/app/organizer/core/tournament-creation.service.ts`
- Modify: `apps/mobile/src/app/organizer/core/teams.service.ts`

**Interfaces:**
- `OrganizerCategory` includes `id`, `name`, and `divisions: OrganizerDivision[]`.
- `OrganizerDivision` includes `id`, `name`, nullable `colorHex`, and `position`.
- `OrganizerTournament` includes `divisionsAsSeparateCompetitions`.
- `OrganizerTeamsService.listTeams` accepts category ID plus optional division ID; `createTeam` accepts optional `divisionId`.

- [ ] Add the mobile division shape and the tournament separation flag to organizer models.
- [ ] Add category create/update/delete and division create/update/delete/list operations to `TournamentCreationService`, using the existing organizer endpoint paths.
- [ ] Add `divisionsAsSeparateCompetitions?: boolean` to the `OrganizerTournamentsService.updateTournament` payload.
- [ ] Extend mobile team list/create methods to pass category and optional division filters.
- [ ] Check service URLs and payload field names against `apps/api/src/tournaments/{categories,divisions,teams}.controller.ts`; run `git diff --check` and rely on PR CI for build validation.

### Task 2: Edit category and division lists in Infos

**Files:**
- Modify: `apps/mobile/src/app/organizer/pages/tournament-wizard/tournament-wizard.page.ts`
- Modify: `apps/mobile/src/app/organizer/pages/tournament-wizard/tournament-wizard.page.html`
- Modify: `apps/mobile/src/app/organizer/pages/tournament-wizard/tournament-wizard.page.scss`
- Modify: `apps/mobile/public/i18n/de.json`
- Modify: `apps/mobile/public/i18n/en.json`
- Modify: `apps/mobile/public/i18n/es.json`
- Modify: `apps/mobile/public/i18n/fr.json`
- Modify: `apps/mobile/public/i18n/it.json`
- Modify: `apps/mobile/public/i18n/pt.json`

**Interfaces:**
- Draft category items carry a stable local key, a name, saved category ID if present, and draft/saved divisions.
- A computed scope key is `${categoryId}|${divisionId ?? 'none'}` once the category/division IDs exist.

- [ ] Initialize one category draft using the current default sport name; add controls to rename it, add/remove categories, and add/remove divisions under each category.
- [ ] Add the separation switch to Infos; save it using `updateTournament` after the tournament record exists.
- [ ] In create mode, save the tournament once, then create categories and divisions sequentially; retain each successful ID and resume remaining writes on retry.
- [ ] In edit mode, load all categories and divisions rather than only `categories[0]`; edits use existing API IDs.
- [ ] Prevent removing a saved category/division when the API reports that dependent teams or phases make the removal invalid; surface the existing API error pattern.
- [ ] Preserve the current single-category default so a quick event still needs no extra taps.
- [ ] Add French and five other locale labels, then check JSON syntax and `git diff --check`.

### Task 3: Configure teams by category and division

**Files:**
- Modify: `apps/mobile/src/app/organizer/pages/tournament-wizard/tournament-wizard.page.ts`
- Modify: `apps/mobile/src/app/organizer/pages/tournament-wizard/tournament-wizard.page.html`
- Modify: `apps/mobile/src/app/organizer/core/teams.service.ts`

**Interfaces:**
- Wizard state stores `selectedCompetitionKey` and derives the selected category/division from the saved category list.
- A team created in separated mode receives the selected `categoryId` and `divisionId`; when separation is off, division stays an optional per-team assignment.

- [ ] Add the competition selector to step 2 only when more than one effective scope exists; default to the sole scope otherwise.
- [ ] Reload the team list on scope changes, filtering by category and division when separated and by category only when not separated.
- [ ] In separated mode, assign new teams to the selected scope automatically; in non-separated mode expose an optional division picker on team creation/editing.
- [ ] Keep club search, pasted names, placeholder renaming, and team deletion working against the selected category/division.
- [ ] Clear team selection/edit state when changing scopes; check `git diff --check` and rely on PR CI for build validation.

### Task 4: Configure Structure per competition

**Files:**
- Modify: `apps/mobile/src/app/organizer/pages/tournament-wizard/tournament-wizard.page.ts`
- Modify: `apps/mobile/src/app/organizer/pages/tournament-wizard/tournament-wizard.page.html`
- Modify: `apps/mobile/src/app/organizer/core/tournament-creation.service.ts`

**Interfaces:**
- `createStructurePreset` accepts optional `divisionId` and sends it only when the tournament separates divisions.
- Structure summaries and selected preset state are keyed by competition scope rather than one global `groupPhaseId`.

- [ ] Add the same scope selector to step 3 and load phase summaries for the selected category/division.
- [ ] Send the selected division ID to the existing structure preset endpoint when separation is enabled.
- [ ] Keep the current pool, knockout-only, and league presets, storing each scope’s chosen format/options independently.
- [ ] Preserve edit-mode behavior for existing phases: show each scope’s current summary and never offer a fresh preset over an existing structure.
- [ ] Check `git diff --check`; rely on PR CI for build validation.

### Task 5: Generate the pool calendar per competition and protect publication readiness

**Files:**
- Modify: `apps/mobile/src/app/organizer/pages/tournament-wizard/tournament-wizard.page.ts`
- Modify: `apps/mobile/src/app/organizer/pages/tournament-wizard/tournament-wizard.page.html`
- Modify: `apps/mobile/src/app/organizer/core/tournament-creation.service.ts`
- Inspect: `apps/api/src/tournaments/tournaments.service.ts`

**Interfaces:**
- The selected scope resolves its own pool phase and generated `MatchSummary[]`; the existing schedule endpoint remains phase-ID based.
- Publication continues through the existing publish endpoint and its server-side readiness checks.

- [ ] Add the scope selector to step 4 and resolve a pool phase only from the selected category/division.
- [ ] Generate, reload, and shift matches only for that scope’s pool phase; switching scope clears the prior match list and date/field-derived values are reloaded for the new phase.
- [ ] Keep knockout phase scheduling in the dedicated organizer Calendar surface; do not generate another scope’s final matches from the wizard.
- [ ] Inspect the API publication readiness logic and ensure it checks each configured competition; if it currently validates one category only, extend it to all real categories and separated division scopes without weakening existing checks.
- [ ] Check `git diff --check`; rely on PR CI for API/Web/mobile build and workflow validation.

### Task 6: Prepare the Mobile Creation PR

- [ ] Review create and edit paths for duplicate categories after retry and confirm the original single-category path keeps its defaults.
- [ ] Open the PR against `master`; let the repository’s configured CI run, fix any reported failure, and merge only after required checks are green.

