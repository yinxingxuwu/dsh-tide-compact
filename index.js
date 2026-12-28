// dsh-tide-compact — host half (v1.7.0)
// A self-contained, window-aware context guard for DeepSeek Harness 0.3.0-rc.5.
//
// Contract:
//   * Before every model step, estimate the real request size conservatively:
//     the official tokenMeter plus a weighted text estimate that does not
//     pretend CJK text is four characters per token.
//   * Stay silent below the soft threshold. Over it: (1) prune oversized tool
//     results with the stock pruner, (2) summarize bounded old ranges through
//     the stock preset compaction engine, repeating until under the threshold,
//     (3) if that is unavailable or fails, ask the same stock engine to carry
//     out its normal checked transaction while our deterministic extractive
//     summarizer replaces only the model call. The engine still owns its lock,
//     compaction events, checkpoint frame, stability check and shrink proof.
//     No code here writes directly to the session surface.
//   * Serialize checks per session. Conserve old tool text first. Bound every
//     native call; a cooperative timeout waits a short grace period, while a
//     native call that still ignores cancellation is fenced as pending so a
//     later turn never starts a second native transaction on top of it.
//   * Never rely on billion-context or any other compressor for safety. The
//     bc hint is status-only. If even the safety net cannot bring the request
//     under the hard line, fail locally with an explicit error. Never pass an
//     over-budget request upstream just because another compressor is present.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import {
  MEMORY_VERSION, MEMORY_HEADER, TIDE_DIGEST_HEADER, RECALL_TOOL_NAME, emptyMemoryLedger,
  extractMemoryAnchors, mergeMemoryLedger, memorySummary, renderMemoryAnchor,
  estimateMemoryTokens, sanitizeMemoryLedger, collectCommittedCompactions, createNativeCompactionScanCache, MAX_TRACKED_COMPACTIONS,
  makeRecallTool, recallSessionHistory, memoryClosureKeys,
} from './memory.js';
import { attachHostRuntime } from './bridge.js';

export const name = 'dsh-tide-compact';
export const inject = ['webServer'];
// Read the package manifest, the release source of truth. The plugin manager
// may hot-replace this entry while a sibling module from the previous version
// is still cached; a static imported VERSION then lied (live v0.9 reload showed
// new telemetry fields while still labelling itself 0.8.0).
export const VERSION = JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version;

const LOG = '[tide-compact]';
const STATE_ROUTE = '/tide-compact/state';
const TOGGLE_ROUTE = '/tide-compact/toggle';
const COMPACT_ROUTE = '/tide-compact/compact';
const COMMAND_NAME = 'tide';
const LEVEL_LABELS = Object.freeze({ light: '轻量', standard: '标准', deep: '深度' });
const DIGEST_HEADER = TIDE_DIGEST_HEADER;
const MEMORY_SOURCE_KIND = 'tide-compact-memory';
const CORDIS_ORIGINAL = Symbol.for('cordis.original');
// 0.4.0-rc.1's BasicCompactionEngine preamble. It mentions the summary tag in
// prose before opening the real block. The longer rc.1 text is also a safe
// conservative estimate on rc.5 (whose actual preamble was shorter).
const NATIVE_PREAMBLE = 'This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context. Treat the captured context as established background and build on it without restating it. Do not acknowledge this checkpoint: respond to the messages that follow it, or, when none follow, continue the task from the next steps in <compacted-summary>.';

const DEFAULT_CONFIG = Object.freeze({
  enabled: true,
  dryRun: false,
  // Keep Tide's original 0.62 automatic appetite. The 32%-trigger bug was
  // caused by the weighted estimate overriding real usage, not by this ratio.
  thresholdRatio: 0.62,
  safetyRatio: 0.07,
  retainRatio: 0.16,
  summaryInputRatio: 0.52,
  minSafetyTokens: 2048,
  minSummaryTokens: 1200,
  maxCompactionsPerStep: 16,
  futileModelGrace: 2,
  summaryTimeoutMs: 240000,
  checkpointShrinkRatio: 0.7,
  summaryOverheadTokens: 65536,
  pruneToolResults: true,
  allowModelSummary: true,
  allowExtractiveFallback: true,
  fallbackChunkRatio: 0.34,
  fallbackDigestChars: 12000,
  maxFallbackCheckpointsPerStep: 16,
  memoryEnabled: true,
  memoryAnchorChars: 5200,
  nativeBackfillBatchSize: 8,
  staleClueAgeEvents: 6000,
  maxSummaryFailures: 2,
  failureCooldownMs: 300000,
  dataDir: '~/.dsh/tide-compact',
});

export const STRATEGY_LEVELS = Object.freeze(['light', 'standard', 'deep']);

/**
 * Named presets tune only the automatic compaction appetite. They never
 * change the hard safety reserve, the enabled/dryRun switches, the native
 * lock/timeout rules or the deterministic fallback. "standard" is exactly
 * the caller's normalized configuration (and therefore v0.3.1 behaviour).
 */
export function resolveStrategy(base, level = 'standard') {
  if (level === 'light') {
    return normalizeConfig({
      ...base,
      thresholdRatio: Math.min(0.95, base.thresholdRatio * 1.08),
      retainRatio: Math.min(0.6, base.retainRatio * 1.25),
      summaryInputRatio: base.summaryInputRatio * 0.85,
      maxCompactionsPerStep: Math.max(1, Math.floor(base.maxCompactionsPerStep / 2)),
    });
  }
  if (level === 'deep') {
    return normalizeConfig({
      ...base,
      thresholdRatio: base.thresholdRatio * 0.84,
      retainRatio: Math.max(0.02, base.retainRatio * 0.75),
      summaryInputRatio: Math.min(0.8, base.summaryInputRatio * 1.15),
      maxCompactionsPerStep: Math.min(32, base.maxCompactionsPerStep * 2),
    });
  }
  return base;
}

export function expandHome(value) {
  const text = String(value ?? '');
  if (text === '~') return os.homedir();
  if (text.startsWith('~/') || text.startsWith('~\\')) return path.join(os.homedir(), text.slice(2));
  return path.resolve(text);
}

function finite(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(value, low, high) {
  return Math.min(high, Math.max(low, value));
}

export function normalizeConfig(raw = {}) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const c = { ...DEFAULT_CONFIG, ...r };
  return {
    enabled: c.enabled !== false,
    dryRun: c.dryRun === true,
    thresholdRatio: clamp(finite(c.thresholdRatio, DEFAULT_CONFIG.thresholdRatio), 0.2, 0.98),
    safetyRatio: clamp(finite(c.safetyRatio, DEFAULT_CONFIG.safetyRatio), 0.01, 0.4),
    retainRatio: clamp(finite(c.retainRatio, DEFAULT_CONFIG.retainRatio), 0.02, 0.6),
    summaryInputRatio: clamp(finite(c.summaryInputRatio, DEFAULT_CONFIG.summaryInputRatio), 0.08, 0.8),
    minSafetyTokens: Math.round(clamp(finite(c.minSafetyTokens, DEFAULT_CONFIG.minSafetyTokens), 256, 1_000_000)),
    minSummaryTokens: Math.round(clamp(finite(c.minSummaryTokens, DEFAULT_CONFIG.minSummaryTokens), 0, 10_000_000)),
    maxCompactionsPerStep: Math.round(clamp(finite(c.maxCompactionsPerStep, DEFAULT_CONFIG.maxCompactionsPerStep), 1, 32)),
    futileModelGrace: Math.round(clamp(finite(c.futileModelGrace, DEFAULT_CONFIG.futileModelGrace), 0, 32)),
    summaryTimeoutMs: Math.round(clamp(finite(c.summaryTimeoutMs, DEFAULT_CONFIG.summaryTimeoutMs), 50, 3_600_000)),
    checkpointShrinkRatio: clamp(finite(c.checkpointShrinkRatio, DEFAULT_CONFIG.checkpointShrinkRatio), 0.2, 0.95),
    summaryOverheadTokens: Math.round(clamp(finite(c.summaryOverheadTokens, DEFAULT_CONFIG.summaryOverheadTokens), 0, 10_000_000)),
    pruneToolResults: c.pruneToolResults !== false,
    allowModelSummary: c.allowModelSummary !== false,
    allowExtractiveFallback: c.allowExtractiveFallback !== false,
    fallbackChunkRatio: clamp(finite(c.fallbackChunkRatio, DEFAULT_CONFIG.fallbackChunkRatio), 0.05, 0.8),
    fallbackDigestChars: Math.round(clamp(finite(c.fallbackDigestChars, DEFAULT_CONFIG.fallbackDigestChars), 2000, 24000)),
    maxFallbackCheckpointsPerStep: Math.round(clamp(finite(c.maxFallbackCheckpointsPerStep, DEFAULT_CONFIG.maxFallbackCheckpointsPerStep), 1, 32)),
    memoryEnabled: c.memoryEnabled !== false,
    memoryAnchorChars: Math.round(clamp(finite(c.memoryAnchorChars, DEFAULT_CONFIG.memoryAnchorChars), 800, 12000)),
    nativeBackfillBatchSize: Math.round(clamp(finite(c.nativeBackfillBatchSize, DEFAULT_CONFIG.nativeBackfillBatchSize), 1, 64)),
    staleClueAgeEvents: Math.round(clamp(finite(c.staleClueAgeEvents, DEFAULT_CONFIG.staleClueAgeEvents), 1000, 50000)),
    maxSummaryFailures: Math.round(clamp(finite(c.maxSummaryFailures, DEFAULT_CONFIG.maxSummaryFailures), 1, 20)),
    failureCooldownMs: Math.round(clamp(finite(c.failureCooldownMs, DEFAULT_CONFIG.failureCooldownMs), 5000, 86_400_000)),
    dataDir: expandHome(c.dataDir || DEFAULT_CONFIG.dataDir),
  };
}

/**
 * Token-budget arithmetic. The soft threshold starts early. The hard line
 * leaves a final safety margin below the window's message budget.
 */
export function computeBudget({ contextWindow, reservedCompletion = 0, config }) {
  const c = normalizeConfig(config);
  if (!Number.isFinite(contextWindow) || contextWindow <= 0) throw new Error('invalid context window');
  const C = Math.floor(contextWindow);
  const R = Math.max(0, Math.floor(Number.isFinite(reservedCompletion) ? reservedCompletion : 0));
  const messageBudget = C - R;
  if (messageBudget <= 0) throw new Error(`reserved completion ${R} leaves no message budget in window ${C}`);
  const safety = Math.max(Math.min(c.minSafetyTokens, Math.floor(messageBudget * 0.25)), Math.floor(messageBudget * c.safetyRatio));
  const hard = Math.max(1, messageBudget - safety);
  const threshold = Math.max(1, Math.min(Math.floor(C * c.thresholdRatio), hard));
  const retainTokens = Math.max(0, Math.floor(messageBudget * c.retainRatio));
  const summaryRangeBudget = Math.max(256, Math.floor(messageBudget * c.summaryInputRatio));
  const fallbackChunkBudget = Math.max(256, Math.floor(messageBudget * c.fallbackChunkRatio));
  return { contextWindow: C, reservedCompletion: R, messageBudget, safety, hard, threshold, retainTokens, summaryRangeBudget, fallbackChunkBudget };
}

function eventOf(session, seq) {
  return session.eventAt(seq);
}

// rc.5 event payloads are not uniform: 'user/message' stores the UserMessage
// itself as event.data, while assistant/system/tool events wrap it in .message.
function messageOfEvent(ev) {
  if (!ev || !ev.data) return undefined;
  return ev.type === 'user/message' ? ev.data : ev.data.message;
}

// ---- conservative request-size estimate ------------------------------------
// tokenMeter's stock heuristic prices every four UTF-16 characters as one
// token. That is optimistic for CJK text, dense code/identifiers and random
// encodings. This side estimate deliberately over-prices: CJK at 1.2 tokens,
// printable non-CJK characters at 0.5 token, astral code points at 2.5, plus
// framing overhead. It is a conservative budget heuristic, not a claim about
// a particular provider tokenizer; the official meter and real usage still
// participate through effectiveTotal(). It never edits the request.
function weightedString(text, acc) {
  if (typeof text !== 'string' || text.length === 0) return;
  let other = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    const cjk = (cp >= 0x2e80 && cp <= 0x9fff) || (cp >= 0xac00 && cp <= 0xd7af)
      || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f)
      || (cp >= 0xff00 && cp <= 0xffef);
    if (cjk) { acc.cjk += 1; }
    else if (cp > 0xffff) { acc.astral += 1; }
    else if (cp >= 0x20 || cp === 0x09 || cp === 0x0a || cp === 0x0d) { other += 1; }
  }
  acc.other += other;
}

function walkBlocks(value, acc, depth = 0) {
  if (value === null || value === undefined || depth > 12) return;
  if (typeof value === 'string') { weightedString(value, acc); return; }
  if (Array.isArray(value)) { for (const item of value) walkBlocks(item, acc, depth + 1); return; }
  if (typeof value !== 'object') return;
  switch (value.type) {
    case 'text': weightedString(value.text, acc); break;
    case 'thinking': weightedString(value.thinking ?? value.text, acc); break;
    case 'tool-call':
      weightedString(value.name, acc);
      if (typeof value.arguments === 'string') weightedString(value.arguments, acc);
      else if (value.arguments !== undefined) { try { weightedString(JSON.stringify(value.arguments), acc); } catch { acc.other += 256; } }
      break;
    case 'tool-result':
      acc.blocks += 1; walkBlocks(value.content, acc, depth + 1); break;
    case 'image': case 'image-url': case 'image-url-block': case 'audio': case 'video': case 'file': case 'attachment':
      // Binary attachments are not present in the event text. Price them
      // conservatively without stringifying any embedded payload.
      acc.media += 8192; break;
    default:
      for (const [k, v] of Object.entries(value)) {
        if (k === 'id' || k === 'type' || k === 'toolCallId' || k === 'callId' || k === 'signature') continue;
        if (typeof v === 'string') weightedString(v, acc);
        else if (typeof v === 'object') walkBlocks(v, acc, depth + 1);
      }
  }
}

export function estimateMessageWeight(message) {
  if (!message || typeof message !== 'object') return 0;
  const acc = { cjk: 0, other: 0, astral: 0, blocks: 1, media: 0 };
  walkBlocks(message.content, acc);
  if (typeof message.reasoning_content === 'string') weightedString(message.reasoning_content, acc);
  if (typeof message.reasoning === 'string') weightedString(message.reasoning, acc);
  return 16 + Math.ceil(acc.cjk * 1.2 + acc.other * 0.5 + acc.astral * 2.5 + acc.blocks * 4 + acc.media);
}

/**
 * Conservative estimate for the current surface. Results are cached per seq,
 * so unchanged history is not rescanned on every step; only new nodes are
 * priced. Removed nodes drop out of the cache when the surface changes.
 */
function conservativeSurface(session, cache) {
  const seqs = session.surface?.nodes ?? [];
  const weights = new Map();
  let tokens = 0;
  for (const seq of seqs) {
    let w = cache?.get(seq);
    if (w === undefined) {
      let ev;
      try { ev = eventOf(session, seq); } catch { ev = undefined; }
      const message = messageOfEvent(ev);
      w = message ? estimateMessageWeight(message) : 0;
      cache?.set(seq, w);
    }
    weights.set(seq, w);
    tokens += w;
  }
  if (cache instanceof Map) {
    for (const key of cache.keys()) if (!weights.has(key)) cache.delete(key);
  }
  return { tokens, weights };
}

/** Combine the official meter with the conservative surface estimate.
 * Once the provider has returned real usage, that meter is authoritative for
 * pressure decisions so a conservative character estimate can never make Tide
 * compact far earlier than the percentage shown by DSH. The weighted value is
 * still reported for diagnostics and used only before the first real meter. */
