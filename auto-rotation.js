import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { buildSessionHandoff } from './handoff.js';

const sha=value=>createHash('sha256').update(value).digest('hex');
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const fail=message=>{throw new Error(message);};
const MIB=1024*1024;

export function rotationInput(home,sessionId,eventSeq,settings) {
 let size=0;
 try {
  const root=path.join(home,'sessions');
  for(const folder of fs.readdirSync(root,{withFileTypes:true})){
   if(!folder.isDirectory())continue;
   const file=path.join(root,folder.name,sessionId,'session.v4.jsonl.zstd');
   const stat=fs.statSync(file,{throwIfNoEntry:false});
   if(stat?.isFile())size=Math.max(size,stat.size);
  }
 } catch(error){if(error.code!=='ENOENT')throw error;}
 return {bytes:size,events:eventSeq+1,exceeded:size>=settings.rotationFileMiB*MIB||eventSeq+1>=settings.rotationEventLimit};
}

/** No model output, identity claim or Session pointer can bypass these gates. */
// Label unexpected native failures by stage without exposing exception text.
const rotationStage = (phase, task) => Promise.resolve().then(task).catch(error=>{
 if(error && typeof error==='object' && !error.rotationPhase)error.rotationPhase=phase;
 throw error;
});

export async function rotateWithVerifiedMemory({ctx,session,expectedSeq,settings,signal}){
 signal?.throwIfAborted();
 const core=ctx.get?.('channelCore'),dream=ctx.get?.('memoryDreaming');
 const rotate=core?.rotateTrustedSession??core?.rotateTrustedDM;
 if(typeof rotate!=='function'||core.closed)fail('缺少可验证的渠道会话绑定接口');
 if(!dream?.memory||!dream.configFile?.value.enabled)fail('Dream/长期记忆插件未就绪');
 const conf=dream.configFile.value;
 if(!conf.ownerIdentityId?.trim())fail('请先在 Dream 中设置记忆主人身份');
 if(!conf.autoPromote)fail('请先启用 Dream 已核实候选的自动发布；否则可能丢失长期事实');
 const header=session.header,cwd=header?.cwd,preset=ctx.get?.('agentPresets')?.presetForSession?.(session)??header?.agentPreset??'';
 if(!cwd||header.parentSession||preset!==conf.agentPreset)fail('会话与 Dream 工作区或预设不一致');
 if(conf.workspace?.trim()&&!same(fs.realpathSync(conf.workspace),fs.realpathSync(cwd)))fail('Dream 工作区不匹配');
 const trustedDM=core.trustedMemorySession?.(session.id,conf.ownerIdentityId)===true;
 const trustedGroup=core.sharedGroupMemorySession?.(session.id)===true;
 if(!trustedDM&&!trustedGroup)fail('仅主人身份已核验的私聊或已验证群聊/线程会话允许自动轮转');
 const agent=ctx.get?.('agents')?.get(session.id);
 if(agent&&agent.status!=='idle')fail('旧会话未空闲');
 // DSH exposes inbox.hasPending as a boolean; tolerate callable legacy stubs.
 const inboxPending=agent?.inbox?.hasPending;
 if(typeof inboxPending==='function'?inboxPending.call(agent.inbox):inboxPending)fail('仍有待处理消息');
 const query=ctx.get?.('sessionQuery');
 if(!query)fail('原生会话查询不可用');
 let observedEvents=[];
 const observe=()=>rotationStage('observe',async()=>{
  const obs=await query.observeSession(session.id,{signal});
  try{observedEvents=Array.from(obs.events??[]);return obs.events.at(-1)?.seq??-1;}
  finally{obs[Symbol.dispose]?.();}
 });
 if(await observe()!==expectedSeq)fail('整理前旧会话又收到事件');
 const result=await rotationStage('dream',()=>dream.memory.run(cwd,'dream',{signal,sourceSessionId:session.id,draftOnly:false}));
 signal?.throwIfAborted();
 if(result?.state!=='completed'||result.draftOnly||result.empty)fail('记忆整理未全部通过归档与发布验收，保留原会话');
 // A committed, hashed Dream artifact is checked whenever this run wrote one.
 // A completed run with no new memory and no artifact (staged=promoted=rejected=0) is a valid no-op.
 let artifactHash='';
 const artifact=result.artifacts?.find(x=>x.path==='DREAMS.md');
 if(artifact){
  if(!/^\b[a-f0-9]{64}\b$/i.test(artifact.hash))fail('没有可核验的 Dream 交接文件');
  const file=path.join(fs.realpathSync(cwd),'DREAMS.md'),stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>1048576||sha(fs.readFileSync(file))!==artifact.hash)fail('Dream 交接文件已改变，未切换会话');
  artifactHash=artifact.hash;
 }else if(!(result.staged===0&&result.promoted===0&&result.rejected===0)){
  fail('没有可核验的 Dream 交接文件');
 }
 if(await observe()!==expectedSeq)fail('整理期间旧会话发生了变化，未切换会话');
 let handoff=null,previousTitle='';
 if(settings){
  try{handoff=await rotationStage('handoff',()=>buildSessionHandoff({ctx,session,previousSessionId:session.id,events:observedEvents,settings,signal}));}
  catch(error){
   const code=typeof error?.code==='string'?error.code:(error?.rotationPhase??'handoff-build-failed');
   ctx.get?.('pluginDiagnostics')?.record('dsh-lossless-context','warn','rotation.handoff-build-failed',{code});
  }
 }
 try{previousTitle=ctx.get?.('sessionTitle')?.get?.(session)?.title??'';}catch{}
 const next='session-'+sha(JSON.stringify(['dsh-auto-rotation-v1',session.id])).slice(0,32);
 const existing=(await rotationStage('list',()=>query.listSessions(signal))).find(row=>row.header?.id===next);
 if(!existing)await rotationStage('create',()=>core.controller.create({sessionId:next,cwd,agentPreset:preset},signal));
 signal?.throwIfAborted();
 const rotated=await rotationStage('rebind',()=>rotate.call(core,{previous:session.id,next,ownerIdentityId:conf.ownerIdentityId,cwd,preset,expectedSeq,memoryRunId:result.id,artifactHash,signal}));
 if(rotated?.rotated===true&&previousTitle){
  try{
   const target=ctx.get?.('agents')?.get?.(next),titles=ctx.get?.('sessionTitle');
   if(!target?.session||typeof titles?.rename!=='function'){const error=new Error('会话标题服务或目标会话不可用');error.code='title-target-unavailable';throw error;}
   titles.rename(target.session,previousTitle);
   ctx.get?.('pluginDiagnostics')?.record('dsh-lossless-context','info','rotation.title-inherited',{state:'inherited'});
  }catch(error){
   const raw=typeof error?.code==='string'?error.code:(error?.name??'title-inherit-failed');
   const code=/^[A-Za-z0-9_-]{1,48}$/.test(raw)?raw:'title-inherit-failed';
   ctx.get?.('pluginDiagnostics')?.record('dsh-lossless-context','warn','rotation.title-inherit-failed',{state:'failed',code});
  }
 }
 let handoffOutcome=null;
 if(rotated?.rotated===true&&handoff?.text){
  try{
   const target=ctx.get?.('agents')?.get?.(next);
   if(!target||typeof target.inject!=='function'){
    const error=new Error('交接目标会话尚未就绪');error.code='handoff-target-unavailable';throw error;
   }
   const message=createUserMessage({content:[{type:'text',text:handoff.text}],source:{kind:handoff.sourceKind,form:'recall'}});
   target.inject(message);
   ctx.get?.('pluginDiagnostics')?.record('dsh-lossless-context','info','rotation.handoff-injected',{state:'injected',messages:handoff.meta.rawMessages,summaryChars:handoff.meta.summaryChars,budgetTokens:handoff.meta.budgetTokens,rawTokens:handoff.meta.rawTokens});
   handoffOutcome={ok:true,...handoff.meta};
  }catch(error){
   const code=typeof error?.code==='string'?error.code:(error?.name??'handoff-failed');
   ctx.get?.('pluginDiagnostics')?.record('dsh-lossless-context','warn','rotation.handoff-failed',{state:'failed',code});
   handoffOutcome={ok:false,code};
  }
 }
 let archiveOutcome=null;
 if(rotated?.rotated===true&&rotated.archived===undefined){
  try{
   const workspace=ctx.get?.('workspaceRegistry');
   if(typeof workspace?.archiveSession!=='function'){const error=new Error('工作区注册表不可用');error.code='workspace-unavailable';throw error;}
   await workspace.archiveSession(session.id);
   archiveOutcome={ok:true};
   ctx.get?.('pluginDiagnostics')?.record('dsh-lossless-context','info','rotation.old-session-archived',{state:'archived'});
  }catch(error){
   const raw=typeof error?.code==='string'?error.code:(error?.name??'archive-failed');
   const code=/^[A-Za-z0-9_-]{1,64}$/.test(raw)?raw:'archive-failed';
   archiveOutcome={ok:false,code};
   ctx.get?.('pluginDiagnostics')?.record('dsh-lossless-context','warn','rotation.archive-failed',{state:'failed',code});
  }
 }
 const extra={};
 if(handoffOutcome)extra.handoff=handoffOutcome;
 if(archiveOutcome)extra.archived=archiveOutcome;
 return Object.keys(extra).length?{...rotated,...extra}:rotated;
}

