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

test('orphaned compaction starts are closed with matching ids and preserved turn ownership',()=>{
 const session=fakeSession([
  {type:'compaction/start',data:{compactionId:'old',turn:null}},
  {type:'compaction/end',data:{compactionId:'old',turn:null}},
  {type:'compaction/start',data:{compactionId:'a',turn:null}},
  {type:'compaction/start',data:{compactionId:'b',sourceCommandId:'cmd-1',turn:3}},
 ]);
 assert.deepEqual(orphanedCompactions(session).map(row=>row.compactionId),['a','b']);
 assert.equal(recoverOrphanedCompactions(session),2);
 assert.deepEqual(session.events.slice(-2).map(event=>[event.type,event.data]),[
  ['compaction/end',{compactionId:'a',turn:null}],
  ['compaction/end',{compactionId:'b',sourceCommandId:'cmd-1',turn:3}],
 ]);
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
