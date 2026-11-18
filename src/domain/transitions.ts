import type {Role,Status} from './model.ts';
const transitions:Record<Status,readonly Status[]>={
 NOT_STARTED:['NOT_STARTED','IN_PROGRESS','BLOCKED','IN_REVIEW','DONE','CANCELLED'],
 IN_PROGRESS:['NOT_STARTED','IN_PROGRESS','BLOCKED','IN_REVIEW','DONE','CANCELLED'],
 BLOCKED:['NOT_STARTED','IN_PROGRESS','BLOCKED','IN_REVIEW','DONE','CANCELLED'],
 IN_REVIEW:['NOT_STARTED','IN_PROGRESS','BLOCKED','IN_REVIEW','DONE','CANCELLED'],
 DONE:['NOT_STARTED','IN_PROGRESS'],CANCELLED:['NOT_STARTED','IN_PROGRESS'],
};
export function canTransition(from:Status,to:Status,requiresReview:boolean,role:Role):boolean {
 return transitions[from].includes(to)&&!(to==='DONE'&&requiresReview)&&!(to==='IN_REVIEW'&&!requiresReview)&&!(to==='CANCELLED'&&requiresReview&&role!=='PM');
}
export function linkedTaskIds(links:readonly {active:boolean;sourceId:string;targetId:string}[],id:string):string[]{
 return links.filter(l=>l.active&&(l.sourceId===id||l.targetId===id)).map(l=>l.sourceId===id?l.targetId:l.sourceId).sort();
}