// Persist only fixed diagnostic codes; never log arbitrary exception text.
const ROTATION_CODES = [
  [/缺少可验证的渠道|渠道会话绑定接口/, 'ROTATION_CHANNEL_UNAVAILABLE'],
  [/Dream\/长期记忆插件未就绪|Dream 配置/, 'ROTATION_DREAM_UNAVAILABLE'],
  [/主人身份|主人身份已核验/, 'ROTATION_OWNER_INVALID'],
  [/群聊\/线程来源核验|仅已验证群聊/, 'ROTATION_GROUP_UNTRUSTED'],
  [/自动发布|已核实候选/, 'ROTATION_PROMOTION_DISABLED'],
  [/工作区或预设不一致|工作区不匹配|会话与 Dream/, 'ROTATION_SCOPE_MISMATCH'],
  [/尚未空闲|仍有待处理消息|未空闲/, 'ROTATION_BUSY'],
  [/整理前旧会话又收到事件|整理期间旧会话发生了变化|发生了变化/, 'ROTATION_SOURCE_CHANGED'],
  [/原生会话查询不可用/, 'ROTATION_QUERY_UNAVAILABLE'],
  [/记忆整理未全部通过|交接运行没有通过/, 'ROTATION_MEMORY_INCOMPLETE'],
  [/可核验的 Dream 交接文件|交接文件已改变/, 'ROTATION_ARTIFACT_INVALID'],
  [/定时任务|schedule/i, 'ROTATION_TASKS_INCOMPLETE'],
];
export function rotationDiagnosticCode(error) {
  const code=error?.code;
  if(typeof code==='string' && /^(?:[A-Z][A-Z0-9_]{1,31}|[a-z]+(?:-[a-z]+){0,2})$/.test(code))return code;
  const message=String(error?.message??'');
  for(const [pattern,value] of ROTATION_CODES)if(pattern.test(message))return value;
  return ({observe:'ROTATION_OBSERVE_FAILED',dream:'ROTATION_DREAM_FAILED',list:'ROTATION_LIST_FAILED',create:'ROTATION_CREATE_FAILED',rebind:'ROTATION_REBIND_FAILED'})[error?.rotationPhase]??'ROTATION_UNCLASSIFIED';
}

