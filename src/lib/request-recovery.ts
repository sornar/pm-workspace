import type {Envelope} from '../domain/model.ts';
import {parseEnvelope} from '../domain/validation.ts';

import {createRecoveryJournal,type RecoveryStorage} from './recovery-journal.ts';
export type {RecoveryStorage} from './recovery-journal.ts';
export const recoveryKey=(scope:string,actor:string)=>`pm-request:v1:${encodeURIComponent(scope)}:${encodeURIComponent(actor)}`;
export function readPending(storage:RecoveryStorage,key:string):Envelope|null {
 return createRecoveryJournal(storage,key,parseEnvelope).read();
}
export function persistPending(storage:RecoveryStorage,key:string,envelope:Envelope):void {
 createRecoveryJournal(storage,key,parseEnvelope).persist(envelope);
}
export function clearPending(storage:RecoveryStorage,key:string,id:string):void {
 createRecoveryJournal(storage,key,parseEnvelope).clear(id);
}
