import {fail} from '../src/domain/validation.ts';

/** Preserve the exact pre-migration identity, including its hash input. */
export function workspaceScope(env:Record<string,string|undefined>):string {
 const primary=env.WORKSPACE_SCOPE_ID,legacy=env.GOOGLE_SPREADSHEET_ID;
 if(primary&&legacy&&primary!==legacy)fail('CONFIG','WORKSPACE_SCOPE_ID and GOOGLE_SPREADSHEET_ID must match.',503);
 return primary||legacy||'';
}
