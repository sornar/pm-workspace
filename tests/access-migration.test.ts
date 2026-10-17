import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {
 ACCESS_TABLE_NAMES,
 accessRows,
 accessStateFromTables,
 readAccessState,
 writeAccessState
} from '../server/access-tables.ts';
import {emptyAccessState,type AccessState} from '../src/domain/access.ts';
import {writePmState} from '../server/postgres-state.ts';
import {fixture} from './fixtures.ts';
import {materializeCurrent} from '../src/domain/current-state.ts';

const NOW='2026-09-19T00:00:00.000Z';

function populated():AccessState{
 const state=emptyAccessState();
 state.workspaceRoles.push({id:'wr_pm',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW});
 state.teamMemberships.push({id:'tm_alice_a',memberId:'alice',teamId:'TEAM_A',role:'TEAM_MEMBER',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'});
 state.projectTeams.push({id:'pt_project_a',projectId:'project_a',teamId:'TEAM_A',version:1,createdAt:NOW});
 state.cutover={mode:'COMPATIBILITY',version:1,updatedAt:NOW,updatedBy:'pm'};
 return state;
}

test('access relational mapping round-trips roles, Team memberships, Project Team scopes and cutover',()=>{
 const state=populated();
 const tables=Object.fromEntries(ACCESS_TABLE_NAMES.map(table=>[table,accessRows(state,table)]));
 assert.deepEqual(accessStateFromTables(tables),state);
});

test('access repository reads workspace-scoped rows and writes only changed durable records',async()=>{
 const state=populated(),queries:Array<{sql:string;values?:unknown[]}>=[];
 const source=Object.fromEntries(ACCESS_TABLE_NAMES.map(table=>[table,accessRows(state,table)]));
 const client={query:async(sql:string,values?:unknown[])=>{
  queries.push({sql,values});
  const table=ACCESS_TABLE_NAMES.find(name=>sql.includes(`pm_workspace.${name}`));
  if(sql.startsWith('select'))return {rows:table?source[table]:[],rowCount:table?source[table].length:0};
  return {rows:[],rowCount:1};
 }};
 const restored=await readAccessState(client,'scope_one');
 assert.deepEqual(restored,state);
 queries.length=0;
 const after=structuredClone(state);after.teamMemberships[0].role='TEAM_PM';after.teamMemberships[0].version=2;after.teamMemberships[0].updatedAt='2026-09-19T01:00:00.000Z';
 await writeAccessState(client,'scope_one',state,after);
 assert.equal(queries.filter(row=>/^insert/i.test(row.sql)).length,1);
 assert.match(queries[0].sql,/pm_workspace\.pm_team_memberships/i);
 assert.deepEqual(queries[0].values?.slice(0,2),['scope_one','tm_alice_a']);
});

test('Project Team scope narrowing deletes only Project scope rows while durable membership deletion remains forbidden',async()=>{
 const state=populated(),queries:Array<{sql:string;values?:unknown[]}>=[];
 const client={query:async(sql:string,values?:unknown[])=>{queries.push({sql,values});return {rows:[],rowCount:1};}};
 const narrowed=structuredClone(state);narrowed.projectTeams=[];
 await writeAccessState(client,'scope_one',state,narrowed);
 assert.equal(queries.length,1);
 assert.match(queries[0].sql,/^delete from pm_workspace\.pm_project_teams/i);
 assert.deepEqual(queries[0].values,['scope_one','pt_project_a']);
 const invalid=structuredClone(state);invalid.teamMemberships=[];
 await assert.rejects(()=>writeAccessState(client,'scope_one',state,invalid),/Permanent access record deletion is not supported/);
});

test('PostgreSQL aggregate persistence writes access state inside the existing PM transaction',async()=>{
 const before=materializeCurrent(fixture());before.access=emptyAccessState();
 const after=structuredClone(before);after.access=emptyAccessState();
 after.access.workspaceRoles.push({id:'wr_pm',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW});
 after.access.teamMemberships.push({id:'tm_alice_a',memberId:'alice',teamId:'TEAM_A',role:'TEAM_MEMBER',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'});
 after.access.cutover={mode:'COMPATIBILITY',version:1,updatedAt:NOW,updatedBy:'pm'};
 const queries:Array<{sql:string;values?:unknown[]}>=[];
 const client={query:async(sql:string,values?:unknown[])=>{queries.push({sql,values});return {rows:[],rowCount:0};}};
 await writePmState(client as any,'scope_one',before,after);
 assert.ok(queries.some(row=>row.sql.includes('pm_workspace.pm_workspace_roles')));
 assert.ok(queries.some(row=>row.sql.includes('pm_workspace.pm_team_memberships')));
 assert.ok(queries.some(row=>row.sql.includes('pm_workspace.pm_access_cutover')));
});

test('multi-team access migration is additive, private and backfills broad COMPATIBILITY access',async()=>{
 const sql=await readFile(new URL('../supabase/migrations/20260922090000_multi_team_access.sql',import.meta.url),'utf8');
 for(const table of ACCESS_TABLE_NAMES)assert.match(sql,new RegExp(`create table pm_workspace\\.${table}\\b`));
 assert.match(sql,/where\s+m\."active"\s*=\s*true\s+and\s+m\."role"\s*=\s*'PM'/i);
 assert.match(sql,/cross\s+join\s+public\.teams\s+t/i);
 assert.match(sql,/m\."active"\s*=\s*true/i);
 assert.match(sql,/t\.is_active\s*=\s*true/i);
 assert.match(sql,/p\."archived"\s*=\s*false/i);
 assert.match(sql,/COMPATIBILITY/i);
 assert.match(sql,/references\s+public\.teams\s*\(team_id\)/i);
 assert.match(sql,/grant\s+select,insert,update,delete\s+on\s+pm_workspace\.pm_project_teams\s+to\s+pm_workspace_writer/i);
 assert.doesNotMatch(sql,/grant\s+[^;]*\s+to\s+(?:anon|authenticated)\b/i);
 for(const table of ACCESS_TABLE_NAMES)assert.match(sql,new RegExp(`revoke all on pm_workspace\\.${table} from public,anon,authenticated`,'i'));
 assert.doesNotMatch(sql,/\b(drop\s+table|truncate\s+table|delete\s+from\s+pm_workspace\.pm_(?:members|projects|tasks))\b/i);
});
