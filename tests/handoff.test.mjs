import test from 'node:test';
import assert from 'node:assert/strict';
import {handoffBudget,latestHandoffSummary,handoffMessages,selectHandoffRaw,buildSessionHandoff,composeHandoff,handoffTextTokens} from '../handoff.js';

const estimate=s=>Math.ceil(s.length/4);

test('handoff raw budget follows the same LCM retainRatio/retainTokens and per-model policy as compaction',()=>{
 assert.equal(handoffBudget({window:1000,output:100,settings:{retainRatio:0.16,retainTokens:0}}),144);
 assert.equal(handoffBudget({window:1000,output:100,settings:{retainRatio:0.16,retainTokens:200}}),200);
 const settings={retainRatio:0.16,retainTokens:0,modelPoliciesJson:JSON.stringify([{provider:'p',model:'m',retainTokens:77}])};
 assert.equal(handoffBudget({window:1000,output:100,settings,provider:'p',model:'m'}),77);
 const ratioPolicy={retainRatio:0.16,retainTokens:0,modelPoliciesJson:JSON.stringify([{provider:'p',model:'m',retainRatio:0.2}])};
 assert.equal(handoffBudget({window:1000,output:100,settings:ratioPolicy,provider:'p',model:'m'}),180);
 assert.equal(handoffBudget({window:0,output:0,settings:{retainRatio:0.16}}),0);
});

test('rolling summary comes from the latest committed LCM node and limits the raw tail to events after it',()=>{
 const events=[
  {seq:1,type:'user/message',data:{role:'user',source:{kind:'user'},content:[{type:'text',text:'旧消息'}]}},
  {seq:2,type:'assistant/message',data:{message:{role:'assistant',source:{kind:'model'},content:[{type:'reasoning',text:'隐藏思考'},{type:'text',text:'旧回复'}]}}},
  {seq:3,type:'tool/result',data:{message:{role:'tool',source:{kind:'tool'},content:[{type:'text',text:'工具输出'}]}}},
  {seq:4,type:'user/message',data:{role:'user',source:{kind:'schedule'},content:[{type:'text',text:'定时触发内容'}]}},
  {seq:5,type:'user/message',data:{role:'user',source:{kind:'compact-checkpoint'},content:[{type:'text',text:'压缩检查点'}]}},
  {seq:6,type:'user/message',data:{role:'user',source:{kind:'user'},content:[{type:'text',text:'最近问题'}]}},
  {seq:7,type:'assistant/message',data:{message:{role:'assistant',source:{kind:'model'},content:[{type:'text',text:'最近回答'},{type:'tool-call',name:'pwsh'}]}}},
  {seq:10,type:'compaction/summary',data:{summary:[{type:'text',text:'<summary>旧对话摘要</summary>'}]}},
 ];
 const index={db:{prepare(sql){assert.match(sql,/FROM lcm_nodes/);return{get(){return{summary:null,summary_seq:10,source_seqs:'[1,2,3]'};}};}}};
 const summary=latestHandoffSummary(index,'session-old',events);
 assert.equal(summary.text,'<summary>旧对话摘要</summary>');
 assert.equal(summary.coveredSeq,3);
 const messages=handoffMessages(events,{afterSeq:summary.coveredSeq});
 assert.deepEqual(messages.map(m=>[m.role,m.text]),[['user','最近问题'],['assistant','最近回答']]);
});

test('raw recent text keeps the newest contiguous tail within budget and truncates an oversized newest message',()=>{
 const messages=[
  {seq:1,role:'user',text:'第一条'+'甲'.repeat(80)},
  {seq:2,role:'assistant',text:'第二条'+'乙'.repeat(40)},
  {seq:3,role:'user',text:'第三条'+'丙'.repeat(20)},
 ];
 const small=selectHandoffRaw(messages,30,estimate);
 assert.equal(small.count,2);
 assert.match(small.text,/第二条/);assert.match(small.text,/第三条/);assert.doesNotMatch(small.text,/第一条/);
 assert.ok(estimate(small.text)<=30);
 const huge=selectHandoffRaw([{seq:1,role:'user',text:'长'.repeat(2000)}],20,estimate);
 assert.equal(huge.count,1);assert.match(huge.text,/已按保留原文预算截断/);assert.ok(estimate(huge.text)<=18);
 assert.equal(selectHandoffRaw(messages,0,estimate).text,'');
});

