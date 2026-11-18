import {AsyncLocalStorage} from 'node:async_hooks';
import {types} from 'node:util';
import {transactionFailure} from './postgres-failed-transaction.ts';

// Local Demo transaction guard. It does not fence PostgreSQL or detect work
// which starts and settles entirely while an open scope is idle.
type Token={childActive:boolean};
type Scope={open:boolean;active?:Token;parent?:Scope;parentToken?:Token};
type Context={scope:Scope;token?:Token};

function mayReference(value:unknown,target:unknown):boolean {
 const seen=new Set<unknown>(),stack=[value];let queued=1;
 const add=(item:unknown):boolean=>{if(++queued>10000)return false;stack.push(item);return true;};
 while(stack.length){
  const item=stack.pop();if(Object.is(item,target))return true;
  if(item===null||(typeof item!=='object'&&typeof item!=='function')||seen.has(item))continue;
  seen.add(item);
  try{
   // Opaque containers and proxies are omitted rather than inspected.
   if(types.isProxy(item)||types.isMap(item)||types.isSet(item)||types.isWeakMap(item)||types.isWeakSet(item)||types.isPromise(item))return true;
   if(!add(Object.getPrototypeOf(item)))return true;
   for(const key of Reflect.ownKeys(item)){
    const descriptor=Object.getOwnPropertyDescriptor(item,key);
    if(!descriptor)continue;
    if('value' in descriptor){if(!add(descriptor.value))return true;}
    else if(!add(descriptor.get)||!add(descriptor.set))return true;
   }
  }catch{return true;}
 }
 return false;
}

export class DemoKpiTransactionScope {
 private readonly storage=new AsyncLocalStorage<Context>();
 private readonly diagnostics:unknown[]=[];
 private poison?:Error;
 private rootStarted=false;

 get poisoned():boolean{return this.poison!==undefined;}
 get error():Error{if(!this.poison)throw Error('Demo KPI scope is not poisoned.');return this.poison;}

 private fail(...errors:unknown[]):Error{
  if(!this.poison)this.poison=transactionFailure('Demo KPI transaction scope failed.',this.diagnostics);
  for(const error of errors)if(!mayReference(error,this.poison)&&!mayReference(error,this.diagnostics))this.diagnostics.push(error);
  return this.poison;
 }
 private observe<T>(promise:Promise<T>):Promise<T>{void promise.catch(()=>{});return promise;}
 private rejected<T>(error:unknown):Promise<T>{return this.observe(Promise.reject<T>(error));}
 private usable(scope:Scope):boolean{
  if(!scope.open)return false;
  if(!scope.parent)return true;
  return !!scope.parentToken&&scope.parentToken.childActive&&scope.parent.active===scope.parentToken&&this.usable(scope.parent);
 }
 private current():Context{
  if(this.poison)throw this.poison;
  const context=this.storage.getStore();
  if(!context||!this.usable(context.scope))throw Error('Demo KPI transaction scope is closed.');
  return context;
 }
 assertActive():void{
  const context=this.current();
  if(!context.token||context.scope.active!==context.token)throw this.fail(Error('Demo KPI operation context is no longer active.'));
 }
 private scoped<T>(scope:Scope,work:()=>Promise<T>):Promise<T>{
  let started:Promise<T>;
  try{started=Promise.resolve(this.storage.run({scope},work));}
  catch(error){started=Promise.reject(error);}
  const result=started.then(value=>{
   scope.open=false;
   if(scope.active)this.fail(Error('Demo KPI scope closed with pending work.'));
   if(this.poison)throw this.poison;
   return value;
  },error=>{
   scope.open=false;
   if(scope.active)this.fail(Error('Demo KPI scope closed with pending work.'),error);
   else if(this.poison)this.fail(error);
   if(this.poison)throw this.poison;
   throw error;
  });
  return this.observe(result);
 }
 runRoot<T>(work:()=>Promise<T>):Promise<T>{
  if(this.rootStarted)return this.rejected(Error('Demo KPI root scope already started.'));
  this.rootStarted=true;if(this.poison)return this.rejected(this.poison);
  return this.scoped({open:true},work);
 }
 runChild<T>(work:()=>Promise<T>):Promise<T>{
  let parent:Scope,token:Token;
  try{
   const context=this.current();parent=context.scope;
   if(!context.token||parent.active!==context.token)throw Error('Demo KPI child scope requires an active operation.');
   token=context.token;
   if(token.childActive)throw this.fail(Error('Demo KPI child scope overlaps parent work.'));
   token.childActive=true;
  }catch(error){return this.rejected(error);}
  const child=this.scoped({open:true,parent,parentToken:token},work);
  return this.observe(child.then(value=>{token.childActive=false;return value;},error=>{token.childActive=false;throw error;}));
 }
 operation<T>(work:()=>Promise<T>):Promise<T>{
  let scope:Scope;
  try{
   const context=this.current();scope=context.scope;
   if(context.token&&scope.active!==context.token)throw this.fail(Error('Demo KPI operation context is stale.'));
   if(scope.active)throw this.fail(Error('Overlapping Demo KPI operations.'));
  }catch(error){return this.rejected(error);}
  const token:Token={childActive:false};scope.active=token;
  let started:Promise<T>;
  try{started=Promise.resolve(this.storage.run({scope,token},work));}
  catch(error){started=Promise.reject(error);}
  const result=started.then(value=>{
   if(scope.active===token)scope.active=undefined;
   if(token.childActive)this.fail(Error('Demo KPI operation closed with a pending child.'));
   if(this.poison)throw this.poison;
   return value;
  },error=>{
   if(scope.active===token)scope.active=undefined;
   if(token.childActive)this.fail(Error('Demo KPI operation closed with a pending child.'));
   if(this.poison)this.fail(error);
   if(this.poison)throw this.poison;
   throw error;
  });
  return this.observe(result);
 }
}
