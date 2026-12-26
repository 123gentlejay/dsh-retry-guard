// Offline integration: actual Cordis waterfall and DSH executor, in-memory
// session, deterministic jitter and virtual timers. Run in a dedicated process.
const assert = require('node:assert/strict');
const root = process.env.DSH_INSTALL_DIR;
if (!root) throw Error('Set DSH_INSTALL_DIR to the installed @deepseek-ai/dsh package');
const load = id => require(require.resolve(`@deepseek-ai/${id}`, {paths:[root]}));
const {Context} = load('cordis');
const {agentEvents} = load('dsh-agent');
const retry = load('dsh-llm-retry');
const guard = require('../index.js');
const policy = {
  mode:'normal', maxRetries:10, initialDelayMs:1000, maxDelayMs:21600000,
  jitterRatio:0.2, retryableCodes:['EMPTY_RESPONSE','INVALID_TOOL_ARGUMENTS',
    'RATE_LIMIT','SERVER','TIMEOUT','TRANSPORT'],
};

async function run(config, failures, cancelAt = 0) {
  const bus = new Context();
  const controller = new AbortController();
  const events = [], waits = [], actions = [];
  let projection, state;
  const session = {
    get seq() { return events.length; },
    async readEvents(start,end) { return events.slice(start,end); },
    append(type,data) {
      const event = {type, data:structuredClone(data), seq:events.length};
      events.push(event);
      state = projection.apply(state,event);
      bus.emit('session/event',session,event);
      return event;
    },
  };
  const dispatch = agentEvents(bus, {session}, {});
  await retry.apply({on:bus.on.bind(bus), effect:bus.effect.bind(bus), fiber:bus.fiber,
    sessionProjections:{async register(def) {
      projection = def;
      state = def.init();
      return {stateOf:()=>state};
    }},
  }, {}, {random:()=>0.5});
  if (config) guard.apply(bus,config);
  const timer = global.setTimeout;
  try {
    global.setTimeout = (callback,ms) => {
      waits.push(ms / 1000);
      queueMicrotask(waits.length === cancelAt ? ()=>controller.abort() : callback);
      return 0;
    };
    const step = {turn:1, step:1};
    session.append('step/start',step);
    for (const fields of failures) {
      session.append('assistant/attempt', {...step,stream:[]});
      const failure = Object.freeze({code:'TRANSPORT',message:'codex API request failed',...fields});
      const result = await dispatch.waterfall('agent/request-error', {
        ...step, provider:'codex', retryPolicy:policy, failure, signal:controller.signal,
      }, async()=>undefined);
      actions.push(result?.kind);
    }
    const scheduled = events.filter(e=>e.type==='llm/retry');
    assert.equal(new Set(scheduled.map(e=>e.data.retryId)).size,1);
    assert.equal(scheduled.length,waits.length);
    assert.equal(events.filter(e=>e.type==='llm/retry-started').length,waits.length - Number(controller.signal.aborted));
    return {waits,actions};
  } finally {
    global.setTimeout = timer;
    await bus.fiber.dispose();
  }
}

async function check() {
  const fs = require('node:fs');
  const path = require('node:path');
  process.env.LOCALAPPDATA = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'guard-host-'));
  const proxy = {code:'SERVER',status:502,providerRetryAfterMs:60000,
    message:'acp-proxy failure: proxy-reset ECONNRESET chatgpt.com'};
  const circuit = {...proxy,status:503,message:'acp-proxy failure: proxy-reset chatgpt.com (circuit open, next probe +60s)'};
  const incident = [proxy,circuit,proxy,circuit,proxy,{},proxy,circuit,proxy,proxy,proxy];
  const traced = await run({diagnostics:true,maxLocalDelayMs:20000},incident);
  assert.deepEqual(traced,await run({maxLocalDelayMs:20000},incident));
  assert.deepEqual(traced.waits,[60,60,60,60,60,20,60,60,60,60]);
  const rows = fs.readFileSync(path.join(process.env.LOCALAPPDATA,'dsh-retry-guard','events.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows.map(r=>r.failures),[1,1,2,2,3,4,5,5,6,7]);
  console.log('PASS: ACP counts, preserved hints, diagnostics on/off parity, no terminal record');
  const chain = Array(11).fill({});
  const baseline = await run(null,chain);
  const guarded = await run({},chain);
  assert.deepEqual(baseline.waits,[1,2,4,8,16,32,64,128,256,512]);
  assert.deepEqual(guarded.waits,[1,2,4,8,10,10,10,10,10,10]);
  assert.deepEqual(guarded.actions,[...Array(10).fill('retry'),undefined]);
  assert.deepEqual(guarded.actions,baseline.actions);
  const mixed = await run({maxLocalDelayMs:20000}, [
    {},{},{},{},{message:'Pool member unavailable under account preferences'},
    {message:'cooling down'}, {status:429,code:'RATE_LIMIT',providerRetryAfterMs:87000},
    {providerRetryAfterMs:33000}, {code:'SERVER',status:503}, {}, {},
  ]);
  assert.deepEqual(mixed.waits,[1,2,4,8,16,32,87,33,256,20]);
  assert.deepEqual(mixed.actions,baseline.actions);
  assert.deepEqual((await run({},[{}],1)).actions,[undefined]);
  const cancelled = await run({},chain.slice(0,5),5);
  assert.deepEqual(cancelled.waits,[1,2,4,8,10]);
  assert.deepEqual(cancelled.actions,['retry','retry','retry','retry',undefined]);
  console.log('PASS: native',baseline.waits,'guarded',guarded.waits,'mixed',mixed.waits,'and cancellation');
}
check().catch(error=>{ console.error(error); process.exitCode = 1; });
