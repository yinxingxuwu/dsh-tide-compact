// Loads the browser bundle in a tiny fake module loader and checks its view model.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

// A deliberately tiny React-compatible hook runner. It is not a DOM: it
// executes the real settings component, persists useState/useRef/useCallback
// slots, runs its effect that performs GET /state, and re-renders when an
// action's async setState calls arrive. The returned element tree is plain
// objects, so tests can invoke real button onClick handlers against fetch.
function createHookRuntime() {
  let hooks = [];
  let pendingEffects = [];
  let cursor = 0;
  let mounted = false;
  let rendering = false;
  let component = null;
  let tree = null;
  const same = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  function render() {
    if (!mounted || rendering) return tree;
    cursor = 0; pendingEffects = []; rendering = true;
    try { tree = component({}); } finally { rendering = false; }
    for (const effect of pendingEffects) {
      try { if (typeof effect.prevCleanup === 'function') effect.prevCleanup(); } catch {}
      const cleanup = effect.fn();
      hooks[effect.index].cleanup = cleanup;
    }
    return tree;
  }
  const runtime = {
    fetch: async () => { throw new Error('no fetch mock installed'); },
    createElement(type, props, ...children) {
      return { type, props: props || {}, children: children.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false && c !== true) };
    },
    useState(initial) {
      const i = cursor++;
      if (!(i in hooks)) hooks[i] = { value: typeof initial === 'function' ? initial() : initial };
      const slot = hooks[i];
      const set = value => {
        const next = typeof value === 'function' ? value(slot.value) : value;
        if (Object.is(slot.value, next)) return;
        slot.value = next;
        if (mounted && !rendering) render();
      };
      return [slot.value, set];
    },
    useRef(initial) {
      const i = cursor++;
      if (!(i in hooks)) hooks[i] = { current: initial };
      return hooks[i];
    },
    useCallback(fn, deps) {
      const i = cursor++;
      const prev = hooks[i];
      if (prev && same(prev.deps, deps)) return prev.fn;
      hooks[i] = { fn, deps };
      return fn;
    },
    useEffect(fn, deps) {
      const i = cursor++;
      const prev = hooks[i];
      if (!prev || !same(prev.deps, deps)) {
        hooks[i] = { deps, cleanup: prev && prev.cleanup };
        pendingEffects.push({ index: i, fn, prevCleanup: prev && prev.cleanup });
      }
    },
    mount(comp) { hooks = []; component = comp; mounted = true; return render(); },
    unmount() {
      mounted = false;
      for (const hook of hooks) { try { if (typeof hook?.cleanup === 'function') hook.cleanup(); } catch {} }
      hooks = []; tree = null;
    },
    get tree() { return tree; },
  };
  return runtime;
}
const flush = async (rounds = 6) => { for (let i = 0; i < rounds; i++) await new Promise(resolve => setImmediate(resolve)); };
function findNode(node, predicate, found = []) {
  if (!node || typeof node !== 'object') return found;
  if (Array.isArray(node)) { for (const child of node) findNode(child, predicate, found); return found; }
  if (predicate(node)) found.push(node);
  for (const child of node.children || []) findNode(child, predicate, found);
  return found;
}
function textOf(node) {
  if (node === null || node === undefined || node === false) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  return (node.children || []).map(textOf).join('');
}

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, '..', 'client.js'), 'utf8');
let definition = null;
const listeners = new Map();
const hookRuntime = createHookRuntime();
const sandbox = {
  window: {
    __ModuleLoader__: { load(def) { definition = def; } },
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type) { listeners.delete(type); },
  },
  console,
  AbortController, fetch: (...args) => hookRuntime.fetch(...args),
  setInterval() { return 0; }, clearInterval() {},
};
vm.runInNewContext(source, sandbox, { filename: 'client.js' });
assert.ok(definition, 'module registered');
assert.equal(definition.id, 'dsh-tide-compact');
const ReactStub = {
  createElement: (...args) => hookRuntime.createElement(...args),
  useState: (...args) => hookRuntime.useState(...args),
  useEffect: (...args) => hookRuntime.useEffect(...args),
  useCallback: (...args) => hookRuntime.useCallback(...args),
  useRef: (...args) => hookRuntime.useRef(...args),
};
const module = definition.factory((id) => { assert.equal(id, 'react'); return ReactStub; });
assert.equal(typeof module.apply, 'function');
assert.deepEqual(Array.from(module.inject), ['slots', 'locale']);
const { DICTS, buildViewModel, phaseLabel, readError } = module.__test;
const zh = (k) => DICTS.zh[k] || k;
let vmState = buildViewModel(null, zh, false);
assert.equal(vmState.statusKey, 'loading');
assert.equal(vmState.sessions.length, 0);
vmState = buildViewModel({ ok: true, version: '0.3.1', enabled: true, dryRun: false, config: { thresholdRatio: 0.62, safetyRatio: 0.07, summaryInputRatio: 0.52, maxCompactionsPerStep: 16, pruneToolResults: true, allowModelSummary: true, allowExtractiveFallback: true }, sessions: [{ id: 'abcdef12-3456-7890', running: false, stats: { checks: 6, over: 1, pruned: 1, summarized: 1, fallback: 0, savedTokensApprox: 520000 }, last: { phase: 'summarized-ok', total: 495000, contextWindow: 1048576, threshold: 650117, hard: 736724, reserved: 256400, retainTokens: 126748, baseline: 'estimated' } }], paths: { stateFile: 's.json', auditFile: 'a.log' } }, zh, false);
assert.equal(vmState.statusKey, 'on');
assert.equal(vmState.badgeKey, 'on');
assert.equal(vmState.version, '0.3.1');
assert.equal(vmState.sessions[0].id, 'abcdef12-3456-7890');
assert.equal(vmState.sessions[0].hasNumbers, true);
assert.match(vmState.sessions[0].nowText, /495,000/);
assert.match(vmState.sessions[0].phaseText, /潮汐摘要完成/);
assert.match(vmState.engineText, /自动压缩：潮汐守卫.*DSH compactRegion/);
assert.match(vmState.sessions[0].statsText, /520,000/);
vmState = buildViewModel({ ok: true, enabled: true, dryRun: true, sessions: [] }, zh, false);
assert.equal(vmState.badgeKey, 'dry');
assert.equal(vmState.statusKey, 'dry');
vmState = buildViewModel({ ok: true, enabled: false, dryRun: false, sessions: [] }, zh, false);
assert.equal(vmState.statusKey, 'off');
assert.equal(phaseLabel('blocked', zh), '已拦截 · 仍超安全线');
assert.match(phaseLabel('error', zh), /已拦截/);
assert.doesNotMatch(phaseLabel('error', zh), /不阻断/);
assert.match(phaseLabel('degraded', zh), /降级放行/);
assert.match(phaseLabel('degraded', (k) => DICTS.en[k] || k), /Degraded pass/);
assert.equal(buildViewModel({ ok: true, enabled: true, sessions: [] }, (k) => DICTS.en[k] || k, false).statusKey, 'on');
// Real backend phases and warning strings from the v0.3.1 guard.
const backendConfig = { thresholdRatio: 0.62, safetyRatio: 0.07, summaryInputRatio: 0.52, maxCompactionsPerStep: 16, pruneToolResults: true, allowModelSummary: true, allowExtractiveFallback: true };
vmState = buildViewModel({ ok: true, version: '0.3.1', enabled: true, dryRun: false, config: backendConfig, sessions: [{ id: 'degraded-session', running: false, stats: { checks: 1, over: 1, pruned: 1, summarized: 0, fallback: 0, errors: 1 }, last: { phase: 'degraded-ok', total: 700000, contextWindow: 1048576, threshold: 650117, hard: 736724, reserved: 256400, retainTokens: 126748, fallbackAttempts: 1, fallbackSucceeded: false, fallbackStopReason: 'transaction-timeout', warning: '上下文只降到硬线以内，尚未回到软阈值；摘录式兜底尝试了 1 次但没有成功（transaction-timeout），本次未使用摘录式兜底。' } }] }, zh, false);
let view = vmState.sessions[0];
assert.match(view.phaseText, /^降级放行/);
assert.doesNotMatch(view.phaseText, /舒适区/);
assert.equal(view.stopText, '停止原因：transaction-timeout');
assert.match(view.warningText, /没有成功/);
assert.match(view.warningText, /本次未使用摘录式兜底/);
assert.ok(!view.warningText.includes('已使用摘录式兜底'));
vmState = buildViewModel({ ok: true, version: '0.3.1', enabled: true, dryRun: false, config: backendConfig, sessions: [{ id: 'pending-session', running: false, stats: { checks: 2, over: 2, pruned: 0, summarized: 0, fallback: 0, errors: 0 }, last: { phase: 'native-pending', total: 710000, contextWindow: 1048576, threshold: 650117, hard: 736724, reserved: 256400, retainTokens: 126748, fallbackStopReason: 'native-transaction-pending', warning: '上一次原生压缩事务超时后仍未结束（已等 50ms），可能仍持有会话压缩锁并稍后提交；本次不再启动摘要或摘录兜底。' } }] }, zh, false);
view = vmState.sessions[0];
assert.match(view.phaseText, /暂不重复压缩/);
assert.match(view.warningText, /可能仍持有会话压缩锁/);
assert.match(view.stopText, /native-transaction-pending/);
vmState = buildViewModel({ ok: true, version: '0.3.1', enabled: true, dryRun: false, config: backendConfig, sessions: [{ id: 'blocked-session', running: false, lastError: { at: 1, message: '旧的 summary-failed 后台错误' }, stats: { checks: 1, over: 1, pruned: 0, summarized: 0, fallback: 0, errors: 1 }, last: { phase: 'blocked', total: 900000, contextWindow: 1048576, threshold: 650117, hard: 736724, reserved: 256400, retainTokens: 126748, error: '上下文估计 900000 tokens 仍超过安全线 736724；模型摘要与确定性兜底都未能继续压缩，已阻止本次请求。', fallbackStopReason: 'summary-failed' } }] }, zh, false);
view = vmState.sessions[0];
assert.match(view.phaseText, /已拦截/);
assert.match(view.errorText, /已阻止本次请求/);
assert.ok(!view.errorText.includes('旧的 summary-failed'), 'a stale background error must not hide the current block reason');
assert.match(view.stopText, /summary-failed/);
const enView = buildViewModel({ ok: true, version: '0.3.1', enabled: true, dryRun: false, sessions: [{ id: 'x', stats: {}, last: { phase: 'degraded-ok', warning: 'fell back but still above target', fallbackStopReason: 'transaction-timeout' } }] }, (k) => DICTS.en[k] || k, false).sessions[0];
assert.match(enView.phaseText, /^Degraded pass/);
assert.match(enView.warningText, /Context is still above the soft threshold/);
assert.match(enView.warningText, /native transaction timed out/);
assert.match(enView.stopText, /^Stopped because: native transaction timed out/);
assert.doesNotMatch(enView.warningText + enView.stopText, /[\u4e00-\u9fff]/, 'English diagnostics never leak backend Chinese');
const enBlocked = buildViewModel({ ok: true, version: '0.3.1', enabled: true, dryRun: false, sessions: [{ id: 'y', stats: {}, last: { phase: 'blocked', error: '中文拦截原因', fallbackStopReason: 'summary-failed' } }] }, (k) => DICTS.en[k] || k, false).sessions[0];
assert.match(enBlocked.errorText, /^Compaction guard blocked this request \(model summary failed\)/);
assert.doesNotMatch(enBlocked.errorText, /[\u4e00-\u9fff]/);
// v0.4 policy and manual queue view-model states.
assert.deepEqual(Object.keys(DICTS.zh).sort(), Object.keys(DICTS.en).sort(), 'zh/en dictionaries must expose identical keys');
const en = (k) => DICTS.en[k] || k;
for (const key of Object.keys(DICTS.zh)) {
  assert.equal(typeof DICTS.zh[key], 'string', `zh.${key}`);
  assert.equal(typeof DICTS.en[key], 'string', `en.${key}`);
  assert.ok(DICTS.zh[key].length > 0 && DICTS.en[key].length > 0, `non-empty ${key}`);
}
assert.equal(Object.values(DICTS.zh).some(value => value.includes('原生摘要')), false, 'settings no longer call Tide work native summarization');
assert.match(DICTS.zh.phaseSummarizing, /潮汐正在做模型摘要/);
assert.match(DICTS.en.phaseSummarizing, /^Tide model summarization/);
assert.match(DICTS.zh.phaseSummarized, /潮汐摘要完成/);
assert.match(DICTS.en.phaseSummarized, /^Tide summarization finished/);
assert.match(DICTS.zh.ownershipInstalled, /自定义 preset/);
assert.match(DICTS.en.ownershipInstalled, /custom preset/);
assert.match(phaseLabel('manual-degraded', zh), /手动尝试完成/);
assert.doesNotMatch(phaseLabel('manual-degraded', zh), /舒适区/);
assert.match(phaseLabel('manual-degraded', en), /Manual attempt done/);
assert.match(phaseLabel('degraded-ok', zh, 'not-reduced'), /手动尝试完成/);
assert.doesNotMatch(phaseLabel('degraded-ok', zh, 'not-reduced'), /舒适区|仍高于软阈值/);
assert.match(phaseLabel('degraded-ok', zh, 'measure-failed'), /提交后测量失败.*大小未确认/);
assert.doesNotMatch(phaseLabel('degraded-ok', zh, 'measure-failed'), /仍安全|已摘要|舒适区/);
assert.match(phaseLabel('degraded-ok', zh), /降级放行/);
const v4 = {
  ok: true, version: '0.9.0', enabled: true, dryRun: false, level: 'deep', levels: ['light', 'standard', 'deep'],
  features: { levels: true, manualCompact: 'queued' }, config: backendConfig,
  sessions: [{ id: 'abcdef12-3456-7890', running: false, manualRequest: null, stats: { checks: 2, over: 0, pruned: 0, summarized: 0, fallback: 0, manual: 0 }, last: { phase: 'ok', total: 400000, contextWindow: 1048576, threshold: 650117, hard: 736724 } }],
};
vmState = buildViewModel(v4, zh, false);
assert.equal(vmState.version, '0.9.0');
assert.equal(vmState.levelSupported, true);
assert.equal(vmState.manualSupported, true);
assert.equal(vmState.level, 'deep');
assert.deepEqual(Array.from(vmState.levelOptions, o => [o.id, o.label, o.selected]), [['light', '轻量', false], ['standard', '标准', false], ['deep', '深度', true]]);
assert.match(vmState.levelHintText, /深度/);
view = vmState.sessions[0];
assert.equal(view.sessionKey, 'abcdef12-3456-7890');
assert.equal(view.id, 'abcdef12-3456-7890');
assert.equal(view.manualState, 'ready');
assert.equal(view.manualDisabled, false);
assert.equal(view.manualLabel, '下次发送前压缩一次');
assert.doesNotMatch(view.manualLabel, /立即|马上|已压缩/);
assert.match(view.manualHintText, /一次性排队/);

