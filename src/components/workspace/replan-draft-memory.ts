import type {ReplanFields} from './replan-source-state';

export type ReplanDraft=Readonly<{fields:ReplanFields;start:string;initialStart:string}>;
type Identity=Readonly<{workspaceId:string;actorId:string;projectId:string}>;
const documents=new WeakMap<Document,Map<string,ReplanDraft>>();
const key=(identity:Identity)=>JSON.stringify([identity.workspaceId,identity.actorId,identity.projectId]);

/** Per-document memory only: no browser storage, cross-tab sharing, or reload guarantee. */
export function readReplanDraft(document:Document,identity:Identity):ReplanDraft|null{
 const draft=documents.get(document)?.get(key(identity));return draft?structuredClone(draft):null;
}
export function saveReplanDraft(document:Document,identity:Identity,draft:ReplanDraft):void{
 let entries=documents.get(document);if(!entries){entries=new Map();documents.set(document,entries);}entries.set(key(identity),structuredClone(draft));
}
export function discardReplanDraft(document:Document,identity:Identity):void{
 documents.get(document)?.delete(key(identity));
}
