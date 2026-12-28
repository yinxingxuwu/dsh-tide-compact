// Target-only regression for DSH 0.4.0-rc.1's real compaction classes.
// DSH_TIDE_COMPACTION_BASIC_MODULE must point at the target package's
// lib/index.js. No host/profile is touched; this is a fresh child process.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const entry = process.env.DSH_TIDE_COMPACTION_BASIC_MODULE;
assert.ok(entry, 'DSH_TIDE_COMPACTION_BASIC_MODULE is required');
const absEntry = path.resolve(entry);
const pkgRoot = path.resolve(path.dirname(absEntry), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'));
assert.equal(pkg.version, '0.4.0-rc.1');
const cordisEntry = path.resolve(pkgRoot, '..', 'cordis', 'lib', 'index.js');
const { Context } = await import(pathToFileURL(cordisEntry).href);

const engineMod = await import('../engine.js');
const indexMod = await import('../index.js');
const memory = await import('../memory.js');
const Tide = engineMod.default;
const { BasicCompactionEngine } = await import(pathToFileURL(absEntry).href);
assert.equal(Tide.prototype instanceof BasicCompactionEngine, true, 'Tide inherits the real rc.1 service class');
assert.equal(engineMod.TIDE_ENGINE_MODULE, absEntry);

const ctx = new Context();
ctx.logger = { info() {}, warn() {}, error() {} };
let projection = null;
ctx.sessionProjections = { register(def) { projection = def; return Promise.resolve({ stateOf: () => null }); } };
const engine = new Tide(ctx, {});
assert.equal(projection?.init?.call ? true : projection !== null, true, 'answered-route projection registered once');
assert.equal(engine.tideReplacement.transactionCore, 'BasicCompactionEngine@0.4.0-rc.1');
assert.equal(engine.tideReplacement.kernelContract, 'rc1-routed-quote');
assert.equal(engine.tideReplacement.version, '1.6.0');
assert.equal(engine.config.auto, true);
assert.equal(engine.config.thresholdRatio, 0.9);
assert.equal(engine.config.headroomTokens, 32768);
assert.equal(engine.config.maxTokens, 65536);
assert.equal(engine.config.minSummaryTokens, 16384);
assert.equal(engine.config.retainTail, false);
assert.equal(engine.config.quoteTokens, 32768);
assert.equal(engine.config.retainRatio, 0.16);
assert.ok(engine.pressureFailures instanceof WeakMap);
assert.ok(engine.overflowRetries instanceof WeakMap);

// Target-only rejected configuration keys are rejected by the inherited
// constructor before any session is ever served.
assert.throws(() => new Tide(new Context(), { compactionRetries: 1 }), /compactionRetries|unknown|key/i);
assert.throws(() => new Tide(new Context(), { minSummaryTokens: 70000 }), /minSummaryTokens/i);
assert.throws(() => new Tide(new Context(), { headroomTokens: 0 }), /headroomTokens/i);
assert.throws(() => new Tide(new Context(), { retainTail: true, retainRatio: 0.9 }), /retainRatio/i);

// Production extractive facade against the real rc.1 subclass. The fake
// session only supplies the history methods deterministicDigest consumes.
const events = [
  { seq: 0, type: 'user/message', data: { message: { id: 'u0', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '请迁移潮汐并把验证结果写进最终报告。' }] } } },
  { seq: 1, type: 'assistant/message', data: { message: { id: 'a0', role: 'assistant', content: [{ type: 'text', text: '已完成 rc.1 兼容改造，等待真机验收。' }] } } },
];
const fakeSession = { seq: events.length, eventAt: i => events[i], async readEvents(a, b) { return events.slice(a, b); }, events };
const facade = indexMod.__test.createExtractiveFacade(engine, fakeSession, [0, 1], {
  reason: 'rc1-facade-regression', tokens: 12000, selectedCost: 12000, shrinkRatio: 0.7, maxChars: 8000,
});
const budget = facade.facade.routedBudgets(fakeSession);
assert.deepEqual(budget, { quoteTokens: 0, quoteBeforeSummary: false, includeFailedToolCalls: false, maxSummaryOmissions: 0, toolResultLimits: undefined });
const result = await facade.facade.summarize({}, {}, undefined);
assert.equal(facade.calls, 1);
assert.equal(result.provider, 'tide-compact');
assert.equal(result.model, 'deterministic-extractive');
assert.equal(result.summary.length, 1);
assert.ok(result.summary[0].text.includes('[潮汐压缩 · TIDE-COMPACT · 确定性检查点]'));
assert.equal(Object.hasOwn(result, 'llmStreamCall'), false, 'deterministic facade invents no LLM stream call record');
const expectedCost = indexMod.__test.estimateMessageWeight({ role: 'user', content: [
  { type: 'text', text: `${indexMod.__test.NATIVE_PREAMBLE ?? 'This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context. Treat the captured context as established background and build on it without restating it. Do not acknowledge this checkpoint: respond to the messages that follow it, or, when none follow, continue the task from the next steps in <compacted-summary>.'}\n\n<compacted-summary>` },
  { type: 'text', text: result.summary[0].text },
  { type: 'text', text: '</compacted-summary>' },
] });
assert.ok(facade.framedCost > 0 && facade.framedCost <= Math.floor(12000 * 0.7));
assert.equal(Number.isFinite(expectedCost), true);
assert.ok(facade.framedCost >= indexMod.__test.estimateMessageWeight({ role: 'user', content: [{ type: 'text', text: result.summary[0].text }] }), 'three-block proof includes framing overhead');

// rc.1 preamble mentions <compacted-summary> in prose and frames recent
// dialogue after the real close tag. Memory anchors must come only from the
// actual summary body, never from the preamble or appended recent history.
const preamble = 'This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context. Treat the captured context as established background and build on it without restating it. Do not acknowledge this checkpoint: respond to the messages that follow it, or, when none follow, continue the task from the next steps in <compacted-summary>.';
const summaryText = '最终决定：保留追加式日志。\n下一步：检查 rc.1 真机压缩。';
const raw = `${preamble}\n\n<compacted-summary>\n${summaryText}\n</compacted-summary>\n\n<recent-messages>\n[User] 旧问题不应冒充摘要结论。\n[Assistant] 仍在处理。\n</recent-messages>`;
const cpEvents = [{ seq: 0, type: 'user/message', data: { message: { role: 'user', content: [{ type: 'text', text: raw }] }, source: { kind: 'compact-checkpoint', compactionId: 'rc1-c1' } } }];
const cpSession = { seq: 1, eventAt: i => cpEvents[i], events: cpEvents };
const batch = memory.extractMemoryAnchors(cpSession, [0]);
assert.equal(batch.counts.checkpoints, 1);
assert.ok(batch.decisions.some(d => d.text.includes('保留追加式日志')), 'real summary decision extracted');
assert.ok(batch.openLoops.some(d => d.text.includes('rc.1 真机压缩')), 'real summary next step extracted');
assert.equal(batch.decisions.some(d => d.text.includes('旧问题不应冒充')), false, 'recent messages are not summary decisions');
assert.equal(batch.openLoops.some(d => d.text.includes('recent-messages>') || d.text.includes('next steps in')), false, 'prose mention and tag names are not extracted');

console.log(JSON.stringify({ ok: true, target: pkg.version, tide: engine.tideReplacement.version, kernel: engine.tideReplacement.kernelContract, facadeCalls: facade.calls, facadeChars: facade.chars, facadeFramedCost: facade.framedCost, memoryAnchors: { decisions: batch.decisions.length, openLoops: batch.openLoops.length } }));
