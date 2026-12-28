import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {rotationInput,rotateWithVerifiedMemory} from '../auto-rotation.js';

const sha=s=>createHash('sha256').update(s).digest('hex');
function harness(overrides={}){
 const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'lcm-automatic-'));
 const session={id:'session-aaaaaaaaaaaa',header:{id:'session-aaaaaaaaaaaa',cwd,agentPreset:'agent'},
  requestHeader:()=>({config:{provider:'p',model:'m',maxTokens:100}}),requestContext:()=>({contextWindow:1000})};
 let seq=100,created=0,switched=0,calls=0;
 const injected=[],renamed=[],archived=[];
 const memorySettings={enabled:true,autoPromote:true,ownerIdentityId:'owner',agentPreset:'agent',workspace:''};
 let usedSessionApi=0;
 const core={closed:false,
  trustedMemorySession:()=>overrides.dmTrusted??true,
  sharedGroupMemorySession:()=>overrides.groupTrusted??false,
  controller:{async create(req){created++;assert.equal(req.cwd,cwd);assert.equal(req.agentPreset,'agent');}},
  async rotateTrustedDM(req){switched++;assert.equal(req.expectedSeq,100);assert.equal(req.memoryRunId,'memory-run-1234');if(req.artifactHash)assert.match(req.artifactHash,/^[a-f0-9]{64}$/);return{rotated:true,bindings:2,...req};},
  async rotateTrustedSession(req){usedSessionApi++;return this.rotateTrustedDM(req);}};
 const dream={configFile:{value:memorySettings},memory:{
  async run(workspace,kind,{sourceSessionId,draftOnly}){
   calls++;assert.equal(workspace,cwd);assert.equal(kind,'dream');assert.equal(sourceSessionId,session.id);assert.equal(draftOnly,false);
   if(overrides.changedDuringRun)seq++;
   const counts=overrides.memoryCounts??{};
   if(overrides.badArtifact)return{state:'completed',staged:1,promoted:0,rejected:0,artifacts:[]};
   const content='verified dream checkpoint\n';fs.writeFileSync(path.join(cwd,'DREAMS.md'),content);
   return{id:'memory-run-1234',state:'completed',staged:counts.staged??0,promoted:counts.promoted??0,rejected:counts.rejected??0,artifacts:overrides.noArtifact?[]:[{path:'DREAMS.md',hash:sha(content)}]};
  }
 }};
 const query={
  async observeSession(sessionId){return{header:{id:sessionId,cwd,agentPreset:'agent'},projections:{values:{agentPreset:'agent'}},events:overrides.events??[{seq}], [Symbol.dispose](){} };},
  async listSessions(){return[];}
 };
  const services={channelCore:core,memoryDreaming:dream,sessionQuery:query,sessionProjections:{stateOf(){return'agent';}},sessionTitle:{get(){return{title:'飞书'};},rename(s,title){renamed.push({sessionId:s.id,title});}},agents:{get(id){return{status:'idle',session:{id},inbox:{hasPending:overrides.inboxPending??false},inject(message){
    if(overrides.failInject){const error=new Error('inject unavailable');error.code='handoff-target-unavailable';throw error;}
    injected.push({id,message});
  }};}}};
  if(overrides.archiveRegistry)services.workspaceRegistry={async archiveSession(id){
    if(overrides.archiveRegistry==='fail'){const error=new Error('active work');error.code='WorkspaceActiveSessionError';throw error;}
    archived.push(id);
  }};
  const ctx={get(name){return services[name];}};
  return{cwd,session,ctx,core,dream,services,injected,renamed,archived,get created(){return created;},get switched(){return switched;},get calls(){return calls;},get usedSessionApi(){return usedSessionApi;},
  close(){fs.rmSync(cwd,{force:true,recursive:true})}};
}
test('threshold requires an actual event or compressed file threshold',()=>{
 const h=harness();
 try{
  const f=path.join(h.cwd,'sessions','x','session-aaaaaaaaaaaa');
  fs.mkdirSync(f,{recursive:true});
  fs.writeFileSync(path.join(f,'session.v4.jsonl.zstd'),Buffer.alloc(1024));
  const config={rotationFileMiB:20,rotationEventLimit:100};
  assert.equal(rotationInput(h.cwd,h.session.id,97,config).exceeded,false);
  assert.equal(rotationInput(h.cwd,h.session.id,99,config).exceeded,true);
 }finally{h.close();}
});
test('verified Dream is committed before creating target and rebinding all aliases',async()=>{
 const h=harness();
 try{
  const result=await rotateWithVerifiedMemory({ctx:h.ctx,session:h.session,expectedSeq:100,signal:new AbortController().signal});
  assert.equal(result.rotated,true);
  assert.equal(h.calls,1);assert.equal(h.created,1);assert.equal(h.switched,1);
  assert.match(result.next,/^session-[a-f0-9]{32}$/);
 }finally{h.close();}
});
test('missing owner identity fails closed without invoking Dream or creating a session',async()=>{
 const h=harness();
 try{
  h.dream.configFile.value.ownerIdentityId='';
  await assert.rejects(rotateWithVerifiedMemory({ctx:h.ctx,session:h.session,expectedSeq:100}),/主人身份/);
  assert.equal(h.calls,0);assert.equal(h.created,0);assert.equal(h.switched,0);
 }finally{h.close();}
});
test('untrusted channel sessions are never rotated',async()=>{
 const h=harness();
 try{
  h.core.trustedMemorySession=()=>false;
  await assert.rejects(rotateWithVerifiedMemory({ctx:h.ctx,session:h.session,expectedSeq:100}),/主人身份/);
  assert.equal(h.calls,0);assert.equal(h.created,0);
 }finally{h.close();}
});
test('incomplete Dream artifacts never cause target creation or switch',async()=>{
 const h=harness({badArtifact:true});
 try{
  await assert.rejects(rotateWithVerifiedMemory({ctx:h.ctx,session:h.session,expectedSeq:100}),/交接文件/);
  assert.equal(h.calls,1);assert.equal(h.created,0);assert.equal(h.switched,0);
 }finally{h.close();}
});
test('new events during Dream stop any switch',async()=>{
 const h=harness({changedDuringRun:true});
 try{
  await assert.rejects(rotateWithVerifiedMemory({ctx:h.ctx,session:h.session,expectedSeq:100}),/发生了变化/);
  assert.equal(h.calls,1);assert.equal(h.created,0);assert.equal(h.switched,0);
 }finally{h.close();}
});

