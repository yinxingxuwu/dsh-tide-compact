// dsh-tide-compact — client half (v1.5.0)
// Adds 「设置 → 潮汐压缩」: live switch, simple strategy levels, a read-only
// status view and an explicit one-shot "compress before my next send" queue.
// Host state: GET /tide-compact/state; POST toggle / compact.
window.__ModuleLoader__.load({
  id: 'dsh-tide-compact',
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback, useRef } = React;

    const LOCALE_NS = 'tideCompact';
    const STATE_URL = '/tide-compact/state';
    const TOGGLE_URL = '/tide-compact/toggle';
    const COMPACT_URL = '/tide-compact/compact';
    const VERSION_FALLBACK = '1.5.0';

    const DICTS = {
      zh: {
        sectionLabel: '潮汐压缩',
        eyebrow: 'TIDE COMPACT · v{version} · 上下文守卫',
        title: '潮汐压缩',
        subtitle: '在每次模型调用前量一量当前上下文窗口：先剪掉过长的工具输出，再用原生事务把较早的前缀摘要成检查点；摘要不可用时，用零模型的确定性检查点兜底。只追加、不删除，原始会话日志一直留着。',
        live: '实时开关',
        liveHint: '保存后立即写入状态文件，下一个请求前按新开关判断，不用重启 DSH；不会中止已经开始的压缩或模型回复。开关和模式下次启动沿用。',
        on: '已开启',
        dry: '仅观察',
        off: '已关闭',
        onBadge: '守卫中',
        dryBadge: '试运行',
        offBadge: '休息中',
        onHint: '已开启：下一次模型调用前会按当前模型的窗口自动判断要不要压缩。',
        dryHint: '潮汐试运行中：只记录候选范围，自己不剪枝、不摘要、不提交。普通自动压力交还继承的官方内核，官方仍可能改动会话；关闭试运行后潮汐才会实际压缩。',
        offHint: '潮汐守卫已停：不测量、不剪枝、不摘要。TideEngine 接管的会话由继承官方策略接手；仍持旧 provider 的会话按原生流程运行。',
        dryTitle: '试运行观察',
        dryControlHint: '打开时潮汐只观察；关闭后，已启用的潮汐才会真正执行压缩。此开关不替代主开关。',
        dryModeOn: '当前：潮汐试运行，只观察自己的动作。',
        dryModeOff: '当前：潮汐正式执行（主开关打开时生效）。',
        ariaDry: '切换试运行观察',
        levelTitle: '压缩强度',
        levelHint: '只调自动压缩的触发时机、保留量和摘要步数；硬安全线、超时规则和零模型兜底不变。标准档就是原来的参数。',
        levelLight: '轻量',
        levelStandard: '标准',
        levelDeep: '深度',
        levelCurrent: '当前档位：{level}。新档位从下一次模型请求开始生效。',
        manualHint: '“手动”是一次性排队：只在该会话下一次模型请求前尝试压缩一次，不是同步立刻完成。已经超过阈值的会话平时仍会自动处理。',
        manualLabelReady: '下次发送前压缩一次',
        manualLabelQueued: '已排队 · 下次发送前执行',
        manualQueuedAtLevel: '已排队 · 按{level}档 · 下次发送前执行',
        manualLabelRunning: '正在尝试压缩…',
        manualLabelBusy: '会话处理中，稍后可以排队',
        manualDisabledOff: '先开启潮汐压缩才能排队。',
        manualDisabledDry: '潮汐处于试运行，只观察不执行手动排队；关闭试运行后再排队。',
        manualDisabledPending: '上次原生事务还没收尾，此时不能排新任务。',
        manualDisabledRunning: '这个会话正在处理一次请求，等它结束再排队。',
        manualQueuedHint: '已登记一次性请求，按入队时的强度档位执行。该会话下一次模型请求会先等它尝试压缩，再继续发送。',
        manualFinished: '上次手动请求：{phase}',
        manualFailed: '上次手动请求失败，没有确认压缩成功；详情见状态或错误提示。',
        manualCancelled: '上次手动请求已取消，没有确认压缩成功。',
        manualBlocked: '上次手动请求触发了安全拦截，那次请求已被阻止。',
        manualUnsupported: '当前 Host 不支持手动排队。',
        manualError: '排队失败：',
        levelError: '保存档位失败：',
        savingLevel: '正在保存档位…',
        queueing: '正在排队手动压缩…',
        errorInvalidLevel: '档位无效，只能是轻量、标准或深度。',
        errorDisabled: '潮汐压缩现在关闭，不能排队。',
        errorDryRun: '潮汐处于试运行，只观察不执行手动排队；关闭试运行后再排。',
        errorPending: '上次原生事务还没收尾，此时不能排队。',
        errorUnknownSession: '这个进程还没见过该会话，不能凭空排队。',
        loading: '正在读取潮汐压缩的状态…',
        applying: '正在写入并切换…',
        errorPrefix: '状态读取失败：',
        errorAuth: '登录状态没有被 Host 认可（HTTP 401/403），刷新窗口后再试。',
        errorRoute: 'Host 路由还没挂载（HTTP 404），需要让 DSH 重新加载插件。',
        toggleError: '切换失败：',
        retry: '重试',
        statusTitle: '实时状态',
        noSessions: '这个进程还没见过模型请求。发一句话后回来刷新。',
        sessionLabel: '会话 {id}',
        sessionNow: '当前 {total} / {window} tokens · 占窗口 {percent}%',
        sessionBudget: '压缩阈值 {threshold} · 安全线 {hard} · 预留输出 {reserved} · 保住尾部 {retain}',
        phaseOk: '舒适区 · 不需要压缩',
        phaseDry: '试运行 · 已发现候选范围',
        phaseOver: '已过阈值 · 正在处理',
        phaseSummarizing: '潮汐正在做模型摘要…',
        phaseProcessing: '潮汐正在剪枝、摘要或提交检查点…',
        phaseSummarized: '潮汐摘要完成 · 上下文已回落',
        phasePruned: '已剪过工具输出 · 已回到阈值内',
        phaseFallback: '已落潮汐确定性检查点兜底',
        phaseBlocked: '已拦截 · 仍超安全线',
        phaseWaiting: '等待路由…',
        phaseError: '守卫报错 · 已拦截本次请求',
        phaseDegraded: '降级放行 · 仍高于软阈值',
        phaseNativePending: '上次压缩事务未收尾 · 暂不重复压缩',
        phaseManualDegraded: '手动尝试完成 · 未确认缩减 · 仍低于自动软阈值',
        phaseManualUnconfirmed: '手动检查点已提交 · 提交后测量失败 · 大小未确认',
        phaseModelFallback: '潮汐模型摘要未成功 · 正在检查摘录兜底…',
        phaseFallbackRetry: '潮汐摘录兜底未成功 · 正在处理…',
        phaseUnknown: '状态未知或正在处理 · 请查看实时状态或审计',
        ownershipTide: '普通自动压力：潮汐接管（已武装；聊天里的 compact 是宿主 UI 的命令/进度标题，不代表 provider 归属）',
        ownershipTideFallback: '引擎属于潮汐，但当前试运行／停用：普通压力交还官方内核',
        ownershipTideOff: '引擎属于潮汐；继承的自动压力已配置为关闭',
        ownershipInstalled: '当前仍报告 installed：可能是旧会话、旧 revision 或自定义 preset；只有被 Tide bundle 覆盖的 preset 重启／新开根会话才切到 Tide，自定义 preset 需单独配置 provider',
        ownershipNone: '未发现压缩引擎；潮汐守卫会按硬线拦截',
        ownershipUnknown: '归属未知：状态字段缺失或来自不兼容版本，请查看 Host 状态或审计',
        recoveryInherited: '继承官方 Basic',
        recoveryDisabled: '已配置关闭',
        recoveryLine: '模型切换 / overflow 恢复：{modelSwitch} / {overflow} · 可见 TideEngine 实例 {engineVersion}（{engineMode}）{stale}',
        engineStaleNote: ' · 该会话仍持有热载前加载的旧实例；完整重启或新会话后重载',
        stopLine: '停止原因：{reason}',
        baselineUsage: '供给端 usage',
        baselineEstimated: '本地估算',
        baselineNone: '无基线',
        statsLine: '检查 {checks} · 超阈 {over} · 剪枝 {pruned} · 摘要 {summarized} · 兜底 {fallback} · 约省 {saved} tokens',
        lastError: '最近错误：{message}',
        configTitle: '策略',
        configLine: '窗口 {windowRatio}% 开始准备 · 留 {safetyRatio}% 安全余量 · 摘要范围 ≤ 消息预算的 {inputRatio}% · 重试汇总最多 {maxSteps} 次',
        engineLine: '自动压缩：潮汐守卫 · 事务内核 {engine}（借用 DSH 官方实现） · 工具剪枝 {pruner} · 模型摘要 {model} · 零模型兜底 {fallback}',
        enabledYes: '已启用',
        enabledNo: '关闭',
        pathsTitle: '文件',
        paths: '状态 {state} · 生效记录 {audit}',
        version: '版本',
        footer: 'Tide Compact · 本地、可观测的上下文压缩守卫',
        aria: '切换潮汐压缩',
      },
      en: {
        sectionLabel: 'Tide Compact',
        eyebrow: 'TIDE COMPACT · v{version} · context guard',
        title: 'Tide Compact',
        subtitle: 'Before every model call this checks the current context window: long tool outputs are pruned first, then an older prefix is summarized through the native append-only transaction. If summarization is unavailable, a model-free deterministic checkpoint takes over. Nothing is deleted from the raw session log.',
        live: 'Live switch',
        liveHint: 'Saved to the state file immediately and applied to the next request — no DSH restart. It does not cancel a compaction or model reply already in progress. The switch and mode are reused next launch.',
        on: 'ON', dry: 'Dry run', off: 'OFF',
        onBadge: 'Guarding', dryBadge: 'Dry run', offBadge: 'Resting',
        onHint: 'Enabled: before each model call it checks the current model window and compacts when needed.',
        dryHint: 'Tide dry run: only records candidate ranges and does not prune, summarize or commit. Ordinary automatic pressure is handed back to the inherited official core, which may still change the session. Turn dry run off before Tide actually compacts.',
        offHint: 'Tide guard is off: no Tide measuring, pruning or summarizing. TideEngine sessions fall back to the inherited official policy; sessions on the old provider keep native behavior.',
        dryTitle: 'Dry-run observation',
        dryControlHint: 'When on, Tide only observes. When off, an enabled Tide actually compacts. This does not replace the main switch.',
        dryModeOn: 'Now: Tide dry run, observing its own decisions only.',
        dryModeOff: 'Now: Tide may actually compact when the main switch is on.',
        ariaDry: 'Toggle dry-run observation',
        levelTitle: 'Compaction strength',
        levelHint: 'Tunes only the automatic trigger point, retained tail and summary pass count. The hard safety line, timeout rules and model-free fallback stay unchanged. Standard is the original policy.',
        levelLight: 'Light',
        levelStandard: 'Standard',
        levelDeep: 'Deep',
        levelCurrent: 'Current level: {level}. A new level applies from the next model request.',
        manualHint: '"Manual" is a one-shot queue: it tries one compaction before that session’s next model request, not a synchronous immediate job. Sessions already above threshold are still handled automatically.',
        manualLabelReady: 'Compress once before my next send',
        manualLabelQueued: 'Queued · runs before next send',
        manualQueuedAtLevel: 'Queued · {level} strength · runs before next send',
        manualLabelRunning: 'Trying compaction…',
        manualLabelBusy: 'Session busy · queue again later',
        manualDisabledOff: 'Turn Tide Compact on before queuing.',
        manualDisabledDry: 'Tide is in dry run and will not execute a manual queue. Turn dry run off before queuing.',
        manualDisabledPending: 'A previous native transaction is still unsettled.',
        manualDisabledRunning: 'This session is handling a request. Queue after it finishes.',
        manualQueuedHint: 'One-shot request registered and pinned to the strength selected when queued. The next model request for this session waits for this attempt before sending.',
        manualFinished: 'Last manual request: {phase}',
        manualFailed: 'The last manual request failed; no successful compaction was confirmed. See status or the error message.',
        manualCancelled: 'The last manual request was cancelled; no successful compaction was confirmed.',
        manualBlocked: 'The last manual request hit a safety block, and that request was stopped.',
        manualUnsupported: 'This host does not support manual queuing.',
        manualError: 'Could not queue: ',
        levelError: 'Could not save level: ',
        savingLevel: 'Saving strength…',
        queueing: 'Queuing manual compaction…',
        errorInvalidLevel: 'Invalid level. Choose light, standard or deep.',
        errorDisabled: 'Tide Compact is off; nothing can be queued.',
        errorDryRun: 'Tide is in dry run and will not execute a manual queue. Turn dry run off first.',
        errorPending: 'A previous native transaction is still unsettled.',
        errorUnknownSession: 'This process has not seen that session yet.',
        loading: 'Reading Tide Compact status…',
        applying: 'Saving and switching…',
        errorPrefix: 'Could not read status: ',
        errorAuth: 'The host did not accept this login (HTTP 401/403). Refresh and try again.',
        errorRoute: 'The host route is not mounted yet (HTTP 404). Reload the plugin.',
        toggleError: 'Could not switch: ',
        retry: 'Retry',
        statusTitle: 'Live status',
        noSessions: 'No model request seen in this process yet. Send a message and refresh.',
        sessionLabel: 'Session {id}',
        sessionNow: 'Now {total} / {window} tokens · {percent}% of window',
        sessionBudget: 'Compact at {threshold} · hard line {hard} · reserved output {reserved} · protected tail {retain}',
        phaseOk: 'Comfortable · nothing to do',
        phaseDry: 'Dry run · candidate found',
        phaseOver: 'Above threshold · handling',
        phaseSummarizing: 'Tide model summarization in progress…',
        phaseProcessing: 'Tide is pruning, summarizing or committing a checkpoint…',
        phaseSummarized: 'Tide summarization finished · context fell back',
        phasePruned: 'Tool output pruned · below threshold',
        phaseFallback: 'Tide deterministic checkpoint fallback used',
        phaseBlocked: 'Blocked · still above the hard line',
        phaseWaiting: 'Waiting for route…',
        phaseError: 'Guard error · request blocked',
        phaseDegraded: 'Degraded pass · still above the soft target',
        phaseNativePending: 'Previous compaction transaction pending · not re-entering',
        phaseManualDegraded: 'Manual attempt done · no confirmed reduction · still below auto soft target',
        phaseManualUnconfirmed: 'Manual checkpoint committed · post-commit measurement failed · size unconfirmed',
        phaseModelFallback: 'Tide model summary unsuccessful · checking extractive fallback…',
        phaseFallbackRetry: 'Tide extractive fallback unsuccessful · still handling…',
        phaseUnknown: 'Unknown or in-progress state · check live status or audit',
        ownershipTide: 'Ordinary automatic pressure: Tide owns it (armed; “compact” in chat is the host UI command/progress title, not provider ownership)',
        ownershipTideFallback: 'Engine is Tide-owned but dry-run/disabled: ordinary pressure handed back to the official core',
        ownershipTideOff: 'Engine is Tide-owned; inherited automatic pressure is configured off',
        ownershipInstalled: 'Still reporting installed: could be an old session, old revision or a custom preset; only presets covered by the Tide bundle switch after restart/new root session; custom presets need their own provider configuration',
        ownershipNone: 'No compaction engine found; the Tide guard still blocks at its hard line',
        ownershipUnknown: 'Ownership unknown: status fields are missing or from an incompatible version; check Host state or audit',
        recoveryInherited: 'inherited official Basic',
        recoveryDisabled: 'disabled by config',
        recoveryLine: 'Model-switch / overflow recovery: {modelSwitch} / {overflow} · visible TideEngine instance {engineVersion} ({engineMode}){stale}',
        engineStaleNote: ' · this session still holds the instance loaded before hot reload; restart or a new session reloads it',
        stopLine: 'Stopped because: {reason}',
        baselineUsage: 'provider usage',
        baselineEstimated: 'local estimate',
        baselineNone: 'no baseline',
        statsLine: 'Checks {checks} · over {over} · pruned {pruned} · summarized {summarized} · fallback {fallback} · saved ~{saved} tokens',
        lastError: 'Last error: {message}',
        configTitle: 'Policy',
        configLine: 'Prepare at {windowRatio}% of window · {safetyRatio}% safety margin · summary span ≤ {inputRatio}% of message budget · up to {maxSteps} summary passes per step',
        engineLine: 'Automatic compaction: Tide guard · transaction kernel {engine} (borrowed from DSH) · tool pruner {pruner} · model summary {model} · model-free fallback {fallback}',
        enabledYes: 'Yes', enabledNo: 'No',
        pathsTitle: 'Files',
        paths: 'State {state} · audit {audit}',
        version: 'Version',
        footer: 'Tide Compact · a local, observable context-compaction guard',
        aria: 'Toggle Tide Compact',
      },
    };

    function fill(template, vars) {
      return String(template || '').replace(/\{(\w+)\}/g, (_, key) => vars && vars[key] !== undefined ? String(vars[key]) : '');
    }
    function currentLang(ctx) {
      try {
        const raw = ctx && ctx.locale && typeof ctx.locale.getSnapshot === 'function' ? ctx.locale.getSnapshot().active : '';
        const active = String(raw || '').trim().toLowerCase();
        return !active || active.indexOf('zh') === 0 ? 'zh' : 'en';
      } catch { return 'zh'; }
    }
    function messageOf(error) { return String(error && error.message ? error.message : error); }
    function fmt(n) { const v = Number(n); return Number.isFinite(v) ? Math.max(0, Math.round(v)).toLocaleString('en-US') : '—'; }
    function readError(res, text, t, body) {
      const code = body && body.code;
      const codeKey = { 'invalid-level': 'errorInvalidLevel', 'plugin-disabled': 'errorDisabled', 'dry-run': 'errorDryRun', 'native-pending': 'errorPending', 'invalid-session': 'errorUnknownSession', 'unknown-session': 'errorUnknownSession' }[code];
      if (codeKey) return t(codeKey);
      if (res.status === 401 || res.status === 403) return t('errorAuth');
      if (res.status === 404) return t('errorRoute');
      return text || 'HTTP ' + res.status;
    }
    async function getState(t, signal) {
      let res;
      try { res = await fetch(STATE_URL, { method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' }, signal }); }
      catch (error) { if (error && error.name === 'AbortError') throw error; throw new Error(t('errorPrefix') + messageOf(error)); }
      let body = null;
      try { body = await res.json(); } catch {}
      if (!res.ok || !body || body.ok !== true) throw new Error(t('errorPrefix') + readError(res, body && body.error, t));
      return body;
    }
    async function postJson(url, payload, t, signal, prefixKey) {
      let res;
      try { res = await fetch(url, { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify(payload), signal }); }
      catch (error) { if (error && error.name === 'AbortError') throw error; throw new Error(t(prefixKey) + messageOf(error)); }
      let body = null;
      try { body = await res.json(); } catch {}
      if (!res.ok || !body || body.ok !== true) throw new Error(t(prefixKey) + readError(res, body && body.error, t, body));
      return body;
    }
    const sendToggle = (enabled, t, signal) => postJson(TOGGLE_URL, { enabled }, t, signal, 'toggleError');
    const sendDryRun = (dryRun, t, signal) => postJson(TOGGLE_URL, { dryRun }, t, signal, 'toggleError');
    const sendLevel = (level, t, signal) => postJson(TOGGLE_URL, { level }, t, signal, 'levelError');
    const sendCompact = (sessionId, t, signal) => postJson(COMPACT_URL, { sessionId }, t, signal, 'manualError');

    function phaseLabel(phase, t, manualOutcome) {
      if (phase === 'degraded-ok' && manualOutcome === 'not-reduced') return t('phaseManualDegraded');
      if (phase === 'degraded-ok' && manualOutcome === 'measure-failed') return t('phaseManualUnconfirmed');
      const map = { ok: 'phaseOk', 'dry-run': 'phaseDry', over: 'phaseOver', 'over-threshold': 'phaseOver', processing: 'phaseProcessing', summarizing: 'phaseSummarizing', 'summary-start': 'phaseSummarizing', 'summarized-ok': 'phaseSummarized', 'pruned-ok': 'phasePruned', 'fallback-ok': 'phaseFallback', 'fallback-still-over': 'phaseFallback', 'extractive-ok': 'phaseFallback', degraded: 'phaseDegraded', 'degraded-ok': 'phaseDegraded', 'manual-degraded': 'phaseManualDegraded', 'native-pending': 'phaseNativePending', 'native-transaction-pending': 'phaseNativePending', 'summary-failed': 'phaseModelFallback', 'summary-timeout': 'phaseModelFallback', 'fallback-timeout': 'phaseFallbackRetry', 'fallback-failed': 'phaseFallbackRetry', 'unexpected-error': 'phaseFallbackRetry', blocked: 'phaseBlocked', waiting: 'phaseWaiting', error: 'phaseError' };
      // Unknown/transient phases must never look like a confirmed green
      // "comfortable" reading. Only an explicit ok earns that label.
      // Own-property lookup only: phases such as "constructor" or "toString"
      // must not resolve to inherited Object.prototype functions.
      return t(Object.prototype.hasOwnProperty.call(map, phase) ? map[phase] : 'phaseUnknown');
    }
    function baselineLabel(kind, t) {
      if (kind === 'usage') return t('baselineUsage');
      if (kind === 'estimated') return t('baselineEstimated');
      if (kind === 'none') return t('baselineNone');
      return kind || '—';
    }
    const STOP_REASON_EN = {
      'native-transaction-pending': 'previous native transaction still pending',
      'summary-failed': 'model summary failed',
      'summary-timeout': 'model summary timed out',
      'transaction-error': 'native transaction failed',
      'transaction-timeout': 'native transaction timed out',
      'engine-unavailable': 'native compaction engine unavailable',
      'no-progress': 'no measurable reduction',
      'post-commit-measure-error': 'post-commit measurement failed',
      'extract-no-progress': 'extractive fallback made no progress',
    };
    function englishStopReason(code) {
      const key = String(code || '').trim();
      if (!key) return 'not confirmed';
      return STOP_REASON_EN[key] || key.replace(/[-_]+/g, ' ');
    }
    function englishWarning(last) {
      if (last.phase === 'native-pending') {
        return last.manual
          ? 'Manual compaction could not confirm completion because the previous native transaction has not settled; no second attempt was started.'
          : 'Context remains above the soft threshold but below the hard line. The previous native compaction transaction has not settled; the request is allowed, but compaction is not confirmed complete.';
      }
      if (last.phase === 'degraded-ok') {
        if (last.manualOutcome === 'not-reduced') return 'Manual compaction committed, but the conservative estimate did not decrease; no reduction is claimed and no second attempt was made.';
        if (last.manualOutcome === 'measure-failed') return 'Compaction committed, but post-commit measurement failed; the current size is unconfirmed.';
        return `Context is still above the soft threshold but below the hard line. Model summary: ${last.fallbackStopReason ? englishStopReason(last.fallbackStopReason) : 'not enough reduction'}; extractive fallback ${last.fallbackCommitted ? 'committed without reaching the soft threshold' : 'did not complete'}.`;
      }
      if (last.phase === 'fallback-ok') return `Model summary was unavailable; deterministic extractive fallback completed.${last.fallbackStopReason ? ` Reason: ${englishStopReason(last.fallbackStopReason)}.` : ''}`;
      return 'Tide Compact needs attention; see the audit log or Settings → Tide Compact.';
    }
    function buildViewModel(state, t, busyArg, langArg) {
      const busy = Boolean(busyArg);
      const lang = langArg || (t('off') === 'OFF' ? 'en' : 'zh');
      const busyAction = typeof busyArg === 'string' ? busyArg : '';
      const enabled = !!(state && state.enabled);
      const dryRun = !!(state && state.dryRun);
      const version = (state && state.version) || VERSION_FALLBACK;
      const badgeKey = !state ? 'loading' : !enabled ? 'off' : dryRun ? 'dry' : 'on';
      const badgeText = badgeKey === 'off' ? t('off') : badgeKey === 'dry' ? t('dryBadge') : badgeKey === 'on' ? t('onBadge') : '…';
      const busyText = busyAction === 'level' ? t('savingLevel') : busyAction === 'manual' ? t('queueing') : t('applying');
      const liveText = !state ? t('loading') : busy ? busyText : !enabled ? t('offHint') : dryRun ? t('dryHint') : t('onHint');
      const cfg = (state && state.config) || {};
      const pct = r => Math.round(Number(r) * 1000) / 10 + '%';
      const statusKey = !state ? 'loading' : busy ? 'busy' : badgeKey;
      const configText = state ? fill(t('configLine'), { windowRatio: pct(cfg.thresholdRatio), safetyRatio: pct(cfg.safetyRatio), inputRatio: pct(cfg.summaryInputRatio), maxSteps: cfg.maxCompactionsPerStep ?? '—' }) : '';
      const engineText = state ? fill(t('engineLine'), { engine: 'DSH compactRegion', pruner: cfg.pruneToolResults ? t('enabledYes') : t('enabledNo'), model: cfg.allowModelSummary ? t('enabledYes') : t('enabledNo'), fallback: cfg.allowExtractiveFallback ? t('enabledYes') : t('enabledNo') }) : '';
      const capabilities = (state && state.capabilities) || null;
      const engineOwner = capabilities && capabilities.engineOwner;
      const pressureOwner = capabilities && capabilities.pressureOwner;
      const pressureArmed = capabilities && capabilities.pressureArmed === true;
      const pressurePolicy = capabilities && capabilities.ordinaryPressurePolicy;
      const ownershipKey = engineOwner === 'tide'
        ? (pressurePolicy === 'none' ? 'ownershipTideOff'
          : pressureOwner === 'tide' && pressureArmed ? 'ownershipTide'
            : pressureOwner === 'official-fallback' && !pressureArmed ? 'ownershipTideFallback'
              : 'ownershipUnknown')
        : engineOwner === 'installed' ? 'ownershipInstalled' : engineOwner === 'none' ? 'ownershipNone' : 'ownershipUnknown';
      const ownershipText = ownershipKey ? t(ownershipKey) : '';
      const ownershipTone = ownershipKey === 'ownershipTide' ? 'ok' : engineOwner === 'installed' || engineOwner === 'none' || ownershipKey === 'ownershipUnknown' ? 'warn' : 'muted';
      const recoveryLabel = value => value === 'inherited-basic' ? t('recoveryInherited') : value === 'disabled-by-config' ? t('recoveryDisabled') : (value || '—');
      const recoveryText = capabilities ? fill(t('recoveryLine'), {
        modelSwitch: recoveryLabel(capabilities.modelSwitchRecovery),
        overflow: recoveryLabel(capabilities.overflowRecovery),
        engineVersion: capabilities.engineVersion || '—',
        engineMode: capabilities.engineMode || '—',
        stale: capabilities.engineVersion && capabilities.engineVersion !== version ? t('engineStaleNote') : '',
      }) : '';
      const LEVELS = ['light', 'standard', 'deep'];
      const level = state && LEVELS.includes(state.level) ? state.level : 'standard';
      const levelSupported = !!(state && state.features && state.features.levels === true && Array.isArray(state.levels) && LEVELS.every(id => state.levels.includes(id)));
      const levelNames = { light: t('levelLight'), standard: t('levelStandard'), deep: t('levelDeep') };
      const levelOptions = levelSupported ? LEVELS.map(id => ({ id, label: levelNames[id], selected: id === level, disabled: busy })) : [];
      const levelLabel = levelNames[level];
      const levelHintText = levelSupported ? fill(t('levelCurrent'), { level: levelLabel }) : '';
      const manualSupported = !!(state && state.features && state.features.manualCompact === 'queued');
      // The Host already bounds this list to its 12 most recent sessions.
      // Hiding rows here made the 6th..12th impossible to queue from the UI.
      const sessions = state && Array.isArray(state.sessions) ? state.sessions.map(s => {
        const last = s.last || {};
        const st = s.stats || {};
        const manualLast = s.manualLast || null;
        const manualActive = !!(manualLast && manualLast.state === 'running');
        let manualState = 'ready', manualDisabledReason = '';
        if (!manualSupported) { manualState = 'unsupported'; manualDisabledReason = t('manualUnsupported'); }
        // A running manual attempt may already be fenced as pendingNative.
        // It is still the active attempt until guard returns; never relabel
        // that overlap as an ordinary ready-to-queue button.
        else if (manualActive) { manualState = 'busy'; manualDisabledReason = s.pendingNative ? t('manualDisabledPending') : t('manualDisabledRunning'); }
        else if (!enabled) { manualState = 'disabled'; manualDisabledReason = t('manualDisabledOff'); }
        else if (dryRun) { manualState = 'disabled'; manualDisabledReason = t('manualDisabledDry'); }
        else if (s.manualRequest) { manualState = 'queued'; if (s.pendingNative) manualDisabledReason = t('manualDisabledPending'); }
        else if (s.pendingNative) { manualState = 'disabled'; manualDisabledReason = t('manualDisabledPending'); }
        else if (s.running) { manualState = 'busy'; manualDisabledReason = t('manualDisabledRunning'); }
        const queuedLevel = s.manualRequest && levelNames[s.manualRequest.level] ? levelNames[s.manualRequest.level] : levelLabel;
        const manualLabel = manualState === 'queued' ? fill(t('manualQueuedAtLevel'), { level: queuedLevel }) : manualState === 'busy' ? (manualActive ? t('manualLabelRunning') : t('manualLabelBusy')) : t('manualLabelReady');
        const manualHintText = manualDisabledReason || (manualState === 'queued' ? t('manualQueuedHint') : t('manualHint'));
        let manualLastText = '';
        if (manualLast && manualLast.state === 'finished' && manualLast.phase) manualLastText = fill(t('manualFinished'), { phase: phaseLabel(manualLast.phase, t, manualLast.manualOutcome) });
        else if (manualLast && manualLast.state === 'failed') manualLastText = t('manualFailed');
        else if (manualLast && manualLast.state === 'cancelled') manualLastText = t('manualCancelled');
        else if (manualLast && manualLast.state === 'blocked') manualLastText = t('manualBlocked');
        return {
          // Display the complete identifier: short prefixes collide for DSH's
          // "session-<uuid>" ids and also collide as React keys / DOM attrs.
          id: String(s.id || ''),
          sessionKey: String(s.id || ''),
          phase: last.phase || 'waiting',
          phaseText: phaseLabel(last.phase || 'waiting', t, last.manualOutcome),
          hasNumbers: Number.isFinite(Number(last.total)) && Number.isFinite(Number(last.contextWindow)),
          nowText: Number.isFinite(Number(last.total)) ? fill(t('sessionNow'), { total: fmt(last.total), window: fmt(last.contextWindow), percent: Math.round((Number(last.total) / Math.max(1, Number(last.contextWindow))) * 1000) / 10 }) : '',
          budgetText: Number.isFinite(Number(last.threshold)) ? fill(t('sessionBudget'), { threshold: fmt(last.threshold), hard: fmt(last.hard), reserved: fmt(last.reserved), retain: fmt(last.retainTokens ?? 0) }) : '',
          baselineText: last.baseline ? baselineLabel(last.baseline, t) : '',
          statsText: fill(t('statsLine'), { checks: fmt(st.checks), over: fmt(st.over), pruned: fmt(st.pruned), summarized: fmt(st.summarized), fallback: fmt(st.fallback), saved: fmt(st.savedTokensApprox) }),
          warningText: typeof last.warning === 'string' && last.warning ? (lang === 'en' ? englishWarning(last) : String(last.warning).slice(0, 320)) : '',
          stopText: last.fallbackStopReason && last.fallbackStopReason !== 'not-needed' ? fill(t('stopLine'), { reason: lang === 'en' ? englishStopReason(last.fallbackStopReason) : String(last.fallbackStopReason).slice(0, 100) }) : '',
          // The current turn's block reason is more important than a stale
          // background error kept for diagnostics.
          errorText: last.error ? (lang === 'en' ? `Compaction guard blocked this request (${englishStopReason(last.fallbackStopReason || last.phase || 'blocked')}). Check the audit log or disable Tide Compact and retry.` : String(last.error).slice(0, 280)) : (s.lastError ? fill(t('lastError'), { message: lang === 'en' ? 'previous background failure; see the audit log' : String(s.lastError.message || '').slice(0, 220) }) : ''),
          running: !!s.running,
          manualState, manualLabel, manualDisabled: manualState !== 'ready', manualDisabledReason, manualHintText, manualLastText,
          saveText: Number.isFinite(Number(last.saved)) && Number(last.saved) > 0 ? `-${fmt(last.saved)}` : '',
        };
      }) : [];
      return {
        enabled, dryRun, dryRunSupported: !!(state && typeof state.dryRun === 'boolean'), version, versionText: 'v' + version, badgeKey, badgeText, statusKey,
        eyebrowText: fill(t('eyebrow'), { version }), liveText, modeText: dryRun ? t('dryModeOn') : t('dryModeOff'), configText, engineText, recoveryText, ownershipText, ownershipTone, sessions, busyAction,
        level, levelLabel, levelSupported, levelOptions, levelHintText, manualSupported,
        pathsText: state ? fill(t('paths'), { state: (state.paths && state.paths.stateFile) || 'state.json', audit: (state.paths && state.paths.auditFile) || 'audit.log' }) : '',
      };
    }

    let clientCtx = null;
    function TideCompactSection(props) {
      const ctx = clientCtx;
      const lang = currentLang(ctx);
      const t = (key) => (DICTS[lang] || DICTS.zh)[key] || key;
      const tRef = useRef(t); tRef.current = t;
      const [state, setState] = useState(null);
      const [busy, setBusy] = useState(false);
      const [action, setAction] = useState('');
      const [error, setError] = useState('');
      const mountedRef = useRef(true);
      const busyRef = useRef(false);
      const seqRef = useRef(0);
      const abortRef = useRef(null);
      const beginRequest = useCallback(() => {
        try { if (abortRef.current) abortRef.current.abort(); } catch {}
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        abortRef.current = controller;
        seqRef.current += 1;
        return { seq: seqRef.current, signal: controller ? controller.signal : undefined };
      }, []);
      const refresh = useCallback(async () => {
        if (busyRef.current) return;
        const req = beginRequest();
        try {
          const next = await getState(tRef.current, req.signal);
          if (mountedRef.current && seqRef.current === req.seq) { setState(next); setError(''); }
        } catch (err) {
          if (err && err.name === 'AbortError') return;
          if (mountedRef.current && seqRef.current === req.seq) setError(messageOf(err));
        }
      }, [beginRequest]);
      useEffect(() => {
        mountedRef.current = true;
        refresh();
        const onFocus = () => { if (!busyRef.current) refresh(); };
        window.addEventListener('focus', onFocus);
        const timer = setInterval(onFocus, 10000);
        return () => {
          mountedRef.current = false; seqRef.current += 1;
          try { if (abortRef.current) abortRef.current.abort(); } catch {}
          window.removeEventListener('focus', onFocus);
          clearInterval(timer);
        };
      }, [refresh]);
      const toggle = useCallback(async () => {
        if (busyRef.current || !state) return;
        const target = !state.enabled;
        busyRef.current = true; setBusy(true); setAction('toggle'); setError('');
        const req = beginRequest();
        try {
          const next = await sendToggle(target, tRef.current, req.signal);
          if (mountedRef.current && seqRef.current === req.seq) setState(next);
        } catch (err) {
          if (err && err.name === 'AbortError') return;
          if (mountedRef.current && seqRef.current === req.seq) setError(messageOf(err));
        } finally {
          if (mountedRef.current && seqRef.current === req.seq) { busyRef.current = false; setBusy(false); setAction(''); }
        }
      }, [state, beginRequest]);
      const toggleDryRun = useCallback(async () => {
        if (busyRef.current || !state || typeof state.dryRun !== 'boolean') return;
        const target = !state.dryRun;
        busyRef.current = true; setBusy(true); setAction('mode'); setError('');
        const req = beginRequest();
        try {
          const next = await sendDryRun(target, tRef.current, req.signal);
          if (mountedRef.current && seqRef.current === req.seq) setState(next);
        } catch (err) {
          if (err && err.name === 'AbortError') return;
          if (mountedRef.current && seqRef.current === req.seq) setError(messageOf(err));
        } finally {
          if (mountedRef.current && seqRef.current === req.seq) { busyRef.current = false; setBusy(false); setAction(''); }
        }
      }, [state, beginRequest]);
      const changeLevel = useCallback(async (level) => {
        if (busyRef.current || !state || state.level === level) return;
        busyRef.current = true; setBusy(true); setAction('level'); setError('');
        const req = beginRequest();
        try {
          const next = await sendLevel(level, tRef.current, req.signal);
          if (mountedRef.current && seqRef.current === req.seq) setState(next);
        } catch (err) {
          if (err && err.name === 'AbortError') return;
          if (mountedRef.current && seqRef.current === req.seq) setError(messageOf(err));
        } finally {
          if (mountedRef.current && seqRef.current === req.seq) { busyRef.current = false; setBusy(false); setAction(''); }
        }
      }, [state, beginRequest]);
      const queueCompact = useCallback(async (sessionId) => {
        if (busyRef.current || !state || !sessionId) return;
        busyRef.current = true; setBusy(true); setAction('manual'); setError('');
        const req = beginRequest();
        try {
          const next = await sendCompact(sessionId, tRef.current, req.signal);
          if (mountedRef.current && seqRef.current === req.seq) setState(next);
        } catch (err) {
          if (err && err.name === 'AbortError') return;
          if (mountedRef.current && seqRef.current === req.seq) setError(messageOf(err));
        } finally {
          if (mountedRef.current && seqRef.current === req.seq) { busyRef.current = false; setBusy(false); setAction(''); }
        }
      }, [state, beginRequest]);

      const vm = buildViewModel(state, t, busy ? action : false, lang);
      const enabled = vm.enabled;
      const dryRun = vm.dryRun;
      const brand = 'var(--dsw-alias-brand-primary, #e2559a)';
      const textPrimary = 'var(--dsw-alias-label-primary, #1f2329)';
      const textSecondary = 'var(--dsw-alias-label-secondary, #7a8088)';
      const borderL1 = 'var(--dsw-alias-border-l1, rgba(128,128,128,0.2))';
      const layer2 = 'var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.06))';
      const success = 'var(--dsw-alias-state-success-primary, #2e9d63)';
      const warning = 'var(--dsw-alias-state-warning-primary, #c8871a)';
      const errorColor = 'var(--dsw-alias-state-error-primary, #d64545)';
      const badgeColor = vm.badgeKey === 'on' ? success : vm.badgeKey === 'dry' ? warning : textSecondary;
      const wrap = { padding: '4px 0 28px', color: textPrimary, fontFamily: 'inherit' };
      const eyebrowStyle = { margin: '0 0 8px', fontSize: 12, fontWeight: 600, letterSpacing: '0.08em', color: brand };
      const titleStyle = { margin: '0 0 8px', fontSize: 26, lineHeight: 1.25, fontWeight: 700, color: textPrimary };
      const subtitleStyle = { margin: '0 0 22px', fontSize: 14, lineHeight: 1.7, color: textSecondary, maxWidth: 650 };
      const card = { border: '1px solid ' + borderL1, borderRadius: 18, background: layer2, padding: '22px 24px', maxWidth: 700, boxShadow: '0 10px 28px rgba(20, 20, 30, 0.04)' };
      const row = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 24 };
      const labelStyle = { fontSize: 15, fontWeight: 650, color: textPrimary, marginBottom: 6 };
      const hintStyle = { fontSize: 13, lineHeight: 1.65, color: textSecondary };
      const switchStyle = { position: 'relative', flex: '0 0 auto', width: 46, height: 26, padding: 0, border: 'none', borderRadius: 999, cursor: !state || busy ? 'default' : 'pointer', background: enabled ? brand : 'var(--dsw-alias-border-l2, rgba(128,128,128,0.38))', opacity: !state || busy ? 0.6 : 1, transition: 'background 160ms ease, opacity 160ms ease' };
      const knobStyle = { position: 'absolute', top: 3, left: enabled ? 23 : 3, width: 20, height: 20, borderRadius: '50%', background: '#fff', boxShadow: '0 1px 4px rgba(0,0,0,0.22)', transition: 'left 170ms cubic-bezier(.2,.8,.2,1)' };
      // Dry-run is the amber "observation" mode; turning it off enables real
      // Tide work (green only once the main switch is also on).
      const modeColor = !enabled ? textSecondary : dryRun ? warning : success;
      const modeSwitchStyle = { ...switchStyle, background: modeColor, opacity: !state || busy ? 0.6 : 1 };
      const modeKnobStyle = { ...knobStyle, left: dryRun ? 23 : 3 };
      const badge = { display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 650, padding: '3px 10px', borderRadius: 999, color: badgeColor, background: 'rgba(128,128,128,0.1)', verticalAlign: 'middle', marginLeft: 10 };
      const section = { marginTop: 20, paddingTop: 18, borderTop: '1px solid ' + borderL1 };
      const sectionTitle = { margin: '0 0 12px', fontSize: 13, fontWeight: 650, color: textPrimary };
      const mono = { fontVariantNumeric: 'tabular-nums' };
      const sessionCard = { border: '1px solid ' + borderL1, borderRadius: 12, padding: '12px 14px', marginBottom: 10, background: 'var(--dsw-alias-bg-layer-1, transparent)', ...mono };
      const tiny = { fontSize: 12, lineHeight: 1.65, color: textSecondary };
      const errorBox = { marginTop: 16, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '10px 12px', borderRadius: 12, border: '1px solid color-mix(in srgb, ' + errorColor + ' 35%, transparent)', background: 'color-mix(in srgb, ' + errorColor + ' 8%, transparent)', color: errorColor, fontSize: 13, lineHeight: 1.55 };
      const retryStyle = { flex: '0 0 auto', padding: '4px 10px', borderRadius: 8, border: '1px solid ' + borderL1, background: 'transparent', color: textPrimary, fontSize: 12, cursor: busy ? 'default' : 'pointer' };
      return h('div', { style: wrap, 'data-tide-compact-settings': 'true', 'data-tide-compact-status': vm.statusKey },
        h('p', { style: eyebrowStyle }, vm.eyebrowText),
        h('h2', { style: titleStyle }, t('title'), state ? h('span', { style: badge, 'data-tide-compact-badge': vm.badgeKey },
          h('span', { style: { width: 6, height: 6, borderRadius: '50%', background: 'currentColor', display: 'inline-block' } }), vm.badgeText) : null),
        h('p', { style: subtitleStyle }, t('subtitle')),
        h('div', { style: card },
          h('div', { style: row },
            h('div', { style: { minWidth: 0 } },
              h('div', { style: labelStyle }, t('live')),
              h('div', { style: hintStyle }, t('liveHint')),
              h('div', { style: { ...hintStyle, marginTop: 8, color: !state ? textSecondary : enabled ? success : textSecondary }, role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true', 'data-tide-compact-live': vm.statusKey }, vm.liveText)),
            h('button', { type: 'button', role: 'switch', 'aria-checked': enabled, 'aria-label': t('aria'), 'aria-busy': busy, 'data-tide-compact-switch': 'true', title: !state ? t('loading') : enabled ? t('on') : t('off'), disabled: !state || busy, onClick: toggle, style: switchStyle }, h('span', { style: knobStyle }))),
          vm.dryRunSupported ? h('div', { style: { ...row, marginTop: 18, paddingTop: 16, borderTop: '1px solid ' + borderL1 }, 'data-tide-compact-mode': 'true' },
            h('div', { style: { minWidth: 0 } },
              h('div', { style: labelStyle }, t('dryTitle')),
              h('div', { style: hintStyle }, t('dryControlHint')),
              h('div', { style: { ...hintStyle, marginTop: 8, color: modeColor }, role: 'status', 'aria-live': 'polite', 'data-tide-compact-mode-status': 'true' }, vm.modeText)),
            h('button', { type: 'button', role: 'switch', 'aria-checked': dryRun, 'aria-label': t('ariaDry'), 'aria-busy': busy, 'data-tide-compact-dryrun': 'true', title: dryRun ? t('dryModeOn') : t('dryModeOff'), disabled: !state || busy, onClick: toggleDryRun, style: modeSwitchStyle }, h('span', { style: modeKnobStyle }))) : null,
          error ? h('div', { style: errorBox, role: 'alert', 'data-tide-compact-error': 'true' },
            h('span', null, error),
            h('button', { type: 'button', style: retryStyle, disabled: busy, onClick: refresh, 'data-tide-compact-retry-btn': 'true' }, t('retry'))) : null,
          vm.levelSupported ? h('div', { style: section, 'data-tide-compact-levels': 'true' },
            h('h3', { style: sectionTitle }, t('levelTitle')),
            h('p', { style: { ...tiny, margin: '0 0 10px' } }, t('levelHint')),
            h('div', { role: 'group', 'aria-label': t('levelTitle'), style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
              vm.levelOptions.map(o => h('button', {
                type: 'button', key: o.id, 'aria-pressed': o.selected, disabled: busy || o.disabled,
                'data-tide-compact-level': o.id, onClick: () => changeLevel(o.id),
                style: { padding: '6px 15px', borderRadius: 999, border: '1px solid ' + (o.selected ? brand : borderL1), background: o.selected ? 'color-mix(in srgb, ' + brand + ' 14%, transparent)' : 'transparent', color: o.selected ? brand : textPrimary, fontSize: 13, fontWeight: o.selected ? 650 : 500, cursor: busy || o.disabled ? 'default' : 'pointer', opacity: busy || o.disabled ? 0.6 : 1 },
              }, o.label))),
            h('p', { style: { ...tiny, margin: '8px 0 0' }, 'aria-live': 'polite' }, vm.levelHintText)) : null,
          h('div', { style: section, 'data-tide-compact-status-panel': 'true' },
            h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 } },
              h('h3', { style: sectionTitle }, t('statusTitle')),
              h('button', { type: 'button', style: retryStyle, disabled: busy, onClick: refresh, 'aria-label': t('retry') }, t('retry'))),
            vm.manualSupported ? h('p', { style: { ...tiny, margin: '0 0 10px' }, 'data-tide-compact-manual-hint': 'true' }, t('manualHint')) : null,
            vm.sessions.length === 0 ? h('p', { style: { ...tiny, margin: 0 } }, t('noSessions')) : vm.sessions.map(s => h('div', { key: s.sessionKey, style: sessionCard, 'data-tide-compact-session': s.sessionKey },
              h('div', { style: { display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 10, fontSize: 13, fontWeight: 600 } },
                h('span', { style: { minWidth: 0, overflowWrap: 'anywhere' } }, fill(t('sessionLabel'), { id: s.id })),
                h('span', { style: { minWidth: 0, overflowWrap: 'anywhere', color: s.phase === 'blocked' || s.phase === 'error' ? errorColor : s.phase === 'ok' ? success : warning } }, s.phaseText)),
              s.hasNumbers ? h('div', { style: { ...tiny, color: textPrimary, marginTop: 5 } }, s.nowText) : null,
              s.budgetText ? h('div', { style: tiny }, s.budgetText) : null,
              s.baselineText ? h('div', { style: tiny }, s.baselineText) : null,
              h('div', { style: { ...tiny, marginTop: 4, ...mono } }, s.statsText),
              s.warningText ? h('div', { style: { ...tiny, color: warning, marginTop: 5, wordBreak: 'break-word' }, 'data-tide-compact-warning': 'true' }, s.warningText) : null,
              s.stopText ? h('div', { style: { ...tiny, opacity: 0.82 } }, s.stopText) : null,
              s.errorText ? h('div', { style: { ...tiny, color: errorColor, marginTop: 4, overflowWrap: 'anywhere' } }, s.errorText) : null,
              vm.manualSupported ? h('div', { style: { marginTop: 9 } },
                h('button', { type: 'button', 'data-tide-compact-manual': s.sessionKey, disabled: busy || s.manualDisabled, title: s.manualHintText, onClick: () => queueCompact(s.sessionKey), style: { ...retryStyle, cursor: busy || s.manualDisabled ? 'default' : 'pointer', opacity: busy || s.manualDisabled ? 0.62 : 1 } }, s.manualLabel),
                s.manualDisabledReason ? h('div', { style: { ...tiny, marginTop: 4 } }, s.manualDisabledReason) : null,
                s.manualLastText ? h('div', { style: { ...tiny, marginTop: 4 }, 'data-tide-compact-manual-last': 'true' }, s.manualLastText) : null) : null))),
          h('div', { style: section },
            h('h3', { style: sectionTitle }, t('configTitle')),
            h('p', { style: { ...tiny, margin: '0 0 5px' } }, vm.configText),
            h('p', { style: { ...tiny, margin: 0 } }, vm.engineText),
            vm.recoveryText ? h('p', { style: { ...tiny, margin: '5px 0 0' }, 'data-tide-compact-recovery': 'true' }, vm.recoveryText) : null,
            vm.ownershipText ? h('p', { style: { ...tiny, margin: '5px 0 0', color: vm.ownershipTone === 'ok' ? success : vm.ownershipTone === 'warn' ? warning : textSecondary }, 'data-tide-compact-ownership': vm.ownershipTone }, vm.ownershipText) : null),
          h('p', { style: { margin: '16px 0 0', fontSize: 12, lineHeight: 1.6, color: textSecondary, wordBreak: 'break-all' } }, vm.pathsText),
          h('p', { style: { margin: '6px 0 0', fontSize: 12, lineHeight: 1.6, color: textSecondary, opacity: 0.8 } }, t('version') + ' ' + vm.versionText + ' · ' + t('footer'))));
    }

    function apply(ctx) {
      clientCtx = ctx;
      try { ctx.effect(() => ctx.locale.register(LOCALE_NS, DICTS), 'tide-compact: dictionaries'); } catch {}
      const labelOf = () => (DICTS[currentLang(ctx)] || DICTS.zh).sectionLabel;
      try {
        ctx.slots.inject('settings.section', () => ctx.slots.register({ name: 'settings.section', id: 'tide-compact', order: 121, locale: LOCALE_NS, label: labelOf }, TideCompactSection));
      } catch {}
    }
    exports.apply = apply;
    exports.inject = ['slots', 'locale'];
    exports.__test = { DICTS, LOCALE_NS, TideCompactSection, buildViewModel, phaseLabel, readError };
    return module.exports;
  },
});
