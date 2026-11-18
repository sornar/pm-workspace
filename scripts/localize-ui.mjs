import ts from 'typescript';
import fs from 'node:fs';
import path from 'node:path';
const root='src/components';const strings=new Set();
function files(dir){return fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?files(path.join(dir,e.name)):e.name.endsWith('.tsx')?[path.join(dir,e.name)]:[])}
for(const file of files(root)){
 const source=fs.readFileSync(file,'utf8'),ast=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),edits=[];
 function walk(node,component=false){
  if(ts.isFunctionDeclaration(node)&&node.name&&/^[A-Z]/.test(node.name.text)&&node.body){component=true;edits.push({start:node.body.getStart(ast)+1,end:node.body.getStart(ast)+1,text:'\n const {tr,language,formatDate:thaiDate,formatTime:thaiTimestamp}=useI18n();\n'});}
  if(component&&ts.isJsxText(node)&&/[\u0E00-\u0E7F]/.test(node.text)){
   const text=node.text.replace(/\s+/g,' ');strings.add(text.trim());edits.push({start:node.getFullStart(),end:node.end,text:`{tr(${JSON.stringify(text)})}`});return;
  }
  if(component&&ts.isStringLiteral(node)&&/[\u0E00-\u0E7F]/.test(node.text)){
   if(ts.isLiteralTypeNode(node.parent))return;
   strings.add(node.text.trim());const text=`tr(${JSON.stringify(node.text)})`;
   edits.push({start:node.getStart(ast),end:node.end,text:ts.isJsxAttribute(node.parent)?`{${text}}`:text});return;
  }
  if(component&&ts.isTemplateExpression(node)&&/[\u0E00-\u0E7F]/.test(node.getText(ast))){
   let text=node.head.text;const values=[];
   node.templateSpans.forEach((span,index)=>{text+=`{${index}}`+span.literal.text;values.push(`${JSON.stringify(String(index))}:${span.expression.getText(ast)}`)});
   if(/[\u0E00-\u0E7F]/.test(text)){strings.add(text.trim());edits.push({start:node.getStart(ast),end:node.end,text:`tr(${JSON.stringify(text)},{${values.join(',')}})`});return;}
  }
  ts.forEachChild(node,child=>walk(child,component));
 }
 walk(ast);
 if(edits.length){let output=source;for(const e of edits.sort((a,b)=>b.start-a.start))output=output.slice(0,e.start)+e.text+output.slice(e.end);output=output.replace(/(['"]use client['"];)/,"$1\nimport {useI18n} from '@/lib/i18n/provider';");fs.writeFileSync(file,output);}
}
fs.writeFileSync('src/lib/i18n/source-strings.json',JSON.stringify([...strings].sort(),null,2));
console.log(`${strings.size} UI strings extracted and localized at source call sites.`);
