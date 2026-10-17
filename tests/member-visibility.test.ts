import test from 'node:test';
import assert from 'node:assert/strict';
import {operationalMemberGroups} from '../src/domain/member-visibility.ts';

const member=(id:string,name:string,active:boolean,capacity:number|null)=>({id,name,active,defaultWeeklyCapacityHours:capacity});

test('operational member groups separate delivery people from administrative and historical identities',()=>{
 const groups=operationalMemberGroups({
  members:[
   member('delivery','Delivery member',true,40),
   member('owner','Active task owner',true,null),
   member('admin','ADMIN',true,null),
   member('historical','Historical owner',false,null),
   member('unused','Suspended unused',false,null)
  ],
  tasks:[{ownerId:'owner'},{ownerId:'historical'}]
 });
 assert.deepEqual(groups.active.map(row=>row.id),['delivery','owner']);
 assert.deepEqual(groups.historical.map(row=>row.id),['historical']);
 assert.deepEqual(groups.other.map(row=>row.id),['admin','unused']);
});
