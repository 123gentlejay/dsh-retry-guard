import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,writeFile,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {apply} from '../index.js';

const cause='acp-proxy failure: connect-timeout UND_ERR_CONNECT_TIMEOUT chatgpt.com';
const open='acp-proxy failure: connect-timeout chatgpt.com (circuit open, next probe +60s)';
const wrapped=(error,status=502)=>({code:'SERVER',status,providerRetryAfterMs:60000,
  message:`pool secret: codex API error (HTTP ${status}): ${JSON.stringify({error,detail:cause})}`});
async function fixture(t,config={diagnostics:true}) {
  const root=await mkdtemp(join(tmpdir(),'guard-test-'));
  const old=process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA=root;
  t.after(()=>{if(old===undefined)delete process.env.LOCALAPPDATA;else process.env.LOCALAPPDATA=old});
  let dispose;const handlers={},session={};
  apply({effect:f=>dispose=f(),on:(k,f)=>handlers[k]=f},config);
  const emit=(retry,failure,extra={})=>handlers['session/event']?.(session,{type:'llm/retry',data:{provider:'codex',mode:'normal',retryId:'secret',retry,turn:1,step:1,delayMs:60000,failure,...extra}});
  const dir=join(root,'dsh-retry-guard');
  return {root,dir,emit,dispose,read:async()=> (await readFile(join(dir,'events.jsonl'),'utf8')).trim().split('\n').map(JSON.parse)};
}
test('off by default; reject truthy strings',async t=>{
  const f=await fixture(t,{});f.emit(1,wrapped(cause));await f.dispose();assert.deepEqual(await readdir(f.root),[]);
  assert.throws(()=>apply({effect(){},on(){}},{diagnostics:'false'}),/diagnostics/);
});
test('count only committed failures once, preserve count across circuits, redact fields',async t=>{
  const f=await fixture(t); f.emit(1,wrapped(cause));f.emit(1,wrapped(cause));f.emit(2,wrapped(open,503));
  f.emit(3,{code:'TRANSPORT',message:'ECONNRESET'});f.emit(5,wrapped(cause));f.emit(6,wrapped(cause),{retryId:'another'});
  await f.dispose(); assert.ok((await readdir(f.root)).includes('dsh-retry-guard'));
  const rows=await f.read();assert.deepEqual(rows.map(r=>[r.event,r.failures]),[['proxy',1],['circuit',1],['transport',2],['proxy',1],['proxy',1]]);
  assert.doesNotMatch(JSON.stringify(rows),/secret|another|chatgpt|ECONNRESET/);
});
test('exclude misleading hosts, historical causes, limits, other providers and modes',async t=>{
  const f=await fixture(t);for(const msg of [cause+'.example','other','quota '+cause,open]) f.emit(1,wrapped(msg));
  f.emit(1,wrapped(cause),{provider:'other'});f.emit(1,wrapped(cause),{mode:'other'});
  f.emit(1,wrapped(cause,429));f.emit(1,wrapped(open,503));await f.dispose();
  assert.ok((await readdir(f.root)).length);assert.deepEqual((await f.read()).map(r=>r.failures),[0]);
});
test('rotate oversized logs and tolerate unavailable storage',async t=>{
  const f=await fixture(t);const {mkdir}=await import('node:fs/promises');await mkdir(f.dir);await writeFile(join(f.dir,'events.jsonl'),'x'.repeat(131072));
  f.emit(1,wrapped(cause));await f.dispose();assert.equal((await readdir(f.dir)).length,2);assert.ok((await stat(join(f.dir,'events.jsonl'))).size<512);
  const g=await fixture(t);await writeFile(g.dir,'blocked');g.emit(1,wrapped(cause));await g.dispose();
});