let v = structuredClone(v4); v.sessions[0].manualRequest = { requestedAt: 1, requestId: 'r1', level: 'deep' };
view = buildViewModel(v, zh, false).sessions[0];
assert.equal(view.manualState, 'queued');
assert.equal(view.manualDisabled, true);
assert.match(view.manualLabel, /^已排队 · 按深度档 · 下次发送前执行$/);
assert.match(view.manualHintText, /不会|下一次|一次性/);
view = buildViewModel(v, en, false).sessions[0];
assert.match(view.manualLabel, /^Queued · Deep strength · runs before next send$/);

v = structuredClone(v4); v.dryRun = true;
view = buildViewModel(v, zh, false).sessions[0];
assert.equal(view.manualState, 'disabled'); assert.equal(view.manualDisabled, true); assert.match(view.manualDisabledReason, /试运行.*只观察/);
v = structuredClone(v4); v.enabled = false;
view = buildViewModel(v, zh, false).sessions[0];
assert.equal(view.manualState, 'disabled'); assert.match(view.manualDisabledReason, /先开启/);
v = structuredClone(v4); v.sessions[0].pendingNative = { since: 1, phase: 'model-summary', ageMs: 10 };
view = buildViewModel(v, zh, false).sessions[0];
assert.equal(view.manualState, 'disabled'); assert.match(view.manualDisabledReason, /原生事务/);
v = structuredClone(v4); v.sessions[0].running = true;
view = buildViewModel(v, zh, false).sessions[0];
assert.equal(view.manualState, 'busy'); assert.equal(view.manualDisabled, true); assert.match(view.manualLabel, /会话处理中/); assert.doesNotMatch(view.manualLabel, /正在尝试压缩/); assert.match(view.manualDisabledReason, /正在处理/);
v = structuredClone(v4); v.sessions[0].running = true; v.sessions[0].manualLast = { requestId: 'r1', state: 'running' };
view = buildViewModel(v, zh, false).sessions[0];
assert.equal(view.manualState, 'busy'); assert.match(view.manualLabel, /正在尝试压缩/);
// A manual native attempt can be fenced as pendingNative while manualLast is
// still running. That overlap must keep the "trying" label, not reset to ready.
v.sessions[0].pendingNative = { since: 1, phase: 'extractive', ageMs: 20 };
view = buildViewModel(v, zh, false).sessions[0];
assert.equal(view.manualState, 'busy'); assert.match(view.manualLabel, /正在尝试压缩/); assert.equal(view.manualDisabled, true); assert.match(view.manualDisabledReason, /原生事务/);
v = structuredClone(v4); v.sessions[0].manualLast = { requestId: 'r1', state: 'finished', phase: 'summarized-ok' };
view = buildViewModel(v, zh, false).sessions[0];
assert.equal(view.manualState, 'ready'); assert.match(view.manualLastText, /上次手动请求：潮汐摘要完成/);
v = structuredClone(v4); v.sessions[0].manualLast = { requestId: 'r1', state: 'finished', phase: 'degraded-ok', manualOutcome: 'not-reduced' };
view = buildViewModel(v, zh, false).sessions[0];
assert.match(view.manualLastText, /未确认缩减/);
assert.doesNotMatch(view.manualLastText, /舒适区|仍高于软阈值/);
v = structuredClone(v4); v.sessions[0].manualLast = { requestId: 'r1', state: 'finished', phase: 'degraded-ok', manualOutcome: 'measure-failed' };
view = buildViewModel(v, zh, false).sessions[0];
assert.match(view.manualLastText, /提交后测量失败.*大小未确认/);
assert.doesNotMatch(view.manualLastText, /仍安全|已摘要|舒适区/);
assert.equal(view.phaseText, DICTS.zh.phaseOk);
// Failed/cancelled/blocked manual attempts may carry a stale successful phase
// from an earlier turn. The view model must trust only manualLast.state.
for (const [state, pattern] of [['failed', /失败/], ['cancelled', /已取消/], ['blocked', /安全拦截/]]) {
  v = structuredClone(v4); v.sessions[0].manualLast = { requestId: 'r1', state, phase: 'summarized-ok' };
  view = buildViewModel(v, zh, false).sessions[0];
  assert.match(view.manualLastText, pattern);
  assert.doesNotMatch(view.manualLastText, /已摘要|舒适区|上次手动请求：/);
}
v = structuredClone(v4); v.sessions[0].manualLast = { requestId: 'r1', state: 'blocked', phase: 'blocked' };
view = buildViewModel(v, en, false).sessions[0];
assert.match(view.manualLastText, /hit a safety block/);

