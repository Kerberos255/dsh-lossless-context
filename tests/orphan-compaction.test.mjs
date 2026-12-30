import test from 'node:test';
import assert from 'node:assert/strict';
import {orphanedCompactions,recoverOrphanedCompactions} from '../agent.js';

function fakeSession(initial){
 const events=initial.map((event,seq)=>({...event,seq}));
 return{
  get seq(){return events.length;},
  eventAt(seq){return events[seq];},
  append(type,data){const event={type,seq:events.length,time:Date.now(),data};events.push(event);return event;},
  events,
 };
}

test('a session/end-seed closes an open compaction without synthesizing an end marker',()=>{
 const session=fakeSession([
  {type:'compaction/start',data:{compactionId:'old',turn:null}},
  {type:'compaction/end',data:{compactionId:'old',turn:null}},
  {type:'compaction/start',data:{compactionId:'a',turn:null}},
  {type:'session/end-seed',data:{}},
  {type:'compaction/start',data:{compactionId:'b',sourceCommandId:'cmd-1',turn:3}},
  {type:'session/end-seed',data:{}},
 ]);
 const before=structuredClone(session.events);
 assert.deepEqual(orphanedCompactions(session),[]);
 assert.equal(recoverOrphanedCompactions(session),0);
 assert.deepEqual(session.events,before);
});

test('a genuinely open compaction is closed with an error end preserving ids and turn ownership',()=>{
 const session=fakeSession([
  {type:'compaction/start',data:{compactionId:'old',turn:null}},
  {type:'session/end-seed',data:{}},
  {type:'compaction/start',data:{compactionId:'open',sourceCommandId:'cmd-1',turn:3}},
 ]);
 assert.deepEqual(orphanedCompactions(session).map(row=>row.compactionId),['open']);
 assert.equal(recoverOrphanedCompactions(session),1);
 const end=session.events.at(-1);
 assert.equal(end.type,'compaction/end');
 assert.equal(end.data.compactionId,'open');
 assert.equal(end.data.sourceCommandId,'cmd-1');
 assert.equal(end.data.turn,3);
 assert.equal(typeof end.data.error,'string');
 assert.ok(end.data.error.length>0);
 assert.deepEqual(orphanedCompactions(session),[]);
 assert.equal(recoverOrphanedCompactions(session),0);
});

test('already closed compactions are never touched',()=>{
 const session=fakeSession([
  {type:'compaction/start',data:{compactionId:'a',turn:null}},
  {type:'compaction/end',data:{compactionId:'a',turn:null}},
 ]);
 const before=structuredClone(session.events);
 assert.equal(recoverOrphanedCompactions(session),0);
 assert.deepEqual(session.events,before);
});
