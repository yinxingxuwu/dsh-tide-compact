# Tide Compact · `dsh-tide-compact`

本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。

## 中文介绍

**Tide Compact（潮汐压缩）** 是面向 **DeepSeek Harness 0.4.0-rc.1** 的开源上下文压缩守卫。它面向长对话和长任务：在每次模型步骤前保守估算上下文压力，需要时通过 DSH 原生事务压缩旧历史，并尽量保住后续仍然有效的约束、决策、已完成进展和未结事项。

### 为什么用它

- **三层护栏，自动兜底**
  1. 先用 DSH 原生 `tool-result-pruner` 剪掉过大的工具结果；
  2. 再对有限的旧区间执行有界模型摘要，结果写入 DSH 原生压缩事务；
  3. 模型摘要不可用、超时或失败时，通过同一个原生事务门面写入结构化确定性摘录，避免自动压缩直接断档。
- **到硬线就停，不偷偷硬闯**：上下文超过硬性预算时，Tide 宁可阻止这一次请求，也不把超预算内容原样放大给上游。锁、检查点框架、`surfaceOp: replace` 替换事件和缩减证明仍由已安装的 DSH 引擎负责，Tide 不直接改会话存储。
- **可观察、有边界**：每个会话串行执行，有明确的软/硬阈值、超时与取消围栏、重试上限、熔断器和每步工作量上限。
- **默认安全试运行**：安装后 `dryRun: true`，先观察状态页和预算读数，不自动接管；确认合适后，在 **设置 → Tide Compact** 关闭 dry-run 即可启用。界面还提供三档强度（轻量、标准、深度）、实时状态和每会话一次的手动队列。
- **`/tide` 手动触发**：`/tide`、`/tide light`、`/tide standard`、`/tide deep` 会排队一次压缩尝试，在会话下一次可执行的模型步骤前运行，不会额外唤醒空闲会话。
- **工作记忆与原文召回**：成功压缩后会记录一份有界的工作记忆锚点，供后续步骤参考。只读工具 `tide_recall` 可按关键词、路径、标识符搜索原始追加日志，或按 `seq` 读取原始事件。
- **完成后不丢账（v1.1）**：压缩后的锚点新增“已完成/已验证进展”独立栏，优先保留已发布、已修复、已验证、已写入等完成事实，不再让它们和普通旁白争抢决策栏。助手的完成陈述、待办工具里 `completed` 的任务、旧工具输出里明确的通过/发布线索会分开记录；后续完成证据会关闭同主题的旧“未完成”线索；升级后旧账本会自动迁移已有完成句和待办历史，不需要重建会话。
- **旧卡可叠增量，但不重复灌账（v1.2）**：折叠进来的 Tide 检查点、完整记忆卡和增量卡不会再被自己当成新事实二次抽取。旧卡仍可见时只补“尚未完整显示或状态已更新”的条目；覆盖按实际渲染指纹累计，紧预算漏掉的条目、重开的同句待办、再次完成和具体关闭的旧待办都不会被水位永久压掉。`tide_recall` 支持 rc.5 的 `seq 0`，按实际容量如实显示命中数，并在截取片段前脱敏整段凭据形态。
- **审计加固（v1.2.2）**：修复 URL 基本认证脱敏正则在超长无空格字符串上的二次回溯（pre-step / recall 可被卡住）；凭据先在完整文本脱敏再截断，补 Slack、Cookie 多值、含空格引号值、空用户名 URL 等形态。fork / side / rewind 子会话从完整继承前缀重建账本，不再只回填最近 8 次折叠；没有本会话 mark 的父卡会回退为一张全量基线而不是永久 defer。约束/决定/完成/loop 显示最新直接 `seq`，重申标明原 seq；缺首行的引用卡、旧 delta 尾句和 `tide_recall` 输出不再被二次抽取。sanitize 强制执行所有上限，已分类的完成线索不会因截断丢关键词而在重载时消失；已关闭 loop 不被低信任检查点复活。设置页补全模型切换/溢出恢复仍继承官方的披露与实例版本。
- **记忆信号质量（v1.3.0）**：助手/检查点的审计快照、候选修法和旧版本自测自述降为“助手过程笔记”，真实落地完成保留。错误/完成抽取按工具名与显式证据收窄，read/grep/web 的源码和散文不再污染；错误分类随账本持久化。验证/发布族按完整 semver（含 prerelease）只展示最新，旧结果留历史并在全量/增量卡说明取代或同版本重跑。用户可显式撤回旧约束/决定，助手只能撤回自己的决定，问句/条件/建议/双重否定不会误撤；重申链 A→B→A→B 用指纹保存，长 brief 同步遮蔽已撤回约束。预算优先当前待办/未完成/约束，明确约束最多 800 字，长 brief 不再重复整段；真实方括号状态行恢复抽取。另修复密集 URL 列表脱敏二次回溯并补 `xapp-`。不引入模型/embedding 冲突判断，宿主聊天卡 `compact` 标题仍不改。
- **保留插件原阈值，只修计量（v1.3.2）**：Tide 默认 `thresholdRatio` 恢复并保持原来的 `0.62`，硬线与安全余量恢复原算法；轻量/标准/深度仍为 0.67 / 0.62 / 0.52。1M 窗口下软阈值 650,117、硬线 736,724。只保留计量修复：provider 返回真实 usage 后压力判定用官方 `totalTokens`，不再被保守字符加权提前触发；真实约 34 万（32%）不会压，到真实约 62% 才触发。官方 Basic 自己的 0.90 阈值未改动。
- **原文召回补齐（v1.4.0）**：`tide_recall` 的 `seq` 模式在缺少 `eventAt` 时从 `snapshotEvents` / `readEvents` / `events` Map 回退读取；`query` 模式可搜独立 `tool/call` 事件的工具名和参数，继续排除 `tide_recall` 自身请求与回显。命中扫描只保留排序元数据，仅对最终显示的 top hits 重新生成清洗正文，降低大量命中时的常驻内存。完整正文仍先脱敏再截断；阈值、压缩策略和账本不变。
- **历史回填可续跑 + 本地化诊断（v1.5.0）**：旧会话/新装 Tide 不再只回填最近 8 笔 native compaction，改为按时间从最旧开始、每步最多 `nativeBackfillBatchSize`（默认 8）笔，未完成的下次继续，直到全部导入；不跳过、不伪造水位、不一次载入全部历史。英文面板为 degraded/native-pending/fallback/blocked 生成英文摘要并翻译停止原因，不再漏后端中文；中文面板保持原文。阈值仍 0.62，账本结构不变。
- **旧线索分层 + checkpoint 提纯（v1.6.0）**：`staleClueAgeEvents`（默认6000）后，未直接重申的普通决定/未完成/低权重用户请求从活跃区移到“旧线索”末尾，只降展示优先级，不删、不判失效；明确用户约束永不年龄降级，直接重申会回到活跃。checkpoint 只回收显式决定/规则/根因，结果叙述、进度统计、系统提醒不再进 decisions，旧账本幂等迁入 notes。修复“结论：保留…”误判。依据 Bjork 双强度/Tulving 可得性、Zep 双时间“有效性不由新近决定”、Generative Agents 的 recency-only 排序与 MemoryBank 的重申增强，不引入概率遗忘/LLM/embedding。
- **显式到期 + 类型分档降展示（v1.7.0）**：用户原文明确写绝对日期到期时保存 `expiresAt`，UTC 当日结束后隐藏到“已到期线索”历史区，不删除，原文仍可 `tide_recall`；相对说法/非法日期 fail-open。旧线索阈值按类型整数分档：用户低权重请求默认3000、普通decisions默认6000、openLoops默认9000，明确约束永不年龄降级；到期/降展示分别用 `expired:`/`aged:` 覆盖键。阈值仍0.62。
- **显式任务阶段休眠（v1.8.0）**：只在用户明确宣布“开始新任务/新任务：/切换任务/重置或清空待办”等结构句时 `phaseEpoch+1`；旧 `openLoops` 移入“旧任务休眠线索”，不自动关闭、不删除，检查点复述不能复活，助手直接重申同一未完成会回活跃。普通新话题、助手计划、checkpoint 不切阶段；`phaseSwitchSeqs` 防重复开 epoch。阈值仍0.62。
- **阈值对齐官方计量（v1.3.1，已撤回）**：曾把 Tide 默认阈值改为 0.90 并调整硬线；用户要求插件阈值不要改，v1.3.2 已撤回阈值改动，只保留上述官方计量修复。