assert.match(buildViewModel(v4, zh, 'level').liveText, /正在保存档位/);
assert.equal(buildViewModel(v4, zh, 'level').statusKey, 'busy');
assert.match(buildViewModel(v4, zh, 'manual').liveText, /正在排队手动压缩/);
assert.equal(buildViewModel(v4, zh, 'manual').busyAction, 'manual');
assert.match(buildViewModel(v4, en, 'level').liveText, /Saving strength/);

// Old host snapshots lack capabilities: do not show fake controls.
const oldVm = buildViewModel({ ok: true, version: '0.3.1', enabled: true, dryRun: false, sessions: v4.sessions }, zh, false);
assert.equal(oldVm.levelSupported, false);
assert.equal(oldVm.manualSupported, false);
assert.equal(oldVm.levelOptions.length, 0);
assert.equal(oldVm.sessions[0].manualState, 'unsupported');
assert.equal(oldVm.version, '0.3.1');
assert.equal(readError({ status: 400 }, 'raw', zh, { code: 'invalid-level' }), DICTS.zh.errorInvalidLevel);
assert.equal(readError({ status: 409 }, 'raw', zh, { code: 'dry-run' }), DICTS.zh.errorDryRun);
assert.equal(readError({ status: 409 }, 'raw', zh, { code: 'native-pending' }), DICTS.zh.errorPending);
assert.equal(readError({ status: 404 }, 'raw', zh, { code: 'unknown-session' }), DICTS.zh.errorUnknownSession);
assert.equal(readError({ status: 403 }, 'forbidden', zh, { ok: false }), DICTS.zh.errorAuth);

