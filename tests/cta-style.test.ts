import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read=(path:string)=>readFileSync(new URL(`../${path}`,import.meta.url),'utf8');

test('primary CTAs use a neutral inverse treatment instead of semantic color fills',()=>{
 const css=read('src/app/brand.css');
 assert.match(css,/\.button\.primary\{[^}]*background:var\(--text\)[^}]*color:var\(--surface\)/);
 assert.doesNotMatch(css,/\.button\.(?:success|warning|danger)\{[^}]*#[0-9a-f]{3,8}/i);
});

test('planning save, submit, approval and return CTAs carry action icons',()=>{
 const source=read('src/components/workspace/project-planning.tsx');
 assert.match(source,/import \{[^}]*Save[^}]*Undo2[^}]*\} from 'lucide-react'/);
 assert.match(source,/<Save size=\{(?:14|16)\}\/>\{t\('บันทึกแผน','Save plan'\)\}/);
 assert.match(source,/<Undo2 size=\{14\}\/>\{t\('ส่งกลับ','Return'\)\}/);
 assert.match(source,/<CheckCircle2 size=\{14\}\/>\{t\('เผยแพร่','Publish'\)\}/);
});

test('remaining high-emphasis workflow CTAs carry contextual icons',()=>{
 const transfer=read('src/components/workspace/data-transfer.tsx');
 const effort=read('src/components/workspace/task-effort.tsx');
 const planning=read('src/components/workspace/project-planning.tsx');
 const taskEditor=read('src/components/workspace/task-editor.tsx');
 const errorPage=read('src/app/error.tsx');
 assert.match(transfer,/onClick=\{\(\)=>void run\(\)\}><ArrowUpFromLine size=\{16\}\/>/);
 assert.match(effort,/<button(?: type="button")? className="button primary small-button"[^>]*><Save size=\{14\}\/>Save weekly Plan<\/button>/);
 assert.match(planning,/<Layers size=\{14\}\/>\{t\('ใช้แม่แบบ','Use template'\)\}/);
 assert.match(taskEditor,/<RotateCcw size=\{16\}\/>\{language==='th'\?'ใช้ฉบับร่างเพื่อแก้ไข':'Use draft for editing'\}/);
 assert.match(errorPage,/<RefreshCw size=\{16\}\/>ลองอีกครั้ง/);
});

test('navigation and recovery primary CTAs are not text-only',()=>{
 const app=read('src/components/workspace/app.tsx');
 const projects=read('src/components/workspace/projects.tsx');
 const taskEditor=read('src/components/workspace/task-editor.tsx');
 assert.match(app,/<LayoutDashboard size=\{16\}\/>\{tr\("กลับภาพรวม"\)\}/);
 assert.match(projects,/<Pencil size=\{16\}\/>\{language==='th'\?'แก้ไขต่อ':'Keep editing'\}/);
 assert.match(taskEditor,/<Pencil size=\{16\}\/>\{language==='th'\?'แก้ไขต่อ':'Keep editing'\}/);
});
