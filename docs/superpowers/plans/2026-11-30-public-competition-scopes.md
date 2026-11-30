# Public Competition Scopes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let public visitors choose “Toutes” or one category/division on Équipes, Classement, and Matchs, with no selector when only one effective competition exists.

**Architecture:** The public API exposes the tournament separation flag, category divisions, and optional division filters. `TournamentContextService` owns the effective public scopes and the selection persisted in URL query parameters; the shell renders one shared select menu and each page renders data for the selected scope or grouped data for “Toutes”.

**Tech Stack:** NestJS, Angular, TypeScript, shared-models, Transloco.

**Spec:** `docs/superpowers/specs/2026-11-30-competition-scope-all-clients-design.md`

## Global Constraints

- The competition identity is the pair **category + optional division**.
- A division is not a duplicated category: registration, fees, and capacity remain attached to the parent category.
- With `divisionsAsSeparateCompetitions` off, one competition is available per category; a team’s division does not restrict its opponents.
- With it on, each category/division pair is distinct and unassigned teams use `Sans division`.
- “Toutes” never combines standings from different competitions.
- Hide the selector when there is only one effective competition scope; show the sole scope directly.
- Keep all existing tournament and team data intact when changing the selected scope.
- Public routes remain slug-based and must not expose organizer-only data.

---

### Task 1: Extend public category and competition contracts

**Files:**
- Modify: `libs/shared-models/src/lib/models.ts`
- Modify: `apps/api/src/tournaments/public.controller.ts`
- Modify: `apps/api/src/tournaments/public.service.ts`
- Modify: `libs/api-client/src/lib/public-api.service.ts`

**Interfaces:**
- Add public `Division` and `CompetitionScope` shapes in shared models. `CompetitionScope` contains `categoryId: string`, `divisionId: string | null`, and a stable `key: string`.
- Add `divisionsAsSeparateCompetitions: boolean` to `PublicTournament`.
- Add `divisions: Division[]` to the public `Category` result type.
- Add `divisionId: string | null` to shared `CompetitionPhase` so public and organizer clients can label phase results with their competition scope.
- Change `PublicApiService.listPhases` to accept `(slug, categoryId, divisionId?)` and `listTeams` to accept `(slug, categoryId?, divisionId?)`. Encode null division as `divisionId=none`.

- [ ] Add the two shared interfaces and widen public `Category` and `PublicTournament` to match the existing API JSON.
- [ ] Return `divisionsAsSeparateCompetitions` from `PublicService.getTournament` and retain the divisions already returned by `CategoriesService.list`.
- [ ] Add optional `divisionId` query parsing to the public phase and team controller routes; pass the parsed filter to `PublicService`.
- [ ] In `PublicService`, forward the filter to the existing phase/team services and reject a division that does not belong to the requested category/tournament.
- [ ] Add `HttpParams` construction to the two `PublicApiService` methods; omit the division parameter when no specific division scope was requested.
- [ ] Run `git diff --check` and inspect the endpoint signatures against existing callers. Rely on the existing PR CI workflows for build and test validation; do not add or run tests locally.

### Task 2: Share scope selection in the tournament shell

**Files:**
- Modify: `apps/web/src/app/core/tournament-context.service.ts`
- Modify: `apps/web/src/app/shell/tournament-shell.ts`
- Modify: `apps/web/src/app/shell/tournament-shell.html`
- Modify: `apps/web/src/app/shell/tournament-shell.scss`
- Modify: `apps/web/public/i18n/de.json`
- Modify: `apps/web/public/i18n/en.json`
- Modify: `apps/web/public/i18n/es.json`
- Modify: `apps/web/public/i18n/fr.json`
- Modify: `apps/web/public/i18n/it.json`
- Modify: `apps/web/public/i18n/pt.json`