// ---- Executed component tests: real JSX tree, hooks and button requests. ----
let registeredComponent = null;
module.apply({
  effect(fn) { return fn(); },
  locale: { register() { return () => {}; }, getSnapshot() { return { active: 'zh' }; } },
  slots: {
    inject(_name, callback) { return callback(); },
    register(_meta, component) { registeredComponent = component; return () => {}; },
  },
});
assert.equal(registeredComponent, module.__test.TideCompactSection, 'apply registered the settings section component');
function mockFetch(handler) {
  const calls = [];
  hookRuntime.fetch = async (url, options = {}) => {
    const call = { url, method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null, signal: options.signal };
    calls.push(call);
    const reply = await handler(call, calls);
    if (reply instanceof Error) throw reply;
    return { ok: reply.status >= 200 && reply.status < 300, status: reply.status, json: async () => reply.body };
  };
  return calls;
}
const findAll = (key, value) => findNode(hookRuntime.tree, node => node.props && node.props[key] === value);
const one = (key, value) => { const found = findAll(key, value); assert.equal(found.length, 1, `exactly one ${key}=${value}`); return found[0]; };
const alertText = () => findNode(hookRuntime.tree, node => node.props && node.props.role === 'alert').map(textOf).join('');

// 1) Initial GET populates state; manual queue POST uses the full session id;
// level POST uses {level}; ordinary switch still uses {enabled}. The queued
// request survives a level change in the returned snapshot and stays disabled.
let backend = structuredClone(v4);
let fetchCalls = mockFetch(call => {
  if (call.url === '/tide-compact/state' && call.method === 'GET') return { status: 200, body: structuredClone(backend) };
  if (call.url === '/tide-compact/compact' && call.method === 'POST') {
    assert.equal(call.body.sessionId, 'abcdef12-3456-7890');
    backend.sessions[0].manualRequest = { requestId: 'ui-req-1', requestedAt: 123, level: backend.level };
    return { status: 200, body: { ...structuredClone(backend), accepted: { sessionId: call.body.sessionId, requestId: 'ui-req-1', requestedAt: 123, mode: 'next-pre-step', level: backend.level, deduplicated: false } } };
  }
  if (call.url === '/tide-compact/toggle' && call.method === 'POST') {
    if (Object.prototype.hasOwnProperty.call(call.body, 'level')) backend.level = call.body.level;
    if (Object.prototype.hasOwnProperty.call(call.body, 'enabled')) {
      backend.enabled = call.body.enabled;
      if (!backend.enabled) backend.sessions[0].manualRequest = null;
    }
    return { status: 200, body: structuredClone(backend) };
  }
  throw new Error(`unexpected fetch ${call.method} ${call.url}`);
});
hookRuntime.mount(registeredComponent);
await flush();
assert.equal(fetchCalls.length, 1);
assert.equal(fetchCalls[0].url, '/tide-compact/state');
assert.equal(one('data-tide-compact-status', 'on').props['data-tide-compact-status'], 'on');
assert.equal(one('data-tide-compact-switch', 'true').props['aria-checked'], true);
assert.deepEqual(findAll('data-tide-compact-level', 'deep').map(n => n.props['aria-pressed']), [true]);
assert.equal(findAll('data-tide-compact-level', 'light')[0].props['aria-pressed'], false);
let manualButton = one('data-tide-compact-manual', 'abcdef12-3456-7890');
assert.equal(textOf(manualButton), '下次发送前压缩一次');
assert.equal(manualButton.props.disabled, false);
let action = manualButton.props.onClick();
assert.equal(typeof action.then, 'function', 'onClick returns its async action');
await action; await flush();
assert.equal(fetchCalls[1].url, '/tide-compact/compact');
assert.equal(fetchCalls[1].method, 'POST');
assert.deepEqual(fetchCalls[1].body, { sessionId: 'abcdef12-3456-7890' });
manualButton = one('data-tide-compact-manual', 'abcdef12-3456-7890');
assert.equal(textOf(manualButton), '已排队 · 按深度档 · 下次发送前执行');
assert.equal(manualButton.props.disabled, true);
assert.equal(alertText(), '');

