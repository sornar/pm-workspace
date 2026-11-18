import {test} from 'node:test';
import assert from 'node:assert/strict';
import {SourceMapConsumer,SourceMapGenerator,type RawSourceMap} from 'source-map-js';

type IndexedMap={version:3;sections:Array<{offset:{line:number;column:number};map:RawSourceMap|IndexedMap}>};
// The package runtime supports indexed maps; its declaration lists only flat maps.
const IndexedConsumer=SourceMapConsumer as unknown as new(map:IndexedMap)=>SourceMapConsumer;

// Regression for the installed PostCSS/Tailwind transitive parser, CVE-2026-93749.
// Construct only; never serialize a large invalid offset into a huge mapping.
test('indexed source maps reject invalid and oversized offsets while preserving ordinary mappings',()=>{
 const generator=new SourceMapGenerator({file:'out.js'});
 generator.addMapping({source:'input.js',generated:{line:1,column:0},original:{line:1,column:0}});
 const flat=generator.toJSON();
 const indexed=(line:number,column:number,map:RawSourceMap|IndexedMap=flat):IndexedMap=>({version:3,sections:[{offset:{line,column},map}]});
 for(const [line,column] of [[-1,0],[0,-1],[1.5,0],[0,0.5],[10_000_001,0]]){
  assert.throws(()=>new IndexedConsumer(indexed(line,column)),/section offset/i,`offset ${line}:${column}`);
 }
 assert.throws(()=>new IndexedConsumer(indexed(6_000_000,0,indexed(5_000_000,0))),/section offset/i);
 const consumer=new IndexedConsumer(indexed(2,0));
 const mappings:unknown[]=[];
 consumer.eachMapping(mapping=>mappings.push(mapping));
 assert.deepEqual(mappings,[{source:'input.js',generatedLine:3,generatedColumn:0,originalLine:1,originalColumn:0,name:null}]);
 const flatConsumer=new SourceMapConsumer(flat);
 assert.deepEqual(flatConsumer.originalPositionFor({line:1,column:0}),{source:'input.js',line:1,column:0,name:null});
});
