import type {State} from './model.ts';
import {emptyFteState} from './fte-model.ts';

/** Deterministic compatibility upgrade only. Never invent business history. */
export function upgradeLegacyState(value:unknown):State {
 if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Invalid state');
 const state=structuredClone(value) as State;
 if(Array.isArray(state.members))for(const member of state.members)if(member.defaultWeeklyCapacityHours===undefined)member.defaultWeeklyCapacityHours=null;
 if(Array.isArray(state.tasks))for(const task of state.tasks){if(task.workType===undefined)task.workType=task.projectId?'PROJECT':'BAU';if(task.estimatedHours===undefined)task.estimatedHours=null;if(task.plannedStartDate===undefined)task.plannedStartDate='';}
 if(state.fte===undefined)state.fte=emptyFteState();
 return state;
}
