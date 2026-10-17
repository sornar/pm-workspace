import test from 'node:test';
import assert from 'node:assert/strict';
import {isTemplateDraft,isPlanDraft} from '../src/lib/planning-draft.ts';
const task={id:'a',parentId:'',title:'',description:'',role:'Owner',estimatedHours:0,offsetDays:0,durationDays:1,priority:'NORMAL',requiresReview:false,workstream:'MASTER_DATA'};
const template={title:'',description:'',teamId:'MASTER_ORDER_ALLOCATION',workstream:'MASTER_DATA',roles:['Owner'],tasks:[task]};
const plan={title:'',startDate:'',dueDate:'',ownerId:'',roleMembers:{Owner:''},tasks:[{...task,startDate:'',dueDate:''}],allocations:[{taskId:'a',memberId:'',weekStart:'',hours:0}]};
test('draft decoding preserves incomplete but structurally safe Template and Plan edits',()=>{assert.equal(isTemplateDraft(template),true);assert.equal(isPlanDraft(plan),true);});
test('draft decoding rejects malformed nested controls and cyclic task trees',()=>{
 for(const data of [null,{tasks:[]},{...template,tasks:[null]},{...template,tasks:[{...task,role:null}]},{...template,tasks:[{...task,estimatedHours:NaN}]},{...template,tasks:[{...task,parentId:'a'}]},{...template,tasks:[task,task]},{...template,tasks:[{...task,parentId:'missing'}]}])assert.equal(isTemplateDraft(data),false);
 for(const data of [{...plan,roleMembers:null},{...plan,allocations:[null]},{...plan,tasks:[task]},{...plan,allocations:[{...plan.allocations[0],hours:'4'}]},{...plan,overloadReason:42}])assert.equal(isPlanDraft(data),false);
});
