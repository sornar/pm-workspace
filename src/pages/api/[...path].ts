import type {NextApiRequest,NextApiResponse} from 'next';
import {createRuntime} from '../../../server/runtime';
let runtime:ReturnType<typeof createRuntime>|undefined;
export const config={api:{bodyParser:false,responseLimit:false},maxDuration:300};
export default async function handler(req:NextApiRequest,res:NextApiResponse){
 try{runtime??=createRuntime().catch(error=>{runtime=undefined;throw error;});await (await runtime)(req,res);}
 catch{if(!res.writableEnded)res.status(503).json({error:{code:'CONFIG',message:'Workspace runtime is not ready. Check the server configuration.'}});}
}