export function effectiveTotal(measurement, surfaceEstimate) {
  const rawTotal = Math.max(0, finite(measurement?.totalTokens, 0));
  const rawSurface = Math.max(0, finite(measurement?.surfaceTokens, rawTotal));
  const overhead = Math.max(0, rawTotal - rawSurface);
  const weightedSurface = Math.max(0, finite(surfaceEstimate?.tokens, 0));
  const weightedTotal = weightedSurface + Math.ceil(overhead * 1.2);
  return { rawTotal, rawSurface, overhead, weightedSurface, weightedTotal, total: rawTotal > 0 ? rawTotal : weightedTotal };
}

/** Tool-call pairing balance for every cut of the current surface. */
export function balanceCuts(session) {
  const seqs = session.surface?.nodes ?? [];
  const before = [true];
  const after = [];
  let open = 0;
  for (const seq of seqs) {
    const ev = eventOf(session, seq);
    if (!ev || ev.seq !== seq) throw new Error(`surface seq ${seq} has no matching event`);
    if (ev.type === 'assistant/message') {
      const content = ev.data?.message?.content;
      if (Array.isArray(content)) {
        for (const block of content) if (block && block.type === 'tool-call') open += 1;
      }
    } else if (ev.type === 'tool/result') {
      open -= 1;
    }
    if (open < 0) throw new Error(`tool/result at seq ${seq} has no matching tool-call`);
    after.push(open === 0);
    before.push(open === 0);
  }
  return { before, after, open, seqs };
}

/**
 * Select a balanced contiguous span of the *current* surface.
 * Default keeps a recent tail worth at least retainTokens and takes an old
 * prefix no larger than maxTokens. If `weights` is supplied, the same larger
 * of priced/heuristic and conservative weight is used for both budgets.
 */
export function selectRange(session, measurement, options = {}) {
  const nodes = measurement?.nodes;
  const seqs = session.surface?.nodes ?? [];
  if (!Array.isArray(nodes) || nodes.length === 0) return { range: null, reason: 'empty-surface' };
  if (nodes.length !== seqs.length || seqs.some((seq, i) => seq !== nodes[i]?.seq)) {
    return { range: null, reason: 'meter-surface-mismatch' };
  }
  const cuts = balanceCuts(session);
  const firstEv = eventOf(session, seqs[0]);
  const firstIdx = firstEv && firstEv.type === 'system/message' ? 1 : 0;
  if (seqs.length <= firstIdx) return { range: null, reason: 'no-non-system-nodes' };
  if (!cuts.before[firstIdx]) return { range: null, reason: 'unbalanced-start' };
  const maxTokens = Number.isFinite(options.maxTokens) ? Math.max(0, options.maxTokens) : Infinity;
  const minTokens = Math.max(0, finite(options.minTokens, 0));
  const raw = new Array(seqs.length);
  const budgetUnits = new Array(seqs.length);
  for (let i = 0; i < seqs.length; i++) {
    raw[i] = Math.max(0, finite(nodes[i].tokens, 0));
    const w = options.weights instanceof Map ? Math.max(0, finite(options.weights.get(seqs[i]), 0)) : 0;
    budgetUnits[i] = Math.max(raw[i], w);
  }
  const summarize = (startIdx, endIdx) => {
    let tokens = 0, budgetTokens = 0;
    for (let i = startIdx; i <= endIdx; i++) { tokens += raw[i]; budgetTokens += budgetUnits[i]; }
    return { start: seqs[startIdx], end: seqs[endIdx], startIdx, endIdx, tokens, budgetTokens, count: endIdx - startIdx + 1 };
  };

  if (options.includeAll === true) {
    const endIdx = seqs.length - 1;
    if (!cuts.after[endIdx]) return { range: null, reason: 'open-tool-step-at-tail' };
    const r = summarize(firstIdx, endIdx);
    if (r.budgetTokens < minTokens) return { range: null, reason: 'range-too-small' };
    return { range: r, reason: 'ok' };
  }

  const retainTokens = Math.max(0, finite(options.retainTokens, 0));
  let accumulated = 0;
  let keepFromIdx = nodes.length;
  for (let i = nodes.length - 1; i >= 0; i--) {
    accumulated += budgetUnits[i];
    keepFromIdx = i;
    if (accumulated >= retainTokens) break;
  }
  while (keepFromIdx > firstIdx && !cuts.before[keepFromIdx]) keepFromIdx -= 1;
  if (keepFromIdx <= firstIdx) return { range: null, reason: 'nothing-old-enough-to-fold' };
  const limitIdx = keepFromIdx - 1;

  let endIdx = -1;
  let running = 0;
  for (let i = firstIdx; i <= limitIdx; i++) {
    const next = running + budgetUnits[i];
    if (next > maxTokens) break;
    running = next;
    endIdx = i;
  }
  while (endIdx >= firstIdx && !cuts.after[endIdx]) endIdx -= 1;
  if (endIdx < firstIdx) return { range: null, reason: maxTokens === Infinity ? 'no-balanced-end' : 'range-budget-too-small' };
  const r = summarize(firstIdx, endIdx);
  if (r.budgetTokens < minTokens) return { range: null, reason: 'range-too-small' };
  return { range: r, reason: 'ok' };
}

export function messageText(message) {
  const chunks = [];
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text' && typeof block.text === 'string') chunks.push(block.text);
  }
  return chunks.join('\n').trim();
}

function clipMiddle(text, max) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (s.length <= max) return s;
  const half = Math.floor((max - 7) / 2);
  return `${s.slice(0, half)} … ${s.slice(-half)}`;
}

/**
 * Zero-model, extractive checkpoint (v0.6 structured handoff). It remains
 * deliberately honest: it is not a semantic summary and never claims to be
 * lossless. Instead of spending the whole budget on the newest prose, it
 * separates prior checkpoints from real user messages, preserves human
 * instructions by priority, extracts completed/deferred work, files, commands
 * and failures from tool-call metadata, and budgets every section. The raw
 * append-only log remains authoritative and is queryable through tide_recall.
 */
export function deterministicDigest(session, seqs, meta = {}) {
  const list = Array.isArray(seqs) ? seqs : [];
  const maxChars = Math.max(600, Math.floor(Number(meta.maxChars) || DEFAULT_CONFIG.fallbackDigestChars));
  const first = list[0], last = list[list.length - 1];
  const batch = extractMemoryAnchors(session, list);
  const c = batch.counts;
  const ledger = mergeMemoryLedger(emptyMemoryLedger(''), batch, { mode: 'extractive-checkpoint', at: 0, start: first, end: last });
  const lines = [
    DIGEST_HEADER,
    `v${VERSION} · 生成于 ${new Date().toISOString()} · 原因：${meta.reason || '安全兜底'}`,
    `已把当前视图里较早的 ${list.length} 个事件（seq ${first}–${last}，约 ${meta.tokens ?? '?'} tokens）替换为这一条检查点。原始会话日志只追加、未删除；完整历史仍保留在日志中，可用 ${RECALL_TOOL_NAME} 查阅。`,
    `被折叠内容统计：用户消息 ${c.users} 条，助手消息 ${c.assistants} 条（其中工具调用 ${c.toolCalls} 次），工具结果 ${c.tools} 条，其他 ${c.others} 条${c.checkpoints ? `；前序检查点 ${c.checkpoints} 条单独转入记忆线索，不占真实用户名额` : ''}${c.synthetic ? `；自动提醒 ${c.synthetic} 条已排除` : ''}。`,
    '这是零模型的摘录式检查点，不是逐字摘要；只保留高信号线索，未列出的细节可能只存在于原始日志。以下“已完成/待办”为旧记录线索，可能已被后续操作更新。',
  ];
  const names = Object.entries(batch.toolCounts).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([n, count]) => `${n}×${count}`).join('、');
  if (names) lines.push(`涉及的工具：${names}`);
  const intro = lines.join('\n');
  const innerBudget = Math.max(600, maxChars - intro.length - 16);
  const structured = renderMemoryAnchor(ledger, { maxChars: innerBudget, embedded: true, recallAvailable: false, staleClueAgeEvents: DEFAULT_CONFIG.staleClueAgeEvents });
  let text = `${intro}\n${structured}`;
  if (text.length > maxChars) {
    // The renderer already budgets its body; this is only a defensive bound
    // for tiny test/runtime limits. Prefer retaining the intro over old tail.
    const cut = maxChars - intro.length - 32;
    text = cut > 80 ? `${intro}\n${structured.slice(0, cut)}\n…（检查点因长度上限截断）` : text.slice(0, maxChars);
  }
  return text;
}
function isAbort(error, signal) {
  if (signal?.aborted === true) return true;
  return error?.name === 'AbortError' || error?.name === 'APIUserAbortError' || error?.name === 'CanceledError' || error?.code === 'ABORT_ERR' || error?.code === 'ERR_CANCELED';
}

function cancellationError(signal) {
  const reason = signal?.reason;
  // Never mutate or reuse the caller's abort reason: it may be frozen, shared
  // by another caller, or already carry unrelated attached properties. Keep
  // its message/name for callers, link the original as cause, and attach our
  // pending-transaction bookkeeping only to this fresh wrapper.
  const message = reason instanceof Error ? reason.message : typeof reason === 'string' && reason ? reason : 'tide-compact: caller cancelled';
  const error = new Error(message);
  error.name = reason instanceof Error && (reason.name === 'AbortError' || reason.name === 'TimeoutError') ? reason.name : 'AbortError';
  if (reason instanceof Error) error.cause = reason;
  return error;
}

function throwIfCallerAborted(signal) {
  if (signal?.aborted === true) throw cancellationError(signal);
}

/**
 * Run one asynchronous native call with a child AbortController. Caller
 * cancellation stays distinguishable from our timeout: only the former is
 * rethrown as cancellation. The timeout always lets the guard regain control,
 * even when a lower layer ignores its signal.
 */
async function runBounded(factory, timeoutMs, callerSignal) {
  throwIfCallerAborted(callerSignal);
  const controller = new AbortController();
  let timer;
  let rawPromise;
  let outcome = null;
  const onCallerAbort = () => {
    try { controller.abort(cancellationError(callerSignal)); } catch { try { controller.abort(); } catch {} }
  };
  if (typeof callerSignal?.addEventListener === 'function') {
    if (callerSignal.aborted) onCallerAbort();
    else callerSignal.addEventListener('abort', onCallerAbort, { once: true });
  }
  const timeoutError = new Error(`tide-compact: call exceeded ${timeoutMs}ms`);
  timeoutError.name = 'TimeoutError';
  timeoutError.tideTimeout = true;
  let aborted;
  const abortPromise = new Promise((_, reject) => {
    aborted = () => {
      const reason = controller.signal.reason;
      reject(reason?.tideTimeout ? reason : new Error(`tide-compact: internal abort (${errorLine(reason)})`));
    };
    controller.signal.addEventListener('abort', aborted, { once: true });
  });
  timer = setTimeout(() => { try { controller.abort(timeoutError); } catch {} }, timeoutMs);
  try {
    rawPromise = Promise.resolve().then(() => factory(controller.signal));
    rawPromise.then(value => { outcome = { state: 'fulfilled', value }; }, error => { outcome = { state: 'rejected', error }; });
    return await Promise.race([rawPromise, abortPromise]);
  } catch (error) {
    if (callerSignal?.aborted === true) {
      const cancel = cancellationError(callerSignal);
      if (!outcome) {
        // The caller cancelled while the lower layer was still running. The
        // cancellation is propagated, but the possibly-still-held native lock
        // must remain visible to later turns in this same session.
        cancel.tideUnsettled = true;
        cancel.tidePending = rawPromise;
        cancel.tideOutcome = () => outcome;
      }
      throw cancel;
    }
    const wasTimeout = controller.signal.reason?.tideTimeout === true || error?.tideTimeout === true;
    if (wasTimeout) {
      // Aborting a native compaction call is cooperative. Its promise may
      // still be unwinding (and still hold the session compaction lock) for
      // a few microtasks after our timeout fires. Give that abandoned call
      // a bounded chance to finish before Layer 3 re-enters the same native
      // transaction. A late fulfilled result is real committed progress, so
      // return it instead of running a second checkpoint.
      const graceMs = Math.min(3000, Math.max(250, timeoutMs));
      if (!outcome) {
        await new Promise(resolve => {
          let finished = false;
          let graceTimer;
          const finish = () => {
            if (finished) return;
            finished = true;
            clearTimeout(graceTimer);
            try { callerSignal?.removeEventListener?.('abort', finish); } catch {}
            resolve();
          };
          graceTimer = setTimeout(finish, graceMs);
          rawPromise.then(finish, finish);
          if (typeof callerSignal?.addEventListener === 'function') callerSignal.addEventListener('abort', finish, { once: true });
          if (callerSignal?.aborted === true) finish();
        });
      }
      if (callerSignal?.aborted === true) {
        const cancel = cancellationError(callerSignal);
        if (!outcome) {
          cancel.tideUnsettled = true;
          cancel.tidePending = rawPromise;
          cancel.tideOutcome = () => outcome;
        }
        throw cancel;
      }
      if (outcome?.state === 'fulfilled') return outcome.value;
      const timeout = controller.signal.reason?.tideTimeout ? controller.signal.reason : error;
      if (!outcome) {
        // The native call did not even settle during the bounded grace
        // period. Its lock may still be held; callers must not re-enter the
        // same session's transaction until this promise settles.
        timeout.tideUnsettled = true;
        timeout.tidePending = rawPromise;
        timeout.tideOutcome = () => outcome;
      }
      throw timeout;
    }
    throw error;
  } finally {
    clearTimeout(timer);
    try { callerSignal?.removeEventListener?.('abort', onCallerAbort); } catch {}
    try { controller.signal.removeEventListener('abort', aborted); } catch {}
  }
}

function prunerChanged(value) {
  if (value === true) return true;
  if (typeof value === 'number') return value > 0;
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value.pruned)) return value.pruned.length > 0;
  if (typeof value.pruned === 'number') return value.pruned > 0;
  if (typeof value.charsRemoved === 'number') return value.charsRemoved > 0;
  return false;
}

function errorLine(error) {
  try {
    if (error && typeof error === 'object') return `${error.name || 'Error'}: ${error.message || String(error)}`;
    return String(error);
  } catch { return 'unknown error'; }
}

function sendJson(res, status, payload) {
  const text = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(text);
}

async function readJsonBody(req, limit = 64 * 1024) {
  return await new Promise((resolve, reject) => {
    let size = 0;
    let done = false;
    const chunks = [];
    const fail = (error) => { if (done) return; done = true; reject(error); };
    req.on('data', chunk => {
      if (done) return;
      size += chunk.length;
      if (size > limit) { chunks.length = 0; const e = new Error('request body too large'); e.statusCode = 413; fail(e); try { req.resume?.(); } catch {} return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      try { const v = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}; done = true; resolve(v); }
      catch { const e = new Error('invalid JSON body'); e.statusCode = 400; fail(e); }
    });
    req.on('error', error => fail(error));
  });
}

/**
 * Build an object that inherits the real stock engine, but answers its
 * protected `summarize` hook without a model. dsh-compaction-basic 0.3.0-rc.5
 * calls this hook from regionDependencies(); compactRegion itself still runs
 * on the stock class with all of its guards and append-only transaction.
 *
 * This is deliberately narrow: a plain object, a bound function or a foreign
 * engine is refused rather than guessed at. If the hook is not called exactly
 * once, the caller treats the transaction as a failure.
 */
function rawEngineOf(engine) {
  try { return engine?.[CORDIS_ORIGINAL] ?? engine; } catch { return engine; }
}

function canExtractWithFacade(engine) {
  const raw = rawEngineOf(engine);
  const proto = raw?.constructor?.prototype;
  return Boolean(raw && typeof raw.compactRegion === 'function' && typeof raw.regionDependencies === 'function'
    && typeof proto?.compactRegion === 'function' && raw.compactRegion === proto.compactRegion);
}