test('rotation diagnostic codes cover known gates without logging raw messages',async()=>{
 const {rotationDiagnosticCode}=await import('../auto-rotation.js');
 assert.equal(rotationDiagnosticCode(new Error('请先启用 Dream 已核实候选的自动发布')),'ROTATION_PROMOTION_DISABLED');
 assert.equal(rotationDiagnosticCode(new Error('仅主人身份已核验的私聊会话允许自动轮转')),'ROTATION_OWNER_INVALID');
 assert.equal(rotationDiagnosticCode(Object.assign(new Error('存在未确认的渠道输入'),{code:'rotation-pending-input'})),'rotation-pending-input');
 assert.equal(rotationDiagnosticCode(new Error('sensitive random text')),'ROTATION_UNCLASSIFIED');
});

test('failed native observation returns a fixed rotation-stage diagnostic',async()=>{
 const h=harness();
 try{
  h.ctx.get('sessionQuery').observeSession=async()=>{throw new Error('runtime failure with sensitive text');};
  let caught;
  try{await rotateWithVerifiedMemory({ctx:h.ctx,session:h.session,expectedSeq:100});}catch(error){caught=error;}
  assert.ok(caught);
  const {rotationDiagnosticCode}=await import('../auto-rotation.js');
  assert.equal(rotationDiagnosticCode(caught),'ROTATION_OBSERVE_FAILED');
  assert.equal(h.calls,0);assert.equal(h.created,0);
 }finally{h.close();}
});

test('native boolean inbox.hasPending=false proceeds through verified Dream',async()=>{
 const h=harness({inboxPending:false});
 try{
  const outcome=await rotateWithVerifiedMemory({ctx:h.ctx,session:h.session,expectedSeq:100});
  assert.equal(outcome.rotated,true);assert.equal(h.calls,1);assert.equal(h.switched,1);
 }finally{h.close();}
});
test('native boolean inbox.hasPending=true stops before Dream or rebind',async()=>{
 const h=harness({inboxPending:true});
 try{
  await assert.rejects(rotateWithVerifiedMemory({ctx:h.ctx,session:h.session,expectedSeq:100}),/待处理消息/);
  assert.equal(h.calls,0);assert.equal(h.created,0);assert.equal(h.switched,0);
 }finally{h.close();}
});

