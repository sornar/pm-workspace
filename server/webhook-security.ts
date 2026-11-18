import {lookup} from 'node:dns/promises';
import {BlockList,isIP} from 'node:net';
import {fail} from '../src/domain/validation.ts';

export interface DnsAddress {address:string;family:4|6|number;}
export type DnsResolver=(hostname:string)=>Promise<readonly DnsAddress[]>;

export const WEBHOOK_TIMEOUT_MS=5_000;
export const WEBHOOK_MAX_PAYLOAD_BYTES=65_536;
export const WEBHOOK_REDIRECT_MODE='manual' as const;

const blockedV4=new BlockList(),blockedV6=new BlockList();
for(const [address,prefix] of [
 ['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],
 ['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],['192.168.0.0',16],['198.18.0.0',15],['198.51.100.0',24],
 ['203.0.113.0',24],['224.0.0.0',4],['240.0.0.0',4]
] as const)blockedV4.addSubnet(address,prefix,'ipv4');
for(const [address,prefix] of [
 ['::',128],['::1',128],['::ffff:0:0',96],['64:ff9b::',96],['100::',64],['2001::',23],['2001:db8::',32],['2002::',16],
 ['3fff::',20],['fc00::',7],['fe80::',10],['ff00::',8]
] as const)blockedV6.addSubnet(address,prefix,'ipv6');

function publicAddress(address:string):boolean{
 const family=isIP(address);if(!family)return false;
 if(family===4)return !blockedV4.check(address,'ipv4');
 if(blockedV6.check(address,'ipv6'))return false;
 const first=Number.parseInt(address.split(':',1)[0]||'0',16);
 return first>=0x2000&&first<=0x3fff;
}

const systemResolver:DnsResolver=async hostname=>(await lookup(hostname,{all:true,verbatim:true})).map(row=>({address:row.address,family:row.family}));

export interface PublicWebhookTarget {url:URL;addresses:readonly DnsAddress[];}

export async function resolvePublicWebhookTarget(value:string,resolver:DnsResolver=systemResolver):Promise<PublicWebhookTarget>{
 let url:URL;try{url=new URL(value);}catch{fail('VALIDATION','Webhook URL must be an absolute HTTPS URL.',400);}
 if(url.protocol!=='https:'||url.username||url.password||url.hash)fail('VALIDATION','Webhook URL must use HTTPS without credentials or a fragment.',400);
 const hostname=url.hostname.replace(/^\[|\]$/g,'');
 if(isIP(hostname))fail('WEBHOOK_IP_LITERAL','Webhook URLs must use a DNS hostname, not an IP literal.',400);
 let answers:readonly DnsAddress[];try{answers=await resolver(hostname);}catch{fail('WEBHOOK_DNS','Webhook hostname could not be resolved.',409);}
 if(!answers.length)fail('WEBHOOK_DNS','Webhook hostname has no address records.',409);
 if(answers.some(answer=>!publicAddress(answer.address)))fail('WEBHOOK_PRIVATE_ADDRESS','Webhook hostname resolves to a non-public address.',400);
 return {url,addresses:[...answers]};
}

export async function validatePublicWebhookUrl(value:string,resolver:DnsResolver=systemResolver):Promise<URL>{return (await resolvePublicWebhookTarget(value,resolver)).url;}

export function assertWebhookResponseAllowed(status:number):void{
 if(status>=300&&status<400)fail('WEBHOOK_REDIRECT','Webhook redirects are not permitted.',502);
}

export function assertWebhookPayloadSize(body:string):void{
 if(Buffer.byteLength(body,'utf8')>WEBHOOK_MAX_PAYLOAD_BYTES)fail('PAYLOAD_TOO_LARGE','Webhook payload exceeds 64 KB.',413);
}