function createExtractiveFacade(engine, session, seqs, meta = {}) {
  // Cordis service reads return a Proxy around the instance. Unwrap its
  // published symbol before checking the prototype hook shape. Symbol.for is
  // deliberate: the symbol is registry-global, so no private package import
  // from the workspace is required.
  const raw = rawEngineOf(engine);
  if (!raw || typeof raw.compactRegion !== 'function') throw new Error('原生 compaction 引擎不可用');
  const proto = raw.constructor?.prototype;
  if (!canExtractWithFacade(raw) || typeof proto?.compactRegion !== 'function' || raw.compactRegion !== proto.compactRegion) {
    throw new Error('该 compaction 引擎不提供经 0.3.0-rc.5 / 0.4.0-rc.1 验证的摘录钩子');
  }
  if (!Array.isArray(seqs) || seqs.length === 0) throw new Error('摘录范围为空的，无法建立检查点');
  const facade = Object.create(raw);
  let calls = 0;
  let lastCost = 0;
  let lastChars = 0;
  Object.defineProperty(facade, 'summarize', {
    configurable: true,
    writable: true,
    value: async (_input, _owner, signal) => {
      if (signal?.aborted) {
        const error = new Error('aborted before deterministic summarization');
        error.name = 'AbortError';
        throw error;
      }
      calls += 1;
      if (calls > 1) throw new Error('摘录钩子被重复调用');
      const selectedCost = finite(meta.selectedCost, 0);
      const ratio = clamp(finite(meta.shrinkRatio, DEFAULT_CONFIG.checkpointShrinkRatio), 0.2, 0.95);
      const limit = Math.floor(selectedCost * ratio);
      // The digest is plain BMP text. Budget its characters for the worst
      // case (every char priced as CJK at 1.2 tokens); ASCII content then only
      // costs less. This keeps small leftover ranges useful instead of
      // failing the shrink proof merely because the configured cap was large.
      const configuredCap = Math.round(finite(meta.maxChars, DEFAULT_CONFIG.fallbackDigestChars));
      const safeChars = Math.floor((limit - 64) / 1.2);
      const maxChars = Math.max(1200, Math.min(configuredCap, safeChars));
      const text = deterministicDigest(session, seqs, {
        reason: meta.reason || '安全兜底',
        tokens: meta.tokens,
        maxChars,
      });
      // Native frames the returned text with this preamble and tags, then
      // compares its own /4 estimate with the old range. Do our own shrink
      // proof BEFORE returning: the wrapped checkpoint must be materially
      // smaller than the selected range under our conservative pricing too.
      // If not, throw here so native rolls the still-uncommitted transaction
      // back instead of discovering no progress after a visible replacement.
      // Both verified kernels frame this as three text blocks: opener,
      // summary, closer. Price that exact shape (not one joined string), so
      // per-block overhead cannot make the preflight optimistic. rc.1 leaves
      // recent-message quoting off for this facade, so no fourth block exists.
      lastCost = estimateMessageWeight({ role: 'user', content: [
        { type: 'text', text: `${NATIVE_PREAMBLE}\n\n<compacted-summary>` },
        { type: 'text', text },
        { type: 'text', text: '</compacted-summary>' },
      ] });
      lastChars = text.length;
      if (selectedCost <= 0 || lastCost > limit) {
        throw new Error(`摘录检查点未通过保守缩量预检（framed≈${lastCost} > ${limit}，原范围保守≈${selectedCost}，比例上限 ${ratio}）；事务未提交`);
      }
      return { summary: [{ type: 'text', text }], provider: 'tide-compact', model: 'deterministic-extractive' };
    },
  });
  // rc.1's compactRegion appends recent human/assistant/tool dialogue after
  // the summary, within this quote budget. The zero-model extractive path is
  // deliberately only the deterministic digest: switch quoting off on this
  // short-lived facade so the framedCost preflight below prices exactly the
  // checkpoint the native transaction will actually construct. The real
  // engine (model summaries and stock /compact) keeps rc.1 quoting intact.
  // rc.5 never reads this property, so the same facade remains valid there.
  Object.defineProperty(facade, 'routedBudgets', {
    configurable: true,
    writable: true,
    value: () => ({
      quoteTokens: 0,
      quoteBeforeSummary: false,
      includeFailedToolCalls: false,
      maxSummaryOmissions: 0,
      toolResultLimits: undefined,
    }),
  });
  return { facade, raw, get calls() { return calls; }, get framedCost() { return lastCost; }, get chars() { return lastChars; } };
}

