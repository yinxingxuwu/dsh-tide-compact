// Process-local handshake between the Host-side tide plugin and the isolated
// preset-scoped provider module. They are two Entries of the same package but
// live in different Cordis realms, so neither can inject the other's services.
// A Symbol.for slot is shared across ESM copies in this process and disappears
// with the process; nothing here is persisted or exposed to model input.
const SLOT = Symbol.for('dsh-tide-compact.host-runtime.v080');

export function hostRuntime() {
  const value = globalThis[SLOT];
  return value && typeof value === 'object' ? value : null;
}

/** Called by the Host plugin. Returns an identity-checked disposer. */
export function attachHostRuntime(token) {
  globalThis[SLOT] = token;
  return () => {
    if (globalThis[SLOT] === token) {
      try { delete globalThis[SLOT]; } catch { globalThis[SLOT] = undefined; }
    }
  };
}

/**
 * True only while the real Host guard is active and allowed to mutate. In
 * disabled/dry-run/unloaded states the provider delegates ordinary pressure
 * back to the inherited official policy, so takeover never leaves a gap.
 */
export function tideHostOwnsPressure() {
  const runtime = hostRuntime()?.runtime;
  return runtime?.enabled === true && runtime?.dryRun === false;
}
