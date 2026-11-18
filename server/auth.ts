import {projectEvent} from '../src/domain/current-state.ts';
import {createHmac,timingSafeEqual,randomUUID,randomBytes} from 'node:crypto';
import type {State,Member} from '../src/domain/model.ts';import {fail} from '../src/domain/validation.ts';
import {signupStatus} from '../src/domain/registration.ts';
import {accessEnforced,actorScope,workspaceAdmin} from '../src/domain/access.ts';
export interface Identity {sub:string;email:string;email_verified:boolean;hd?:string;nonce?:string;name?:string;}
export interface SessionClaims {kind:'session';uid:string;sub:string;csrf:string;exp:number;}
export const SESSION_SECONDS=72*3600;
export interface ChallengeClaims {kind:'challenge';nonce:string;exp:number;}
export function seal(payload:Record<string,unknown>,secret:string):string{
 if(secret.length<32)fail('CONFIG','SESSION_SECRET ต้องมีอย่างน้อย 32 ตัวอักษร',503);
 const body=Buffer.from(JSON.stringify(payload)).toString('base64url');
 return `${body}.${createHmac('sha256',secret).update(body).digest('base64url')}`;
}
export function sameSecret(a:unknown,b:unknown):boolean{
 if(typeof a!=='string'||typeof b!=='string'||!a||a.length>4096||b.length>4096)return false;
 const aa=Buffer.from(a),bb=Buffer.from(b);return aa.length===bb.length&&timingSafeEqual(aa,bb);
}
export function unseal<T>(token:string,secret:string,kind:string,now=Math.floor(Date.now()/1000)):T{
 try{
  if(typeof token!=='string'||token.length>8192||!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token))throw Error('invalid');
  const [body,signature]=token.split('.');const expected=createHmac('sha256',secret).update(body).digest('base64url');
  if(!sameSecret(signature,expected))throw Error('invalid');
  const payload=JSON.parse(Buffer.from(body,'base64url').toString('utf8'));
  if(!payload||payload.kind!==kind||!Number.isSafeInteger(payload.exp)||payload.exp<=now)throw Error('expired');
  return payload as T;
 }catch{fail('UNAUTHENTICATED','กรุณาเข้าสู่ระบบอีกครั้ง',401);}
}
export function issueChallenge(secret:string){const nonce=randomBytes(24).toString('base64url');const token=seal({kind:'challenge',nonce,exp:Math.floor(Date.now()/1000)+600},secret);return {nonce,token};}
export function issueSession(member:Member,secret:string){
 const claims:SessionClaims={kind:'session',uid:member.id,sub:member.googleSub,csrf:randomBytes(24).toString('base64url'),exp:Math.floor(Date.now()/1000)+SESSION_SECONDS};
 return {token:seal({...claims},secret),claims};
}
/** The official verifier checks Google's signature, issuer, audience and expiry. */
export async function verifyGoogleCredential(credential:string,clientId:string):Promise<Identity>{
 const {OAuth2Client}=await import('google-auth-library');
 try{
  const ticket=await new OAuth2Client(clientId).verifyIdToken({idToken:credential,audience:clientId});
  const p=ticket.getPayload();if(!p?.sub||!p.email)fail('UNAUTHENTICATED','ไม่พบข้อมูลบัญชี Google',401);
  return {sub:p.sub,email:p.email,email_verified:p.email_verified===true,hd:p.hd,name:p.name,nonce:(p as unknown as {nonce?:string}).nonce};
 }catch{fail('UNAUTHENTICATED','ตรวจสอบบัญชี Google ไม่สำเร็จ กรุณาเข้าสู่ระบบใหม่',401);}
}
export function bindIdentity(input:State,identity:Identity,now=new Date().toISOString()):{state:State;result:Member}{
 if(!identity.sub||typeof identity.sub!=='string'||typeof identity.email!=='string')fail('FORBIDDEN','บัญชีนี้ไม่มีสิทธิ์ใช้งาน',403);
 const existing=input.members.find(m=>m.googleSub===identity.sub);
 if(existing){if(!existing.active)fail('FORBIDDEN','บัญชีถูกระงับ',403);return {state:input,result:existing};}
 const email=identity.email.toLowerCase();const allowed=input.members.find(m=>m.email.toLowerCase()===email&&m.active&&!m.googleSub);
 // Automatic email binding only when Google is authoritative for the verified address.
 if(!allowed||!identity.email_verified||!(email.endsWith('@gmail.com')||Boolean(identity.hd)))fail('FORBIDDEN','บัญชีนี้ไม่ได้รับอนุญาต กรุณาติดต่อ PM',403);
 const state=structuredClone(input);const member=state.members.find(m=>m.id===allowed.id)!;member.googleSub=identity.sub;member.version++;
 state.activity.push({id:`evt_${randomUUID()}`,actorId:member.id,action:'BIND_GOOGLE_ACCOUNT',entityId:member.id,detail:'เชื่อมบัญชี Google ที่ได้รับอนุญาต',createdAt:now,requestId:'',requestHash:'',result:{id:member.id,version:member.version},changes:{bound:true}});
 projectEvent(state,state.activity.at(-1)!);return {state,result:member};
}