export function apply(ctx, rawConfig = {}) {
  const baseCfg = normalizeConfig(rawConfig);
  let cfg = baseCfg;
  fs.mkdirSync(cfg.dataDir, { recursive: true });
  const stateFile = path.join(cfg.dataDir, 'state.json');
  const statusFile = path.join(cfg.dataDir, 'status.json');
  const auditFile = path.join(cfg.dataDir, 'audit.log');

  const readPersisted = () => {
    try {
      const v = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      return v && typeof v === 'object' ? v : {};
    } catch { return {}; }
  };
  const persisted = readPersisted();
  const initialLevel = STRATEGY_LEVELS.includes(persisted.level) ? persisted.level : 'standard';
  const runtime = {
    enabled: typeof persisted.enabled === 'boolean' ? persisted.enabled : cfg.enabled,
    dryRun: typeof persisted.dryRun === 'boolean' ? persisted.dryRun : cfg.dryRun,
    level: initialLevel,
    capabilities: null,
  };
  cfg = resolveStrategy(baseCfg, runtime.level);
  const sessions = new Map();
  const startedAt = Date.now();
  let lastStatusWrite = 0;
  let statusWriteCount = 0;

  function writeAtomic(file, text, strictAtomic = false) {
    const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    try {
      fs.writeFileSync(tmp, text, { encoding: 'utf8', ...(strictAtomic ? { mode: 0o600 } : {}) });
      fs.renameSync(tmp, file);
    } catch (error) {
      try { fs.rmSync(tmp, { force: true }); } catch {}
      // A derived-memory file must never fall back to an in-place truncating
      // write: a crash there could leave half a JSON ledger. Report the error
      // and keep the previous readable file. (Ephemeral status files retain
      // their best-effort fallback for transient Windows sharing errors.)
      if (strictAtomic) return errorLine(error);
      try { fs.writeFileSync(file, text, 'utf8'); } catch (e) { return errorLine(e); }
    }
    return null;
  }

  function audit(type, data = {}, level = 'info') {
    const entry = { ts: new Date().toISOString(), type, ...data };
    try { fs.appendFileSync(auditFile, `${JSON.stringify(entry)}\n`, 'utf8'); } catch {}
    try {
      const fn = ctx.logger?.[level] || ctx.logger?.info;
      if (typeof fn === 'function') fn.call(ctx.logger, `${LOG} ${type} ${JSON.stringify(data)}`);
    } catch {}
  }

  // ---- v0.6 bounded working-memory handoff --------------------------------
  // The session log stays the only source of truth. This ledger is a derived,
  // bounded cache of high-signal leads from already committed folds. It is
  // delivered as ONE ordinary agent message through the public pre-step
  // decision (never through a native checkpoint frame or a direct surface
  // write), and only when the new generation is not already visible. This
  // avoids rc.5 runtime-context snapshots being duplicated whenever another
  // plugin changes its own dynamic context.
  const memoryDir = path.join(cfg.dataDir, 'memory');
  const memoryRuntime = { recallReady: false, recallError: null };
  try { fs.mkdirSync(memoryDir, { recursive: true }); } catch {}

  function memoryFileFor(id) {
    const raw = String(id ?? 'session');
    const safe = raw.slice(0, 80).replace(/[^A-Za-z0-9._-]/g, '_') || 'session';
    return path.join(memoryDir, `${safe}-${createHash('sha256').update(raw).digest('hex').slice(0, 12)}.json`);
  }

  function loadMemory(id) {
    try {
      const file = memoryFileFor(id);
      const raw = fs.readFileSync(file, 'utf8');
      const parsed = JSON.parse(raw);
      const stored = sanitizeMemoryLedger(parsed);
      if (!stored || stored.version !== MEMORY_VERSION || stored.sessionId !== id) return null;
      const clean = JSON.stringify(stored);
      if (clean !== raw) {
        // Migrate a pre-hardening sidecar in place through the strict atomic
        // path. The in-memory value is clean even if this best-effort rewrite
        // fails; a later successful fold retries persistence.
        const error = writeAtomic(file, clean, true);
        if (error) audit('memory-rewrite-error', { session: id.slice(0, 12), error }, 'warn');
      }
      return stored;
    } catch (error) {
      if (error?.code !== 'ENOENT') audit('memory-load-error', { session: String(id ?? '').slice(0, 12), error: errorLine(error) }, 'warn');
      return null;
    }
  }

  function recordCommittedMemory(st, session, seqs, meta = {}) {
    if (!baseCfg.memoryEnabled) return false;
    try {
      const list = Array.isArray(seqs) ? seqs.filter(Number.isFinite) : [];
      if (list.length === 0) return false;
      const previous = st.memory?.version === MEMORY_VERSION ? st.memory : loadMemory(st.id);
      const at = Date.now();
      const compactionId = typeof meta.compactionId === 'string' && meta.compactionId ? meta.compactionId : null;
      // Late-settlement recovery and post-next() reconciliation are async and
      // may race for the same native transaction. The check and assignment
      // below are synchronous, so a seen ID is a no-op whichever path wins.
      if (compactionId && Array.isArray(previous?.compactionIds) && previous.compactionIds.includes(compactionId)) return 'duplicate';
      const batch = extractMemoryAnchors(session, list);
      const origin = typeof meta.origin === 'string' && meta.origin ? meta.origin : 'guard-commit';
      const next = mergeMemoryLedger(previous ?? emptyMemoryLedger(st.id), batch, {
        sessionId: st.id, mode: meta.mode || 'unknown', at,
        start: Number.isFinite(meta.start) ? meta.start : list[0],
        end: Number.isFinite(meta.end) ? meta.end : list[list.length - 1],
        compactionId, observed: true, compactionEndSeq: meta.compactionEndSeq, advanceReconcileWatermark: meta.advanceReconcileWatermark === true,
      });
      const previousMemory = previous;
      st.memory = next;
      const error = writeAtomic(memoryFileFor(st.id), JSON.stringify(next), true);
      st.memoryPersistError = error || null;
      const summary = memorySummary(next);
      if (error) {
        // Do not keep an unpersisted ID/watermark in memory as if it were
        // durable. The native commit is already in the session log, so a
        // later pre-step reconciliation will retry this exact fold.
        st.memory = previousMemory;
        audit('memory-write-error', { session: st.id.slice(0, 12), error, folds: next.folds }, 'warn');
        return 'unpersisted';
      } else {
        st.memoryHandoffPaused = false;
        audit('memory-updated', { session: st.id.slice(0, 12), mode: meta.mode || 'unknown', origin, foldedEvents: batch.events, ...summary });
      }
      return 'recorded';
    } catch (error) {
      // Memory is an enhancement. A derivation or disk error must never turn
      // an already committed native compaction into a failed safety check.
      st.memoryPersistError = errorLine(error);
      audit('memory-error', { session: st.id.slice(0, 12), error: errorLine(error) }, 'warn');
      return false;
    }
  }

  /**
   * Read-only reconciliation with native compaction transactions in the
   * append-only log. This is how the stock /compact command (compactNow, idle
   * maintenance) and other BasicCompactionEngine commits get the same memory.
   * Tide's immediate hooks also store a compactionId; overlap is ignored.
   * A new/old session without a ledger backfills already-committed native
   * folds oldest-first in bounded batches, resuming on later pre-steps until
   * the whole history is imported. A ledger written by v0.6 is migrated by recognizing only historic
   * commits at/behind its updatedAt; later commits are processed normally.
   */
  async function reconcileNativeCompactions(st, session, agent) {
    if (!baseCfg.memoryEnabled || !runtime.enabled || runtime.dryRun) return;
    try {
      const candidates = await collectCommittedCompactions(session, st.nativeScan);
      if (candidates.length === 0) return;
      const sid = st.id.slice(0, 12);
      const idsOf = ledger => new Set((Array.isArray(ledger?.compactionIds) ? ledger.compactionIds : []).filter(id => typeof id === 'string' && id));
      let migratedLegacy = false;
      if (st.memory?.version === MEMORY_VERSION && st.memory.reconcileInitialized !== true && Number(st.memory.folds) > 0) {
        const cutoff = Number(st.memory.updatedAt) || 0;
        const historic = candidates.filter(c => c.time > 0 && c.time <= cutoff + 2);
        st.memory = {
          ...st.memory,
          compactionIds: [...new Set([...idsOf(st.memory), ...historic.map(c => c.compactionId)])].slice(-MAX_TRACKED_COMPACTIONS),
          reconcileThroughSeq: Math.max(Number(st.memory.reconcileThroughSeq) || 0, ...historic.map(c => Number(c.endSeq) || 0)),
          reconcileInitialized: true, backfillDone: true,
        };
        migratedLegacy = true;
        const error = writeAtomic(memoryFileFor(st.id), JSON.stringify(st.memory), true);
        st.memoryPersistError = error || null;
        if (error) audit('memory-rewrite-error', { session: sid, error, stage: 'reconcile-migrate' }, 'warn');
        else audit('memory-reconcile-migrated', { session: sid, legacyFolds: st.memory.folds, historicRecognized: historic.length });
      }
      const hadLedger = st.memory?.version === MEMORY_VERSION;
      // A forked/side/rewind child inherits an event prefix but has its own
      // session id and therefore no sidecar yet. The newest-eight backfill
      // limit is for ordinary old sessions; applying it to an inherited prefix
      // silently drops the parent's earlier facts. Rebuild the child ledger
      // from the whole inherited prefix instead.
      const seededSession = session?.header?.isSeeded === true || (Number(session?.inheritedEventCount) || 0) > 0;
      if (!hadLedger) {
        // Brand-new cache: allow bounded backfill from real completed native
        // commits already present in the log (e.g. sessions that only used
        // /compact before installing this version). No speculative summaries.
        st.memory = { ...emptyMemoryLedger(st.id), reconcileInitialized: true };
      }
      let ledger = st.memory;
      let known = idsOf(ledger);
      let watermark = Number(ledger.reconcileThroughSeq) || 0;
      let unseen = candidates.filter(c => !known.has(c.compactionId) && !(watermark > 0 && Number(c.endSeq) <= watermark));
      let pending = unseen;
      let backfillSelected = false;
      if (!migratedLegacy && ledger.backfillDone !== true) {
        backfillSelected = true;
        pending = seededSession ? unseen : unseen.slice(0, cfg.nativeBackfillBatchSize);
        const remaining = unseen.length - pending.length;
        const done = remaining === 0;
        ledger = {
          ...ledger,
          reconcileInitialized: true,
          backfillDone: done,
        };
        st.memory = ledger;
        if (ledger.folds > 0) {
          // Persist the baseline before adding new folds. If this write fails
          // the deterministic selection is retried on the next pre-step.
          const error = writeAtomic(memoryFileFor(st.id), JSON.stringify(ledger), true);
          if (error) { st.memoryPersistError = error; audit('memory-write-error', { session: sid, error, folds: ledger.folds, stage: 'backfill-baseline' }, 'warn'); }
          else st.memoryPersistError = null;
        }
        audit('memory-backfill-progress', { session: sid, found: unseen.length, selected: pending.length, remaining, done });
      }
      // Advance the durable watermark only over a contiguous prefix of the
      // ordered native log whose transactions are already recognized. A newer
      // immediate tide fold may be known while an older native /compact is not;
      // in that case stop at the gap instead of skipping the older commit.
      const advanceKnown = () => {
        let mark = Number(st.memory?.reconcileThroughSeq) || 0;
        const knownNow = idsOf(st.memory);
        let changed = false;
        for (const c of candidates) {
          if (!Number.isFinite(c.endSeq) || c.endSeq <= mark) continue;
          if (!knownNow.has(c.compactionId)) break;
          mark = c.endSeq;
          changed = true;
        }
        if (!changed) return;
        st.memory = { ...st.memory, reconcileThroughSeq: mark };
        const error = writeAtomic(memoryFileFor(st.id), JSON.stringify(st.memory), true);
        if (error) { st.memoryPersistError = error; audit('memory-write-error', { session: sid, error, folds: st.memory.folds, stage: 'reconcile-watermark' }, 'warn'); }
        else st.memoryPersistError = null;
      };
      if (pending.length === 0) {
        if (backfillSelected && st.memory.backfillDone !== true) {
          st.memory = { ...st.memory, backfillDone: true };
          const error = writeAtomic(memoryFileFor(st.id), JSON.stringify(st.memory), true);
          if (error) { st.memoryPersistError = error; audit('memory-write-error', { session: sid, error, stage: 'backfill-done' }, 'warn'); }
        }
        advanceKnown();
        return;
      }
      try { await flush(adapters(agent), session); }
      catch (error) {
        st.memoryHandoffPaused = true;
        audit('memory-reconcile-deferred', { session: sid, pending: pending.length, error: errorLine(error) }, 'warn');
        return;
      }
      // Only advance a durable watermark after the session log has flushed.
      // A crash between the sidecar write and session flush must not make the
      // watermark skip positions that were never durable.
      advanceKnown();
      for (const c of pending) {
        const ok = recordCommittedMemory(st, session, c.seqs, { mode: c.mode, start: c.start, end: c.end, compactionId: c.compactionId, compactionEndSeq: c.endSeq, advanceReconcileWatermark: true, origin: 'native-observer' });
        if (ok !== 'recorded' && ok !== 'duplicate') break;
      }
      advanceKnown();
    } catch (error) {
      // Reconciliation is additive. A malformed old log/helper error must not
      // turn a valid guarded request into a failure or block recall.
      audit('memory-reconcile-error', { session: st.id.slice(0, 12), error: errorLine(error) }, 'warn');
    }
  }

  function activeMemoryGeneration(session, st) {
    const surface = session?.surface;
    const nodes = surface?.nodes ?? [];
    // rc.5 exposes monotonic surface generations. While neither changed and
    // the node list is identical, rescanning thousands of eventAt() entries
    // cannot change the answer. Missing counters (old/minimal test doubles)
    // deliberately fall through to a fresh scan instead of guessing.
    const counters = Number.isFinite(surface?.contentGeneration) && Number.isFinite(surface?.replaceGeneration);
    const cached = st.memoryGenerationCache;
    if (counters && cached?.session === session && cached.nodes === nodes
      && cached.contentGeneration === surface.contentGeneration
      && cached.replaceGeneration === surface.replaceGeneration
      && cached.length === nodes.length) return cached.state;
    let generation = 0;
    const visible = new Set();
    for (const seq of nodes) {
      let ev; try { ev = session.eventAt(seq); } catch { ev = undefined; }
      if (!ev || ev.type !== 'user/message') continue;
      const source = ev.data?.source ?? ev.data?.message?.source;
      if (source?.kind !== MEMORY_SOURCE_KIND) continue;
      const text = messageText(messageOfEvent(ev));
      const match = /\bG(\d+)[\]】]/.exec(text);
      if (match) {
        const g = Number(match[1]) || 0;
        if (g > 0) visible.add(g);
        generation = Math.max(generation, g);
      }
    }
    const state = { generation, generations: [...visible].sort((a, b) => a - b) };
    if (counters) st.memoryGenerationCache = { session, nodes, contentGeneration: surface.contentGeneration, replaceGeneration: surface.replaceGeneration, length: nodes.length, state };
    return state;
  }

  function pendingMemoryHandoff(st, session, pendingMessageTokens = 0) {
    if (!baseCfg.memoryEnabled || !runtime.enabled || runtime.dryRun) return null;
    const ledger = st.memory;
    if (!ledger || ledger.version !== MEMORY_VERSION || !(Number(ledger.folds) > 0)) return null;
    const hard = Number(st.last?.hard), total = Number(st.last?.total);
    const pendingTokens = Number.isFinite(pendingMessageTokens) && pendingMessageTokens > 0 ? pendingMessageTokens : 0;
    const defer = (reason, extra = {}) => {
      const key = `${ledger.folds}:${reason}:${Math.round(total)}:${Math.round(pendingTokens)}`;
      if (st.memoryNotice !== key) {
        st.memoryNotice = key;
        audit('memory-handoff-deferred', { session: st.id.slice(0, 12), generation: ledger.folds, reason, total, hard, pendingTokens, ...extra }, 'warn');
      }
      return null;
    };
    if (st.memoryHandoffPaused) return defer('awaiting-durable-session-flush');
    const visibleState = activeMemoryGeneration(session, st);
    const active = visibleState.generation;
    if (active >= ledger.folds) return null;
    // An older G card may still be visible in retained tail context. A full
    // second copy would be wasteful, but suppressing all new information can
    // hide a constraint folded after that card. Deliver a delta containing only
    // item keys not completely rendered by the still-visible cards.
    let delta = null;
    if (active > 0) {
      const visibleGenerations = visibleState.generations.length ? visibleState.generations : [active];
      const marks = ledger.handoffMarks && typeof ledger.handoffMarks === 'object' ? ledger.handoffMarks : {};
      // Coverage marks are cumulative. The newest visible card that has a mark
      // is therefore a complete baseline; older unmarked cards (e.g. a card
      // inherited from a fork parent, or an old v1.1 card) must not block a
      // delta forever. If no visible card has a mark, send a fresh full card;
      // duplication is preferable to suppressing new facts until it folds.
      const markedGenerations = visibleGenerations.filter(g => marks[String(g)] && Array.isArray(marks[String(g)].shown));
      if (markedGenerations.length > 0) {
        const baselineGeneration = markedGenerations[markedGenerations.length - 1];
        const mark = marks[String(baselineGeneration)];
        const coveredKeys = new Set();
        for (const key of mark.shown) if (typeof key === 'string' && key) coveredKeys.add(key);
        const baselineResolved = Math.max(0, Number(mark.resolvedLoops) || 0);
        delta = {
          coveredKeys,
          visibleGenerations: markedGenerations,
          baselineResolved,
        };
      }
    }
    if (!Number.isFinite(hard) || !Number.isFinite(total) || total >= hard) return defer('no-safe-hard-margin');
    // rc.5 claims this step's new inbox messages BEFORE pre-step, but admits
    // them only after next() returns. They are not in st.last.total yet. Count
    // every message the downstream decision is about to admit plus our own
    // card (using the same message-weight function as the hard-line estimate).
    // This is what keeps the GUARD + claimed human input + anchor <= hard.
    const availableTokens = hard - total - pendingTokens;
    if (availableTokens <= 0) return defer('claimed-input-leaves-no-anchor-margin');
    let allowedChars = Math.min(baseCfg.memoryAnchorChars, Math.floor((availableTokens - 32) / 1.2));
    if (allowedChars < 600) return defer('hard-margin-too-small-for-anchor');
    let text = '';
    let tokens = 0;
    // 1.2/char covers CJK, but emoji are astral code points priced 2.5 each in
    // the real message estimate. Iterate with that exact charge, shrinking if
    // needed, instead of refusing a card that would fit at a smaller size.
    while (allowedChars >= 600) {
      const manifest = new Set();
      text = renderMemoryAnchor(ledger, { maxChars: allowedChars, recallAvailable: memoryRuntime.recallReady, manifest, staleClueAgeEvents: baseCfg.staleClueAgeEvents, ...(delta ?? {}) });
      if (!text) {
        if (delta) return defer('no-new-lines-since-visible-anchor', { activeGeneration: active });
        return null;
      }
      tokens = estimateMemoryTokens(text);
      if (total + pendingTokens + tokens <= hard) return {
        generation: ledger.folds, text, tokens, chars: text.length, pendingTokens,
        delta: Boolean(delta),
        ...(delta ? { baselineGenerations: delta.visibleGenerations, baselineGeneration: delta.visibleGenerations[delta.visibleGenerations.length - 1] } : {}),
        manifest: [...manifest],
        // A delta card inherits the coverage of the visible cards it extends,
        // so its mark remains a complete baseline even after those older cards
        // are folded away. Without cumulative coverage G3 would re-show G1.
        coverageKeys: delta
          ? [...new Set([...delta.coveredKeys, ...manifest])]
          : [...new Set([...manifest, ...memoryClosureKeys(ledger)])],
      };
      allowedChars = Math.min(allowedChars - 24, Math.floor(allowedChars * 0.92));
    }
    return defer('estimated-anchor-exceeds-hard-margin', { estimatedTokens: tokens, chars: text.length });
  }

  function deepFreezeMessage(value) {
    if (!value || typeof value !== 'object') return value;
    for (const child of Object.values(value)) deepFreezeMessage(child);
    return Object.freeze(value);
  }

  function makeMemoryMessage(handoff) {
    const baselineGenerations = Array.isArray(handoff.baselineGenerations) ? handoff.baselineGenerations : [];
    return deepFreezeMessage({
      id: randomUUID(), role: 'user',
      content: [{ type: 'text', text: handoff.text }],
      source: {
        kind: MEMORY_SOURCE_KIND,
        // Keep the DSH ContextFormed form unchanged. delta is Tide metadata,
        // not a new host context form; fork-cut/model-selection treat
        // form==='snapshot' as a context snapshot.
        form: 'snapshot',
        delta: handoff.delta === true,
        ...(baselineGenerations.length ? { baselineGenerations } : {}),
        sections: [{ name: MEMORY_SOURCE_KIND, text: handoff.text }],
      },
    });
  }

  function rememberHandoffMark(st, generation, shown = [], keepGenerations = []) {
    const ledger = st.memory;
    if (!ledger || !(Number(generation) > 0)) return;
    const marks = { ...(ledger.handoffMarks && typeof ledger.handoffMarks === 'object' ? ledger.handoffMarks : {}) };
    marks[String(generation)] = {
      throughSeq: Math.max(0, Number(ledger.maxSeq) || 0),
      resolvedLoops: Math.max(0, Number(ledger.resolvedLoops) || 0),
      shown: [...new Set((Array.isArray(shown) ? shown : []).filter(key => typeof key === 'string' && key).map(key => key.slice(0, 300)))].slice(-2000),
    };
    // Keep only the cumulative baseline(s) this new card was derived from
    // plus the new card itself. Retaining 32 copies of a growing cumulative
    // set made the sidecar large without adding any coverage information.
    const keep = new Set([...(Array.isArray(keepGenerations) ? keepGenerations : []), generation]
      .map(Number).filter(n => Number.isInteger(n) && n > 0));
    const generations = Object.keys(marks).map(Number).filter(n => keep.has(n)).sort((a, b) => a - b);
    const trimmed = {};
    for (const g of generations) trimmed[String(g)] = marks[String(g)];
    const next = { ...ledger, handoffMarks: trimmed };
    st.memory = next;
    const error = writeAtomic(memoryFileFor(st.id), JSON.stringify(next), true);
    if (error) {
      st.memoryPersistError = error;
      audit('memory-handoff-mark-error', { session: st.id.slice(0, 12), generation, error }, 'warn');
    } else st.memoryPersistError = null;
  }

  async function attachMemoryHandoff(decision, payload, st) {
    if (!decision || decision.kind === 'reject' || payload?.signal?.aborted) return decision;
    if (!Array.isArray(decision.messages)) return decision;
    const session = payload?.agent?.session ?? payload?.session;
    // Native /compact (and any other BasicCompactionEngine commit outside the
    // tide guard) is observed from the append-only log after next() returns.
    // Reconciled folds are flushed above hard-line accounting; the same single
    // card/budget path below decides whether this next model step sees them.
    await reconcileNativeCompactions(st, session, payload?.agent ?? payload);
    if (payload?.signal?.aborted || st.pendingNative) return decision;
    const pendingTokens = decision.messages.reduce((sum, message) => sum + estimateMessageWeight(message), 0);
    const handoff = pendingMemoryHandoff(st, session, pendingTokens);
    if (!handoff) return decision;
    const message = makeMemoryMessage(handoff);
    rememberHandoffMark(st, handoff.generation, handoff.coverageKeys, handoff.baselineGenerations ?? []);
    const baselineGenerations = Array.isArray(handoff.baselineGenerations) ? handoff.baselineGenerations : [];
    audit('memory-handoff-attached', { session: st.id.slice(0, 12), generation: handoff.generation, delta: handoff.delta === true, baselineGeneration: handoff.baselineGeneration ?? null, baselineGenerations, manifestKeys: Array.isArray(handoff.manifest) ? handoff.manifest.length : 0, chars: handoff.chars, estimatedTokens: handoff.tokens, total: st.last?.total, pendingTokens: handoff.pendingTokens, hard: st.last?.hard, phase: st.last?.phase });
    st.memoryNotice = null;
    st.memoryDelivery = { generation: handoff.generation, delta: handoff.delta === true, baselineGeneration: handoff.baselineGeneration ?? null, baselineGenerations, at: Date.now(), messageId: message.id, chars: handoff.chars, estimatedTokens: handoff.tokens, pendingMessageTokens: handoff.pendingTokens, status: 'attached-to-pre-step' };
    return { ...decision, messages: [...decision.messages, message] };
  }

  function pruneSessionCache() {
    if (sessions.size <= 96) return;
    const cutoff = Date.now() - 3_600_000;
    const idle = [...sessions.values()].filter(st => !st.running && !st.manualRequest && !st.pendingNative && (st.last?.at ?? 0) < cutoff).sort((a, b) => (a.last?.at ?? 0) - (b.last?.at ?? 0));
      while (sessions.size > 64 && idle.length) sessions.delete(idle.shift().id);
  }

  function stateFor(session) {
    const key = String(session?.id ?? session?.sessionId ?? 'unknown');
    let st = sessions.get(key);
    if (!st) {
      pruneSessionCache();
      st = {
        id: key, running: false, runningAnnounced: false, inFlight: null, pendingNative: null, manualRequest: null, manualLast: null, failures: 0, breakerUntil: 0, lastError: null, lastAction: null,
        memory: loadMemory(key), memoryPersistError: null, memoryNotice: null, memoryDelivery: null,
        weightCache: new Map(), memoryGenerationCache: null, nativeScan: createNativeCompactionScanCache(),
        stats: { checks: 0, over: 0, pruned: 0, summarized: 0, fallback: 0, errors: 0, savedTokensApprox: 0, manual: 0 },
        last: null,
      };
      sessions.set(key, st);
    }
    return st;
  }

  // A human-facing shortcut over the same per-session, in-memory one-shot
  // queue used by POST /tide-compact/compact. It does not call the stock
  // compactNow() maintenance path and never starts a model turn from here:
  // the next real agent/pre-step consumes it under the normal guard, locks,
  // budgets, cancellation and hard line. The stock /compact command remains
  // registered separately by @deepseek-ai/dsh-command-compact.
  function tideCommand(invocation) {
    const session = invocation?.agent?.session;
    const sid = session?.id ?? session?.sessionId;
    if (!session || typeof session !== 'object' || typeof sid !== 'string' || sid.length === 0) {
      return { kind: 'error', text: '潮汐压缩：找不到当前会话，本次没有排队。' };
    }
    const arg = String(invocation?.rawInput ?? '').trim();
    if (arg && !STRATEGY_LEVELS.includes(arg)) {
      return { kind: 'error', text: '用法：/tide [light|standard|deep]\n不带参数用当前自动档；带档位只给这一次手动压缩用。' };
    }
    if (!runtime.enabled) {
      return { kind: 'error', text: '潮汐压缩现在是关着的，没有排队。先到 设置 → 潮汐压缩 打开。' };
    }
    if (runtime.dryRun) {
      return { kind: 'error', text: '潮汐压缩现在是试观察，不会排队，也不会改动会话。' };
    }
    const st = stateFor(session);
    if (st.pendingNative) {
      return { kind: 'error', text: '上一次原生压缩事务超时后还没收尾，现在不能排队；等它结束后再发 /tide。' };
    }
    if (st.manualRequest) {
      const queued = st.manualRequest.level;
      return { kind: 'success', text: `这个会话已经排有潮汐压缩（${LEVEL_LABELS[queued] ?? queued}档），原请求保持不变，没有叠次数。下一次可执行的模型步骤前会尝试。` };
    }
    const level = arg || runtime.level;
    const request = { requestId: randomUUID(), sessionId: st.id, requestedAt: Date.now(), level, via: 'command' };
    st.manualRequest = request;
    audit('manual-queued', { session: st.id.slice(0, 12), requestId: request.requestId, level: request.level, via: 'command' });
    writeStatus(true);
    return { kind: 'success', text: `潮汐压缩已排队：${LEVEL_LABELS[level]}档 · 只排这一次。\n现在还没压缩；下一次可执行的模型步骤前会先尝试，结果以那次为准。` };
  }

  function liveCapabilities() {
    const observed = runtime.capabilities;
    if (!observed) return null;
    if (observed.engineOwner !== 'tide') return observed;
    const policy = observed.ordinaryPressurePolicy;
    const armed = policy !== 'none' && runtime.enabled && !runtime.dryRun;
    return { ...observed, pressureOwner: policy === 'none' ? 'none' : armed ? 'tide' : 'official-fallback', pressureArmed: armed };
  }

  function snapshot() {
    return {
      ok: true, name, version: VERSION, enabled: runtime.enabled, dryRun: runtime.dryRun,
      level: runtime.level, levels: STRATEGY_LEVELS,
      features: { levels: true, manualCompact: 'queued', memoryAnchors: baseCfg.memoryEnabled, recallTool: memoryRuntime.recallReady },
      startedAt, pid: process.pid,
      config: {
        thresholdRatio: cfg.thresholdRatio, safetyRatio: cfg.safetyRatio, retainRatio: cfg.retainRatio,
        summaryInputRatio: cfg.summaryInputRatio, minSafetyTokens: cfg.minSafetyTokens,
        maxCompactionsPerStep: cfg.maxCompactionsPerStep, futileModelGrace: cfg.futileModelGrace, pruneToolResults: cfg.pruneToolResults,
        summaryTimeoutMs: cfg.summaryTimeoutMs, checkpointShrinkRatio: cfg.checkpointShrinkRatio,
        summaryOverheadTokens: cfg.summaryOverheadTokens,
        allowModelSummary: cfg.allowModelSummary, allowExtractiveFallback: cfg.allowExtractiveFallback,
        fallbackChunkRatio: cfg.fallbackChunkRatio, fallbackDigestChars: cfg.fallbackDigestChars,
        maxFallbackCheckpointsPerStep: cfg.maxFallbackCheckpointsPerStep,
        memoryEnabled: baseCfg.memoryEnabled, memoryAnchorChars: baseCfg.memoryAnchorChars,
        maxSummaryFailures: cfg.maxSummaryFailures, failureCooldownMs: cfg.failureCooldownMs,
      },
      // Engine ownership comes from the last observed scoped provider, while
      // pressure routing is derived from the live enabled/dry-run flags. A
      // toggle can therefore never leave the status reporting stale "tide".
      capabilities: liveCapabilities(),
      paths: { dataDir: cfg.dataDir, auditFile, stateFile, statusFile, memoryDir },
      telemetry: { statusWrites: statusWriteCount },
      sessions: [...sessions.values()].sort((a, b) => (b.last?.at ?? 0) - (a.last?.at ?? 0)).slice(0, 12).map(st => ({
        id: st.id, running: st.running, failures: st.failures, breakerUntil: st.breakerUntil, lastError: st.lastError,
        manualRequest: st.manualRequest ? { requestedAt: st.manualRequest.requestedAt, requestId: st.manualRequest.requestId, level: st.manualRequest.level } : null,
        manualLast: st.manualLast,
        pendingNative: st.pendingNative ? { since: st.pendingNative.since, phase: st.pendingNative.phase, ageMs: Math.max(0, Date.now() - st.pendingNative.since) } : null,
        lastAction: st.lastAction, memory: memorySummary(st.memory), memoryPersistError: st.memoryPersistError ?? null, memoryDelivery: st.memoryDelivery ?? null, stats: st.stats, last: st.last,
        nativeScan: { throughSeq: st.nativeScan.throughSeq, calls: st.nativeScan.calls, eventsRead: st.nativeScan.eventsRead, fullScans: st.nativeScan.fullScans },
      })),
      updatedAt: Date.now(),
    };
  }

  function writeStatus(force = false) {
    const now = Date.now();
    if (!force && now - lastStatusWrite < 1000) return;
    // Machine-read status, not a human document. Compact JSON avoids padding
    // and keeps each atomic snapshot smaller (live v0.8 file: 8750 pretty
    // bytes versus about 5900 compact for the same data). Normal steps now
    // publish only their final snapshot; actual compaction also publishes an
    // intermediate running snapshot before entering long work.
    statusWriteCount += 1;
    const err = writeAtomic(statusFile, JSON.stringify(snapshot()));
    if (err) audit('status-write-error', { error: err }, 'warn');
    else lastStatusWrite = now;
  }

  function clearManualRequests(reason) {
    for (const st of sessions.values()) {
      if (!st.manualRequest) continue;
      const dropped = st.manualRequest;
      st.manualRequest = null;
      audit('manual-cleared', { session: st.id.slice(0, 12), requestId: dropped.requestId, reason });
    }
  }

  function setEnabled(next, source, nextDryRun, nextLevel) {
    const prev = readPersisted();
    const merged = { ...prev, enabled: next };
    if (typeof nextDryRun === 'boolean') merged.dryRun = nextDryRun;
    if (nextLevel !== undefined) merged.level = nextLevel;
    const err = writeAtomic(stateFile, JSON.stringify(merged, null, 2));
    if (err) throw new Error(`无法写入状态文件：${err}`);
    runtime.enabled = next;
    runtime.dryRun = typeof merged.dryRun === 'boolean' ? merged.dryRun : runtime.dryRun;
    if (nextLevel !== undefined) runtime.level = nextLevel;
    cfg = resolveStrategy(baseCfg, runtime.level);
    // Queued requests carry their own strength snapshot, so changing the
    // automatic level must not silently cancel one. Off/dry-run still clear.
    if (!runtime.enabled || runtime.dryRun) clearManualRequests(!runtime.enabled ? 'disabled' : 'dry-run');
    audit('toggle', { enabled: runtime.enabled, dryRun: runtime.dryRun, level: runtime.level, source });
    writeStatus(true);
    return snapshot();
  }

  function adapters(agent) {
    const get = (nm) => {
      try {
        const presets = ctx.get?.('agentPresets') ?? ctx.agentPresets;
        const scoped = presets?.serviceFor?.(agent, nm);
        if (scoped) return scoped;
      } catch {}
      try {
        const direct = agent?.ctx?.get?.(nm) ?? agent?.ctx?.[nm];
        if (direct) return direct;
      } catch {}
      try { return ctx.get?.(nm) ?? ctx[nm]; } catch { return undefined; }
    };
    let sessionsFallback;
    try { sessionsFallback = ctx.get?.('sessions') ?? ctx.sessions; } catch {}
    let bcHint = false;
    try { bcHint = Boolean(ctx.get?.('biliBasicCompactionPolicy') || globalThis.__BILI_DSH_COMPACTION_VERDICT__ === 'active'); } catch {}
    return {
      llm: get('llm'), meter: get('tokenMeter'), sessions: sessionsFallback,
      engine: get('compaction'), pruner: get('toolResultPruner'),
      // Informational only. No safety decision depends on this potentially stale hint.
      bcHint,
    };
  }

  function auditState(st, phase, extra = {}, level = 'info') {
    const rec = { phase, ...extra };
    st.last = { at: Date.now(), ...rec };
    if (phase === 'error' || phase === 'summary-failed') st.lastError = { at: Date.now(), message: String(extra.error || extra.message || phase).slice(0, 600) };
    audit(phase, { session: st.id.slice(0, 12), ...extra }, level);
  }

  async function flush(a, session) {
    const svc = a.sessions;
    if (svc && typeof svc.flush === 'function') await svc.flush(session);
  }

  // Remember a native transaction that outlived both its timeout and the
  // bounded grace period. Do not start pruning, summarizing or an extractive
  // transaction on this session while that promise is still unsettled.
  function trackAbandoned(st, error, phase) {
    if (error?.tideUnsettled !== true || !error?.tidePending) return false;
    const pending = error.tidePending;
    if (st.pendingNative?.promise === pending) return true;
    st.pendingNative = { promise: pending, since: Date.now(), phase };
    const sid = st.id.slice(0, 12);
    const settled = async () => {
      if (st.pendingNative?.promise !== pending) return;
      const late = typeof error.tideOutcome === 'function' ? error.tideOutcome() : null;
      st.pendingNative = null;
      const committed = late?.state === 'fulfilled';
      audit(committed ? 'native-late-committed' : 'native-abandoned-settled', {
        session: sid, phase, state: late?.state ?? 'unknown', late: true,
        note: committed ? '超时后被放弃的原生事务后来成功返回；下一次 pre-step 会重新测量，插件没有重复提交。' : '超时后被放弃的原生事务已结束；下一次 pre-step 可重新尝试压缩。',
      }, committed ? 'warn' : 'info');
      if (committed) {
        const hint = error.tideMemoryHint;
        if (hint?.session && Array.isArray(hint.seqs) && hint.seqs.length > 0) {
          // The native replacement was real but arrived after our grace
          // window. Persist its session first; only then advance the derived
          // ledger so a visible old-generation card is not re-sent as if the
          // late fold never happened.
          let durable = false;
          try { await flush(adapters(hint.agent), hint.session); durable = true; }
          catch (flushError) {
            st.memoryHandoffPaused = true;
            audit('memory-late-deferred', { session: sid, error: errorLine(flushError), phase }, 'warn');
          }
          if (durable) {
            const lateSeqs = Array.isArray(late?.value?.shadowedSeqs) ? late.value.shadowedSeqs : hint.seqs;
            const lateId = late?.value?.compactionId ?? late?.value?.result?.compactionId;
            const lateEnd = late?.value?.endSeq ?? late?.value?.result?.endSeq;
            recordCommittedMemory(st, hint.session, lateSeqs, { ...hint.meta, lateCommit: true, compactionId: typeof lateId === 'string' ? lateId : undefined, compactionEndSeq: Number.isFinite(lateEnd) ? lateEnd : undefined, origin: 'late-commit' });
          }
        }
      }
      try { writeStatus(true); } catch {}
    };
    pending.then(settled, settled);
    return true;
  }

