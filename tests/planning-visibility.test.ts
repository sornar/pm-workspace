import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,envelope,NOW} from './fixtures.ts';
import {applyCommand,publicData} from '../src/domain/engine.ts';
import {hiddenPlanningIds} from '../src/domain/planning-visibility.ts';
import {memoryActivityPage} from '../server/activity-query.ts';

test('unpublished templates remain private in both workspace and paginated activity',()=>{
 const state=applyCommand(fixture(),'pm',envelope({type:'PROPOSE_DEFAULT_TEMPLATES'}),NOW).state;
 const visible=publicData(state,false,undefined,'bob');
 assert.equal(visible.planning?.templates.length,0);
 const hidden=hiddenPlanningIds(state,'bob',false);
 assert.ok(hidden.length>0);
 assert.ok(visible.activity.every(event=>!hidden.includes(event.entityId)));
 const result=memoryActivityPage(state,{actor:'',action:'',entity:'',search:'',since:'',offset:0,limit:50,hidden,matchingIds:[]});
 assert.equal(result.total,0);
 assert.ok(publicData(state,true,undefined,'pm').planning!.templates.length>0);
});
