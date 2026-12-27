# Changelog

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
