import {appendFile, mkdir, rename, stat} from 'node:fs/promises';
import {isAbsolute, join} from 'node:path';
import {homedir} from 'node:os';

function classify(f, networkMessages) {
  if (f?.code === 'TRANSPORT' && f.status == null && networkMessages.has(f.message)) return 'transport';
  if (f?.code !== 'SERVER' || ![502,503].includes(f.status) || typeof f.message !== 'string') return;
  const text = f.message.slice(0, 1200);
  if (/quota|rate.?limit|cooling down|account preferences|overload|unauthorized|forbidden|authentication/i.test(text)) return;
  // Read the primary cause, never a nested history in the detail field.
  const body = /(?:^|codex API error \(HTTP (\d+)\):\s*)\{\s*"error"\s*:\s*"([^"\\\r\n]+)"\s*[,}]/.exec(text);
  if (body?.[1] && Number(body[1]) !== f.status) return;
  const match = /^acp-proxy failure: (?:proxy-reset|connect-timeout|connect-refused|upstream-unreachable) (?:(?:ECONNRESET|UND_ERR_CONNECT_TIMEOUT|ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH) )?chatgpt\.com( \(circuit open, next probe \+\d+s\))?$/.exec(body?.[2] ?? text);
  if (!match) return;
  if (match[1]) return f.status === 503 ? 'circuit' : undefined;
  return 'proxy';
}

export function observe(ctx, networkMessages) {
  const root = process.env.LOCALAPPDATA || homedir();
  if (!isAbsolute(root)) return;
  const dir = join(root, process.env.LOCALAPPDATA ? 'dsh-retry-guard' : '.dsh-retry-guard');
  const file = join(dir, 'events.jsonl');
  const states = new WeakMap();
  let pending = 0, writes = Promise.resolve(), closed = false;
  async function append(line) {
    await mkdir(dir, {recursive:true, mode:0o700});
    const size = await stat(file).then(s => s.size, e => {
      if (e.code !== 'ENOENT') throw e;
      return 0;
    });
    if (size + line.length > 128 * 1024) await rename(file, join(dir,'events.previous.jsonl'));
    await appendFile(file, line, {mode:0o600});
  }
  ctx.on('session/event', (session, {type, data:d}) => {
    if (closed || type !== 'llm/retry' || !session || typeof session !== 'object') return;
    if (d?.provider !== 'codex' || d.mode !== 'normal' || !d.retryId ||
        !Number.isSafeInteger(d.retry) || d.retry < 1) return;
    const event = classify(d.failure, networkMessages);
    if (!event) return;
    const prev = states.get(session);
    const same = prev?.id === d.retryId && prev.turn === d.turn && prev.step === d.step;
    if (same && d.retry <= prev.retry) return;
    const count = same && d.retry === prev.retry + 1 ? prev.failures : 0;
    const failures = count + Number(event !== 'circuit');
    states.set(session, {id:d.retryId, turn:d.turn, step:d.step, retry:d.retry, failures});
    if (pending >= 128) return;
    const delayMs = Number.isFinite(d.delayMs) && d.delayMs >= 0 ? Math.round(d.delayMs) : undefined;
    const line = JSON.stringify({time:Date.now(), event, retry:d.retry, failures, delayMs}) + '\n';
    pending++;
    writes = writes.then(() => append(line)).catch(() => {}).finally(() => { pending--; });
  });
  return () => { closed = true; return writes; };
}
