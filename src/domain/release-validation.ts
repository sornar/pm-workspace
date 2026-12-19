import {fail,identifier,record,text} from './validation.ts';
import type {ReleaseCenterCommand,LocalizedNote} from './release-center.ts';

function exact(value:Record<string,unknown>,keys:string[]){
 if(Object.keys(value).some(k=>!keys.includes(k))||keys.some(k=>!Object.hasOwn(value,k))){
  fail('VALIDATION','Unsupported or missing release field');
 }
}
export function semanticVersion(value:unknown){
 if(typeof value!=='string'||!/^(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/.test(value))fail('VALIDATION','Invalid release version');
 return value;
}
export function issueList(value:unknown){
 if(!Array.isArray(value)||value.length>250||value.some(id=>typeof id!=='string'||!/^ISS-\d{6,16}$/.test(id))||new Set(value).size!==value.length){
  fail('VALIDATION','Invalid issue links');
 }
 return [...value] as string[];
}
// References belong in the access-checked relationship, never in the shared copy.
function releaseCopy(value:unknown,max:number,optional=false){
 const result=text(value,'Release note',max,optional);
 if(/ISS[-–_\s]+\d+|\/issues(?:[/?#]|$)|https?:\/\//i.test(result.normalize('NFKC')))fail('VALIDATION','Use the scoped issue picker for links');
 return result;
}
function localize(value:unknown):LocalizedNote{
 const o=record(value);
 exact(o,['title','description','highlight']);
 return {title:releaseCopy(o.title,120),description:releaseCopy(o.description,2000),highlight:releaseCopy(o.highlight,280,true)};
}
function imageLink(value:unknown){
 const src=text(value,'Image',500,true);
 if(!src)return '';
 // Public image references open only on request. No tracking pixels, inline HTML,
 // signed downloads, private storage paths, referrer headers or server fetches.
 if(!/^https:\/\/[\w.-]+\/[\w./-]+\.(?:jpe?g|webp|png)$/i.test(src)||/ISS-\d+|\/issues\/|\/storage\/v1\/|\.\./i.test(src)||!URL.canParse(src)){
  fail('VALIDATION','Use a public HTTPS image link without a query string');
 }
 return src;
}
export function validateReleaseCenterCommand(raw:unknown):ReleaseCenterCommand{
 const o=record(raw),release=semanticVersion(o.release);
 if(o.type==='release.dismiss'){
  exact(o,['type','release']);
  return {type:o.type,release};
 }
 if(o.type!=='release.edit')fail('VALIDATION','Unknown release action');
 exact(o,['type','release','version','teamId','category','th','en','image','issueIds']);
 if(typeof o.version!=='number'||!Number.isSafeInteger(o.version)||o.version<0)fail('VALIDATION','Invalid note revision');
 if(o.category!=='FEATURE'&&o.category!=='IMPROVEMENT'&&o.category!=='FIX'&&o.category!=='SECURITY')fail('VALIDATION','Invalid release category');
 return {type:o.type,release,version:o.version,teamId:o.teamId===''?'':identifier(o.teamId),category:o.category,
  th:localize(o.th),en:localize(o.en),image:imageLink(o.image),issueIds:issueList(o.issueIds)};
}