### 适合谁

- 长任务里怕摘要模型漏掉硬约束、重要决策或未完成事项的人；
- 想保留 DSH 原生事务和会话格式，同时又需要自动压缩、失败兜底和可观测控制的人；
- 希望先观察再启用、需要 `/tide` 手动干预和审计记录的人。

Tide 做的是**同一会话内的压缩连续性**，不是跨会话长期记忆库；它也不追求成为“最省 token”的压缩器。省 token 是附带收益，首要目标是压缩过程可靠、可审计、失败有退路。

### 安装与启用

已发布到 npm，可直接安装：

```sh
dsh plugin --profile web add dsh-tide-compact
```

也可以从 GitHub 安装：

```sh
dsh plugin --profile web add github:yinxingxuwu/dsh-tide-compact
```

安装或升级后如果没有热载，重启 DSH。打开 **设置 → Tide Compact** 查看状态；默认是 dry-run。确认无冲突后关闭 dry-run，并建议在新会话中验证 provider 已切换到 `dsh-tide-compact/compaction`。Tide 只覆盖随宿主提供的 `standard` preset，不改其它自定义 preset。

### 数据与边界

- 运行数据默认在 `~/.dsh/tide-compact/`（可用 `dataDir` 覆盖），包含状态、审计日志和由压缩历史派生的记忆；Tide 自己不发起额外网络请求，模型摘要走宿主配置的模型路由。
- 单张记忆锚点默认上限 `memoryAnchorChars: 5200`（可在 800–12000 间调整），仍须按真实消息权重计费后低于硬限制；完成线索来自助手、待办或工具的自报，卡片会明确标注“非独立证明”，使用前应结合当前文件和最新工具结果核对。
- 确定性摘录是基于结构和模式的兜底，不等同于语义理解，也不是无损摘要；原始追加日志仍是最终底账。
- Tide 依赖 DSH 的压缩接口，当前公开发布只声明并验证了 `0.4.0-rc.1`；升级宿主后需要同步更新插件。
- 记忆和 `tide_recall` 返回中的常见凭据形态会脱敏，但不能保证识别所有秘密，请把数据目录视为敏感数据。

