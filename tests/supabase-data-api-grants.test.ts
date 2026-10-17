import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';

const roots=[
 new URL('../supabase/migrations/',import.meta.url),
 new URL('../integrations/smartkpi/supabase/migrations/',import.meta.url)
];

const publicTables=['kpis','teams','app_users','user_team_access'] as const;
const sharedSmartKpiHistory=[
 '20260711000445_authenticated_team_editing.sql',
 '20260711000904_add_user_team_access_team_index.sql',
 '20260711010450_admin_mutation_rpcs.sql',
 '20260711065541_security_and_audit_hardening.sql'
] as const;
const escapeRegex=(value:string)=>value.replace(/[|\\{}()[\]^$+*?.-]/g,'\\$&');
const tableRef=(table:string)=>'public\\s*\\.\\s*(?:"'+escapeRegex(table)+'"|'+escapeRegex(table)+')';

async function sqlFiles(root:URL){
 return (await readdir(root,{withFileTypes:true}))
  .filter(entry=>entry.isFile()&&entry.name.endsWith('.sql'))
  .map(entry=>entry.name)
  .sort();
}

function createdPublicTables(sql:string){
 const rows:string[]=[];
 const pattern=/\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?public\s*\.\s*(?:"([^"]+)"|([a-z_][a-z0-9_$]*))/gi;
 for(const match of sql.matchAll(pattern))rows.push(match[1]??match[2]);
 return rows;
}

function hasExplicitAccessDecision(sql:string,table:string){
 return new RegExp('\\b(?:grant|revoke)\\b[^;]*\\bon\\b[^;]*'+tableRef(table)+'[^;]*;','i').test(sql);
}

test('local Supabase configs require explicit Data API grants for new public objects',async()=>{
 const root=await readFile(new URL('../supabase/config.toml',import.meta.url),'utf8');
 const smart=await readFile(new URL('../integrations/smartkpi/supabase/config.toml',import.meta.url),'utf8');
 for(const [name,config] of [['root',root],['smartkpi',smart]] as const){
  assert.match(config,/\[api\][\s\S]*?auto_expose_new_tables\s*=\s*false/i,name+' Supabase config must simulate the post-Oct-30 explicit-grant default');
 }
});

test('root migration history preserves the already-applied Smart KPI migration versions exactly',async()=>{
 for(const file of sharedSmartKpiHistory){
  const root=await readFile(new URL('../supabase/migrations/'+file,import.meta.url),'utf8');
  const smart=await readFile(new URL('../integrations/smartkpi/supabase/migrations/'+file,import.meta.url),'utf8');
  assert.equal(root,smart,file+' must stay synchronized across the integrated and standalone migration chains');
 }
});

test('every migration-created public table declares an explicit access decision in the same migration',async()=>{
 for(const root of roots){
  for(const file of await sqlFiles(root)){
   const sql=await readFile(new URL(file,root),'utf8');
   for(const table of createdPublicTables(sql)){
    assert.equal(hasExplicitAccessDecision(sql,table),true,file+': public.'+table+' needs an explicit GRANT or REVOKE in the same migration');
   }
  }
 }
});

test('the integrated PM migration chain keeps retired Smart KPI Data API table access closed',async()=>{
 const root=new URL('../supabase/migrations/',import.meta.url);
 const files=await sqlFiles(root);
 const cutoverName='20260914114607_retire_legacy_smartkpi_write_access.sql';
 const cutover=await readFile(new URL(cutoverName,root),'utf8');
 const normalized=cutover.replace(/\s+/g,' ');
 const revoke=normalized.match(/revoke all on [^;]+ from public,anon,authenticated,service_role;/i)?.[0]??'';
 for(const table of publicTables)assert.match(revoke,new RegExp(tableRef(table),'i'),'cutover must revoke public.'+table);
 const later=(await Promise.all(files.filter(file=>file>cutoverName).map(file=>readFile(new URL(file,root),'utf8')))).join('\n');
 assert.doesNotMatch(later,/grant\b[^;]*\bon\b[^;]*public\s*\.\s*(?:kpis|teams|app_users|user_team_access)\b[^;]*\bto\b[^;]*(?:anon|authenticated|service_role)/i);
});

test('forward migrations remove Data API execution from the KPI timestamp trigger helper',async()=>{
 for(const path of [
  '../supabase/migrations/20260924130000_data_api_privilege_hardening.sql',
  '../integrations/smartkpi/supabase/migrations/20260924130000_data_api_privilege_hardening.sql'
 ]){
  const sql=await readFile(new URL(path,import.meta.url),'utf8');
  assert.match(sql,/to_regprocedure\('public\.set_kpis_updated_at\(\)'\)/i);
  assert.match(sql,/revoke all on function public\.set_kpis_updated_at\(\) from public, anon, authenticated, service_role/i);
 }
});
