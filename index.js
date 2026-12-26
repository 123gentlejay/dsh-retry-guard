import {observe} from './diagnostics.js';

export const name = 'gentlejay-retry-guard';
export const inject = ['agents'];

// Exact matches only. The subscription adapter also labels some account
// errors TRANSPORT. Never infer connectivity from that code alone.
const networkMessages = new Set([
  'codex API request failed', // subscription adapter 0.11.1 fetch wrapper
  'ECONNRESET', 'ECONNREFUSED', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH',
]);

function eligible({provider, failure, retryPolicy: p, signal}, cap) {
  return provider === 'codex' && !signal.aborted && p?.mode === 'normal' &&
    failure?.code === 'TRANSPORT' && failure.status == null &&
    failure.providerRetryAfterMs == null && networkMessages.has(failure.message) &&
    Array.isArray(p.retryableCodes) && p.retryableCodes.includes('TRANSPORT') &&
    Number.isSafeInteger(p.maxRetries) && p.maxRetries > 0 &&
    Number.isFinite(p.maxDelayMs) && p.maxDelayMs > cap &&
    Number.isFinite(p.initialDelayMs) && p.initialDelayMs > 0 &&
    Number.isFinite(p.jitterRatio) && p.jitterRatio >= 0 && p.jitterRatio < 1;
}

async function shouldShorten({agent, turn, step, provider, retryPolicy: p}, cap) {
  const {session} = agent;
  const end = session.seq;
  const events = await session.readEvents(Math.max(0, end - 16), end);
  if (session.seq !== end || !Array.isArray(events)) return false;

  // The host keys its retry budget by policy, not by failure code. Changing
  // the policy would accidentally create a new budget on a mixed chain.
  const key = JSON.stringify([p.mode, p.maxRetries, [...p.retryableCodes].sort(),
    p.initialDelayMs, p.maxDelayMs, p.jitterRatio]);
  for (let i = events.length - 1; i >= 0; --i) {
    const {type, data} = events[i];
    if (['step/start', 'step/end', 'turn/start', 'turn/end'].includes(type)) break;
    if (type !== 'llm/retry') continue;
    if (data.provider !== provider || data.policyKey !== key || data.mode !== 'normal' ||
        data.turn !== turn || data.step !== step || !Number.isSafeInteger(data.retry) ||
        data.retry < 1 || data.retry >= p.maxRetries) return false;
    const base = Math.min(p.maxDelayMs, p.initialDelayMs * 2 ** data.retry);
    return base * (1 - p.jitterRatio) >= cap;
  }
  return false;
}

export function apply(ctx, {maxLocalDelayMs: cap = 10000, diagnostics = false} = {}) {
  if (!Number.isInteger(cap) || cap < 10000 || cap > 60000) {
    throw new RangeError('maxLocalDelayMs must be an integer from 10000 to 60000');
  }
  if (typeof diagnostics !== 'boolean') throw new TypeError('diagnostics must be boolean');
  const flush = diagnostics ? observe(ctx, networkMessages) : undefined;
  let active = true;
  ctx.effect(() => () => { active = false; return flush?.(); });
  ctx.on('agent/request-error', async (payload, next) => {
    if (!active || !eligible(payload, cap)) return next();
    const original = payload.failure;
    let shorten;
    try {
      shorten = await shouldShorten(payload, cap);
    } catch {
      // A missing or incompatible history must not interrupt host recovery.
      return next();
    }
    if (!shorten || !active || payload.signal.aborted || payload.failure !== original ||
        !Object.getOwnPropertyDescriptor(payload, 'failure')?.writable) return next();

    // Local timing hint only. DSH records this copy in its retry event.
    payload.failure = {...original, providerRetryAfterMs: cap};
    try {
      return await next();
    } finally {
      payload.failure = original;
    }
  }, {prepend: true});
}
