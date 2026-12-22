import assert from 'node:assert/strict';
import test from 'node:test';
import {apply} from '../index.js';

function fixture(config = {}) {
  let listener, dispose;
  apply({
    on(event, fn, options) {
      assert.equal(event, 'agent/request-error');
      assert.equal(options.prepend, true);
      listener = fn;
    },
    effect(init) { dispose = init(); },
  }, config);
  const policy = {mode:'normal', maxRetries:10, initialDelayMs:1000,
    maxDelayMs:21600000, jitterRatio:0.2, retryableCodes:['TRANSPORT','SERVER']};
  const data = {turn:2, step:3, provider:'codex', retry:4, mode:'normal',
    policyKey:'["normal",10,["SERVER","TRANSPORT"],1000,21600000,0.2]'};
  const history = [{type:'llm/retry', data}];
  const session = {seq:25, async readEvents(start,end) {
    if (start !== 9 || end !== 25) throw Error('wrong history window');
    return history;
  }};
  const controller = new AbortController();
  const payload = {agent:{session}, provider:'codex', turn:2, step:3,
    retryPolicy:policy, signal:controller.signal,
    failure:{code:'TRANSPORT', message:'codex API request failed'}};
  async function hint() {
    const original = payload.failure;
    let calls = 0;
    const result = await listener(payload, async () => {
      calls++;
      return payload.failure.providerRetryAfterMs;
    });
    assert.equal(calls, 1);
    assert.equal(payload.failure, original);
    return result;
  }
  return {payload, history, data, session, policy, controller, listener, hint, dispose};
}

test('recognizes only exact transport signals, including the adapter fetch wrapper', async () => {
  for (const message of ['codex API request failed', 'ECONNRESET', 'EAI_AGAIN', 'ENETUNREACH']) {
    const f = fixture();
    f.payload.failure.message = message;
    assert.equal(await f.hint(), 10000, message);
  }
});

test('account errors labeled TRANSPORT and ambiguous text do not qualify', async () => {
  for (const message of ['Pool member unavailable under account preferences','cooling down',
    'ECONNRESET: quota', 'overload','unauthorized','invalid token','403: policy',
    'rate limit','codex API request failed: cooling down','ECONNRESET\nquota','', undefined]) {
    const f = fixture();
    f.payload.failure.message = message;
    assert.equal(await f.hint(), undefined, message);
  }
});

test('explicit hints, all HTTP responses and other error codes remain unchanged', async () => {
  for (const fields of [{status:429},{status:503},{status:403},{status:0},{code:'TIMEOUT'},
    {code:'RATE_LIMIT'},{code:'SERVER'},{providerRetryAfterMs:0},{providerRetryAfterMs:60000}]) {
    const f = fixture();
    Object.assign(f.payload.failure, fields);
    assert.equal(await f.hint(), fields.providerRetryAfterMs);
  }
});

test('does not change other routes, policies, or exhausted retries', async () => {
  for (const change of [f=>f.payload.provider='other', f=>f.policy.mode='always',
    f=>f.payload.retryPolicy=undefined, f=>f.policy.retryableCodes=[], f=>f.data.retry=10,
    f=>f.data.retry=3, f=>f.data.retry=4.1, f=>f.data.step++, f=>f.data.turn++,
    f=>f.data.policyKey='other', f=>f.data.provider='other', f=>f.data.mode='always',
    f=>f.history.push({type:'step/start'}), f=>f.history.push({type:'turn/end'}),
    f=>f.history.length=0, f=>f.controller.abort(), f=>f.dispose(), f=>Object.freeze(f.payload),
    f=>Object.defineProperty(f.payload,'failure',{writable:false}),
    f=>f.session.readEvents=async()=>{throw Error('cannot read');},
    f=>f.session.readEvents=async()=>{f.controller.abort();return f.history;},
    f=>f.session.readEvents=async()=>{f.dispose();return f.history;}]) {
    const f = fixture();
    change(f);
    assert.equal(await f.hint(), undefined, String(change));
  }
});

test('uses the minimum jittered delay, never stretching a shorter wait', async () => {
  const f = fixture({maxLocalDelayMs:15000});
  assert.equal(await f.hint(), undefined);
  f.data.retry = 5;
  assert.equal(await f.hint(), 15000);
  const slow = fixture({maxLocalDelayMs:60000});
  slow.data.retry = 7;
  assert.equal(await slow.hint(), 60000);
  for (const maxLocalDelayMs of [0,9999,60001,'10000',null,Infinity,15000.1]) {
    assert.throws(()=>fixture({maxLocalDelayMs}), /maxLocalDelayMs/);
  }
});

test('restores the failure after a downstream exception without retrying next()', async () => {
  const f = fixture();
  const original = Object.freeze(f.payload.failure);
  let calls = 0;
  await assert.rejects(f.listener(f.payload,async()=>{
    calls++;
    assert.equal(f.payload.failure.providerRetryAfterMs,10000);
    throw Error('downstream');
  }), /downstream/);
  assert.equal(calls, 1);
  assert.equal(f.payload.failure, original);
});
