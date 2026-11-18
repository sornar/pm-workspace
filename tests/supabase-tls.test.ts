import test from 'node:test';
import assert from 'node:assert/strict';
import {supabaseTls} from '../server/supabase-tls.ts';

test('Supabase TLS always verifies certificates, with default or explicit trust',()=>{
 assert.deepEqual(supabaseTls({}),{rejectUnauthorized:true});
 assert.deepEqual(supabaseTls({SUPABASE_CA_CERT:'  CA\\nCERT  '}),{rejectUnauthorized:true,ca:'CA\nCERT'});
 assert.deepEqual(supabaseTls({SUPABASE_CA_CERT:'   '}),{rejectUnauthorized:true});
});