export function installAutoRotation(ctx,configFile,enabled=()=>true){
 const inflight=new Set(),errors=new Map(),lastEnd=new Map(),abort=new AbortController();
 const stateFile=path.join(ctx.dshHomePath(),'lossless-context','rotation-backoff.json');
 let cooldown={};
 try {const data=JSON.parse(fs.readFileSync(stateFile,'utf8'));if(data&&typeof data==='object'&&!Array.isArray(data))cooldown=data;}catch {}
 const save=()=>{
  try {
   fs.mkdirSync(path.dirname(stateFile),{recursive:true});
   const temp=stateFile+'.'+process.pid+'.tmp';
   fs.writeFileSync(temp,JSON.stringify(cooldown),'utf8');
   fs.renameSync(temp,stateFile);
  }catch(error){ctx.get?.('pluginDiagnostics')?.record('dsh-lossless-context','warn','rotation.backoff-save-failed',{code:error?.code||'unknown'});}
 };
 const classify=error=>{
  const msg=String(error?.message||'');
 if(/缺少可验证|未就绪|主人身份|自动发布|预设不一致|工作区不匹配|会话与 Dream|仅主人身份|群聊\/线程来源核验|仅已验证群聊|原生会话查询不可用/.test(msg))return 'configuration';
  if(/未空闲|待处理消息|发生了变化|又收到事件/.test(msg))return 'busy';
  return 'transient';
 };
 const nextDelay=count=>[180000,600000,1800000][Math.min(count-1,2)];

 const run=(session,seq)=>{
  if(inflight.has(session.id))return;
  const promise=(async()=>{
   const conf=configFile.value;
   if(!enabled()||!conf.enabled||conf.rotationMode!=='auto')return;
   const core=ctx.get?.('channelCore'),dream=ctx.get?.('memoryDreaming');
   // Only current bound channel sessions with verified private-owner or
   // durable group/thread provenance are candidates.
   if(!core?.store?.db?.prepare('SELECT 1 FROM bindings WHERE session_id=? LIMIT 1').get(session.id))return;
   const ownerIdentityId=dream?.configFile?.value?.ownerIdentityId;
   const trustedDM=!!ownerIdentityId&&core.trustedMemorySession?.(session.id,ownerIdentityId)===true;
   const trustedGroup=core.sharedGroupMemorySession?.(session.id)===true;
   if(!trustedDM&&!trustedGroup)return;
   if(!rotationInput(ctx.dshHomePath(),session.id,seq,conf).exceeded)return;
   const prior=cooldown[session.id];
   const dependency=JSON.stringify([conf, dream?.configFile?.value, core?.configFile?.value?.sharedDM]);
   const fingerprint=sha(dependency);
   if(prior?.reason==='configuration'&&prior.fingerprint===fingerprint)return;
   if(prior?.reason==='transient'&&Number.isFinite(prior.nextAt)&&Date.now()<prior.nextAt)return;
   const started=performance.now();
   try{
    await rotateWithVerifiedMemory({ctx,session,expectedSeq:seq,settings:conf,signal:abort.signal});
    delete cooldown[session.id];save();errors.delete(session.id);
    ctx.get('pluginDiagnostics')?.record('dsh-lossless-context','info','rotation.completed',{state:'completed',durationMs:Math.round(performance.now()-started)});
   }catch(error){if(!abort.signal.aborted){
    const reason=classify(error),count=reason==='transient'?(prior?.reason==='transient'?(prior.count??0)+1:1):0;
    const nextAt=reason==='transient'?Date.now()+nextDelay(count):0;
    if(reason!=='busy'){cooldown[session.id]={reason,count,nextAt,fingerprint};save();}
    ctx.get('pluginDiagnostics')?.record('dsh-lossless-context',reason==='busy'?'info':'warn',reason==='busy'?'rotation.skipped':'rotation.failed',{state:reason==='busy'?'skipped':'failed',code:rotationDiagnosticCode(error),durationMs:Math.round(performance.now()-started),count});
    errors.set(session.id,String(error.message||error).slice(0,160));if(errors.size>100)errors.delete(errors.keys().next().value);
   }}
  })().finally(()=>inflight.delete(session.id));
  inflight.add(session.id);
  promise.catch(()=>{});
 };
 const listener=(session,event)=>{
  if(event.type!=='turn/end'||!Number.isSafeInteger(event.seq))return;
  lastEnd.set(session.id,event.seq);
  // Turn/end may be recorded before the Agent reports idle.
  if(ctx.get?.('agents')?.get(session.id)?.status==='idle'){
   lastEnd.delete(session.id);run(session,event.seq);
  }
  if(lastEnd.size>2000)lastEnd.delete(lastEnd.keys().next().value);
 };
 ctx.on('session/event',listener,{global:true});
 ctx.on('agent/status',({agent,status})=>{
  if(status!=='idle'||!agent?.session)return;
  const seq=lastEnd.get(agent.session.id);
  if(seq===undefined)return;
  lastEnd.delete(agent.session.id);run(agent.session,seq);
 },{global:true});
 ctx.effect(()=>()=>{abort.abort();lastEnd.clear();});
 return {status(sessionId){return{busy:inflight.has(sessionId),reason:errors.get(sessionId)||'',backoff:cooldown[sessionId]??null};},summary(){const active=Object.values(cooldown).filter(x=>x.reason==='transient'&&x.nextAt>Date.now());return{busy:inflight.size,latestError:[...errors.values()].at(-1)||'',cooldownCount:active.length,nearestRetryAt:active.length?Math.min(...active.map(x=>x.nextAt)):null,configurationBlocked:Object.values(cooldown).filter(x=>x.reason==='configuration').length};},close(){abort.abort();}};
}
