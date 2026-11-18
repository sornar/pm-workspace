import {readFile,realpath,lstat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {DemoKpiStore} from '../../server/kpi-store.ts';
import {KpiService} from '../../server/kpi-protocol.ts';

let input='';
for await(const chunk of process.stdin){input+=chunk;if(Buffer.byteLength(input)>8192)throw Error('INPUT_TOO_LARGE');}
const {target,actor,request}=JSON.parse(input);
const parent=await realpath(tmpdir()),dir=dirname(resolve(target)),file=resolve(target);
if(dirname(dir)!==parent||!basename(dir).startsWith('smartkpi-kpi-uncertain-')||await realpath(dir)!==dir
 ||basename(file)!=='kpis.json'||await readFile(join(dir,'owner.marker'),'utf8')!=='smartkpi-demo-uncertain-test-v1')throw Error('INVALID_FIXTURE');
const stat=await lstat(file);if(!stat.isFile()||stat.isSymbolicLink()||await realpath(file)!==file)throw Error('INVALID_TARGET');
const service=new KpiService(new DemoKpiStore(file));
const outcome=await service.outcome(actor,request.requestId);
const replay=await service.execute(actor,request);
const disk=JSON.parse(await readFile(file,'utf8'));
console.log(JSON.stringify({outcome:outcome.status,replayActual:replay[0].actual,rows:disk.rows.length,
 receiptPresent:Object.hasOwn(disk.receipts,actor.id+':'+request.requestId),audit:disk.audit.length}));
