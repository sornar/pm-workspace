import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {validatePublicWebhookUrl,assertWebhookResponseAllowed,WEBHOOK_MAX_PAYLOAD_BYTES,WEBHOOK_TIMEOUT_MS,WEBHOOK_REDIRECT_MODE,type DnsResolver} from '../server/webhook-security.ts';
import {encryptIntegrationSecret,decryptIntegrationSecret,signWebhook} from '../server/integration-secrets.ts';
import {httpHarness} from './http-harness.ts';

const resolve=(...addresses:string[]):DnsResolver=>async()=>addresses.map(address=>({address,family:address.includes(':')?6:4}));

test('webhook URL validation permits HTTPS hostnames only after every DNS answer is public',async()=>{
 const url=await validatePublicWebhookUrl('https://hooks.example.com/pm?source=workspace',resolve('93.184.216.34','2606:2800:220:1:248:1893:25c8:1946'));
 assert.equal(url.toString(),'https://hooks.example.com/pm?source=workspace');
 for(const invalid of ['http://hooks.example.com/pm','https://user:pass@hooks.example.com/pm','https://127.0.0.1/pm','https://[::1]/pm'])
  await assert.rejects(()=>validatePublicWebhookUrl(invalid,resolve('93.184.216.34')),/WEBHOOK|VALIDATION/);
});

test('webhook URL validation rejects private, loopback, link-local, multicast and reserved DNS answers',async()=>{
 const blocked=['0.0.0.1','10.0.0.1','100.64.0.1','127.0.0.1','169.254.1.1','172.16.0.1','192.168.1.1','192.0.2.1','198.18.0.1','198.51.100.1','203.0.113.1','224.0.0.1','240.0.0.1','::1','fc00::1','fe80::1','ff02::1','2001:db8::1'];
 for(const address of blocked)await assert.rejects(()=>validatePublicWebhookUrl('https://hooks.example.com/pm',resolve(address)),/WEBHOOK_PRIVATE_ADDRESS/);
 await assert.rejects(()=>validatePublicWebhookUrl('https://hooks.example.com/pm',resolve('93.184.216.34','10.0.0.1')),/WEBHOOK_PRIVATE_ADDRESS/,'one unsafe answer blocks the hostname');
});

test('webhook transport policy is bounded and redirects are rejected',()=>{
 assert.equal(WEBHOOK_REDIRECT_MODE,'manual');
 assert.equal(WEBHOOK_TIMEOUT_MS,5000);
 assert.equal(WEBHOOK_MAX_PAYLOAD_BYTES,65_536);
 for(const status of [301,302,307,308])assert.throws(()=>assertWebhookResponseAllowed(status),/WEBHOOK_REDIRECT/);
 for(const status of [200,204,400,429,500])assert.doesNotThrow(()=>assertWebhookResponseAllowed(status));
});

test('integration secrets use authenticated AES-GCM and reject tampering',()=>{
 const key='test-only-integration-encryption-key-longer-than-32-characters';
 const encrypted=encryptIntegrationSecret('shared-webhook-secret',key);
 assert.match(encrypted,/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
 assert.equal(decryptIntegrationSecret(encrypted,key),'shared-webhook-secret');
 const parts=encrypted.split('.');parts[3]=parts[3].slice(0,-1)+(parts[3].endsWith('A')?'B':'A');
 assert.throws(()=>decryptIntegrationSecret(parts.join('.'),key));
 assert.throws(()=>decryptIntegrationSecret(encrypted,key+'wrong'));
});

test('webhook HMAC signs timestamp dot body with SHA-256',()=>{
 const body='{"id":"evt_1","type":"pm.automation.matched"}',secret='shared-webhook-secret',timestamp='2026-09-19T14:00:00.000Z';
 const expected='sha256='+createHmac('sha256',secret).update(`${timestamp}.${body}`,'utf8').digest('hex');
 assert.equal(signWebhook(body,secret,timestamp),expected);
});

test('endpoint commands keep raw secrets out of durable command state and endpoint reads are PM-only and secret-safe',async()=>{
 const key='test-only-integration-encryption-key-longer-than-32-characters',secret='recipient-shared-webhook-secret';
 const h=await httpHarness({integrationEncryptionKey:key,services:{webhookResolver:resolve('93.184.216.34')}});const pm=h.client(),member=h.client();
 try{
  await pm.login('pm');
  const envelope={requestId:'create-secure-hook',command:{type:'CREATE_INTEGRATION_ENDPOINT',name:'Ops hook',url:'https://hooks.example.com/pm',secretIntentId:'intent_one'}};
  const created=await pm.request('/api/commands','POST',envelope,{'X-Integration-Secret':secret});assert.equal(created.status,200);
  const state=await h.repo.read(),endpoint=state.automation?.endpoints[0];assert.ok(endpoint);assert.equal(decryptIntegrationSecret(endpoint.encryptedSecret,key),secret);
  assert.match(endpoint.id,/^endpoint_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  assert.doesNotMatch(JSON.stringify(state.activity),new RegExp(secret));
  const listed=await pm.request('/api/automation/endpoints');assert.equal(listed.status,200);assert.equal(listed.data.items.length,1);assert.equal(listed.data.items[0].deliveryStatus,'READY');assert.equal('encryptedSecret' in listed.data.items[0],false);assert.doesNotMatch(JSON.stringify(listed.data),new RegExp(secret));
  const rule=await pm.request('/api/commands','POST',{requestId:'create-secure-rule',command:{type:'CREATE_AUTOMATION_RULE',name:'Due reminder',condition:{type:'TASK_DUE_IN',days:1},effects:[{type:'IN_APP',audience:'OWNER'}]}});assert.equal(rule.status,200);
  const rules=await pm.request('/api/automation/rules');assert.equal(rules.status,200);assert.equal(rules.data.items.length,1);assert.equal(rules.data.items[0].name,'Due reminder');assert.equal(rules.data.items[0].enabled,false);
  const replay=await pm.request('/api/commands','POST',envelope);assert.equal(replay.status,200);assert.deepEqual(replay.data,created.data,'idempotent replay does not require the raw secret again');
  await member.login('alice');assert.equal((await member.request('/api/automation/endpoints')).status,403);assert.equal((await member.request('/api/automation/rules')).status,403);
 }finally{await h.close();}
});
