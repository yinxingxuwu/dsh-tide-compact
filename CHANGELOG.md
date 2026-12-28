# Changelog

## 1.8.0 - 2026-12-28

- **Explicit phase epoch.** Only a user message matching a strict structural
  switch command (开始新任务/新任务：/切换到/换个任务/重置或清空待办, or
  matching English commands) sets `phaseSwitchSeq`. Merge increments
  `phaseEpoch` once per unique switch seq (last 64 remembered).
- Open loops from earlier epochs are rendered under a dedicated dormant-task
  section. They are not auto-closed, retired or deleted; raw recall is
  unchanged. Checkpoint statements are assigned to the previous epoch and
  cannot revive a dormant loop; a direct assistant restatement after the
  switch is assigned the new epoch and returns to active.
- New generated title/prefix are excluded from later extraction. Regression
  covers casual follow-up not switching, explicit switch, replay idempotency,
  checkpoint non-revival and direct-restatement revival. Backend suite passes
  103 checks; clients and real rc.1 compatibility are rerun before release.
  Threshold stays 0.62.

## 1.7.0 - 2026-12-28

- **Explicit expiry.** User instructions containing an explicit absolute date
  and an expiry cue (e.g. 有效到 2026-12-31 / 截止 2026-12-31 / valid until)
  persist `expiresAt` as the inclusive UTC end of that day. After it passes,
  the item moves to a history-only "expired clues" section with an `expired:`
  coverage key; it stays in the ledger and raw history, and `tide_recall`
  remains unchanged. Relative words (today/tomorrow) and invalid calendar
  dates add no expiry (fail open). Restatement keeps an existing expiry; a new
  explicit expiry wins. Promoted constraints inherit the message expiry.
- **Kind-tiered aged demotion.** With `staleClueAgeEvents` as the base (6000),
  low-weight user requests age after 0.5× (3000), decisions after 1× (6000),
  open loops after 1.5× (9000); explicit `user-constraint` rows and weight >= 3
  constraints still never age out. Integer factors and `>` boundaries.
- New regression covers inclusive-day expiry, raw recall after expiry,
  invalid-date fail-open, restatement expiry persistence and all three tier
  boundaries. Backend suite passes 102 checks; live/release clients and real
  rc.1 compatibility are rerun before release. Threshold stays 0.62.

## 1.6.0 - 2026-12-28

- **Aged retrieval demotion (display only).** `staleClueAgeEvents` (default
  6000, clamped 1000..50000) separates active display from old clues when
  `maxSeq - latestDirectSeq` exceeds the window. Old ordinary decisions,
  open loops and low-weight user requests move to a final "old clues" section;
  explicit `user-constraint` rows and weight >= 3 constraints never age out.
  Direct restatement refreshes `lastDirectSeq` and returns the row to active.
  Rows are not deleted or marked invalid; `tide_recall` still reaches them.
  Distinct `aged:` manifest keys let delta cards disclose the move once and
  prevent repeats. Based on storage-vs-retrieval strength and
  availability-vs-accessibility (Bjork; Tulving), temporal-validity separation
  and recency-only ranking; no random decay or physical forgetting.
- **Checkpoint narrative precision.** Checkpoint summaries no longer promote
  ordinary prose to decisions by broad keyword hits. Only explicit
  decision/rule/root-cause prefixes survive (optionally after a short colon
  lead-in); outcomes, progress counts and quoted reminders stay out. Existing
  checkpoint-sourced decision rows are migrated idempotently to low-trust
  assistant notes on sanitize. Fixes the false positive where the word
  `结论` inside the prefix made `结论：保留…` look like a release-verdict note.
- Live dry migration on three huge sidecars reduced decisions 160→55, 121→33
  and 160→76; 55/33/76 remain active-ish after age split and old loops/user
  requests are demoted from the active card. Backend suite passes 101 checks;
  live/release clients and real rc.1 compatibility pass. Threshold stays 0.62.

## 1.5.0 - 2026-12-28

- **Resumable oldest-first native backfill.** New/old sessions without a
  ledger no longer import only the latest 8 native compactions and mark older
  commits as recognized-but-skipped. `nativeBackfillBatchSize` (default 8,
  clamped 1..64) selects the oldest unseen commits per pre-step in `endSeq`
  order; `backfillDone` stays false until the remaining count is zero, and the
  next pre-step resumes after the durable watermark. Progress is audited as
  `memory-backfill-progress {found, selected, remaining, done}`. Existing
  completed/fork ledger behavior is unchanged.
- **English backend diagnostics.** The client now localizes degraded,
  native-pending, fallback-ok and blocked summaries and maps stop reason codes
  (transaction timeout, summary failure, engine unavailable, no progress,
  post-commit measurement, etc.) into readable English. English panels no
  longer leak raw Chinese backend warnings/errors; Chinese panels keep the
  original text.