---

## English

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
- **Completed progress is preserved (v1.1)** — a dedicated section keeps
  explicit done/verified milestones (published, fixed, verified, written and
  completed todo items) ahead of ordinary decisions, archives tool-output
  pass/publish evidence separately, resolves matching stale open loops, and
  migrates legacy ledgers automatically. The default anchor budget is 5,200
  characters.
- **Idempotent cards and incremental handoff (v1.2)** — Tide's own digests,
  full cards and delta cards are never re-ingested. A visible older card gets
  a compact delta containing only items not completely rendered or whose state
  changed; coverage is cumulative across visible cards and is tracked by
  rendered item fingerprints, not a seq watermark. Reopened loops, repeated
  completions, reversed-then-restated decisions/constraints, specific loop
  closures and tight-budget omissions remain deliverable. `tide_recall` accepts `seq: 0`, reports an honest displayed-hit
  count, and redacts credential-shaped values before snippet extraction.
- **Audit hardening (v1.2.2)** — linear credential redaction on very long
  unbroken text; secrets redacted before any truncation; broader Slack, cookie,
  quoted-value and URL userinfo coverage. Seeded fork/side/rewind children
  rebuild from the full inherited compaction prefix, and unmarked inherited
  cards fall back to one full baseline. Latest direct sequences are shown for
  restated constraints/decisions/completions. Headerless card lines and
  `tide_recall` outputs are never re-ingested; sanitize enforces all limits and
  preserves classified completions across reload; closed loops stay closed
  against low-trust checkpoint restatements.
- **Memory signal quality (v1.3.0)** — source-aware demotion of assistant
  audit/proposal narration; tool-type-gated error and completion extraction
  with persisted classification; full-semver supersession for versioned
  test/publish evidence with explicit replacement notices and same-version
  rerun wording; authority- and polarity-safe explicit retraction with
  reassertion lineage across long, split and re-stated messages; exact
  constraints up to 800 chars and active-work-first render budgets; real
  bracket-labelled status lines restored while generated Tide lines stay
  filtered. Dense URL credential lists are linear and Slack `xapp-` tokens are
  redacted. No model/embedding conflict judge is added; the host chat
  `compact` title remains untouched.
- **Keep the plugin threshold; fix only the meter (v1.3.2)** — Tide's default
  `thresholdRatio` is restored and kept at its original 0.62, with the original
  hard-line/safety arithmetic. Light/standard/deep remain 0.67 / 0.62 / 0.52;
  on a 1M window the soft threshold is 650,117 and the hard line 736,724. The
  official-usage fix stays: once the provider reports real usage, pressure uses
  `totalTokens` only and is no longer triggered early by the conservative
  character estimate. ~340k real tokens (32%) does not compact; it triggers at
  ~62% real usage. DSH Basic's own 0.90 threshold is untouched.
