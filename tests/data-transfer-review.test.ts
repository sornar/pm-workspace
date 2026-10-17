import test from 'node:test';
import assert from 'node:assert/strict';

import {columns,csvText,exportRows,parseCsv,prepareImport} from '../src/domain/data-transfer.ts';
import {readImportFile} from '../src/lib/transfer-files.ts';
import {collectExportPages} from '../src/lib/paged-export.ts';
import {publicData} from '../src/domain/engine.ts';
import {fixture,member} from './fixtures.ts';
const session={actor:member('pm','PM'),csrf:'',mode:'demo' as const};
test('effective active workstreams round-trip through CSV; XLSX is explicitly disabled',async()=>{
 const data=publicData(fixture()),rows=exportRows('workstreams',data.workstreams);
 assert.equal(rows[0].active,true);
 const csv=csvText(columns.workstreams,rows);
 const imported=await readImportFile(new File([csv],'workstreams.csv'));
 assert.ok(prepareImport('workstreams',imported,data,session).every(r=>r.state==='ready'));
 await assert.rejects(()=>readImportFile(new File(['PK'],'workstreams.xlsx')),/CSV-only|disabled/i);
});
test('KPI retains 2000-row CSV limit while PM retains 200; XLSX is disabled',async()=>{
 const csv='KPI Name\n'+Array.from({length:2000},(_,i)=>'KPI '+i).join('\n');
 assert.equal(parseCsv(csv,2000).length,2000);
 assert.throws(()=>parseCsv(csv));assert.throws(()=>parseCsv(csv+'\nOverflow',2000));
 const file=new File([csv],'kpi.csv');assert.equal((await readImportFile(file,2000)).length,2000);
 await assert.rejects(()=>readImportFile(file));
 await assert.rejects(()=>readImportFile(new File(['PK'],'kpi.xlsx'),2000),/CSV-only|disabled/i);
});
test('audit export includes exactly 20000 records but rejects 20001',async()=>{
 for(const count of [0,99,100,20000,20001]){const calls:number[]=[];const result=collectExportPages(async offset=>{calls.push(offset);return Array.from({length:Math.max(0,Math.min(100,count-offset))},(_,i)=>offset+i);});if(count>20000)await assert.rejects(result,/20,000/);else assert.equal((await result).length,count);if(count>=20000)assert.equal(calls.at(-1),20000);}
});
test('decision export retains context and import cannot change that context',()=>{
 const state=fixture(),data=publicData(state);data.projects.push({id:'project1',title:'Project',description:'',ownerId:'pm',startDate:'',dueDate:'',archived:false,version:1,createdAt:'',updatedAt:''});
 data.governance.push({id:'decision1',version:1,kind:'DECISION',projectId:'project1',title:'Decision',ownerId:'pm',description:'Why',mitigation:'',likelihood:3,impact:3,dueDate:'',status:'OPEN',outcome:'APPROVED',rationale:'Agreed rationale',decidedBy:'pm',decidedAt:'2026-09-14T00:00:00Z',createdBy:'pm',createdAt:'',updatedAt:''});
 const exported=parseCsv(csvText(columns.governance,exportRows('governance',data.governance)));assert.equal(exported[0].rationale,'Agreed rationale');assert.equal(exported[0].decidedBy,'pm');assert.equal(exported[0].decidedAt,'2026-09-14T00:00:00Z');
 data.governance[0].outcome='PROPOSED';data.governance[0].rationale='';data.governance[0].decidedBy='';data.governance[0].decidedAt='';exported[0].outcome='PROPOSED';assert.equal(prepareImport('governance',exported,data,session)[0].state,'invalid');
});
