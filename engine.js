// dsh-tide-compact/compaction
//
// Preset-scoped drop-in owner for `ctx.compaction`.
//
// rc.5 moves the compaction provider out of the Host and into each isolated
// agent-preset realm. Replacing the `compaction-basic` entry with this module
// therefore replaces the provider that automatic consumers and the stock
// `/compact` command actually resolve. We keep the installed engine class as
// the low-level, append-only transaction core, but do NOT keep its autonomous
// policy: this subclass is the registered provider. Its ordinary pressure
// decision is delegated to tide's guarded host pre-step; only the stock
// provider's narrow model-switch and context-overflow recovery hooks remain
// registered, because those events occur outside an ordinary guarded step.
//
// The installed DSH packages live in the application installation, not in the
// workspace package's node_modules. Locate a vetted module explicitly, then
// load its default export through a file URL. No network or user input is
// involved in this lookup.
//
// v1.0 adds the rc.1 kernel shape. The official core gained routed recent-
// dialogue quoting and a compactRange wrapper around the same append-only
// transaction; compactRegion, regionDependencies and the summarize() hook
// remain the seam Tide subclasses. Keep rc.5 here while the running desktop
// is being upgraded, so editing this linked package cannot break the old host
// before the cutover.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { tideHostOwnsPressure } from './bridge.js';
const VERSION = JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version;

const OFFICIAL_PACKAGE_REL = ['node_modules', '@deepseek-ai', 'dsh-compaction-basic', 'lib', 'index.js'];
const SUPPORTED_OFFICIAL_VERSIONS = Object.freeze(['0.3.0-rc.5', '0.4.0-rc.1']);

function locateOfficialCore() {
  const candidates = [];
  const env = process.env.DSH_TIDE_COMPACTION_BASIC_MODULE;
  if (typeof env === 'string' && env.trim()) {
    const p = path.resolve(env.trim());
    candidates.push(p);
    if (!p.toLowerCase().endsWith('.js')) candidates.push(path.join(p, ...OFFICIAL_PACKAGE_REL.slice(2)));
  }
  const resourceRoots = [];
  const addRoot = value => { if (typeof value === 'string' && value) resourceRoots.push(value); };
  try { addRoot(process.resourcesPath); } catch {}
  const starts = [path.dirname(process.execPath), ...process.argv.filter(v => typeof v === 'string' && v.length > 0)];
  for (const start of starts) {
    let p;
    try { p = path.resolve(start); } catch { continue; }
    for (let depth = 0; depth < 14; depth += 1) {
      addRoot(p);
      const parent = path.dirname(p);
      if (parent === p) break;
      p = parent;
    }
  }
  const seenRoots = new Set();
  for (const root of resourceRoots) {
    for (const dshRoot of [
      root,
      path.join(root, 'app', 'dsh'),
      path.join(root, 'resources', 'app', 'dsh'),
      path.join(root, 'app.asar', 'dsh'),
      path.join(root, 'resources', 'app.asar', 'dsh'),
    ]) {
      const normalized = path.resolve(dshRoot);
      if (seenRoots.has(normalized)) continue;
      seenRoots.add(normalized);
      candidates.push(path.join(normalized, ...OFFICIAL_PACKAGE_REL));
    }
  }
  for (const candidate of candidates) {
    try { if (fs.statSync(candidate).isFile()) return candidate; } catch {}
  }
  throw new Error(`潮汐接管：找不到已安装的 DSH ${SUPPORTED_OFFICIAL_VERSIONS.join(' / ')} BasicCompactionEngine 内核。可设置 DSH_TIDE_COMPACTION_BASIC_MODULE 指向 @deepseek-ai/dsh-compaction-basic/lib/index.js 后重载。`);
}

const officialEntry = locateOfficialCore();
let officialVersion = '';
try {
  officialVersion = JSON.parse(fs.readFileSync(path.resolve(path.dirname(officialEntry), '..', 'package.json'), 'utf8')).version;
} catch {}
if (!SUPPORTED_OFFICIAL_VERSIONS.includes(officialVersion)) {
  throw new Error(`潮汐接管：只为 DSH ${SUPPORTED_OFFICIAL_VERSIONS.join(' / ')} 的内核形状做过验证，实际找到 ${officialVersion || '未知版本'}（${officialEntry}）。升级 DSH 后请先复核私有紧凑接口，不能静默接管。`);
}
const officialModule = await import(pathToFileURL(officialEntry).href);
const OfficialCore = officialModule.BasicCompactionEngine;
if (typeof OfficialCore !== 'function' || typeof OfficialCore.prototype?.compactRegion !== 'function'
  || typeof OfficialCore.prototype?.regionDependencies !== 'function') {
  throw new TypeError(`潮汐接管：已安装的 BasicCompactionEngine（${officialVersion}）导出不符合已核验的契约，拒绝挂载半成品服务。`);
}

/** Tide-owned provider; ordinary automatic pressure is suppressed in favor of the guarded host policy. */
export class TideCompactionEngine extends OfficialCore {
  static inject = OfficialCore.inject;
  static Config = OfficialCore.Config;
  static tideReplacement = true;

  constructor(ctx, config = {}) {
    const requested = config && typeof config === 'object' ? config : {};
    // Keep the base constructor's listeners: its pre-step also carries the
    // model-switch check, and its request-finish / overflow path carries
    // recovery. Both are virtual calls back into this subclass. Ordinary
    // pressure is filtered below so it never competes with tide's guard.
    super(ctx, { ...requested, auto: requested.auto !== false });
    this.tideReplacement = Object.freeze({
      owner: 'dsh-tide-compact',
      version: VERSION,
      mode: 'preset-service',
      // Honest attribution: the deterministic transaction kernel is still the
      // installed official class inherited above, not a copy pretending to be new.
      transactionCore: `BasicCompactionEngine@${officialVersion}`,
      kernelContract: officialVersion === '0.4.0-rc.1' ? 'rc1-routed-quote' : 'rc5-flat',
      ordinaryPressurePolicy: requested.auto === false ? 'none' : 'tide-host-guard',
      modelSwitchRecovery: requested.auto === false ? 'disabled-by-config' : 'inherited-basic',
      overflowRecovery: requested.auto === false ? 'disabled-by-config' : 'inherited-basic',
    });
  }

  /**
   * Official Basic's auto:true listener calls this virtual method on every
   * normal step (after tide's prepended guard has already compacted or
   * certified the step). While the real Host guard is enabled and not in
   * dry-run, returning null removes that second automatic pressure policy.
   * If the Host plugin is disabled/unloaded/dry-run, delegate to super so the
   * original official policy is fully back in charge; takeover leaves no gap.
   * Context overflow always preserves its inherited one-shot recovery.
   */
  async compactIfNeeded(agent, trigger, signal) {
    if (trigger === 'pressure') return tideHostOwnsPressure() ? null : await super.compactIfNeeded(agent, trigger, signal);
    if (trigger === 'context-overflow') return await super.compactIfNeeded(agent, trigger, signal);
    return null;
  }
}

export const TIDE_ENGINE_MODULE = officialEntry;
export default TideCompactionEngine;