await findNode(hookRuntime.tree, n => n.props && n.props['data-tide-compact-level'] === 'light')[0].props.onClick();
await flush();
assert.equal(fetchCalls[2].url, '/tide-compact/toggle');
assert.deepEqual(fetchCalls[2].body, { level: 'light' });
assert.deepEqual(findAll('data-tide-compact-level', 'light').map(n => n.props['aria-pressed']), [true]);
assert.deepEqual(findAll('data-tide-compact-level', 'deep').map(n => n.props['aria-pressed']), [false]);
assert.equal(textOf(one('data-tide-compact-manual', 'abcdef12-3456-7890')), '已排队 · 按深度档 · 下次发送前执行', 'changing level neither cancels the queue nor silently changes its pinned strength');

await one('data-tide-compact-switch', 'true').props.onClick();
await flush();
assert.equal(fetchCalls[3].url, '/tide-compact/toggle');
assert.deepEqual(fetchCalls[3].body, { enabled: false });
assert.equal(one('data-tide-compact-switch', 'true').props['aria-checked'], false);
manualButton = one('data-tide-compact-manual', 'abcdef12-3456-7890');
assert.equal(manualButton.props.disabled, true);
assert.match(textOf(hookRuntime.tree), /先开启潮汐压缩才能排队/);
hookRuntime.unmount();

