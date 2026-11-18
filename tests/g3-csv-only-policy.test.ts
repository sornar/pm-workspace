import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {readImportFile,exportFile} from '../src/lib/transfer-files.ts';

test('G3=B rejects XLSX before unsafe parsing and preserves CSV import limits',async()=>{
 const xlsx=new File([new Uint8Array([0x50,0x4b,0x03,0x04])],'untrusted.xlsx',{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
 await assert.rejects(()=>readImportFile(xlsx),/CSV-only|CSV only|disabled/i);
 const csv=new File(['title,description\nExample,\u0e17\u0e14\u0e2a\u0e2d\u0e1a'],'rows.csv',{type:'text/csv'});
 assert.deepEqual(await readImportFile(csv),[{title:'Example',description:'\u0e17\u0e14\u0e2a\u0e2d\u0e1a'}]);
 await assert.rejects(()=>readImportFile(csv,0),/row|limit|Import/i);
});

test('G3=B forbids XLSX export while retaining CSV generation',async()=>{
 await assert.rejects(()=>exportFile('blocked',['title'],[{title:'Example'}],'xlsx'),/CSV-only|CSV only|disabled/i);
});

test('G3=B removes ExcelJS from active file-transfer source and dependencies',async()=>{
 const source=await readFile('src/lib/transfer-files.ts','utf8');
 const pkg=JSON.parse(await readFile('package.json','utf8'));
 assert.doesNotMatch(source,/exceljs/i);
 assert.equal(Object.hasOwn(pkg.dependencies,'exceljs'),false);
});