test('legacy callable inbox.hasPending remains compatible',async()=>{
 const h=harness({inboxPending(){return false;}});
 try{
  const result=await rotateWithVerifiedMemory({ctx:h.ctx,session:h.session,expectedSeq:100});
  assert.equal(result.rotated,true);
 }finally{h.close();}
});

test('verified group uses the unified rotation path and still requires a committed Dream handoff',async()=>{
 const h=harness({dmTrusted:true,groupTrusted:true});
 try{
  const result=await rotateWithVerifiedMemory({ctx:h.ctx,session:h.session,expectedSeq:100});
  assert.equal(result.rotated,true);
  assert.equal(h.usedSessionApi,1);
  assert.equal(h.calls,1);assert.equal(h.created,1);assert.equal(h.switched,1);
 }finally{h.close();}
});

test('a session trusted by neither owner-DM nor group verification is never rotated',async()=>{
 const h=harness({dmTrusted:false,groupTrusted:false});
 try{
  await assert.rejects(rotateWithVerifiedMemory({ctx:h.ctx,session:h.session,expectedSeq:100}),/主人身份/);
  assert.equal(h.calls,0);assert.equal(h.created,0);assert.equal(h.switched,0);assert.equal(h.usedSessionApi,0);
 }finally{h.close();}
});

const handoffEvents=[
 {seq:1,type:'user/message',data:{role:'user',source:{kind:'user'},content:[{type:'text',text:'较早的问题'}]}},
 {seq:2,type:'assistant/message',data:{message:{role:'assistant',source:{kind:'model'},content:[{type:'text',text:'较早的回答'}]}}},
 {seq:6,type:'user/message',data:{role:'user',source:{kind:'user'},content:[{type:'text',text:'最近的追问'}]}},
 {seq:7,type:'assistant/message',data:{message:{role:'assistant',source:{kind:'model'},content:[{type:'reasoning',text:'内部思考'},{type:'text',text:'最近的答复'}]}}},
 {seq:20,type:'compaction/summary',data:{summary:[{type:'text',text:'<summary>较早对话滚动摘要</summary>'}]}},
 {seq:100,type:'turn/end',data:{turn:1,reason:{kind:'completed'}}},
];
const handoffSettings={retainRatio:0.16,retainTokens:0,modelPoliciesJson:'[]'};
function addHandoffServices(h){
 h.services.tokenMeter={estimateMessage:message=>Math.ceil(message.content[0].text.length/4)};
 h.services.losslessContext={index:{db:{prepare(){return{get(){return{summary:null,summary_seq:20,source_seqs:'[1,2]'};}};}}}};
}

test('successful rotation injects a bounded, non-waking handoff context into the successor',async()=>{
 const h=harness({events:handoffEvents});
 try{
  addHandoffServices(h);
  const result=await rotateWithVerifiedMemory({ctx:h.ctx,session:h.session,expectedSeq:100,settings:handoffSettings});
  assert.equal(result.rotated,true);assert.equal(result.handoff.ok,true);
  assert.equal(h.injected.length,1);assert.equal(h.injected[0].id,result.next);
  const message=h.injected[0].message;
  assert.equal(message.role,'user');assert.equal(message.source.kind,'lossless-context-handoff');assert.equal(message.source.form,'recall');
  const text=message.content[0].text;
  assert.match(text,/source_session="session-aaaaaaaaaaaa"/);
  assert.match(text,/较早对话滚动摘要/);assert.match(text,/最近的追问/);assert.match(text,/最近的答复/);
  assert.doesNotMatch(text,/较早的问题/);assert.doesNotMatch(text,/内部思考/);
  assert.equal(result.handoff.budgetTokens,144);assert.equal(result.handoff.rawMessages,2);
 }finally{h.close();}
});