// 2) A 409 from the manual endpoint becomes the localized alert and releases
// busy; the button returns to ready rather than pretending the queue exists.
backend = structuredClone(v4);
fetchCalls = mockFetch(call => {
  if (call.url === '/tide-compact/state') return { status: 200, body: structuredClone(backend) };
  if (call.url === '/tide-compact/compact') return { status: 409, body: { ok: false, code: 'dry-run', error: 'dry run never mutates' } };
  throw new Error(`unexpected ${call.url}`);
});
hookRuntime.mount(registeredComponent); await flush();
await one('data-tide-compact-manual', 'abcdef12-3456-7890').props.onClick(); await flush();
assert.equal(fetchCalls.length, 2);
assert.match(alertText(), /排队失败.*试运行.*只观察/);
manualButton = one('data-tide-compact-manual', 'abcdef12-3456-7890');
assert.equal(textOf(manualButton), '下次发送前压缩一次');
assert.equal(manualButton.props.disabled, false, 'busy cleared after HTTP error');
assert.match(textOf(one('data-tide-compact-status', 'on')), /已开启：/);
hookRuntime.unmount();

// 3) AbortError is quiet: no fake alert, busy released, ready button restored.
fetchCalls = mockFetch(call => {
  if (call.url === '/tide-compact/state') return { status: 200, body: structuredClone(v4) };
  if (call.url === '/tide-compact/compact') { const error = new Error('aborted'); error.name = 'AbortError'; return error; }
  throw new Error(`unexpected ${call.url}`);
});
hookRuntime.mount(registeredComponent); await flush();
await one('data-tide-compact-manual', 'abcdef12-3456-7890').props.onClick(); await flush();
assert.equal(fetchCalls.length, 2);
assert.equal(alertText(), '');
manualButton = one('data-tide-compact-manual', 'abcdef12-3456-7890');
assert.equal(textOf(manualButton), '下次发送前压缩一次');
assert.equal(manualButton.props.disabled, false);
hookRuntime.unmount();

// 4) Old backend snapshot: old switch/status still render, new controls hidden.
fetchCalls = mockFetch(call => {
  assert.equal(call.url, '/tide-compact/state');
  return { status: 200, body: { ok: true, version: '0.3.1', enabled: true, dryRun: false, config: backendConfig, features: undefined, sessions: [] } };
});
hookRuntime.mount(registeredComponent); await flush();
assert.equal(findAll('data-tide-compact-switch', 'true').length, 1);
assert.equal(findAll('data-tide-compact-levels', 'true').length, 0);
assert.equal(findAll('data-tide-compact-manual-hint', 'true').length, 0);
assert.equal(findNode(hookRuntime.tree, n => n.props && n.props['data-tide-compact-manual'] !== undefined).length, 0);
assert.equal(listeners.has('focus'), true, 'the mounted section installed its refresh-on-focus effect');
hookRuntime.unmount();
assert.equal(listeners.size, 0, 'unmount ran the effect cleanup and removed the focus listener');

