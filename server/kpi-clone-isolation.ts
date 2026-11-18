import {types} from 'node:util';

const typedBuffer=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype),'buffer')!.get!;
const dataViewBuffer=Object.getOwnPropertyDescriptor(DataView.prototype,'buffer')!.get!;

// Call only on a fresh structuredClone, before exposing or storing it.
export function assertKpiCloneIsolated(root:unknown):void {
 const seen=new Set<object>(),stack:unknown[]=[root];
 while(stack.length){
  const value=stack.pop();
  if(value===null||(typeof value!=='object'&&typeof value!=='function'))continue;
  if(typeof value==='function')throw new TypeError('Unsupported KPI clone type.');
  if(seen.has(value))continue;
  seen.add(value);
  if(types.isSharedArrayBuffer(value))throw new TypeError('KPI shared memory is not supported.');
  if(ArrayBuffer.isView(value)){
   const buffer=(types.isDataView(value)?dataViewBuffer:typedBuffer).call(value);
   if(types.isSharedArrayBuffer(buffer))throw new TypeError('KPI shared memory is not supported.');
   continue;
  }
  if(types.isAnyArrayBuffer(value))continue;
  if(types.isMap(value))Map.prototype.forEach.call(value,(v:unknown,k:unknown)=>{stack.push(k,v);});
  else if(types.isSet(value))Set.prototype.forEach.call(value,(v:unknown)=>{stack.push(v);});
  else {
   const proto=Object.getPrototypeOf(value);
   if(proto!==Object.prototype&&proto!==Array.prototype&&proto!==null&&
      !types.isDate(value)&&!types.isRegExp(value)&&!types.isNativeError(value)&&!types.isBoxedPrimitive(value))
    throw new TypeError('Unsupported KPI clone type.');
  }
  for(const key of Reflect.ownKeys(value)){
   const descriptor=Object.getOwnPropertyDescriptor(value,key);
   // Node gives freshly cloned Errors a lazy stack accessor; their cause is data.
   if(descriptor&&!('value' in descriptor)&&types.isNativeError(value)&&key==='stack')continue;
   if(!descriptor||!('value' in descriptor))throw new TypeError('Unsupported KPI clone property.');
   stack.push(descriptor.value);
  }
 }
}
