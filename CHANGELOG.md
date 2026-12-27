# Changelog

## 1.2.1 - 2026-12-28

Wording-only patch; no compaction or memory behavior change.

- Clarify the Tide settings panel so ownership is unambiguous: phases say
  “潮汐正在做模型摘要 / 潮汐摘要完成 / 潮汐确定性检查点兜底” instead of
  “原生摘要”, and the policy line reads “自动压缩：潮汐守卫 · 事务内核
  DSH compactRegion（借用 DSH 官方实现）”.
- When armed, the ownership line now notes that `compact` in the chat card is
  the host's generic transaction label, not an indication that the official
  provider still owns ordinary pressure.
- The official chat UI's hard-coded `compact` command title and `/compact`
  command are intentionally not patched by this plugin.

## 1.2.0 - 2026-12-28

Memory-integrity and incremental-handoff release.

- Make Tide's own deterministic digests, full memory cards and delta cards
  opaque to later extraction. Previously a folded card was re-parsed as new
  evidence, nesting provenance prefixes and inflating every section on each
  round-trip. Headers, section titles, footers, provenance-prefixed lines and
  quoted card blocks are now stripped or rejected; a three-generation
  digest round-trip stays count-stable.
- Preserve evidence time and trust in the ledger. Atoms track `firstSeq`,
  `lastSeq` and `lastDirectSeq`; a checkpoint restatement no longer refreshes
  the fact's time or closes a newer loop, while a genuinely later direct
  completion still does. Exact normalized task equality is required.
- Stop counting "confirmed the plan" as completed work (`已确认` removed from
  the completion predicate), and classify full sentences before storage
  clipping so a completion after character 520 is not lost.
- Deliver compact deltas while an older memory card is still visible. Coverage
  is tracked by keys of items actually rendered completely, not by a seq
  watermark; a tight full card's omitted items remain eligible, and a delta's
  mark stores cumulative coverage so it remains a baseline after older cards
  are folded away. Delta stays `source.form:'snapshot'` with Tide metadata in
  source fields; no second full card is stacked.
- Add occurrence identity for reopened loops and repeated completions, keep a
  bounded `closedLoops` history, and name the exact closed loop in the delta.
  Closure coverage follows rendered closure keys rather than the resolved-loop
  counter, so multiple closures that do not fit/complete in one delta arrive
  in later deltas instead of being swallowed. Constraints and decisions also
  key by their latest direct occurrence, so reversing a decision and later
  restating the original is visible again.
  A todo snapshot whose pending item later gains direct completion evidence is
  re-rendered as “待核对” in the delta even when the todo snapshot itself did
  not change.
- Keep tight cards useful: truncate only the last visible line to the remaining
  budget instead of dropping long priority sections, sort open loops by weight,
  and preserve the first constraint and completed milestone at 600/800/1200
  characters.
- Recall improvements: accept event `seq: 0` from rc.5 logs, report only the
  number of hits that actually fit in `max_chars`, redact the whole event
  before taking a snippet (so a slice starting inside a long Bearer token or
  PEM body cannot leak the tail), expand credential-shape coverage including
  npm/Hugging Face/Google/PyPI forms, and state in the tool description to
  search before answering or repeating earlier work.
- Strip body-only delta remnants (closure lines, compact header text and
  counters) even when a model summary drops the card header/footer, so a
  closed task cannot be re-extracted as an open loop. Coverage fingerprints are
  fixed-size hashes so long constraints are not repeatedly resent after key
  clipping.
- Add regressions for digest/card/delta round-trip idempotence, evidence time,
  loop reopen/close/re-close occurrences, tight-card manifests, cumulative
  visible-card coverage, todo reconciliation in deltas, seq-0 recall, honest
  display counts, and long-token/PEM recall redaction. Backend suite now
  passes 85 checks.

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