// 5) v0.9 usability regressions: dry-run is controllable from the UI, unknown
// phases never look green, every returned session is visible/actionable, and
// full session IDs survive as keys/attributes instead of colliding at 8 chars.
for (const lang of [zh, en]) {
  assert.doesNotMatch(lang('dryHint'), /不改动会话|不改会话|Nothing in the session is changed/i);
  assert.doesNotMatch(lang('offHint'), /不改会话|no measuring, summarizing or session changes/i);
  assert.doesNotMatch(lang('manualDisabledDry') + ' ' + lang('errorDryRun'), /不会改会话|never changes a session/i);
}
assert.match(zh('dryHint'), /自己不剪枝.*不摘要.*不提交.*官方仍可能改动会话/);
assert.match(en('dryHint'), /does not prune.*inherited official core.*may still change the session/i);
assert.match(zh('offHint'), /继承官方策略接手/);
for (const phase of ['summary-failed', 'summary-timeout', 'fallback-timeout', 'fallback-failed', 'future-unknown-phase']) {
  for (const lang of [zh, en]) {
    const label = phaseLabel(phase, lang);
    assert.notEqual(label, lang('phaseOk'), `${phase} must never map to a confirmed comfortable state`);
    assert.doesNotMatch(label, /舒适区|Comfortable/);
  }
}
assert.equal(phaseLabel('summary-failed', zh), DICTS.zh.phaseModelFallback);
assert.equal(phaseLabel('fallback-timeout', en), DICTS.en.phaseFallbackRetry);
assert.equal(phaseLabel('future-unknown-phase', zh), DICTS.zh.phaseUnknown);
assert.equal(phaseLabel('processing', zh), DICTS.zh.phaseProcessing);
assert.equal(phaseLabel('processing', en), DICTS.en.phaseProcessing);
for (const inheritedName of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
  assert.equal(phaseLabel(inheritedName, zh), DICTS.zh.phaseUnknown, `prototype name ${inheritedName} is not a phase label`);
  assert.equal(phaseLabel(inheritedName, en), DICTS.en.phaseUnknown);
}
assert.equal(phaseLabel('error', zh), DICTS.zh.phaseError, 'a real error keeps its explicit blocked label');
assert.equal(phaseLabel('wrong', zh), DICTS.zh.phaseUnknown, 'an unrecognized phase is reported as unknown, not comfortable');
const many = structuredClone(v4);
many.sessions = Array.from({ length: 7 }, (_, i) => ({
  id: `session-${String(i + 1).padStart(4, '0')}-aaaa-bbbb-cccc-${String(i + 1).padStart(12, '0')}`,
  running: false, manualRequest: null, stats: { checks: 1, over: 0, pruned: 0, summarized: 0, fallback: 0, manual: 0 },
  last: { phase: i === 4 ? 'summary-failed' : i === 5 ? 'future-unknown-phase' : 'ok', total: 100 + i, contextWindow: 1000, threshold: 620, hard: 800 },
}));
many.capabilities = { engineOwner: 'tide', pressureOwner: 'official-fallback', pressureArmed: false };
vmState = buildViewModel(many, zh, false);
assert.equal(vmState.sessions.length, 7, 'all sessions returned by the bounded Host snapshot must be reachable in UI');
assert.equal(new Set(vmState.sessions.map(s => s.id)).size, 7);
assert.equal(new Set(vmState.sessions.map(s => s.sessionKey)).size, 7);
assert.ok(vmState.sessions.every(s => s.id === s.sessionKey && s.id.startsWith('session-') && s.id.length > 20));
assert.equal(vmState.sessions[4].phaseText, DICTS.zh.phaseModelFallback);
assert.equal(vmState.sessions[5].phaseText, DICTS.zh.phaseUnknown);
assert.doesNotMatch(vmState.sessions[5].phaseText, /舒适区/);
assert.equal(vmState.ownershipTone, 'muted'); assert.match(vmState.ownershipText, /交还官方内核/);
many.capabilities = { engineOwner: 'installed' };
vmState = buildViewModel(many, zh, false);
assert.equal(vmState.ownershipTone, 'warn'); assert.match(vmState.ownershipText, /installed.*旧会话/);
 many.capabilities = { engineOwner: 'tide', pressureOwner: 'tide', pressureArmed: true, engineVersion: '1.0.0', engineMode: 'preset-service', ordinaryPressurePolicy: 'tide-host-guard', modelSwitchRecovery: 'inherited-basic', overflowRecovery: 'inherited-basic' };
 vmState = buildViewModel(many, zh, false);
  assert.equal(vmState.ownershipTone, 'ok'); assert.match(vmState.ownershipText, /^普通自动压力：潮汐接管（已武装.*宿主 UI 的命令\/进度标题/);
  assert.match(vmState.recoveryText, /模型切换 \/ overflow 恢复：继承官方 Basic \/ 继承官方 Basic/);
  assert.match(vmState.recoveryText, /TideEngine 实例 1\.0\.0.*旧实例/);
  const enArmed = buildViewModel(many, en, false);
  assert.match(enArmed.ownershipText, /^Ordinary automatic pressure: Tide owns it \(armed.*host UI command\/progress title/);
  assert.match(enArmed.recoveryText, /Model-switch \/ overflow recovery: inherited official Basic \/ inherited official Basic/);
  many.capabilities = { engineOwner: 'tide', pressureOwner: 'tide', pressureArmed: false, ordinaryPressurePolicy: 'tide-host-guard' };
  vmState = buildViewModel(many, zh, false);
  assert.notEqual(vmState.ownershipTone, 'ok'); assert.match(vmState.ownershipText, /归属未知/, 'contradictory armed flag is never displayed as armed');
const virgin = structuredClone(v4);
virgin.sessions = [{ id: 'session-new-never-guarded', running: false, manualRequest: null, stats: { checks: 0, over: 0, pruned: 0, summarized: 0, fallback: 0, manual: 0 }, last: null }];
vmState = buildViewModel(virgin, zh, false);
assert.equal(vmState.sessions[0].phase, 'waiting');
assert.equal(vmState.sessions[0].phaseText, DICTS.zh.phaseWaiting, 'a queued session with no guard reading yet is waiting, not unknown or comfortable');

backend = structuredClone(v4);
backend.dryRun = true;
backend.capabilities = { engineOwner: 'tide', pressureOwner: 'official-fallback', pressureArmed: false };
backend.sessions = structuredClone(many.sessions);
fetchCalls = mockFetch(call => {
  if (call.url === '/tide-compact/state') return { status: 200, body: structuredClone(backend) };
  if (call.url === '/tide-compact/toggle' && call.method === 'POST') {
    assert.deepEqual(Object.keys(call.body), ['dryRun'], 'mode switch sends only the dryRun field');
    backend.dryRun = call.body.dryRun;
    backend.capabilities = { engineOwner: 'tide', pressureOwner: backend.dryRun ? 'official-fallback' : 'tide', pressureArmed: !backend.dryRun };
    return { status: 200, body: structuredClone(backend) };
  }
  if (call.url === '/tide-compact/compact' && call.method === 'POST') {
    const target = backend.sessions.find(s => s.id === call.body.sessionId);
    assert.ok(target, 'manual queue posted the exact full session id');
    target.manualRequest = { requestId: 'ui-many-6', requestedAt: 456, level: backend.level };
    return { status: 200, body: structuredClone(backend) };
  }
  throw new Error(`unexpected fetch ${call.method} ${call.url}`);
});
hookRuntime.mount(registeredComponent); await flush();
assert.equal(one('data-tide-compact-dryrun', 'true').props['aria-checked'], true);
assert.match(textOf(one('data-tide-compact-mode-status', 'true')), /潮汐试运行/);
assert.equal(one('data-tide-compact-ownership', 'muted').props['data-tide-compact-ownership'], 'muted');
assert.match(textOf(one('data-tide-compact-status', 'dry')), /潮汐试运行中/);
const sessionCards = findNode(hookRuntime.tree, n => n.props && n.props['data-tide-compact-session'] !== undefined);
assert.equal(sessionCards.length, 7, 'seventh session is rendered, not sliced away');
assert.equal(new Set(sessionCards.map(n => n.props.key)).size, 7, 'React keys are complete unique session IDs');
assert.deepEqual(Array.from(sessionCards, n => n.props.key), backend.sessions.map(s => s.id));
let seventh = one('data-tide-compact-manual', backend.sessions[6].id);
assert.equal(seventh.props.disabled, true, 'dry-run keeps the manual action disabled');
assert.match(textOf(hookRuntime.tree), /关掉试运行|关闭试运行|试运行/);
const modeAction = one('data-tide-compact-dryrun', 'true').props.onClick();
assert.equal(typeof modeAction.then, 'function');
await modeAction; await flush();
assert.equal(fetchCalls.filter(c => c.url === '/tide-compact/toggle').length, 1);
assert.equal(one('data-tide-compact-dryrun', 'true').props['aria-checked'], false, 'user can turn dry-run off from the actual UI');
assert.match(textOf(one('data-tide-compact-mode-status', 'true')), /正式执行/);
assert.equal(one('data-tide-compact-status', 'on').props['data-tide-compact-status'], 'on');
assert.equal(one('data-tide-compact-ownership', 'ok').props['data-tide-compact-ownership'], 'ok');
seventh = one('data-tide-compact-manual', backend.sessions[6].id);
assert.equal(seventh.props.disabled, false, 'turning dry-run off arms the manual action without restarting');
await seventh.props.onClick(); await flush();
assert.equal(fetchCalls.filter(c => c.url === '/tide-compact/compact').length, 1);
assert.equal(fetchCalls.at(-1).body.sessionId, backend.sessions[6].id, 'the previously hidden seventh session can queue with its full id');
assert.equal(textOf(one('data-tide-compact-manual', backend.sessions[6].id)), '已排队 · 按深度档 · 下次发送前执行');
assert.equal(alertText(), '');
hookRuntime.unmount();
console.log('TIDE_COMPACT_CLIENT_SELFTEST_OK id=' + definition.id + ' v=' + vmState.version + ' ui-actions=true');