- **Threshold aligned to official usage (v1.3.1, withdrawn)** — briefly raised
  Tide's default to 0.90 and moved the hard line; withdrawn in v1.3.2 at the
  operator's request, keeping only the official-meter fix above.
- **Recall completeness and memory (v1.4.0)** — `tide_recall` seq mode falls
  back to `snapshotEvents` / `readEvents` / an events Map when `eventAt` is not
  available. Query mode now searches standalone `tool/call` names and
  arguments while still excluding `tide_recall` requests and echoed results.
  The hit sweep retains ranking metadata only and materializes cleaned bodies
  just for the final displayed hits, avoiding a full body per match in memory.
  Full redaction-before-cap behavior is unchanged; threshold, compaction policy
  and ledger state are untouched.
- **Resumable history backfill + localized diagnostics (v1.5.0)** — old/new
  sessions no longer stop after the latest 8 native compactions. Backfill runs
  oldest-first in batches of `nativeBackfillBatchSize` (default 8, range
  1–64) per pre-step, resumes on later steps, and only sets `backfillDone` when
  none remain; skipped IDs never poison the watermark. English UI renders
  localized summaries for degraded, native-pending, fallback-ok and blocked
  states and maps stop codes to readable English instead of leaking backend
  Chinese diagnostics. Chinese rendering is unchanged; threshold stays 0.62.
- **Aged retrieval demotion + checkpoint precision (v1.6.0)** — after
  `staleClueAgeEvents` (default 6000, range 1000–50000), ordinary decisions,
  open loops and low-weight user requests that were not directly restated move
  from the active area to a final "old clues" section. This is retrieval
  priority only: rows, seq and recall remain, explicit user constraints never
  age out, and direct restatement restores the active display. Distinct
  `aged:` coverage keys let a delta disclose the move once. Checkpoint prose
  contributes only explicit decision/rule/root-cause sentences; outcomes,
  progress statistics and quoted reminders no longer become durable decisions,
  and legacy rows migrate idempotently into low-trust notes. Also fixes the
  broad process regex that swallowed "结论：保留…". Grounded in storage versus
  retrieval strength (Bjork), availability versus accessibility (Tulving),
  temporal validity that does not expire merely because it is old, recency as
  one ranking signal, and restatement-based reinforcement; no probabilistic
  forgetting, LLM or embeddings. Threshold stays 0.62.
- **Explicit expiry + kind-tiered demotion (v1.7.0)** — an explicit absolute
  date with an expiry cue in a user message stores `expiresAt`. Once the
  inclusive UTC day ends (23:59:59.999Z), the item leaves active/old sections
  for a history-only "expired clues" section; it is not deleted and
  `tide_recall` still returns the original text. Relative words and invalid
  dates fail open with no expiry. Restating the same text keeps an existing
  expiry; a new explicit expiry replaces it. Aged thresholds are integer-tiered:
  low-weight user requests use 0.5× `staleClueAgeEvents` (3000), decisions 1×
  (6000), open loops 1.5× (9000); explicit constraints still never age out.
  Distinct `expired:` and `aged:` coverage keys disclose each move once.
  Threshold stays 0.62; no LLM or embeddings.
- **Explicit phase-epoch dormant loops (v1.8.0)** — only user messages that
  explicitly announce a structural switch (开始新任务/新任务：/切换任务/重置待办
  and matching English commands) advance `phaseEpoch`. Prior `openLoops` move
  to a dormant-task history section without being auto-closed or deleted.
  Checkpoint restatements stay in the old epoch and cannot revive them; a
  direct assistant restatement after the switch receives the new epoch and
  returns to active. Casual new topics, follow-ups, assistant plans and
  checkpoint prose never switch phase. `phaseSwitchSeqs` (last 64) makes replay
  idempotent. Threshold stays 0.62.

### UI wording note (v1.2.1 / v1.2.2)

The Tide settings panel identifies its own phases as Tide model
summarization/fallback and labels the transaction kernel as DSH's borrowed
`compactRegion`. The chat progress card title `compact` (`message.compaction.commandTitle`)
and the `/compact` command are hard-coded by the DSH host UI/command plugin and
are intentionally left untouched; `compact` is the host UI command/progress
title, not a transaction name or the provider owner. The settings panel also
shows that model-switch/overflow recovery remain inherited official Basic and
which TideEngine instance version is visible. Check `engineOwner`,
`pressureOwner`, `pressureArmed`, recovery fields and the audit `origin` for
ownership.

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
dsh plugin --profile web add github:yinxingxuwu/dsh-tide-compact
```

From the npm registry:

```sh
dsh plugin --profile web add dsh-tide-compact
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