- Backend suite now passes 100 checks (backfill test covers two batches,
  resumption, completion and later fold); clients and real DSH 0.4.0-rc.1
  compatibility are rerun before release. Threshold remains 0.62.

## 1.4.0 - 2026-12-28

Recall completeness and memory patch. No threshold, compaction-policy or
ledger-shape change.

- **Seq fallback.** `recallSessionHistory({ seq })` still prefers `eventAt`,
  but falls back to the same read-only `historyEvents` views as query mode
  (`snapshotEvents`, `readEvents`, or an events Map). Wrappers/test doubles
  without `eventAt` can now read an original event by seq instead of being
  told it is missing.
- **Standalone tool/call search.** Query mode indexes standalone `tool/call`
  events by tool name and arguments, including case-insensitive path/identifier
  lookup. `tide_recall` calls and their echoed results remain excluded;
  credential-shaped values are redacted before the 200k event cap.
- **Lazy hit materialization.** The sweep keeps only `{ev, score, first}`
  metadata for every matching event. Only the final top `limit` hits reload
  and clean their bodies for snippet rendering, avoiding retention of a full
  cleaned copy for every hit on large sessions.
- Backend suite passes 100 checks (new standalone tool/call + snapshot/Map seq
  fallback test); live/release clients and real DSH 0.4.0-rc.1 compatibility
  are rerun before release.

## 1.3.2 - 2026-12-28

Keep Tide's original threshold; keep only the usage-meter fix.

- **Restored plugin threshold.** After operator feedback, Tide's default
  `thresholdRatio` is back to 0.62 (the 1.3.1 0.90 change is withdrawn), and
  `computeBudget` restores the original hard line `messageBudget - safety`
  (1M window with 256k reserve: threshold 650,117, hard 736,724; strength
  presets 0.67 / 0.62 / 0.52). The official DSH Basic 0.90 threshold was never
  modified.
- **Kept the official-meter fix.** Once the provider returns real usage,
  pressure uses `totalTokens` alone instead of `max(rawTotal, weightedTotal)`;
  the conservative character estimate stays as pre-meter fallback, diagnostic
  and range-selection weight. So ~340k real tokens (32%) no longer look like
  650k; compaction occurs at the plugin's original ~62% real usage.
- Backend suite passes 99 checks on live/release; clients and real DSH
  0.4.0-rc.1 compatibility are rerun before release. 1.3.1 is superseded.

## 1.3.1 - 2026-12-28

Threshold-alignment patch. No memory or UI policy change.

- **Real usage is authoritative.** `effectiveTotal()` previously returned
  `max(rawTotal, weightedTotal)`. The conservative CJK/code character estimate
  could price ~340k real tokens at ~650k, so Tide compacted when the DSH UI
  showed only ~32% of the 1M window. Once `totalTokens > 0`, pressure decisions
  now use that official meter alone; the weighted estimate remains only the
  pre-first-meter fallback, diagnostic output and range-selection weight.
- **Default threshold matches official Basic.** `thresholdRatio` is now 0.90
  (was 0.62). The hard safety line is `contextWindow - safety` (975,176 on the
  1,048,576 window) instead of `messageBudget - safety` (old 736,724), so the
  90% soft threshold is reachable. On that window: threshold 943,718, hard
  975,176. Light/standard/deep thresholds resolve to 0.95 / 0.90 / 0.756.
- **Retention/summary budgets unchanged.** `reservedCompletion` remains
  deducted from `messageBudget` for `retainTokens`, `summaryRangeBudget` and
  `fallbackChunkBudget`; only the pressure threshold/hard-line basis follows
  DSH Basic, which also does not deduct the routed output reservation.
- Regressions updated to the new band and added coverage proving a real meter
  below threshold wins over a much larger CJK estimate. Backend suite passes
  99 checks; live/release clients and real DSH 0.4.0-rc.1 compatibility are
  rerun before release.

## 1.3.0 - 2026-12-28

Memory signal-quality release. No new compaction policy, no model/embedding
conflict judge and no host UI replacement.

- **Assistant process narration is low-trust.** Audit verdicts, remaining-work
  snapshots, candidate fixes and old self-test narration become
  `assistantNotes` instead of durable decisions/completions. Real landed
  outcomes (`修复了`, `跑过了`, `全部通过`, explicit publish completion) stay
  completed. Legacy ledgers are reclassified on sanitize without deleting
  text.
- **Tool-aware evidence extraction.** Only execution tools (bash/shell/pwsh/
  cmd/run/etc.) scan arbitrary output; read/grep/web/wait_agent prose and
  source excerpts never become errors. Real compiler/runner/test failures and
  structured JSON failure envelopes are captured; `isError:true` remains an
  explicit signal. Error atoms persist `verified` so clipping the keyword
  cannot erase them on reload. `isError:false` and zero-error output stay clean.
