# Category and division competition scopes across clients

**Status:** Approved by the user on 2026-11-30.

## Objective

Extend the existing “divisions as separate competitions” feature so organizers can create and manage multi-category, multi-division tournaments in the mobile app, public visitors can browse one competition at a time, and organizer score, calendar, and standings views remain understandable on Web and mobile.

The competition identity remains the pair **category + optional division**. A division is not a duplicated category: registration, fees, and capacity remain attached to the parent category.

## Current state

- The API and Web administration already support divisions on teams and phases, a tournament-level `divisionsAsSeparateCompetitions` setting, and division-aware filtering in Web Structure and Calendar.
- Web standings and organizer mobile Structure/Standings do not yet apply this scope consistently. The Web and mobile live score pages currently load phases across categories into one view.
- The mobile tournament wizard creates one category automatically and its team, structure, and calendar steps operate on that category only.
- Public Web pages have independent category selectors. The public team page includes “All categories”; public phase and team endpoints do not yet accept a division filter. The public tournament payload does not expose whether divisions are separate competitions.

## Competition scope rules

The shared client-side selection is `{ categoryId, divisionId }`, where `divisionId` may be null.

Organizer selectors use the exported `buildCompetitionScopes` helper from `shared-models` to build these options consistently. Each option key is `${categoryId}|${divisionId ?? 'none'}`; the helper preserves category/division order and adds a null-division option only under the rules below.

- With `divisionsAsSeparateCompetitions` off, one competition is available per category. Existing behavior remains intact; a team’s division is descriptive and does not restrict its opponents.
- With it on, each category/division pair is a distinct competition. A category with divisions exposes each division; show the `Sans division` scope only when at least one team in that category is unassigned. A category with no configured divisions remains one unassigned scope.
- Teams, phases, groups, brackets, qualification rules, standings, and generated matches remain within their category/division scope. No data is migrated or deleted by selecting another scope.
- Registration remains category-scoped. A registration does not create a division or choose one for the organizer.

## Public tournament experience

When there is more than one effective competition scope, add a compact, clearly labeled select menu directly below the tournament tabs and above each tab’s content. It shows the active value (for example, “U8 · Élite”) with a chevron, and offers “Toutes” followed by each category/competition scope. Keep it visible but small, in the same position on Équipes, Classement, and Matchs. If there is only one effective scope, hide the selector and display that category/competition by default.

“Toutes” is available only when there are multiple effective scopes. It displays all categories while keeping their content distinct: teams are grouped by category/division, standings are rendered as separate blocks and never combined, and each schedule match visibly identifies its category/division. Selecting an individual scope filters to that competition alone. When divisions are not separate, the individual options are categories; when enabled, they are category/division pairs. A single category with multiple separated divisions has multiple effective scopes and therefore still shows the selector.

The selection is stored in query parameters (`scope=all`, or `categoryId` and optional `divisionId`). Navigation between public tabs preserves it, and a copied URL opens the same selection. If the parameters are absent or invalid, select “Toutes”.

The public API adds the separation flag to the public tournament payload and accepts the optional division filter for public category phase lists and team lists. `divisionId=none` represents unassigned teams/phases when filtering a separated category.

## Mobile tournament creation

Keep the existing five-step wizard and preserve its quick single-category path.

1. **Infos:** replace the implicit category creation with a category editor. Start with one category named after the sport, allow adding/removing categories, and let the organizer add divisions under each category. Add the tournament-level separation switch. In edit mode, preload and edit the same category/division list. Save the tournament first, then its categories and divisions; retain successful IDs and resume incomplete saves on retry rather than creating duplicate tournaments or categories.
2. **Équipes:** add a competition selector. When separation is on, adding a team assigns it to the selected category/division. When it is off, the category is the scope and each team can optionally be assigned to a division. Team lists and edits stay within the selected category and, in separated mode, selected division.
3. **Structure:** reuse the same selector. Load and save phases/presets for only that category/division. Keep the current preset controls and preserve their existing validation.
4. **Calendrier:** reuse the same selector and operate on that scope’s pool phase. Final-phase generation/scheduling stays available in the organizer Calendar screen and is included in the cross-client scope work below.
5. **Publication:** keep existing publication checks and ensure every configured competition is included in the server-side readiness result before publication.

