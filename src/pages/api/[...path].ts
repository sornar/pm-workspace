import type {NextApiRequest,NextApiResponse} from 'next';
import {createRuntime} from '../../../server/runtime';
import {createStagedRuntimeObserver} from '../../../server/staged-runtime-observation';
let runtime:ReturnType<typeof createRuntime>|undefined;
const observeStagedRuntime=createStagedRuntimeObserver({buildSha:process.env.NEXT_PUBLIC_BUILD_SHA??''});
export const config={api:{bodyParser:false,responseLimit:false},maxDuration:300};
export default async function handler(req:NextApiRequest,res:NextApiResponse){
 if(req.method==='GET'&&req.url==='/api/health')await observeStagedRuntime(req);
 try{runtime??=createRuntime().catch(error=>{runtime=undefined;throw error;});await (await runtime)(req,res);}
 catch{if(!res.writableEnded)res.status(503).json({error:{code:'CONFIG',message:'Workspace runtime is not ready. Check the server configuration.'}});}
}