async function extractiveTransaction(a, session, agent, range, reason, signal, strategy = cfg) {
  if (!a.engine || typeof a.engine.compactRegion !== 'function') throw new Error('原生 compaction 引擎不可用，摘录事务无法启动');
  const seqs = session.surface.nodes.slice(range.startIdx, range.endIdx + 1);
  const hook = createExtractiveFacade(a.engine, session, seqs, {
    reason, tokens: range.budgetTokens ?? range.tokens, maxChars: strategy.fallbackDigestChars,
    selectedCost: range.budgetTokens ?? range.tokens, shrinkRatio: strategy.checkpointShrinkRatio,
  });
  // Use the unwrapped instance method with the facade as `this`. Its own
  // summarize slot shadows the model hook; every lock, stability check and
  // append/end transaction is still the real BasicCompactionEngine code.
  const result = await Reflect.apply(hook.raw.compactRegion, hook.facade, [range.start, range.end, agent, signal]);
  if (hook.calls !== 1) throw new Error(`原生摘录事务没有调用内置摘录钩子（calls=${hook.calls}）`);
  return { result, seqs, count: seqs.length, chars: hook.chars, framedCost: hook.framedCost, provider: 'tide-compact', model: 'deterministic-extractive' };
}

  async function guard(payload, st, manual = null) {
    const cfg = resolveStrategy(baseCfg, manual?.level ?? runtime.level);
    const agent = payload?.agent;
    const session = agent?.session ?? payload?.session;
    const signal = payload?.signal;
    if (!agent || !session) return;
    throwIfCallerAborted(signal);
    const a = adapters(agent);
    const takeover = a.engine?.tideReplacement;
    const ownedByTide = takeover?.owner === 'dsh-tide-compact';
    const tideArmed = runtime.enabled && !runtime.dryRun;
    runtime.capabilities = {
      nativeEngine: Boolean(a.engine && typeof a.engine.compactRegion === 'function'),
      engineOwner: ownedByTide ? 'tide' : a.engine ? 'installed' : 'none',
      engineMode: ownedByTide ? takeover.mode : a.engine ? 'direct-or-inherited' : null,
      engineVersion: ownedByTide ? takeover.version : null,
      // Engine ownership is a class fact; pressureOwner is the live routing
      // fact. A Tide-owned provider in disabled/dry-run mode deliberately
      // hands ordinary automatic pressure back to the inherited official core.
      pressureOwner: ownedByTide ? (takeover.ordinaryPressurePolicy === 'none' ? 'none' : tideArmed ? 'tide' : 'official-fallback') : a.engine ? 'installed' : 'none',
      pressureArmed: ownedByTide ? (takeover.ordinaryPressurePolicy !== 'none' && tideArmed) : null,
      ordinaryPressurePolicy: ownedByTide ? takeover.ordinaryPressurePolicy : null,
      modelSwitchRecovery: ownedByTide ? takeover.modelSwitchRecovery : null,
      overflowRecovery: ownedByTide ? takeover.overflowRecovery : null,
      pruner: Boolean(a.pruner && typeof a.pruner.pruneSession === 'function'), bcHint: a.bcHint, at: Date.now(),
    };
    if (!a.meter || typeof a.meter.measure !== 'function') {
      throw new Error('潮汐压缩：官方 tokenMeter 不可用，无法测量上下文；已阻止请求以免超限裸奔。');
    }
    const header = typeof session.requestHeader === 'function' ? session.requestHeader() : undefined;
    const hcfg = header?.config ?? {};
    const provider = hcfg.provider ?? agent.options?.provider;
    const model = hcfg.model ?? agent.options?.model;
    if (!provider || !model) { auditState(st, 'waiting', { reason: 'no-route-yet' }); return; }

    let info;
    try { info = await a.llm?.resolveModelInfo?.(provider, model, signal); } catch (error) { if (signal?.aborted) throw cancellationError(signal); }
    let C = info?.context?.contextWindow ?? a.meter.contextPressure?.(session)?.contextWindow;
    if (!Number.isFinite(C) || C <= 0) throw new Error(`潮汐压缩：无法得到 ${provider}/${model} 的上下文窗口，已阻止请求以免超限裸奔。`);
    const R = Math.max(0, Math.floor(Number.isFinite(hcfg.maxTokens) ? hcfg.maxTokens : Number.isFinite(info?.defaultMaxTokens) ? info.defaultMaxTokens : 0));
    let budget;
    try { budget = computeBudget({ contextWindow: C, reservedCompletion: R, config: cfg }); }
    catch (error) { throw new Error(`潮汐压缩：${errorLine(error)}`); }

    // The native summarizer can target a different model. Bound its replay
    // using that target's window, its configured output reserve and an
    // explicit allowance for system prompt, tools and instructions. Unknown
    // target metadata disables model summaries; it never widens the budget.
    let summaryRangeBudget = budget.summaryRangeBudget;
    let summaryBudgetReason = null;
    try {
      const raw = rawEngineOf(a.engine);
      const rc = raw?.config && typeof raw.config === 'object' ? raw.config : {};
      let sC = C;
      if (typeof rc.summarizationProvider === 'string' && rc.summarizationProvider && typeof rc.summarizationModel === 'string' && rc.summarizationModel) {
        const sInfo = await a.llm?.resolveModelInfo?.(rc.summarizationProvider, rc.summarizationModel, signal);
        sC = sInfo?.context?.contextWindow;
      }
      const outReserve = Math.max(0, Math.floor(Number.isFinite(rc.maxTokens) ? rc.maxTokens : 65536));
      if (!Number.isFinite(sC) || sC <= 0) {
        summaryRangeBudget = 0;
        summaryBudgetReason = 'summary-window-unknown';
      } else {
        const available = Math.floor(sC) - outReserve - cfg.summaryOverheadTokens;
        summaryRangeBudget = Math.min(summaryRangeBudget, Math.max(0, available));
        if (summaryRangeBudget < cfg.minSummaryTokens) summaryBudgetReason = 'summary-input-budget-too-small';
      }
    } catch (error) {
      if (signal?.aborted) throw cancellationError(signal);
      summaryRangeBudget = 0;
      summaryBudgetReason = 'summary-window-unknown';
    }

    let measurement = a.meter.measure(session, header);
    let seqEstimate = conservativeSurface(session, st.weightCache);
    let totals = effectiveTotal(measurement, seqEstimate);
    let total = totals.total;
    const refresh = () => {
      measurement = a.meter.measure(session, header);
      seqEstimate = conservativeSurface(session, st.weightCache);
      totals = effectiveTotal(measurement, seqEstimate);
      total = totals.total;
    };
    const base = () => ({ provider, model, contextWindow: C, reserved: R, messageBudget: budget.messageBudget, safety: budget.safety, threshold: budget.threshold, hard: budget.hard, summaryRangeBudget, summaryBudgetReason, baseline: measurement.baseline?.kind ?? 'unknown', rawTotal: totals.rawTotal, weightedSurface: totals.weightedSurface, weightedTotal: totals.weightedTotal, surfaceTokens: measurement.surfaceTokens });
    st.stats.checks += 1;
    if (st.pendingNative) {
      const ageMs = Math.max(0, Date.now() - st.pendingNative.since);
      const pendingNote = `上一次原生压缩事务超时后仍未结束（已等 ${ageMs}ms），可能仍持有会话压缩锁并稍后提交；本次不再启动摘要或摘录兜底。`;
      if (total > budget.hard) {
        const message = `上下文约 ${total} tokens 仍超过安全线 ${budget.hard}（窗口 ${C}，预留输出 ${R}）；${pendingNote}已阻止本次请求，请稍后重试或查看 tide-compact 状态。`;
        st.stats.errors += 1;
        st.last = { at: Date.now(), phase: 'blocked', total, error: message, fallbackStopReason: 'native-transaction-pending', ...base() };
        audit('blocked', { session: st.id.slice(0, 12), total, hard: budget.hard, error: message, reason: 'native-transaction-pending', pendingAgeMs: ageMs }, 'error');
        throw new Error(message);
      }
      st.last = { at: Date.now(), phase: 'native-pending', total, warning: pendingNote, fallbackStopReason: 'native-transaction-pending', ...base() };
      audit('native-pending', { session: st.id.slice(0, 12), total, threshold: budget.threshold, hard: budget.hard, pendingAgeMs: ageMs, message: pendingNote }, 'warn');
      return;
    }
    const manualRun = manual && manual.sessionId === st.id ? manual : null;
    // A queued manual request below the automatic threshold forces one pass.
    // Above the threshold it is just the normal automatic path, explicitly
    // requested early; it never bypasses pending/lock/hard-line protections.
    let manualPending = Boolean(manualRun) && total <= budget.threshold;
    const startTotal = total;
    if (total <= budget.threshold && !manualPending) {
      st.last = { at: Date.now(), phase: 'ok', total, ...base() };
      if (runtime.dryRun) audit('observe', { session: st.id.slice(0, 12), total, rawTotal: totals.rawTotal, threshold: budget.threshold, hard: budget.hard, baseline: base().baseline, bcHint: a.bcHint });
      return;
    }
    if (total > budget.threshold) st.stats.over += 1;
    if (runtime.dryRun) {
      const picked = selectRange(session, measurement, { retainTokens: budget.retainTokens, maxTokens: summaryRangeBudget, weights: seqEstimate.weights });
      st.last = { at: Date.now(), phase: 'dry-run', total, ...base() };
      audit('dry-run', { session: st.id.slice(0, 12), total, rawTotal: totals.rawTotal, weightedSurface: totals.weightedSurface, threshold: budget.threshold, hard: budget.hard, summaryRangeBudget, summaryBudgetReason, retainTokens: budget.retainTokens, fallbackChunkBudget: budget.fallbackChunkBudget, candidate: picked.range ? { start: picked.range.start, end: picked.range.end, tokens: picked.range.tokens, budgetTokens: picked.range.budgetTokens, count: picked.range.count } : null, reason: picked.reason, baseline: base().baseline, bcHint: a.bcHint, nativeEngine: Boolean(a.engine && typeof a.engine.compactRegion === 'function'), pruner: Boolean(a.pruner && typeof a.pruner.pruneSession === 'function'), facadeCompatible: canExtractWithFacade(a.engine) });
      return;
    }
    // Only a step that will actually enter pruning / model / extractive work
    // publishes an intermediate running snapshot. Ordinary under-threshold
    // steps previously did two synchronous temp-write+rename cycles on every
    // request (start and final) even though nothing changed; now they do only
    // the final durable status write in `finally`. Long real work keeps its
    // visible running state.
    st.running = true;
    st.runningAnnounced = true;
    // Publish a phase that describes the work about to start, never the prior
    // turn's green "ok" reading with only a boolean flipped.
    st.last = { at: Date.now(), phase: 'processing', total, ...base() };
    try { writeStatus(true); } catch {}
    audit(manualRun ? 'manual-attempt' : 'over-threshold', { session: st.id.slice(0, 12), total, startTotal, manual: Boolean(manualRun), requestId: manualRun?.requestId ?? null, level: manualRun?.level ?? runtime.level, ...base() });

    // Layer 1: zero-model pruning of oversized tool outputs.
    let prunedMaterially = false;
    if (cfg.pruneToolResults && a.pruner && typeof a.pruner.pruneSession === 'function') {
      let pruned;
      try {
        pruned = await a.pruner.pruneSession(session);
      } catch (error) {
        if (signal?.aborted) throw cancellationError(signal);
        audit('prune-failed', { session: st.id.slice(0, 12), error: errorLine(error) }, 'warn');
      }
      if (prunerChanged(pruned)) {
        prunedMaterially = true;
        // The native pruner has already changed the live surface. Persisting
        // is not optional: a failed flush is a real error, not a no-op.
        try {
          await flush(a, session);
        } catch (error) {
          if (signal?.aborted) throw cancellationError(signal);
          throw new Error(`潮汐压缩：工具结果已在内存中裁剪，但持久化失败：${errorLine(error)}`);
        }
        refresh();
        const count = Array.isArray(pruned?.pruned) ? pruned.pruned.length : undefined;
        st.stats.pruned += 1;
        st.lastAction = { at: Date.now(), kind: 'prune', changed: count ?? pruned, charsRemoved: pruned?.charsRemoved ?? null };
        audit('pruned', { session: st.id.slice(0, 12), before: startTotal, after: total, total, rawTotal: totals.rawTotal, count: count ?? null, charsRemoved: pruned?.charsRemoved ?? null });
      } else if (pruned !== undefined) {
        audit('prune-noop', { session: st.id.slice(0, 12), total, result: typeof pruned === 'object' ? { count: pruned?.pruned?.length ?? null, charsRemoved: pruned?.charsRemoved ?? null } : String(pruned) });
      }
      if (total <= budget.threshold && (!manualPending || prunedMaterially)) {
        if (manualPending) manualPending = false;
        st.last = { at: Date.now(), phase: 'pruned-ok', total, saved: Math.max(0, startTotal - total), manual: Boolean(manualRun), ...base() };
        audit('reached-target', { session: st.id.slice(0, 12), total, saved: Math.max(0, startTotal - total), modelAttempts: 0, fallbackAttempts: 0, manual: Boolean(manualRun) });
        return;
      }
    }

    // Layer 2: stock preset engine. The selected range fits inside the
    // summarization model's window, and each call has its own timeout.
    let modelWorked = false;
    let modelAttempts = 0;
    let modelForecast = null;
    let modelStopReason = cfg.allowModelSummary && summaryRangeBudget < cfg.minSummaryTokens ? (summaryBudgetReason ?? 'summary-input-budget-too-small') : 'attempt-limit';
    while (modelAttempts < cfg.maxCompactionsPerStep && (total > budget.threshold || manualPending)) {
      // Honour cancellation before writing any forecast/handoff audit from a
      // later iteration. A successful summary may have been the last awaited
      // operation before the caller aborted during its flush/refresh.
      if (signal?.aborted) throw cancellationError(signal);
      if (!cfg.allowModelSummary) { modelStopReason = 'model-summary-disabled'; break; }
      if (summaryRangeBudget < cfg.minSummaryTokens) { modelStopReason = summaryBudgetReason ?? 'summary-input-budget-too-small'; break; }
      if (Date.now() < st.breakerUntil) { modelStopReason = 'breaker-open'; break; }
      if (!a.engine || typeof a.engine.compactRegion !== 'function') { modelStopReason = 'engine-unavailable'; break; }
      // Forecast only the extreme case: even if every remaining model attempt
      // removed a full budget-sized range with a zero-cost replacement, the
      // request would still finish above the hard safety line. Continuing to
      // pay for slow model calls cannot avoid the hard block. Hand off early
      // to the checked zero-model extractive path, but only after a small
      // semantic warm-up and only when that path is actually available.
      // Forecasts never relax a limit; they only shorten a doomed model phase.
      const attemptsIncludingThis = cfg.maxCompactionsPerStep - modelAttempts;
      const optimisticFloor = Math.max(0, total - attemptsIncludingThis * summaryRangeBudget);
      if (total > budget.hard && modelAttempts >= cfg.futileModelGrace && optimisticFloor > budget.hard
        && cfg.allowExtractiveFallback && !st.pendingNative && canExtractWithFacade(a.engine)) {
        modelStopReason = 'forecast-cannot-avoid-hard-block';
        modelForecast = {
          at: Date.now(), total, threshold: budget.threshold, hard: budget.hard,
          modelAttempts, attemptsLeft: attemptsIncludingThis, maxSavingPerAttempt: summaryRangeBudget, optimisticFloor,
        };
        audit('model-handoff', { session: st.id.slice(0, 12), ...modelForecast, reason: modelStopReason }, 'warn');
        break;
      }
      const picked = selectRange(session, measurement, { retainTokens: budget.retainTokens, maxTokens: summaryRangeBudget, minTokens: cfg.minSummaryTokens, weights: seqEstimate.weights });
      if (!picked.range) { modelStopReason = picked.reason; break; }
      const r = picked.range;
      const thisPassManual = manualPending;
      manualPending = false;
      modelAttempts += 1;
      audit('summary-start', { session: st.id.slice(0, 12), attempt: modelAttempts, total, rawTotal: totals.rawTotal, start: r.start, end: r.end, count: r.count, rangeTokens: r.tokens, rangeBudgetTokens: r.budgetTokens, summaryRangeBudget, timeoutMs: cfg.summaryTimeoutMs, manual: Boolean(thisPassManual) });
      st.last = { at: Date.now(), phase: 'summarizing', total, attempt: modelAttempts, rangeTokens: r.tokens, rangeBudgetTokens: r.budgetTokens, rangeCount: r.count, ...base() };
      const shadowedForMemory = session.surface.nodes.slice(r.startIdx, r.endIdx + 1);
      let result;
      try {
        result = await runBounded(ownedSignal => a.engine.compactRegion(r.start, r.end, agent, ownedSignal), cfg.summaryTimeoutMs, signal);
      }
      catch (error) {
        if (error?.tideUnsettled === true) error.tideMemoryHint = { agent, session, seqs: shadowedForMemory, meta: { mode: 'model-summary', start: r.start, end: r.end } };
        if (signal?.aborted) {
          if (error?.tideUnsettled) trackAbandoned(st, error, 'model-summary');
          audit('aborted', { session: st.id.slice(0, 12), phase: 'summarizing' }, 'warn');
          throw cancellationError(signal);
        }
        st.failures += 1; st.stats.errors += 1;
        if (st.failures >= cfg.maxSummaryFailures) st.breakerUntil = Date.now() + cfg.failureCooldownMs;
        const timedOut = error?.tideTimeout === true || error?.name === 'TimeoutError';
        const stillPending = timedOut && trackAbandoned(st, error, 'model-summary');
        modelStopReason = stillPending ? 'summary-timeout-unsettled' : timedOut ? 'summary-timeout' : 'summary-error';
        auditState(st, timedOut ? 'summary-timeout' : 'summary-failed', { error: errorLine(error), failures: st.failures, breakerUntil: st.breakerUntil, total, rangeTokens: r.tokens, rangeBudgetTokens: r.budgetTokens, timeoutMs: cfg.summaryTimeoutMs }, 'warn');
        break;
      }
      // Native compactRegion has fulfilled in memory. Make the session append
      // durable first; only a successfully flushed checkpoint advances the
      // on-disk derived ledger. If flush fails, suppress handoff until a later
      // durable fold so a crash cannot leave a G-card ahead of its native log.
      let memoryFlushed = true;
      try { await flush(a, session); }
      catch (error) {
        memoryFlushed = false;
        audit('summary-flush-failed', { session: st.id.slice(0, 12), error: errorLine(error) }, 'warn');
      }
      if (memoryFlushed) {
        // Preserve leads from the exact shadowed originals before another roll
        // overwrites them. Additive telemetry only: the native frame, hard-line
        // proof and measured savings are never altered by memory extraction.
        const seqsForMemory = Array.isArray(result?.shadowedSeqs) ? result.shadowedSeqs : shadowedForMemory;
        recordCommittedMemory(st, session, seqsForMemory, { mode: 'model-summary', start: r.start, end: r.end, compactionId: result?.compactionId, compactionEndSeq: result?.endSeq, origin: 'tide-guard' });
      } else {
        st.memoryHandoffPaused = true;
        audit('memory-deferred-until-durable', { session: st.id.slice(0, 12), mode: 'model-summary', folds: st.memory?.folds ?? 0 }, 'warn');
      }
      const before = total;
      try {
        refresh();
      } catch (measureError) {
        // compactRegion already fulfilled: the native transaction committed.
        // This is a post-commit telemetry failure, not a failed summary. Never
        // let it fall through to a second model or extractive rewrite. Stop
        // this request conservatively; the next request remeasures the real
        // surface from scratch.
        modelWorked = true;
        st.stats.summarized += 1;
        st.failures = 0;
        st.lastError = null;
        const meta = { saved: null, committed: true, shadowedTokens: result?.shadowedTokenCount ?? r.tokens, rangeTokens: r.tokens, rangeBudgetTokens: r.budgetTokens, start: r.start, end: r.end, count: r.count, summarySeq: result?.summarySeq ?? null };
        st.lastAction = { at: Date.now(), kind: 'summary', ...meta };
        audit('summary-post-commit-error', { session: st.id.slice(0, 12), attempt: modelAttempts, before, error: errorLine(measureError), ...meta }, 'error');
        throw new Error(`模型摘要事务已提交，但提交后重新测量失败：${errorLine(measureError)}。已停止本次请求并保留已提交的检查点，不会重复摘要；下一次请求会重新测量。`);
      }
      const saved = before - total;
      st.stats.summarized += 1; st.stats.savedTokensApprox += Math.max(0, saved); st.failures = 0; st.lastError = null; modelWorked = true;
      st.lastAction = { at: Date.now(), kind: 'summary', saved, shadowedTokens: result?.shadowedTokenCount ?? r.tokens, rangeTokens: r.tokens, rangeBudgetTokens: r.budgetTokens, start: r.start, end: r.end, count: r.count, summarySeq: result?.summarySeq ?? null };
      audit('summary-ok', { session: st.id.slice(0, 12), attempt: modelAttempts, before, after: total, beforeRaw: undefined, saved, shadowedTokenCount: result?.shadowedTokenCount ?? null, rangeTokens: r.tokens, rangeBudgetTokens: r.budgetTokens, count: r.count, summarySeq: result?.summarySeq ?? null, rawTotal: totals.rawTotal });
      if (total >= before) { modelStopReason = 'no-progress'; break; }
    }
    if (signal?.aborted) throw cancellationError(signal);

    if (manualRun && total <= budget.threshold && modelWorked && modelStopReason === 'no-progress' && total >= startTotal) {
      // Keep last.phase inside the set understood by v0.3.1 clients. The
      // manual-specific nuance travels in manualOutcome; an old UI shows a
      // degraded warning rather than the unknown-phase fallback "comfortable".
      st.last = { at: Date.now(), phase: 'degraded-ok', manualOutcome: 'not-reduced', total, saved: 0, warning: '手动压缩已提交，但保守估量没有下降；不宣称已缩小，也没有再提交第二次。', manual: true, ...base() };
      audit('manual-no-progress', { session: st.id.slice(0, 12), total, startTotal, modelAttempts, manual: true }, 'warn');
      return;
    }
    if (total <= budget.threshold && (!manualRun || total < startTotal)) {
      st.last = { at: Date.now(), phase: modelWorked ? 'summarized-ok' : 'pruned-ok', total, saved: Math.max(0, startTotal - total), manual: Boolean(manualRun), ...base() };
      audit('reached-target', { session: st.id.slice(0, 12), total, saved: Math.max(0, startTotal - total), modelAttempts, fallbackAttempts: 0, manual: Boolean(manualRun) });
      return;
    }
    if (modelAttempts > 0 || cfg.allowModelSummary) audit('model-phase-ended', { session: st.id.slice(0, 12), total, attempts: modelAttempts, reason: modelStopReason, ...(modelForecast ? { forecast: modelForecast } : {}) }, 'warn');

    // Layer 3: deterministic model-free safety net, still carried out by the
    // stock engine's own checked transaction. No direct surface writes here.
    let fallbackAttempts = 0;
    let fallbackSucceeded = false;
    let fallbackCommitted = false;
    let fallbackStopReason = 'not-needed';
    let manualFallbackPending = Boolean(manualRun) && total <= budget.threshold && !modelWorked;
    if (st.pendingNative) {
      fallbackStopReason = 'native-transaction-pending';
      audit('fallback-skip', { session: st.id.slice(0, 12), total, reason: fallbackStopReason, fallbackAttempts }, 'warn');
    } else if (cfg.allowExtractiveFallback) {
      try {
        const compatible = canExtractWithFacade(a.engine);
        if (!compatible) {
          fallbackStopReason = a.engine ? 'engine-incompatible' : 'engine-unavailable';
          audit('fallback-skip', { session: st.id.slice(0, 12), total, reason: fallbackStopReason, fallbackAttempts }, 'warn');
        }
        const attempt = async (event, r, reason) => {
          if (signal?.aborted) { const error = new Error('aborted before extractive transaction'); error.name = 'AbortError'; throw error; }
          const before = total;
          const thisAttemptManual = manualFallbackPending;
          manualFallbackPending = false;
          fallbackAttempts += 1;
          audit(event, { session: st.id.slice(0, 12), attempt: fallbackAttempts, before, rawTotal: totals.rawTotal, start: r.start, end: r.end, count: r.count, rangeTokens: r.tokens, rangeBudgetTokens: r.budgetTokens, provider: 'tide-compact', model: 'deterministic-extractive', manual: Boolean(thisAttemptManual) });
          const memoryMode = event === 'fallback-emergency' ? 'emergency-extractive' : 'extractive-checkpoint';
          const pendingSeqs = session.surface.nodes.slice(r.startIdx, r.endIdx + 1);
          let out;
          try {
            out = await runBounded(ownedSignal => extractiveTransaction(a, session, agent, r, reason, ownedSignal, cfg), cfg.summaryTimeoutMs, signal);
          } catch (error) {
            if (error?.tideUnsettled === true) error.tideMemoryHint = { agent, session, seqs: pendingSeqs, meta: { mode: memoryMode, start: r.start, end: r.end } };
            if (signal?.aborted) {
              if (error?.tideUnsettled) trackAbandoned(st, error, 'extractive');
              throw cancellationError(signal);
            }
            st.stats.errors += 1;
            const timedOut = error?.tideTimeout === true || error?.name === 'TimeoutError';
            const stillPending = timedOut && trackAbandoned(st, error, 'extractive');
            fallbackStopReason = stillPending ? 'native-transaction-pending' : timedOut ? 'transaction-timeout' : 'transaction-error';
            auditState(st, timedOut ? 'fallback-timeout' : 'fallback-failed', { error: errorLine(error), total, start: r.start, end: r.end, rangeTokens: r.tokens, rangeBudgetTokens: r.budgetTokens, timeoutMs: cfg.summaryTimeoutMs, committed: 'unconfirmed' }, 'error');
            return false;
          }
          // From here on the native transaction has already committed in
          // memory. A later measuring or persistence problem is not a failed
          // transaction and must never cause a second rewrite.
          fallbackCommitted = true;
          const meta = { chars: out.chars, count: r.count, start: r.start, end: r.end, rangeTokens: r.tokens, rangeBudgetTokens: r.budgetTokens ?? r.tokens, summarySeq: out.result?.summarySeq ?? null, compactionId: out.result?.compactionId ?? null, provider: out.provider, model: out.model };
          st.stats.fallback += 1;
          st.failures = 0;
          st.lastError = null;
          let saved;
          try {
            refresh();
            saved = before - total;
          } catch (measureError) {
            fallbackStopReason = 'post-commit-measure-error';
            st.stats.errors += 1;
            st.lastAction = { at: Date.now(), kind: event === 'fallback-emergency' ? 'emergency-extractive' : 'extractive', saved: null, committed: true, ...meta };
            audit('fallback-post-commit-error', { session: st.id.slice(0, 12), attempt: fallbackAttempts, before, error: errorLine(measureError), committed: true, ...meta }, 'error');
            let flushed = true;
            try { await flush(a, session); } catch (error) { flushed = false; audit('fallback-flush-failed', { session: st.id.slice(0, 12), error: errorLine(error), summarySeq: meta.summarySeq, committed: true }, 'warn'); }
            if (flushed) recordCommittedMemory(st, session, out.seqs, { mode: memoryMode, start: r.start, end: r.end, compactionId: out.result?.compactionId, compactionEndSeq: out.result?.endSeq, origin: 'tide-guard' });
            else { st.memoryHandoffPaused = true; audit('memory-deferred-until-durable', { session: st.id.slice(0, 12), mode: memoryMode, folds: st.memory?.folds ?? 0 }, 'warn'); }
            return false;
          }
          st.lastAction = { at: Date.now(), kind: event === 'fallback-emergency' ? 'emergency-extractive' : 'extractive', saved, committed: true, ...meta };
          if (saved > 0) {
            st.stats.savedTokensApprox += saved;
            audit(event === 'fallback-emergency' ? 'fallback-emergency-ok' : 'fallback-checkpoint-ok', { session: st.id.slice(0, 12), attempt: fallbackAttempts, before, after: total, saved, rawTotal: totals.rawTotal, framedCost: out.framedCost, ...meta });
          } else {
            fallbackStopReason = 'no-progress';
            audit('fallback-no-progress', { session: st.id.slice(0, 12), before, after: total, saved, rawTotal: totals.rawTotal, framedCost: out.framedCost, committed: true, ...meta }, 'warn');
          }
          // Persist even when the committed transaction did not reduce our
          // conservative estimate. The exchange is already in the log.
          let flushed = true;
          try { await flush(a, session); } catch (error) { flushed = false; audit('fallback-flush-failed', { session: st.id.slice(0, 12), error: errorLine(error), summarySeq: meta.summarySeq, committed: true }, 'warn'); }
          if (flushed) recordCommittedMemory(st, session, out.seqs, { mode: memoryMode, start: r.start, end: r.end, compactionId: out.result?.compactionId, compactionEndSeq: out.result?.endSeq, origin: 'tide-guard' });
          else { st.memoryHandoffPaused = true; audit('memory-deferred-until-durable', { session: st.id.slice(0, 12), mode: memoryMode, folds: st.memory?.folds ?? 0 }, 'warn'); }
          if (saved <= 0) {
            return false;
          }
          fallbackSucceeded = true;
          return true;
        };
        if (compatible) {
          while (!st.pendingNative && fallbackAttempts < cfg.maxFallbackCheckpointsPerStep && (total > budget.threshold || manualFallbackPending)) {
            const picked = selectRange(session, measurement, { retainTokens: budget.retainTokens, maxTokens: budget.fallbackChunkBudget, minTokens: 1, weights: seqEstimate.weights });
            if (!picked.range) { fallbackStopReason = picked.reason; audit('fallback-skip', { session: st.id.slice(0, 12), total, reason: picked.reason, fallbackAttempts }, 'warn'); break; }
            const ok = await attempt('fallback-checkpoint', picked.range, '模型摘要不可用、失败或未把上下文降到阈值以下（分块摘录）');
            if (!ok) break;
          }
          if (signal?.aborted) throw cancellationError(signal);
          if (total > budget.threshold && !st.pendingNative && !['transaction-error', 'transaction-timeout', 'native-transaction-pending', 'commit-error', 'no-progress', 'post-commit-measure-error'].includes(fallbackStopReason)) {
            // Emergency: fold the remaining old prefix in one transaction,
            // still keeping the recent tail and always using the engine's lock.
            const picked = selectRange(session, measurement, { retainTokens: budget.retainTokens, minTokens: 1, weights: seqEstimate.weights });
            if (picked.range) await attempt('fallback-emergency', picked.range, '紧急折叠：分块摘录后仍高于安全阈值，把剩余旧前缀整体摘录');
            else { fallbackStopReason = picked.reason; audit('fallback-emergency-skip', { session: st.id.slice(0, 12), total, reason: picked.reason }, 'warn'); }
          }
        }
      } catch (error) {
        if (signal?.aborted) { audit('aborted', { session: st.id.slice(0, 12), phase: 'fallback' }, 'warn'); throw cancellationError(signal); }
        st.stats.errors += 1;
        fallbackStopReason = 'unexpected-error';
        auditState(st, 'fallback-failed', { error: errorLine(error), total }, 'error');
      }
    }

    if (total > budget.hard) {
      const message = st.pendingNative
        ? `上下文约 ${total} tokens 仍超过安全线 ${budget.hard}（窗口 ${C}，预留输出 ${R}）；上一次原生压缩事务超时后仍未结束（已等 ${Math.max(0, Date.now() - st.pendingNative.since)}ms），可能仍持有会话压缩锁并稍后提交；本次不再启动摘要或摘录兜底，已阻止本次请求。请稍后重试或查看 tide-compact 状态。`
        : `上下文约 ${total} tokens 仍超过安全线 ${budget.hard}（窗口 ${C}，预留输出 ${R}）；模型摘要与确定性兜底都未能继续压缩，已阻止本次请求。请查看 tide-compact 状态，或关闭本插件后再另想办法压缩会话。`;
      st.stats.errors += 1;
      st.last = { at: Date.now(), phase: 'blocked', total, error: message, failure: undefined, modelAttempts, fallbackAttempts, fallbackSucceeded, fallbackCommitted, fallbackStopReason, manual: Boolean(manualRun), ...base() };
      audit('blocked', { session: st.id.slice(0, 12), total, hard: budget.hard, error: message, modelAttempts, fallbackAttempts }, 'error');
      throw new Error(message);
    }
    if (manualRun && total <= budget.threshold && !(total < startTotal)) {
      if (st.pendingNative) {
        const ageMs = Math.max(0, Date.now() - st.pendingNative.since);
        const pendingNote = `上一次原生压缩事务超时后仍未结束（已等 ${ageMs}ms），可能仍持有会话压缩锁并稍后提交；本次不再启动摘要或摘录兜底。`;
        const warning = `手动压缩未能确认完成，当前估值约 ${total} tokens 仍低于软阈值 ${budget.threshold}；${pendingNote}`;
        st.last = { at: Date.now(), phase: 'native-pending', total, warning, modelAttempts, fallbackAttempts, fallbackStopReason: 'native-transaction-pending', manual: true, ...base() };
        audit('native-pending', { session: st.id.slice(0, 12), total, threshold: budget.threshold, hard: budget.hard, pendingAgeMs: ageMs, message: pendingNote, manual: true }, 'warn');
        return;
      }
      const reason = fallbackCommitted ? 'no-progress' : fallbackAttempts > 0 ? fallbackStopReason : modelStopReason;
      const measureFailed = fallbackStopReason === 'post-commit-measure-error';
      const warning = measureFailed
        ? `手动摘录事务已提交，但提交后的重新测量失败（${fallbackStopReason}），最新上下文大小未确认；不能宣称已经缩小或当前仍安全。已停止后续压缩并保留检查点，下一次请求会重新测量。`
        : fallbackCommitted
          ? fallbackSucceeded
            ? `手动摘录已提交并测得正收益，但相对手动开始前的估值没有净下降，不宣称已达到手动缩减目标；当前仍按上一次成功测量约 ${total} tokens 低于自动软阈值 ${budget.threshold}。`
            : `手动摘录已提交，但未测得有效缩减（${fallbackStopReason}）；不宣称已经缩小，当前仍按上一次成功测量约 ${total} tokens 低于自动软阈值 ${budget.threshold}。`
          : `本次手动压缩没有成功（${reason}）；当前估值约 ${total} tokens 仍低于软阈值 ${budget.threshold}，没有触碰自动安全线，请求继续。`;
      const manualOutcome = measureFailed ? 'measure-failed' : 'not-reduced';
      st.last = { at: Date.now(), phase: 'degraded-ok', manualOutcome, total, saved: 0, warning, modelAttempts, fallbackAttempts, fallbackSucceeded, fallbackCommitted, fallbackStopReason, manual: true, ...base() };
      audit('manual-degraded', { session: st.id.slice(0, 12), total, startTotal, reason, modelAttempts, fallbackAttempts, fallbackCommitted, manual: true }, 'warn');
      return;
    }
    if (total <= budget.threshold) {
      st.last = { at: Date.now(), phase: 'fallback-ok', total, saved: Math.max(0, startTotal - total), warning: modelStopReason, manual: Boolean(manualRun), ...base() };
      audit('reached-target', { session: st.id.slice(0, 12), total, saved: Math.max(0, startTotal - total), modelAttempts, fallbackAttempts, extractive: true, manual: Boolean(manualRun) });
      return;
    }
    if (st.pendingNative) {
      const ageMs = Math.max(0, Date.now() - st.pendingNative.since);
      const pendingNote = `上一次原生压缩事务超时后仍未结束（已等 ${ageMs}ms），可能仍持有会话压缩锁并稍后提交；本次不再启动摘要或摘录兜底。`;
      const warning = `上下文约 ${total} tokens 仍高于软阈值 ${budget.threshold}，但低于安全线 ${budget.hard}；${pendingNote}`;
      st.last = { at: Date.now(), phase: 'native-pending', total, warning, modelAttempts, fallbackAttempts, fallbackSucceeded: false, fallbackStopReason: 'native-transaction-pending', ...base() };
      audit('native-pending', { session: st.id.slice(0, 12), total, threshold: budget.threshold, hard: budget.hard, pendingAgeMs: ageMs, message: pendingNote }, 'warn');
      return;
    }
    // Under the hard line but still above the early target: allowed with a
    // visible warning. The next step will try again; no silent claim of success.
    const fallbackNote = fallbackSucceeded ? '；已使用摘录式兜底，但只降到硬线以内，尚未回到软阈值。'
      : fallbackCommitted ? `；摘录式兜底已提交但收益不足或无法确认（${fallbackStopReason}），不宣称已经压回阈值内。`
        : fallbackAttempts > 0 ? `；摘录式兜底尝试了 ${fallbackAttempts} 次但没有成功（${fallbackStopReason}），本次未使用摘录式兜底。` : '；未使用摘录式兜底。';
    const warning = `上下文约 ${total} tokens 仍高于软阈值 ${budget.threshold}，但低于安全线 ${budget.hard}${fallbackNote}`;
      st.last = { at: Date.now(), phase: 'degraded-ok', total, warning, modelAttempts, fallbackAttempts, fallbackSucceeded, fallbackCommitted, fallbackStopReason, manual: Boolean(manualRun), ...base() };
    audit('still-over-target', { session: st.id.slice(0, 12), total, threshold: budget.threshold, hard: budget.hard, warning, modelAttempts, fallbackAttempts, fallbackSucceeded, fallbackCommitted, fallbackStopReason }, 'warn');
  }

  ctx.on('agent/pre-step', async (payload, next) => {
    const session = payload?.agent?.session ?? payload?.session;
    if (!session) return next();
    const st = stateFor(session);
    // Serialize checks per session. A second pre-step waits for the first
    // check/commit, then remeasures instead of bypassing the guard or working
    // from a stale surface. (Different sessions remain independent.)
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const previous = st.inFlight;
    st.inFlight = gate;
    let active = false;
    let manual = null;
    try {
      if (previous) await previous;
      if (!runtime.enabled) return next();
      throwIfCallerAborted(payload?.signal);
      if (st.manualRequest && !runtime.dryRun && !st.pendingNative) {
        // Consume exactly once at the start of this pre-step. Queue state is
        // memory-only; a failed or cancelled attempt is never auto-requeued.
        manual = st.manualRequest;
        st.manualRequest = null;
        st.stats.manual += 1;
        st.manualLast = { requestId: manual.requestId, requestedAt: manual.requestedAt, startedAt: Date.now(), state: 'running', level: manual.level, sessionId: st.id, manualOutcome: null };
        audit('manual-start', { session: st.id.slice(0, 12), requestId: manual.requestId, level: manual.level });
      }
      st.running = true;
      active = true;
      try {
        await guard(payload, st, manual);
        if (manual) {
          st.manualLast = { ...st.manualLast, finishedAt: Date.now(), state: 'finished', phase: st.last?.phase ?? null, manualOutcome: st.last?.manualOutcome ?? null };
          audit('manual-finished', { session: st.id.slice(0, 12), requestId: manual.requestId, state: 'finished', phase: st.last?.phase ?? null });
        }
        if (st.runningAnnounced) {
          // Compaction work is over. Stop advertising running before awaiting
          // the downstream model reply, which can take much longer than the
          // guard itself. The finally block still writes the final post-step
          // snapshot after memory handoff / next() returns or throws.
          st.running = false;
          st.runningAnnounced = false;
          st.lastCapabilities = runtime.capabilities;
          try { writeStatus(true); } catch {}
        }
      } catch (error) {
        if (manual) {
          const state = payload?.signal?.aborted ? 'cancelled' : st.last?.phase === 'blocked' ? 'blocked' : 'failed';
          st.manualLast = { ...st.manualLast, finishedAt: Date.now(), state, phase: st.last?.phase ?? null, manualOutcome: st.last?.manualOutcome ?? null, error: errorLine(error) };
          audit('manual-finished', { session: st.id.slice(0, 12), requestId: manual.requestId, state, error: errorLine(error) }, 'warn');
        }
        if (payload?.signal?.aborted)	throw cancellationError(payload.signal);
        if (st.last?.phase === 'blocked') throw error;
        st.stats.errors += 1;
        const message = `潮汐压缩守卫异常，已阻止本次请求以免超限裸奔：${errorLine(error)}。可在插件设置中关闭潮汐压缩后重试。`;
        st.last = { at: Date.now(), phase: 'error', total: st.last?.total ?? null, error: message };
        audit('error', { session: st.id.slice(0, 12), error: errorLine(error), failClosed: true }, 'error');
        throw new Error(message);
      }
      const decision = await next();
      return await attachMemoryHandoff(decision, payload, st);
    } finally {
      if (active) {
        st.lastCapabilities = runtime.capabilities;
        st.running = false;
        st.runningAnnounced = false;
        // The final state of every pre-step is visible immediately; the
        // throttle is only for optional progress snapshots inside the guard.
        try { writeStatus(true); } catch {}
      }
      release();
    }
  }, { prepend: true });

  ctx.on('ready', () => {
    audit('ready', { version: VERSION, enabled: runtime.enabled, dryRun: runtime.dryRun, cfg: { thresholdRatio: cfg.thresholdRatio, safetyRatio: cfg.safetyRatio, retainRatio: cfg.retainRatio, summaryInputRatio: cfg.summaryInputRatio, fallbackChunkRatio: cfg.fallbackChunkRatio, futileModelGrace: cfg.futileModelGrace, allowModelSummary: cfg.allowModelSummary, allowExtractiveFallback: cfg.allowExtractiveFallback, memoryEnabled: baseCfg.memoryEnabled, memoryAnchorChars: baseCfg.memoryAnchorChars } });
    writeStatus(true);
  });

  const installRoutes = () => {
    if (!ctx.webServer || typeof ctx.webServer.register !== 'function') {
      audit('route-unavailable', {}, 'warn');
      throw new Error('潮汐压缩：webServer.register 不可用，设置路由没有注册。');
    }
    const disposers = [];
    let closed = false;
    const dispose = () => {
      if (closed) return;
      closed = true;
      for (const d of disposers.splice(0).reverse()) { try { d(); } catch {} }
    };
    const add = (route) => {
      const d = ctx.webServer.register(route);
      if (typeof d !== 'function') throw new Error(`webServer.register(${route.path}) 没有返回 disposer`);
      disposers.push(d);
    };
    const setup = () => {
      try {
        add({
          kind: 'exact', path: STATE_ROUTE, auth: 'required',
          handler: async (req, res, peer) => {
            if (peer === undefined || peer === null) return sendJson(res, 403, { ok: false, error: 'forbidden' });
            if (req.method !== 'GET') return sendJson(res, 405, { ok: false, error: 'method not allowed' });
            return sendJson(res, 200, snapshot());
          },
        });
        add({
          kind: 'exact', path: TOGGLE_ROUTE, auth: 'required',
          handler: async (req, res, peer) => {
            if (peer === undefined || peer === null) return sendJson(res, 403, { ok: false, error: 'forbidden' });
            if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' });
            try {
              const payload = await readJsonBody(req);
              const isObject = payload !== null && typeof payload === 'object' && !Array.isArray(payload);
              const hasEnabledProp = isObject && Object.prototype.hasOwnProperty.call(payload, 'enabled');
              const hasDryRunProp = isObject && Object.prototype.hasOwnProperty.call(payload, 'dryRun');
              const hasLevel = isObject && Object.prototype.hasOwnProperty.call(payload, 'level');
              const hasEnabled = hasEnabledProp && typeof payload.enabled === 'boolean';
              const hasDryRun = hasDryRunProp && typeof payload.dryRun === 'boolean';
              if ((hasEnabledProp && !hasEnabled) || (hasDryRunProp && !hasDryRun) || (!hasEnabled && !hasDryRun && !hasLevel)) return sendJson(res, 400, { ok: false, code: 'invalid-toggle', error: 'enabled and/or dryRun must be a boolean, or level must be light|standard|deep' });
              if (hasLevel && !STRATEGY_LEVELS.includes(payload.level)) return sendJson(res, 400, { ok: false, code: 'invalid-level', error: 'level must be one of light, standard, deep' });
              const nextEnabled = hasEnabled ? payload.enabled : runtime.enabled;
              return sendJson(res, 200, setEnabled(nextEnabled, 'settings', hasDryRun ? payload.dryRun : undefined, hasLevel ? payload.level : undefined));
            } catch (error) { return sendJson(res, Number(error?.statusCode) || 500, { ok: false, error: errorLine(error) }); }
          },
        });
        add({
          kind: 'exact', path: COMPACT_ROUTE, auth: 'required',
          handler: async (req, res, peer) => {
            if (peer === undefined || peer === null) return sendJson(res, 403, { ok: false, error: 'forbidden' });
            if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' });
            try {
              const payload = await readJsonBody(req);
              const sid = payload?.sessionId;
              if (typeof sid !== 'string' || !sid.trim() || sid.length > 180) return sendJson(res, 400, { ok: false, code: 'invalid-session', error: 'sessionId must be a non-empty string' });
              const st = sessions.get(sid);
              if (!st) return sendJson(res, 404, { ok: false, code: 'unknown-session', error: 'session has not been seen by this tide-compact process' });
              if (!runtime.enabled) return sendJson(res, 409, { ok: false, code: 'plugin-disabled', error: 'tide-compact is disabled' });
              if (runtime.dryRun) return sendJson(res, 409, { ok: false, code: 'dry-run', error: 'dry-run never mutates sessions; turn dry-run off before queuing a manual compaction' });
              if (st.pendingNative) return sendJson(res, 409, { ok: false, code: 'native-pending', error: 'a previous native transaction is still unsettled' });
              if (st.manualRequest) {
                const accepted = { sessionId: st.id, requestId: st.manualRequest.requestId, requestedAt: st.manualRequest.requestedAt, mode: 'next-pre-step', level: st.manualRequest.level, deduplicated: true };
                return sendJson(res, 200, { ...snapshot(), accepted });
              }
              const request = { requestId: randomUUID(), sessionId: st.id, requestedAt: Date.now(), level: runtime.level };
              st.manualRequest = request;
              audit('manual-queued', { session: st.id.slice(0, 12), requestId: request.requestId, level: request.level });
              writeStatus(true);
              return sendJson(res, 200, { ...snapshot(), accepted: { sessionId: st.id, requestId: request.requestId, requestedAt: request.requestedAt, mode: 'next-pre-step', level: request.level, deduplicated: false } });
            } catch (error) { return sendJson(res, Number(error?.statusCode) || 500, { ok: false, error: errorLine(error) }); }
          },
        });
      } catch (error) {
        dispose();
        audit('route-error', { error: errorLine(error) }, 'error');
        throw error;
      }
      audit('routes-ready', { count: disposers.length });
      return dispose;
    };
    try {
      if (typeof ctx.effect === 'function') {
        const d = ctx.effect(setup, 'tide-compact: settings routes');
        return typeof d === 'function' ? d : dispose;
      }
      return setup();
    } catch (error) {
      dispose();
      throw new Error(`潮汐压缩：设置路由注册失败（${errorLine(error)}）。插件未假装就绪，请查看 tide-compact 审计日志。`);
    }
  };
  const installCommands = () => {
    let commands;
    try { commands = ctx.get?.('commands') ?? ctx.commands; } catch {}
    if (!commands || typeof commands.register !== 'function') {
      audit('command-unavailable', { name: COMMAND_NAME, reason: 'commands registry not composed' }, 'warn');
      return () => {};
    }
    let disposed = false;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      try { disposeRegistration?.(); } catch {}
    };
    let disposeRegistration;
    const setup = () => {
      const d = commands.register({
        name: COMMAND_NAME,
        description: '潮汐压缩：下一次可执行的模型步骤前尝试压一次（可选 light / standard / deep）',
        input: { hint: '[light|standard|deep]' },
        handler: tideCommand,
      });
      if (typeof d !== 'function') throw new Error('commands.register 没有返回 disposer');
      disposeRegistration = d;
      audit('command-ready', { name: COMMAND_NAME, usage: '/tide [light|standard|deep]' });
      return dispose;
    };
    try {
      if (typeof ctx.effect === 'function') {
        const d = ctx.effect(setup, 'tide-compact: /tide command');
        return typeof d === 'function' ? d : dispose;
      }
      return setup();
    } catch (error) {
      dispose();
      // The slash shortcut is optional. A collision or a malformed optional
      // registry must not roll back the context guard or its settings routes.
      audit('command-error', { name: COMMAND_NAME, error: errorLine(error) }, 'error');
      return () => {};
    }
  };
  const installRecallTool = () => {
    if (!baseCfg.memoryEnabled) {
      audit('recall-disabled', { name: RECALL_TOOL_NAME });
      return () => {};
    }
    let tools;
    try { tools = ctx.get?.('tools') ?? ctx.tools; } catch {}
    if (!tools || typeof tools.register !== 'function') {
      memoryRuntime.recallError = 'tools registry not composed';
      audit('recall-unavailable', { name: RECALL_TOOL_NAME, reason: memoryRuntime.recallError }, 'warn');
      return () => {};
    }
    let disposed = false;
    let disposeRegistration;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      memoryRuntime.recallReady = false;
      try { disposeRegistration?.(); } catch {}
    };
    const setup = () => {
      const definition = makeRecallTool({
        runtime, audit, errorLine,
        getId: session => String(session?.id ?? session?.sessionId ?? 'unknown'),
      });
      const d = tools.register(definition);
      if (typeof d !== 'function') throw new Error('tools.register 没有返回 disposer');
      disposeRegistration = d;
      memoryRuntime.recallReady = true;
      memoryRuntime.recallError = null;
      audit('recall-ready', { name: RECALL_TOOL_NAME, readOnly: true, scope: 'calling-session-only' });
      return dispose;
    };
    try {
      if (typeof ctx.effect === 'function') {
        const d = ctx.effect(setup, 'tide-compact: tide_recall tool');
        return typeof d === 'function' ? d : dispose;
      }
      return setup();
    } catch (error) {
      dispose();
      memoryRuntime.recallError = errorLine(error);
      // Recall is optional memory aid. Name collision or a malformed optional
      // registry must not take down the compaction guard or its routes.
      audit('recall-error', { name: RECALL_TOOL_NAME, error: memoryRuntime.recallError }, 'warn');
      return () => {};
    }
  };
  // Preset provider lives in another realm; share only live runtime flags so
  // it can fall back to inherited official pressure whenever this guard is
  // disabled, dry-run, or unloaded. Cleared below exactly when this instance
  // ceases to be the active Host owner.
  const detachHostRuntime = attachHostRuntime({ runtime, version: VERSION, pid: process.pid, startedAt });
  let disposeRoutes;
  try { disposeRoutes = installRoutes(); }
  catch (error) { detachHostRuntime(); throw error; }
  let disposeCommands;
  let disposeRecall = () => {};
  try {
    disposeCommands = installCommands();
    disposeRecall = installRecallTool();
  } catch (error) {
    try { disposeRecall(); } catch {}
    try { disposeCommands(); } catch {}
    try { disposeRoutes(); } catch {}
    detachHostRuntime();
    throw error;
  }
  let closed = false;
  const dispose = () => {
    if (closed) return;
    closed = true;
    detachHostRuntime();
    try { disposeRecall(); } catch {}
    try { disposeCommands(); } finally { disposeRoutes(); }
  };
  writeStatus(true);
  return dispose;
}

export const __test = Object.freeze({ DEFAULT_CONFIG, normalizeConfig, computeBudget, balanceCuts, selectRange, deterministicDigest, messageText, clipMiddle, createExtractiveFacade, DIGEST_HEADER, NATIVE_PREAMBLE, estimateMessageWeight, conservativeSurface, effectiveTotal, MEMORY_HEADER, MEMORY_SOURCE_KIND, RECALL_TOOL_NAME, MEMORY_VERSION, emptyMemoryLedger, extractMemoryAnchors, mergeMemoryLedger, memorySummary, sanitizeMemoryLedger, collectCommittedCompactions, createNativeCompactionScanCache, renderMemoryAnchor, estimateMemoryTokens, recallSessionHistory });
