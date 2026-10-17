import {DomainError} from '../src/domain/validation.ts';

/** Whether a write was rejected before execution or may already have committed. */
export class SheetsError extends DomainError {
 readonly outcome: 'not_committed' | 'unknown';
 constructor(code:string,message:string,outcome:'not_committed'|'unknown') {
  super(code,message,503);this.outcome=outcome;
 }
}
export function rejectedWrite(error:unknown):boolean {
 return error instanceof SheetsError && error.outcome==='not_committed';
}
