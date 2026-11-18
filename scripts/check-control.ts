import {workspaceScope} from '../server/workspace-scope.ts';
import {SupabaseControl} from '../server/supabase-control.ts';

// Read-only: confirms the runtime role can connect and reach its private tables.
async function check(){
 const scope=workspaceScope(process.env);
 if(!scope)throw Error('WORKSPACE_SCOPE_ID is required (legacy alias GOOGLE_SPREADSHEET_ID is supported).');
 const control=new SupabaseControl(process.env.SUPABASE_DB_URL??'',scope);
 await control.exclusive(async session=>{
  const pending=await session.pending();
  await session.receipt?.('__connection_check__','__connection_check__');
  console.log(pending?'Control connection verified. An unresolved write exists; writes remain blocked.':'Control connection and private tables verified. No pending write.');
 });
}
check().catch(()=>{console.error('Control connection failed. Check the private role, TLS, direct/session host, and applied migration. Credentials are not logged.');process.exitCode=1;});
