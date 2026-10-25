import test from 'node:test';
import assert from 'node:assert/strict';
import {readImportFile} from '../src/lib/transfer-files.ts';

const enc=new TextEncoder();
const csv=(text:string,type='text/csv',name='sample.csv')=>new File([enc.encode(text)],name,{type});
const bytes=(values:number[])=>new File([new Uint8Array([...enc.encode('value\n'),...values])],'bytes.csv',{type:'text/csv'});
const rejectsEncoding=(values:number[])=>assert.rejects(()=>readImportFile(bytes(values)),/UTF-8/);

test('UTF8-P01 Thai and ASCII remain exact',async()=>{
 assert.deepEqual(await readImportFile(csv('name,value\nผักกาด,ASCII')),[{name:'ผักกาด',value:'ASCII'}]);
});
test('UTF8-P02 leading BOM and interior BOM preserve existing semantics',async()=>{
 assert.deepEqual(await readImportFile(csv('\uFEFFname,value\nไทย,a\uFEFFb')),[{name:'ไทย',value:'a\uFEFFb'}]);
});
test('UTF8-P03 correctly encoded U+FFFD is data, not a decoding failure',async()=>{
 assert.deepEqual(await readImportFile(bytes([0xef,0xbf,0xbd])),[{value:'\uFFFD'}]);
});
test('UTF8-P04 supplementary Unicode survives',async()=>{
 assert.deepEqual(await readImportFile(csv('value\n😀𐀀')),[{value:'😀𐀀'}]);
});
test('UTF8-P05 quoting and multiline cells are unchanged',async()=>{
 assert.deepEqual(await readImportFile(csv('name,value\r\n"ไทย, A","line1\nline2 ""quoted"""')),[{name:'ไทย, A',value:'line1\nline2 "quoted"'}]);
});
test('UTF8-P06 TAB LF CR are permitted',async()=>{
 assert.deepEqual(await readImportFile(csv('value\r\n"a\tb\rc\nd"')),[{value:'a\tb\rc\nd'}]);
});
test('UTF8-P07 no Unicode normalization is introduced',async()=>{
 assert.deepEqual(await readImportFile(csv('value\né\ne\u0301')),[{value:'é'},{value:'e\u0301'}]);
});
test('UTF8-N01 malformed and isolated continuation bytes reject',async()=>{
 for(const bad of [[0xc3,0x28],[0x80],[0xff],[0xe2,0x28,0xa1]])await rejectsEncoding(bad);
});
test('UTF8-N02 truncated sequences reject rather than repair',async()=>{
 for(const bad of [[0xc2],[0xe0,0xb8],[0xf0,0x9f,0x98]])await rejectsEncoding(bad);
});
test('UTF8-N03 overlong sequences reject',async()=>{
 for(const bad of [[0xc0,0xaf],[0xe0,0x80,0xaf],[0xf0,0x80,0x80,0xaf]])await rejectsEncoding(bad);
});
test('UTF8-N04 encoded surrogates reject',async()=>{
 for(const bad of [[0xed,0xa0,0x80],[0xed,0xbf,0xbf]])await rejectsEncoding(bad);
});
test('UTF8-N05 values above Unicode range reject',async()=>{
 for(const bad of [[0xf4,0x90,0x80,0x80],[0xf5,0x80,0x80,0x80]])await rejectsEncoding(bad);
});
test('UTF8-N06 UTF16 LE and BE BOMs reject',async()=>{
 for(const bad of [[0xff,0xfe,0x76,0],[0xfe,0xff,0,0x76]])await assert.rejects(()=>readImportFile(new File([new Uint8Array(bad)],'utf16.csv')),/UTF-8/);
});
test('UTF8-N07 UTF32 inputs reject',async()=>{
 for(const bad of [[0xff,0xfe,0,0,0x76,0,0,0],[0,0,0xfe,0xff,0,0,0,0x76],[0x76,0,0,0,0x0a,0,0,0]])await assert.rejects(()=>readImportFile(new File([new Uint8Array(bad)],'utf32.csv')),/UTF-8|control/i);
});
test('UTF8-N08 NUL in otherwise valid UTF8 is rejected by content policy',async()=>{
 await assert.rejects(()=>readImportFile(csv('value\na\u0000b')),/control/i);
});
test('UTF8-N09 every prohibited control rejects in header and quoted data',async()=>{
 const controls=[...Array.from({length:32},(_,i)=>i).filter(i=>![9,10,13].includes(i)),127];
 for(const code of controls){const c=String.fromCharCode(code);for(const text of [`va${c}lue\nok`,`value\n"a${c}b"`])await assert.rejects(()=>readImportFile(csv(text)),/control/i,`U+${code.toString(16)}`);}
});
test('UTF8-N10 representative renamed binary fixtures reject',async()=>{
 for(const bad of [[0x50,0x4b,3,4],[0x89,0x50,0x4e,0x47,13,10,0x1a,10]])await assert.rejects(()=>readImportFile(new File([new Uint8Array(bad)],'binary.csv')),/UTF-8|control/i);
});
test('UTF8-B01 exact 5MiB byte limit and early size guard',async()=>{
 const max=5*1024*1024;const atLimit=csv('v\n'+'a'.repeat(max-2));assert.equal(atLimit.size,max);
 const value=(await readImportFile(atLimit))[0].v;assert.ok(typeof value==='string');assert.equal(value.length,max-2);
 let reads=0;class OversizeFile extends File{override async arrayBuffer():Promise<ArrayBuffer>{reads++;throw new Error('must not read');}}
 await assert.rejects(()=>readImportFile(new OversizeFile([new Uint8Array(max+1)],'big.csv')),/5 MB/);assert.equal(reads,0);
});
test('UTF8-B02 PM 200-row limit retained',async()=>{
 const text='v\n'+Array.from({length:200},(_,i)=>String(i)).join('\n');
 assert.equal((await readImportFile(csv(text))).length,200);await assert.rejects(()=>readImportFile(csv(text+'\nextra')),/200 rows/);
});
test('UTF8-B03 KPI 2000-row limit retained',async()=>{
 const text='v\n'+Array.from({length:2000},(_,i)=>String(i)).join('\n');
 assert.equal((await readImportFile(csv(text),2000)).length,2000);await assert.rejects(()=>readImportFile(csv(text+'\nextra'),2000),/2000 rows/);
});
test('UTF8-B04 extension checks stay first and XLSX stays disabled',async()=>{
 assert.deepEqual(await readImportFile(csv('v\nok','text/csv','sample.CSV')),[{v:'ok'}]);
 let reads=0;class WrongExtension extends File{override async arrayBuffer():Promise<ArrayBuffer>{reads++;throw new Error('must not read');}}
 for(const name of ['sample.xlsx','sample.xls','sample'])await assert.rejects(()=>readImportFile(new WrongExtension(['v\nok'],name)),/CSV-only|disabled/i);
 assert.equal(reads,0);
});
test('UTF8-B05 MIME does not override byte validation or reject valid CSV',async()=>{
 for(const type of ['', 'text/csv','application/vnd.ms-excel'])assert.deepEqual(await readImportFile(csv('v\nไทย',type)),[{v:'ไทย'}]);
 await assert.rejects(()=>readImportFile(new File([new Uint8Array([0xc3,0x28])],'claimed.csv',{type:'text/csv;charset=utf-8'})),/UTF-8/);
});
test('UTF8-B06 existing parser errors and header-only behavior stay intact',async()=>{
 assert.deepEqual(await readImportFile(csv('value')),[]);
 for(const text of ['', 'x,x\na,b','x,y\na','x\n"unfinished'])await assert.rejects(()=>readImportFile(csv(text)));
});
test('UTF8-B07 failed byte reads produce bounded safe bilingual guidance',async()=>{
 const canary='PRIVATE_FILE_CONTENT_TOKEN_123';class UnreadableFile extends File{override async arrayBuffer():Promise<ArrayBuffer>{throw new Error(canary);}}
 await assert.rejects(()=>readImportFile(new UnreadableFile(['v\nok'],'private.csv')),(error:unknown)=>{
  assert.ok(error instanceof Error);assert.ok(error.message.length<250);assert.match(error.message,/read|อ่าน/i);assert.doesNotMatch(error.message,new RegExp(canary));return true;
 });
 await assert.rejects(()=>readImportFile(bytes([...enc.encode(canary),0xc3,0x28])),(error:unknown)=>{
  assert.ok(error instanceof Error);assert.match(error.message,/UTF-8/);assert.match(error.message,/[ก-๙]/);assert.ok(error.message.length<250);assert.ok(!error.message.includes(canary));return true;
 });
});
