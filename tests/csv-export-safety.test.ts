import test from 'node:test';
import assert from 'node:assert/strict';
import {csvText,parseCsv,type DataRow} from '../src/domain/data-transfer.ts';

test('CSV keeps finite negative numbers numeric-looking but neutralizes negative text',()=>{
 const values:Array<DataRow['value']>=[-5,-0.25,-1e-7,0,7,'-5',-Infinity,Infinity,NaN];
 const rows=values.map(value=>({value})),before=structuredClone(rows);
 const result=parseCsv(csvText(['value'],rows)).map(row=>row.value);
 assert.deepEqual(result,['-5','-0.25','-1e-7','0','7',"'-5","'-Infinity",'Infinity','NaN']);
 assert.deepEqual(rows,before);
});

test('CSV neutralizes leading control and full-width formula-like text without splitting quoted cells',()=>{
 const dangerous=['=1+1','+1+1','-1+1','@SUM(1,1)','  =1+1','\tplain',' \rplain','\nplain','＝1+1','＋1+1','－1+1','＠SUM(1,1)'];
 const benign='normal,"=1+1"\nnext',rows=[...dangerous,benign].map(value=>({value})),before=structuredClone(rows);
 const actual=parseCsv(csvText(['value'],rows)).map(row=>row.value);
 assert.deepEqual(actual,[...dangerous.map(value=>"'"+value),benign]);
 assert.deepEqual(rows,before);
});

test('CSV protects dynamic headers while reading values through the original keys',()=>{
 const headers=['id','=1+1','safe, "header"','\nheader','＝2'];
 const rows:DataRow[]=[{'id':'ok','=1+1':'one','safe, "header"':'two','\nheader':'three','＝2':'four'}];
 const originalHeaders=[...headers],originalRows=structuredClone(rows),result=parseCsv(csvText(headers,rows));
 assert.deepEqual(result,[{'id':'ok',"'=1+1":'one','safe, "header"':'two',"'\nheader":'three',"'＝2":'four'}]);
 assert.deepEqual(headers,originalHeaders);assert.deepEqual(rows,originalRows);
});

test('CSV rejects column names that collide after safety escaping',()=>{
 assert.throws(()=>csvText(['=1+1',"'=1+1"],[{'=1+1':'first',"'=1+1":'second'}]),/column names.*collide/i);
 assert.throws(()=>csvText(['name',' name '],[{'name':'first',' name ':'second'}]),/column names.*collide/i);
});

test('CSV exports only own row fields, including explicit special-name fields',()=>{
 const prototype=Object.create(null) as Record<string,unknown>;
 Object.defineProperty(prototype,'private',{get(){throw Error('Inherited getter must not run');}});
 Object.defineProperty(prototype,'constructor',{value:'SYNTHETIC_INHERITED',enumerable:true});
 const first=Object.create(prototype) as DataRow;first.visible='first';
 Object.defineProperty(first,'__proto__',{value:'own special name',enumerable:true});
 const second=Object.create(null) as DataRow;second.visible='second';second.private='own field';Object.defineProperty(second,'constructor',{value:'own constructor',enumerable:true});
 const rows=parseCsv(csvText(['visible','private','constructor','__proto__'],[first,second]));
 assert.deepEqual([rows[0].visible,rows[0].private,rows[0].constructor,rows[0]['__proto__']],['first','','','own special name']);
 assert.deepEqual([rows[1].visible,rows[1].private,rows[1].constructor,rows[1]['__proto__']],['second','own field','own constructor','']);
});
