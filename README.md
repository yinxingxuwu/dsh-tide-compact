# Tide Compact · `dsh-tide-compact`

Window-aware, fail-closed context compaction for **DeepSeek Harness 0.4.0-rc.1**.

Tide Compact adds a guarded pre-step pipeline, a settings page, a one-shot
`/tide` command, compact working-memory anchors, and read-only recall of the
original append-only session history.

> Status: community plugin, not an official DeepSeek product. Installations
> start in **dry-run** mode. Review the status page before enabling live
> takeover.

## Highlights

- **Three-stage guard before every model step**
  1. prune oversized tool results through DSH's native pruner;
  2. compact bounded old ranges through DSH's native compaction transaction;
  3. if model summarization is unavailable or fails, run a deterministic
     extractive checkpoint through the same native transaction facade.
- **Fail closed at the hard limit** — Tide blocks an over-budget request rather
  than silently passing it upstream. It never writes the session surface
  directly; checkpoint frames, locks, replacement events and shrink proofs
  remain owned by the installed DSH engine.
- **Observable and bounded** — per-session serialization, explicit hard/soft
  thresholds, timeout and cancellation fencing, retry limits and a breaker.
- **Operator controls** — Settings → Tide Compact provides a live switch,
  dry-run switch, three strength levels, read-only state, and a per-session
  one-shot queue. `/tide [light|standard|deep]` queues the same operation from
  chat; it runs on the session's next model step, not immediately.
- **Working memory and recall** — successful compaction records a bounded
  memory anchor for later steps. The read-only `tide_recall` tool searches
  original events by keyword/path/identifier or reads an event by `seq`.

## Requirements

- DeepSeek Harness `0.4.0-rc.1` desktop or web host with the standard
  compaction packages installed.
- Node.js 22 or newer.
- Review your DSH profile before installing. Tide's bundle patch replaces the
  shipped `preset-standard` declaration with a copy whose isolated compaction
  provider is `dsh-tide-compact/compaction`.

Custom presets are not changed by the package. If you use a custom preset such
as a personal `xi` preset, configure its isolated compaction group separately
to use `dsh-tide-compact/compaction` if you want Tide there too.

## Install

From the DSH plugin manager or DSH CLI, install directly from the public GitHub
repository:

```sh
dsh plugin add github:yinxingxuwu/dsh-tide-compact
```

When the npm package is published, the shorter npm spec is also available:

```sh
dsh plugin add dsh-tide-compact
```

Restart DSH if your installation does not hot-load the plugin. Open
**Settings → Tide Compact** and confirm the status page and usage counters.
The packaged default is `enabled: true, dryRun: true`: Tide observes without
replacing the inherited automatic policy. Disable dry-run in the settings page
to arm live takeover.

Before enabling, disable or remove other context-compaction proxies that
replace DSH's native provider. Do not run two independent compaction systems
against the same session without understanding their interaction.

## Usage

- `/tide` queues one manual attempt using the current strength.
- `/tide light`, `/tide standard`, `/tide deep` queue one attempt at that
  strength without changing the automatic level.
- The settings page exposes `GET /tide-compact/state`,
  `POST /tide-compact/toggle`, and `POST /tide-compact/compact`. These routes
  require the host's authenticated web session.
- A queued attempt is consumed only by the session's next executable
  `agent/pre-step`. An idle session does not start a model call just because a
  request was queued. The queue is in memory and is lost on reload.

Strength changes affect only the automatic soft threshold, retained tail,
summary input budget and per-step attempt limit. The hard safety line, timeout,
pairing, shrink proof and extraction fallback safety checks are unchanged.

## How compaction stays native

Tide subclasses/loads the installed `BasicCompactionEngine` instead of
forking session storage. For model summaries it delegates to the native
`compactRegion`/transaction path. In deterministic fallback, it creates a
narrow facade over the same native engine and replaces only the model
summarization call with a structured extractive digest. Locks, transaction
events, checkpoint framing, `surfaceOp: replace`, source sequence tracking,
stability checks and `compaction/end` remain native.

New sessions in the `standard` preset resolve Tide's provider. Host reload does
not rewrite an already-running agent's preset revision; start a new session
(or restart DSH) after installation or provider changes.

## Working memory and data

- Runtime data lives under `~/.dsh/tide-compact/` (overridable with
  `dataDir`): `state.json`, `status.json`, `audit.log`, and derived `memory/`.
- Tide does not make its own network requests. Model summaries use the DSH
  model route selected by the host.
- Memory anchors are derived from compacted conversation events and may contain
  short quoted requirements, paths, commands, errors and tool metadata. Common
  credential-shaped strings are redacted before derived storage/rendering, but
  this is not a guarantee that every secret pattern is recognized. Treat the
  data directory as sensitive; the original append-only session log remains the
  source of truth and is not deleted by Tide.
- Deterministic extraction is statistical/pattern-based, not semantic
  understanding. It is an availability fallback, not a lossless summary.

## Known limits

- DSH compaction APIs are evolving. The public release targets `0.4.0-rc.1`;
  a host upgrade can require a matching plugin update.
- Timeout/cancellation fences stop Tide from starting overlapping work. A
  non-cooperative underlying promise cannot be force-killed by JavaScript; a
  still-running transaction is surfaced as `native-pending`.
- The pre-step estimate is conservative and can act earlier than the upstream
  tokenizer would. It is an estimate, with extra safety margin and a hard
  fail-closed boundary.
- The settings UI has component/hook-level automated tests, not a pixel-perfect
  browser visual suite. Native rc.1 provider and facade behavior is covered by
  the included real-module compatibility test.
- Deleting a message from the UI does not restore text already compacted into
  a checkpoint; use the original session log or `tide_recall` to inspect old
  material.

## Development and testing

The repository includes source and tests; the npm package intentionally ships
only runtime files and public documentation.

```sh
npm test
```

The rc.1 compatibility test needs the path to the installed
`@deepseek-ai/dsh-compaction-basic/lib/index.js`:

```sh
DSH_TIDE_COMPACTION_BASIC_MODULE=/absolute/path/to/dsh-compaction-basic/lib/index.js npm run test:rc1
```

The test suite covers budgets and pairing, native transaction/facade behavior,
timeout/cancellation and pending fencing, memory extraction/redaction/recall,
host routes and controls, client component actions, and rc.1 engine
compatibility.

## License

[MIT](LICENSE). See [NOTICE](NOTICE) for DSH preset attribution.
