import test from 'node:test';
import assert from 'node:assert/strict';
import {deflateRawSync} from 'node:zlib';
import {readImportFile} from '../src/lib/transfer-files.ts';

// Bounded 17 MiB fixture: pressure-tests the gate without an OOM payload.
function compactZip(actualSize:number,declaredSize:number):File {
 const compressed=deflateRawSync(Buffer.alloc(actualSize,65));
 const name=Buffer.from('xl/worksheets/sheet1.xml');
 const local=Buffer.alloc(30),central=Buffer.alloc(46),end=Buffer.alloc(22);
 local.writeUInt32LE(0x04034b50,0);
 local.writeUInt16LE(20,4);
 local.writeUInt16LE(8,8);
 local.writeUInt32LE(compressed.length,18);
 local.writeUInt32LE(declaredSize,22);
 local.writeUInt16LE(name.length,26);
 central.writeUInt32LE(0x02014b50,0);
 central.writeUInt16LE(20,4);
 central.writeUInt16LE(20,6);
 central.writeUInt16LE(8,10);
 central.writeUInt32LE(compressed.length,20);
 central.writeUInt32LE(declaredSize,24);
 central.writeUInt16LE(name.length,28);
 end.writeUInt32LE(0x06054b50,0);
 end.writeUInt16LE(1,8);
 end.writeUInt16LE(1,10);
 end.writeUInt32LE(central.length+name.length,12);
 end.writeUInt32LE(local.length+name.length+compressed.length,16);
 return new File([Buffer.concat([local,name,compressed,central,name,end])],'probe.xlsx');
}

test('XLSX import rejects an entry that inflates past its falsely small ZIP size claim',async()=>{
 const input=compactZip(17*1024*1024,1024);
 assert.ok(input.size<5*1024*1024);
 await assert.rejects(()=>readImportFile(input),/CSV-only|disabled/i);
});

test('XLSX import rejects an oversized declared uncompressed entry before parsing',async()=>{
 const input=compactZip(1024,33*1024*1024);
 assert.ok(input.size<5*1024*1024);
 await assert.rejects(()=>readImportFile(input),/CSV-only|disabled/i);
});
