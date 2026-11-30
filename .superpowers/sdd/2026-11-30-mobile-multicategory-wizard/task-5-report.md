
## Review fix: scope-safe schedule responses

- `generateSchedule()` and `shiftSchedule()` capture the selected competition key before their requests and apply returned matches/errors only if that key is still selected.

## Checks

- `git diff --check` — PASS (exit 0; no output).
- Tests/build — not run, as requested.