**Interfaces:**
- `TournamentContextService` exposes `categories`, `competitionScopes`, `selectedScope` (`'all' | CompetitionScope`), and `selectScope(scope)`.
- Query state is `scope=all` or `categoryId=<id>` with optional `divisionId=<id|none>`.

- [ ] Load public categories once in the per-tournament context after the tournament detail is fetched.
- [ ] Build one option per category when division separation is off; when on, build one option per division plus the null-division option for each category.
- [ ] Parse and validate query parameters against the built options. Choose `all` when there is more than one scope and no valid query is present; use the sole option when only one exists.
- [ ] Add the compact select menu directly below the public tournament tabs. Render it only when the effective scope count is greater than one; its options are `Toutes` and each scope.
- [ ] When only one scope exists, hide the select control and show that category/competition as a small static label in the same shared area.
- [ ] Update selection and query parameters together, and set public tab links to preserve query parameters.
- [ ] Add localized labels for the selector and `Toutes` in all six supported languages.
- [ ] Check `git diff --check` and the six JSON files’ syntax; rely on PR CI for build validation.

### Task 3: Filter and group public teams

**Files:**
- Modify: `apps/web/src/app/pages/team-search/team-search.page.ts`
- Modify: `apps/web/src/app/pages/team-search/team-search.page.html`
- Modify: `apps/web/src/app/pages/team-search/team-search.page.scss`

**Interfaces:**
- Consume the shared `TournamentContextService.selectedScope`; remove the page-local category selector and selected-category state.
- Keep existing search and favorites behavior.

- [ ] Subscribe to shared scope changes and reload teams with no filters for `all`, or category and optional division filters for one scope.
- [ ] Group `all` results by category and division; leave a single-scope result list in its existing compact layout.
- [ ] Keep category/division labels visible on team rows and preserve search/favorites sorting within each displayed group.
- [ ] Remove the old per-page “All categories” tabs so the shell selector is the only public scope control.
- [ ] Check `git diff --check`; rely on PR CI for build validation.

### Task 4: Filter public matches by scope

**Files:**
- Modify: `apps/web/src/app/pages/schedule/schedule.page.ts`
- Modify: `apps/web/src/app/pages/schedule/schedule.page.html`
- Modify: `apps/web/src/app/pages/schedule/schedule.page.scss`

**Interfaces:**
- Consume `TournamentContextService.selectedScope` and the new public API filters.
- Keep current phase, status, search, and realtime match behavior.

- [ ] Load phase lists and matches only for the chosen category/division when one scope is active.
- [ ] For `all`, load phases across all effective scopes, then use the existing match endpoints for those phases and brackets.
- [ ] Keep the existing chronological schedule, adding a visible category/division label to every match in `all` mode.
- [ ] Clear phase/status state when the context changes so the prior scope’s phase ID is not reused.
- [ ] Check `git diff --check`; rely on PR CI for build validation.

### Task 5: Keep public standings separate in “Toutes” mode

**Files:**
- Modify: `apps/web/src/app/pages/standings/standings.page.ts`
- Modify: `apps/web/src/app/pages/standings/standings.page.html`
- Modify: `apps/web/src/app/pages/standings/standings.page.scss`

**Interfaces:**
- Consume the same shared scope state as Teams and Matchs.
- Store standings data per effective scope and phase; never merge rows across scopes.

- [ ] Load only the active scope’s phases and standings for an individual selection.
- [ ] For `all`, fetch every scope independently and render separate category/division sections with each scope’s own phase tabs, pool tables, brackets, and final ranking.
- [ ] Remove the local category tabs and reset phase, round, and bracket navigation when the public scope changes.
- [ ] Keep the single-scope layout unchanged when the selector is hidden.
- [ ] Check `git diff --check`; rely on PR CI for build validation.

### Task 6: Prepare the Public Web PR

- [ ] Review the diff to confirm all three public pages use the same context and no standings are aggregated across scopes.
- [ ] Open the PR against `master`; let the repository’s configured CI run, fix any reported failure, and merge only after required checks are green.

