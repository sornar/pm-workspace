import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import type {Linter} from 'eslint';
import js from '@eslint/js';
import globals from 'globals';

export const BROWSER_LINT_PATHS=[
 'integrations/smartkpi/permissions.js','integrations/smartkpi/pm-auth.js',
 'integrations/smartkpi/pm-operations.js','integrations/smartkpi/script.js','integrations/smartkpi/pm-bridge.js',
] as const;
const operationGlobals=['SmartKpiAuth','getKpiById','getKpiData','setKpiCache','closeModal','closeDeleteModal','loadKpiData','refreshUi','normalizeImportHeaderKey','normalizeDateValue'];
const scriptGlobals=['SmartKpiAuth','SmartKpiPermissions','SmartKpiOperations'];
const readonly=(names:string[])=>Object.fromEntries(names.map(name=>[name,'readonly' as const]));
const require=createRequire(import.meta.url);
function version(name:string):string {
 const metadata:unknown=require(name+'/package.json');
 if(typeof metadata!=='object'||metadata===null||!('version' in metadata)||typeof metadata.version!=='string')throw new Error('ANALYZER_CONFIG_MISMATCH');
 return metadata.version;
}

export function canonicalJson(value:unknown):string {
 const parents=new Set<object>();
 const encode=(item:unknown):string=>{
  if(item===null||typeof item==='string'||typeof item==='boolean')return JSON.stringify(item);
  if(typeof item==='number'){if(!Number.isFinite(item))throw new Error('CANONICAL_JSON_INVALID');return JSON.stringify(item);}
  if(typeof item!=='object'||parents.has(item))throw new Error('CANONICAL_JSON_INVALID');
  parents.add(item);
  try{
   if(Object.getOwnPropertySymbols(item).length)throw new Error('CANONICAL_JSON_INVALID');
   if(Array.isArray(item)){
    const keys=Object.keys(item);
    if(keys.length!==item.length||Object.getOwnPropertyNames(item).length!==item.length+1||keys.some((key,index)=>key!==String(index)))throw new Error('CANONICAL_JSON_INVALID');
    const values:string[]=[];
    for(let i=0;i<item.length;i++){const property=Object.getOwnPropertyDescriptor(item,String(i));if(!property||!('value' in property)||!property.enumerable)throw new Error('CANONICAL_JSON_INVALID');values.push(encode(property.value));}
    return '['+values.join(',')+']';
   }
   const proto=Object.getPrototypeOf(item);if(proto!==Object.prototype&&proto!==null)throw new Error('CANONICAL_JSON_INVALID');
   const keys=Object.keys(item).sort();if(Object.getOwnPropertyNames(item).length!==keys.length)throw new Error('CANONICAL_JSON_INVALID');
   return '{'+keys.map(key=>{const property=Object.getOwnPropertyDescriptor(item,key);if(!property||!('value' in property))throw new Error('CANONICAL_JSON_INVALID');return JSON.stringify(key)+':'+encode(property.value);}).join(',')+'}';
  }finally{parents.delete(item);}
 };
 return encode(value);
}

export function browserProfileSourcePath():string {return fileURLToPath(import.meta.url);}
export function createBrowserLintProfile(){
 const config:Linter.Config[]=[
  {files:[...BROWSER_LINT_PATHS],languageOptions:{sourceType:'script',globals:globals.browser},rules:js.configs.recommended.rules},
  {files:['integrations/smartkpi/pm-operations.js'],languageOptions:{globals:readonly(operationGlobals)}},
  {files:['integrations/smartkpi/script.js'],languageOptions:{globals:readonly(scriptGlobals)}},
 ];
 return {schema:'smartkpi.browser-lint-profile.v1' as const,
  versions:{node:process.versions.node,eslint:version('eslint'),espree:version('espree'),eslintJs:version('@eslint/js'),globals:version('globals')},
  options:{allowInlineConfig:false,cache:false,fix:false,ignore:false},config};
}
export function browserProfileSha256(profile:ReturnType<typeof createBrowserLintProfile>):string {
 return createHash('sha256').update(canonicalJson(profile),'utf8').digest('hex');
}
