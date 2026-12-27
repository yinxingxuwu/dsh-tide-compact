# Changelog

## 1.1.0 - 2026-12-28

Memory-retention release.

- Add a dedicated, weighted `completed` section to the working-memory ledger
  and card. Explicit completed/verified work is extracted separately from
  decisions, plans, questions and failures; mixed sentences keep both the
  landed clause and the remaining next step.
- Record explicit shell-output pass/publish markers as positive verification
  leads, and stop treating `0 failed` / `0 failures` as errors. Source listings,
  grep hits, code excerpts, lowercase `*_ok` words, partial passes and
  explicit `not all tests passed` lines are rejected; `0 tests failed` counts
  as zero errors. Non-execution tools never contribute verification evidence.
- Archive completed `todo_write` items even after a newer snapshot drops them,
  and hide the duplicate from the active todo snapshot.
- Conservatively resolve matching older open loops when later completion
  evidence arrives, using exact normalized task equality only (no partial
  action-overlap matching), while keeping unmatched ledgers untouched.
- Migrate legacy sidecars once: promote recorded completion statements and
  completed todo history into the new section without deleting normal
  decisions or future plans. Load-time revalidation self-heals false positives
  written by an earlier build and scrubs source-style error listings.
- Give completed milestones a longer retention reserve, prioritize them in the
  card, reclaim unused section budget for completed progress and constraints,
  and raise default `memoryAnchorChars` from 4,000 to 5,200.
- Add regressions for extraction, false-done guards, tool verification,
  legacy migration, loop resolution, card visibility and a real pre-step fold.
  Also cover imperative/future phrasing, partial tool output, partial action
  overlap, postposed conditional plans, long-todo duplication and integrity of
  tight-budget cards.
  Backend suite now passes 81 checks.

## 1.0.2 - 2026-12-27

Plugin marketplace submission release. No runtime behavior change.

- Add the required DSH Plugin marketplace listing authorization statement to
  README.md with a link to https://dsh-plugin.org/.
- Use the full `dsh plugin --profile web add ...` installation command form
  for npm and GitHub sources.
- Refresh runtime version labels to match the package version.

## 1.0.1 - 2026-12-27

Documentation release. No runtime behavior change.

- Add a Chinese-first introduction, usage guide, compatibility boundaries and
  data notes to README.md ahead of the English documentation.
- Use a Chinese plugin description and extra Chinese discovery keywords for the
  npm package card.
- Refresh runtime version labels to match the package version.

## 1.0.0 - 2026-12-27

First public release.

- DSH 0.4.0-rc.1 compatibility for guarded context compaction, including the
  routed-quote summary contract and rc.1 standard preset takeover.
- Three-stage guard: native tool-result pruning, bounded model summaries and a
  deterministic extractive checkpoint fallback through the native transaction
  engine.
- Fail-closed hard limit, timeout/cancellation fencing, breaker and bounded
  per-step work.
- Settings page, `/tide [light|standard|deep]` one-shot queue, and dry-run
  default for safe observation before arming.
- Working-memory anchors and the read-only `tide_recall` tool for the original
  append-only session history.
