import {createCipheriv,createDecipheriv,createHash,createHmac,randomBytes} from 'node:crypto';
import {fail} from '../src/domain/validation.ts';

const PREFIX='v1';
const keyBytes=(key:string):Buffer=>{
 if(typeof key!=='string'||key.length<32)fail('CONFIG','INTEGRATION_ENCRYPTION_KEY must contain at least 32 characters.',503);
 return createHash('sha256').update(key,'utf8').digest();
};

export function encryptIntegrationSecret(secret:string,key:string):string{
 if(typeof secret!=='string'||!secret)fail('VALIDATION','Integration secret is required.',400);
 const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',keyBytes(key),iv);
 const ciphertext=Buffer.concat([cipher.update(secret,'utf8'),cipher.final()]),tag=cipher.getAuthTag();
 return [PREFIX,iv.toString('base64url'),tag.toString('base64url'),ciphertext.toString('base64url')].join('.');
}

export function decryptIntegrationSecret(value:string,key:string):string{
 const parts=value.split('.');if(parts.length!==4||parts[0]!==PREFIX)fail('INTEGRATION_SECRET','Stored integration secret is invalid.',503);
 try{
  const iv=Buffer.from(parts[1],'base64url'),tag=Buffer.from(parts[2],'base64url'),ciphertext=Buffer.from(parts[3],'base64url');
  if(iv.length!==12||tag.length!==16)throw Error('invalid secret envelope');
  const decipher=createDecipheriv('aes-256-gcm',keyBytes(key),iv);decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext),decipher.final()]).toString('utf8');
 }catch(error){
  if(error instanceof Error&&error.message.startsWith('CONFIG:'))throw error;
  fail('INTEGRATION_SECRET','Stored integration secret failed authentication.',503);
 }
}

export function signWebhook(body:string,secret:string,timestamp:string):string{
 return 'sha256='+createHmac('sha256',secret).update(`${timestamp}.${body}`,'utf8').digest('hex');
}

export function generateIntegrationSecret():string{return randomBytes(32).toString('base64url');}