- **Semantic version supersession.** Selftest/publish families keep the
  highest full semver (`1.10 > 1.9`, stable > rc, `rc.10 > rc.2`), same-version
  rerun keeps the latest direct result, late lower versions cannot revive and
  distinct packages/ids stay separate. Superseded entries remain in history and
  delta/full cards explicitly say replaced or same-version rerun. A bounded
  `versionWinners` map survives history/active-item eviction.
- **Explicit retraction with authority and polarity.** User constraints/
  decisions can be withdrawn by direct user wording; assistant decisions can
  retire only their own decision lineage. Questions, conditions, proposals,
  warnings, double negatives and opposite-polarity rules never match.
  A→B→A→B reassertion is supported with fixed-size hash lineage, including
  split sentences and >520-char messages. Retracted constraints are masked in
  their long base brief; long briefs no longer render promoted constraints
  twice.
- **Render priority and exact rules.** Active todos, open loops and explicit
  constraints get the first floor; completed milestones yield at 600 chars and
  return at 800+. Explicit constraints render whole up to 800 chars. Real
  `[已完成]`/`[待办]` status lines are extracted again while generated Tide
  lines (`[待办 · seq N]`, `[已取代 ·`, etc.) stay filtered.
- **Linear redaction and replay guards.** URL basic-auth redaction uses a
  linear scanner on dense URL lists (no quadratic backtracking); `xapp-` Slack
  tokens are redacted. Tool-output copies of memory cards/ledger dumps and
  mixed-version single lines cannot self-feed as current completions.
- **Review gates and limits.** Two independent audits found no P0; all P1 and
  P2 findings (authority/polarity/long-message retraction, completion/note
  false classification, error misses/prose/truncation, prerelease/version
  wording/history cap, exact-rule duplication, full-card notices, URL
  backtracking) are fixed and regression-tested. Backend suite now passes 99
  checks; client action tests and real DSH 0.4.0-rc.1 compatibility run before
  release. Not included: host chat `compact` title wrapper, recall seq fallback/
  tool-call search, retraction history beyond the bounded 40-entry notice log.

## 1.2.2 - 2026-12-28

Audit-hardening release. No new compaction policy.

- **Linear credential redaction (security).** Bound URL scheme length and
  delimiter-anchor URL basic-auth redaction so a 200k no-space token, dense
  repeated `http://x` runs, or a long token glued to preceding text no longer
  causes quadratic backtracking on the pre-step or `tide_recall` path. Redact before
  truncation everywhere (including the recall event-size cap), handle empty
  usernames and `/` in passwords, add Slack `xox?-`, quoted secrets with
  spaces, multi-value Cookie/Set-Cookie headers, `redis://:pass@host` and
  additional token/session keys.
- **Fork/side/rewind memory continuity.** A seeded child session rebuilds its
  derived ledger from the whole inherited compaction prefix instead of only
  the newest eight. Visible parent cards without this session's
  `handoffMarks` no longer defer updates indefinitely: the newest marked
  visible card is the cumulative baseline; if none is marked, Tide sends one
  full baseline. Marks keep only the visible baseline(s) plus the new card
  instead of 32 cumulative copies; shown coverage cap rises from 500 to 2000.
- **Chronological display.** Constraints, decisions, completed items and loops
  show the latest direct sequence; a restatement/re-completion is marked
  `再次直接确认（原 seq N）` so an old `seq` cannot make a current decision look
  earlier.
- **No second-order re-ingestion.** Headerless/single-line quoted card content
  (instruction, todo, decision, footer, disclaimer, old delta note) is removed
  before statement splitting; `tide_recall` results are never extracted as new
  error/completion atoms.
- **Reload safety and bounds.** Persist a verified classification on
  completion atoms so clipping the evidence words does not erase valid
  completions on reload; sanitize enforces every ledger LIMIT; a low-trust
  checkpoint restatement cannot resurrect a closed loop; direct reopen still
  works.
- **Persistence ordering.** Corrupt sidecars emit an audit event instead of
  failing silently. A failed memory sidecar write rolls back the in-memory
  merge and stops reconciliation instead of recording the fold as durable.
  Reconciliation advances its durable watermark only after the session flush.
- **UI disclosure.** Settings now disclose that model-switch/overflow recovery
  remain inherited official Basic, show the visible TideEngine instance
  version/mode with a hot-reload note, qualify the `installed` guidance for
  custom presets, handle contradictory/unknown ownership fields neutrally, and
  wrap long phase text. `compact` in the chat is formally described as the
  host UI command/progress title (`message.compaction.commandTitle`), not a
  transaction or provider name.
- Backend suite now passes 90 checks; client action tests and real DSH
  0.4.0-rc.1 compatibility are rerun before release.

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
