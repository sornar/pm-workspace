import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {ServerResponse} from 'node:http';
import {fail} from '../src/domain/validation.ts';

const assets=new Set(['index.html','style.css','script.js','permissions.js','pm-auth.js','pm-theme.css','pm-bridge.js','pm-operations.js']);
export async function serveKpiAsset(path:string,res:ServerResponse){
 const name=path.slice('/api/kpi-app/'.length);
 if(!assets.has(name))fail('NOT_FOUND','ไม่พบไฟล์ KPI',404);
 const type=name.endsWith('.html')?'text/html':name.endsWith('.css')?'text/css':'application/javascript';
 const content=await readFile(join(process.cwd(),'integrations','smartkpi',name),'utf8');
 res.setHeader('Content-Type',`${type}; charset=utf-8`);res.setHeader('Cache-Control','no-store');res.setHeader('X-Frame-Options','SAMEORIGIN');
 res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'self'; object-src 'none'; base-uri 'none'; form-action 'none'");
 res.statusCode=200;res.end(content);
}
