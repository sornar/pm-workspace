import type {ConnectionOptions} from 'node:tls';

/** Trust the operator-provided Supabase CA while retaining hostname verification. */
export function supabaseTls(env:Record<string,string|undefined>=process.env):ConnectionOptions {
 const ca=env.SUPABASE_CA_CERT?.replace(/\\n/g,'\n').trim();
 return ca?{rejectUnauthorized:true,ca}:{rejectUnauthorized:true};
}