type GoogleResult={status:'authenticated';member:Member}|{status:'pending'|'rejected'};
export function authenticateGoogle(input:State,identity:Identity,intent:'signin'|'signup',now=new Date().toISOString()):{state:State;result:GoogleResult}{
 if(!identity.sub||typeof identity.sub!=='string'||typeof identity.email!=='string'||!identity.email_verified)
  fail('FORBIDDEN','กรุณาใช้บัญชี Google ที่ยืนยันอีเมลแล้ว',403);
 const existing=input.members.find(m=>m.googleSub===identity.sub);
 if(existing){
  const status=signupStatus(input,existing.id);
  if(!existing.active&&(status==='pending'||status==='rejected'))return {state:input,result:{status}};
  const bound=bindIdentity(input,identity,now);return {state:bound.state,result:{status:'authenticated',member:bound.result}};
 }
 const email=identity.email.trim().toLowerCase();
 if(input.members.some(m=>m.email.toLowerCase()===email)){
  const bound=bindIdentity(input,{...identity,email},now);return {state:bound.state,result:{status:'authenticated',member:bound.result}};
 }
 if(intent==='signin')fail('NOT_REGISTERED','ยังไม่มีสมาชิกสำหรับบัญชีนี้ กรุณาเลือกสมัครสมาชิก',403);
 if(email.length>254||!/^\S+@[^\s@]+\.[^\s@]+$/.test(email)||!(email.endsWith('@gmail.com')||Boolean(identity.hd)))
  fail('FORBIDDEN','ใช้ Gmail หรือ Google Workspace ที่ยืนยันอีเมลแล้วเพื่อสมัคร',403);
 if(!input.members.some(m=>m.active&&(accessEnforced(input)?workspaceAdmin(actorScope(input.access,m)):m.role==='PM')))fail('CONFIG','ยังไม่มี Workspace Admin สำหรับอนุมัติสมาชิก กรุณาติดต่อผู้ดูแล',503);
 const state=structuredClone(input);
 const member:Member={id:`usr_${randomUUID()}`,name:(identity.name?.trim()||email).slice(0,100),email,googleSub:identity.sub,role:'MEMBER',active:false,version:1,createdAt:now,defaultWeeklyCapacityHours:null};
 state.members.push(member);
 state.activity.push({id:`evt_${randomUUID()}`,actorId:member.id,action:'REQUEST_GOOGLE_ACCESS',entityId:member.id,detail:'ส่งคำขอสมัครด้วย Google',createdAt:now,requestId:'',requestHash:'',result:{id:member.id,version:1},changes:{}});
 projectEvent(state,state.activity.at(-1)!);return {state,result:{status:'pending'}};
}
