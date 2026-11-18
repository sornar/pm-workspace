import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync,readdirSync} from 'node:fs';import ts from 'typescript';
import {translateText} from '../src/lib/i18n/translate.ts';import {STATUS_LABEL,PRIORITY_LABEL} from '../src/domain/model.ts';
const dictionary=JSON.parse(readFileSync(new URL('../src/lib/i18n/en.json',import.meta.url),'utf8'));
test('all literal UI translation keys and task status/priority labels have English translations',()=>{
 const missing:string[]=[];function walk(dir:string){for(const entry of readdirSync(dir,{withFileTypes:true})){const path=dir+'/'+entry.name;if(entry.isDirectory())walk(path);else if(entry.name.endsWith('.tsx')){const source=ts.createSourceFile(path,readFileSync(path,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);function visit(node:ts.Node){if(ts.isCallExpression(node)&&node.expression.getText(source)==='tr'&&node.arguments[0]&&ts.isStringLiteral(node.arguments[0])){const key=node.arguments[0].text.trim();if(!dictionary[key])missing.push(path+': '+key);}ts.forEachChild(node,visit);}visit(source);}}}walk('src/components');
 for(const label of [...Object.values(STATUS_LABEL),...Object.values(PRIORITY_LABEL)])if(!dictionary[label])missing.push(label);
 assert.deepEqual(missing,[]);
});
test('translation preserves user content and whitespace while localizing coded validation errors',()=>{
 assert.equal(translateText(' งาน ','en',dictionary),' tasks ');
 assert.equal(translateText('เปิดงาน {0}','en',dictionary,{'0':'งานลูกค้าไทย'}),'Open task: งานลูกค้าไทย');
 assert.equal(translateText('ชื่อที่ผู้ใช้กำหนด','en',dictionary),'ชื่อที่ผู้ใช้กำหนด');
 assert.equal(translateText('VALIDATION: วันที่ไม่ถูกต้อง','en',dictionary),'VALIDATION: Invalid date');
 assert.equal(translateText('VALIDATION: ชื่องานไม่ถูกต้องหรือยาวเกิน 180 ตัวอักษร','en',dictionary),'VALIDATION: Invalid task title; maximum 180 characters');
 assert.equal(translateText('วันที่ไม่ถูกต้อง','th',dictionary),'วันที่ไม่ถูกต้อง');
});
