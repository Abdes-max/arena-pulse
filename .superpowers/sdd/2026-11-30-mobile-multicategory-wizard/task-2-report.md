# Task 2 report

## Review fix

- Category and division names are required before leaving Infos; empty names are shown inline and cannot be silently skipped during save.
- The one-category minimum is stated in the UI; the last category cannot be removed.
- Corrected all category/division labels in German, French, Spanish, and Portuguese; reviewed labels in all six locales.
- Removing a saved category or division now calls the API in both create and edit mode; the row is removed locally only after success, so API dependency errors preserve the saved row.

## Checks

- `git diff --check` — passed.
- Node JSON check — all six locale files parse; all 10 added Infos labels exist in each locale and none contain replacement question marks.
- Saved category/division removal path inspected for create and edit mode; no automated tests run.
- Fixed the draft category type to omit the API's required `divisions` field before declaring draft divisions, allowing unsaved division IDs to remain optional.
- Automated tests — not run.

## PR #426 build follow-up

- `npm.cmd run build:mobile` — passed; Angular emitted existing budget/CommonJS warnings, with no errors.
- `git show --format= --check HEAD` — passed.