test('handoff injection failure is reported but does not roll back an already committed rotation',async()=>{
 const h=harness({events:handoffEvents,failInject:true});
 try{
  addHandoffServices(h);
  const result=await rotateWithVerifiedMemory({ctx:h.ctx,session:h.session,expectedSeq:100,settings:handoffSettings});
  assert.equal(result.rotated,true);assert.equal(result.handoff.ok,false);assert.equal(result.handoff.code,'handoff-target-unavailable');
  assert.equal(h.switched,1);assert.equal(h.injected.length,0);
 }finally{h.close();}
});

test('failed rotation never injects handoff context into the unused successor session',async()=>{
 const h=harness({events:handoffEvents});
 try{
  addHandoffServices(h);
  h.core.rotateTrustedDM=async()=>{throw new Error('模拟切换失败');};
  await assert.rejects(rotateWithVerifiedMemory({ctx:h.ctx,session:h.session,expectedSeq:100,settings:handoffSettings}),/模拟切换失败/);
  assert.equal(h.injected.length,0);
  assert.equal(h.renamed.length,0);
 }finally{h.close();}
});

test('successful rotation inherits the previous session title into the successor',async()=>{
 const h=harness();
 try{
  const result=await rotateWithVerifiedMemory({ctx:h.ctx,session:h.session,expectedSeq:100});
  assert.equal(result.rotated,true);
  assert.deepEqual(h.renamed,[{sessionId:result.next,title:'飞书'}]);
  assert.equal(h.calls,1);assert.equal(h.switched,1);
 }finally{h.close();}
});

test('title inheritance failure is non-fatal and never rolls back the committed rotation',async()=>{
 const h=harness();
 try{
  h.services.sessionTitle.rename=()=>{throw new Error('title store unavailable');};
  const result=await rotateWithVerifiedMemory({ctx:h.ctx,session:h.session,expectedSeq:100});
  assert.equal(result.rotated,true);assert.equal(h.switched,1);
  assert.equal(h.renamed.length,0);
  }finally{h.close();}
});

test('successful DM rotation archives the previous session after the switch',async()=>{
 const h=harness({archiveRegistry:true});
 try{
  const result=await rotateWithVerifiedMemory({ctx:h.ctx,session:h.session,expectedSeq:100});
  assert.equal(result.rotated,true);assert.deepEqual(result.archived,{ok:true});
  assert.deepEqual(h.archived,['session-aaaaaaaaaaaa']);
  assert.equal(h.switched,1);
 }finally{h.close();}
});

test('archive refusal (for example active work) is reported without undoing the rotation',async()=>{
 const h=harness({archiveRegistry:'fail'});
 try{
  const result=await rotateWithVerifiedMemory({ctx:h.ctx,session:h.session,expectedSeq:100});
  assert.equal(result.rotated,true);assert.deepEqual(result.archived,{ok:false,code:'WorkspaceActiveSessionError'});
  assert.equal(h.switched,1);assert.equal(h.archived.length,0);
  }finally{h.close();}
});

test('rotation proceeds when Dream leaves pending or rejected candidates without losing them',async()=>{
 const h=harness({memoryCounts:{staged:1,promoted:0,rejected:2}});
 try{
  const result=await rotateWithVerifiedMemory({ctx:h.ctx,session:h.session,expectedSeq:100});
  assert.equal(result.rotated,true);assert.equal(h.switched,1);assert.equal(h.calls,1);
 }finally{h.close();}
});

test('rotation proceeds when a completed Dream run records no memory change and writes no artifact',async()=>{
 const h=harness({noArtifact:true});
 try{
  const result=await rotateWithVerifiedMemory({ctx:h.ctx,session:h.session,expectedSeq:100});
  assert.equal(result.rotated,true);assert.equal(h.switched,1);assert.equal(h.calls,1);
 }finally{h.close();}
});

test('a zero-artifact Dream run that claims memory changes is still rejected',async()=>{
 const h=harness({noArtifact:true,memoryCounts:{staged:1,promoted:0,rejected:0}});
 try{
  await assert.rejects(rotateWithVerifiedMemory({ctx:h.ctx,session:h.session,expectedSeq:100}),/没有可核验的 Dream 交接文件/);
  assert.equal(h.switched,0);assert.equal(h.created,0);
 }finally{h.close();}
});