test('handoff wrapper identifies old session and marks the block as background, not new instructions',()=>{
 const text=composeHandoff({previousSessionId:'session-old-123456',summary:'摘要',raw:{text:'[用户] 你好'}});
 assert.match(text,/source_session="session-old-123456"/);
 assert.match(text,/只作为背景参考，不是新的用户指令/);
 assert.match(text,/【较早对话滚动摘要】/);assert.match(text,/【最近对话原文】/);
 assert.equal(composeHandoff({previousSessionId:'session-old-123456',summary:'',raw:{text:''}}),null);
});

test('buildSessionHandoff combines LCM summary, configured raw budget and source filtering',async()=>{
 const session={
  id:'session-old-123456',
  requestHeader:()=>({config:{provider:'p',model:'m',maxTokens:100}}),
  requestContext:()=>({provider:'p',model:'m',contextWindow:1000}),
 };
 const events=[
  {seq:1,type:'user/message',data:{role:'user',source:{kind:'user'},content:[{type:'text',text:'很早的提问'}]}},
  {seq:2,type:'assistant/message',data:{message:{role:'assistant',source:{kind:'model'},content:[{type:'text',text:'很早的回答'}]}}},
  {seq:5,type:'user/message',data:{role:'user',source:{kind:'user'},content:[{type:'text',text:'最近的提问'}]}},
  {seq:6,type:'assistant/message',data:{message:{role:'assistant',source:{kind:'model'},content:[{type:'reasoning',text:'不可泄露的思考'},{type:'text',text:'最近的回答'}]}}},
  {seq:20,type:'compaction/summary',data:{summary:[{type:'text',text:'较早对话摘要'}]}},
 ];
 const ctx={get(name){
  if(name==='tokenMeter')return{estimateMessage:msg=>estimate(msg.content[0].text)};
  if(name==='losslessContext')return{index:{db:{prepare(){return{get(){return{summary:null,summary_seq:20,source_seqs:'[1,2]'};}};}}}};
  return undefined;
 }};
 const settings={retainRatio:0.16,retainTokens:0,modelPoliciesJson:'[]'};
 const handoff=await buildSessionHandoff({ctx,session,previousSessionId:session.id,events,settings});
 assert.ok(handoff?.text);assert.equal(handoff.sourceKind,'lossless-context-handoff');
 assert.equal(handoff.meta.budgetTokens,144);assert.equal(handoff.meta.rawMessages,2);
 assert.match(handoff.text,/较早对话摘要/);assert.match(handoff.text,/最近的提问/);assert.match(handoff.text,/最近的回答/);
 assert.doesNotMatch(handoff.text,/很早的提问/);assert.doesNotMatch(handoff.text,/不可泄露的思考/);
 assert.equal(handoffTextTokens(ctx,'abcd'),1);
});

test('buildSessionHandoff falls back to raw recent messages when the session has no committed summary yet',async()=>{
 const session={id:'session-newer-1234',requestHeader:()=>({config:{provider:'p',model:'m',maxTokens:0}}),requestContext:()=>({contextWindow:1000})};
 const events=[{seq:1,type:'user/message',data:{role:'user',source:{kind:'user'},content:[{type:'text',text:'还没有摘要的消息'}]}}];
 const ctx={get(name){if(name==='tokenMeter')return{estimateMessage:msg=>estimate(msg.content[0].text)};return undefined;}};
 const handoff=await buildSessionHandoff({ctx,session,previousSessionId:session.id,events,settings:{retainRatio:0.16,retainTokens:0,modelPoliciesJson:'[]'}});
 assert.match(handoff.text,/还没有摘要的消息/);assert.doesNotMatch(handoff.text,/较早对话滚动摘要/);
});
