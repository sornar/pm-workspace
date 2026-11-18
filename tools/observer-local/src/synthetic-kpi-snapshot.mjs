import {createHash} from 'node:crypto';

/**
 * Diagnostic-only observation of this candidate's local DemoKpiStore layout.
 * It is not a protected or exhaustive observer of a real datastore.
 */
export function fingerprintSyntheticKpiStore(store){
 if(!store||typeof store!=='object')throw Error('Invalid synthetic store');
 const copy={};
 for(const key of ['rows','docs','receipts','audit']){
  const descriptor=Object.getOwnPropertyDescriptor(store,key);
  if(!descriptor||!Object.hasOwn(descriptor,'value'))throw Error('Synthetic store layout unavailable');
  copy[key]=structuredClone(descriptor.value);
 }
 if(!Array.isArray(copy.rows)||!Array.isArray(copy.audit)||!copy.docs||typeof copy.docs!=='object'||Array.isArray(copy.docs)||
  !copy.receipts||typeof copy.receipts!=='object'||Array.isArray(copy.receipts))throw Error('Invalid synthetic store layout');
 return createHash('sha256').update(JSON.stringify(copy)).digest('hex');
}