The editor must retain the current single-category defaults, while create and edit modes both support category/division CRUD and must not silently fall back to the first category.

## Organizer administration across Web and mobile

- **Structure:** use the same category/division option labels and pass `divisionId` to phase, team, and structure-preset APIs. Keep each division’s phases and rules independent.
- **Calendar:** scope pool schedules and knockout phases by category/division. Generating the final phase processes all knockout tiers belonging to the selected scope, never another division. Existing match placement, field selection, and scheduling behavior remains unchanged.
- **Classement:** load only phases under the selected scope. Pool tables, qualification states, knockout brackets, final ranking, and unresolved ties must never combine divisions.
- **Scores:** retain the day-of benefit of seeing all active matches at once. Group Web and mobile score views by competition scope, with the category/division name visible beside each group/rotation. Score entry remains available for every match without requiring a scope switch.

The selection state can be local to each organizer page; it does not need to survive navigation between separate admin screens. Within a screen, changing scope reloads the related phases and matches and clears selection state that belongs to the prior scope.

## API and data flow

- Reuse `CompetitionPhase.divisionId` and existing organizer filtering endpoints. Add optional division filters only where a page/service currently omits them.
- Add division-aware options to the mobile tournament creation and organizer services; the API already accepts division IDs when creating teams, phases, and structure presets.
- Extend public category/phase/team payloads and filters without changing registration or fee semantics.
- Do not introduce synthetic categories or duplicate category records for divisions.

## Compatibility and safety

- Existing tournaments with the switch off keep category-level behavior and retain their team, phase, match, and score records.
- A change in selected scope only changes the view. It never resets or regenerates schedules.
- Continue using server-side validation to prevent cross-category/division group assignments and qualification links. UI filtering is not the security boundary.
- Reuse the API’s existing guards for destructive category/division/mode changes. Any change that could orphan or invalidate a phase or match must be rejected or require the existing explicit reset/removal flow; it must not silently delete data.

## Delivery sequence

1. **Public Web:** shared selector, URL persistence, public API division filters, and one-scope team/standings/match views.
2. **Mobile creation:** category/division setup and separation option, then scope-aware team, structure, and calendar steps.
3. **Organizer Web/mobile:** complete scope handling for Structure, Calendar/finals, Standings, and grouped Scores.

Each stage is a separate PR so the current behavior can be reviewed and CI can pass before the next surface is changed.

## Verification

- Run the repository’s existing Web, mobile, API, and Playwright CI checks for each PR; do not add a new test suite as part of this design unless requested.
- Verify a non-separated tournament still shows one scope per category.
- Verify a separated category shows each division and shows `Sans division` only when the category has unassigned teams; switching never mixes teams, phases, brackets, rankings, or matches.
- Verify the selector is hidden for a single effective scope and defaults to that scope; it appears for multiple categories or multiple separated divisions.
- Verify “Toutes” keeps teams and standings grouped by category/division, never combines standings, and labels every match with its competition.
- Verify individual public scope selection survives navigation among Équipes, Classement, and Matchs and survives opening a copied URL.
- Verify mobile can create multiple categories/divisions, assign teams to scopes, configure each competition, and publish only when each configured competition passes the existing readiness checks.
- Verify Web and mobile Scores show every match, grouped under its correct category/division.

## Design self-review

- The category/division pair is the same identity already used by the API and Web Structure/Calendar; no competing data model is introduced.
- The public selector appears only for multiple effective scopes, includes “Toutes” and one-scope choices, and never merges standings across competitions.
- The no-division case is explicit in both public and organizer experiences.
- The score screen behavior reflects the user’s choice to show all matches grouped, rather than switching to one competition at a time.
- Existing registration, fee, and capacity behavior stays category-scoped.
- The staged delivery order starts with the already-approved public selector, then adds mobile creation, then completes organizer views.
