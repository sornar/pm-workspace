import test from 'node:test';
import assert from 'node:assert/strict';
import manifest from '../package.json' with {type:'json'};
import lock from '../package-lock.json' with {type:'json'};
import {releaseMetadata} from '../src/lib/release.ts';

test('release metadata uses package semantic version and local build fallback',()=>{
 assert.equal(manifest.version,'2.12.0');
 assert.equal(lock.version,manifest.version);
 assert.equal(lock.packages[''].version,manifest.version);
 assert.equal(releaseMetadata.version,manifest.version);
 assert.equal(releaseMetadata.summary,'Multi-team Platform');
 assert.ok(releaseMetadata.commit);
});

function noteFor(version:string){
 const note=releaseMetadata.releases.find(row=>row.version===version);
 assert.ok(note,'Missing release '+version);
 return note;
}

test('NEXUS leads the bilingual release history and the last verified meeting studio retains its date',()=>{
 const [current,previous]=releaseMetadata.releases;
 assert.equal(current.version,manifest.version);
 assert.equal(current.date,null);
 assert.equal(releaseMetadata.releasedAt,null);
 assert.equal(current.en.length,current.th.length);
 for(const copy of [current.en,current.th]){
  assert.match(copy.join(' '),/NEXUS/);
  assert.match(copy.join(' '),/3D.*2D.*FTE.*KPI/);
 }
 assert.match(current.th.join(' '),/ภาระงาน.*ผู้รับผิดชอบ.*ผ่านโปรเจกต์/);
 assert.match(current.en.join(' '),/Workload.*owner.*through its project/);
 assert.equal(previous.version,'2.11.0');
 assert.equal(previous.date,'2026-12-26');
 assert.equal(previous.en.length,previous.th.length);
 for(const copy of [previous.en,previous.th])assert.match(copy.join(' '),/3D.*2D.*Weekly Project Review.*KPI/);
 assert.match(previous.th.join(' '),/วาระ.*ไม่.*ซ้ำ.*ประกาศ/);
 assert.match(previous.en.join(' '),/agenda.*once.*published/i);
 assert.deepEqual(releaseMetadata.releases.slice(0,11).map(n=>n.version),[
  '2.12.0','2.11.0','2.10.0','2.9.1','2.9.0','2.8.2','2.8.1','2.8.0','2.7.2','2.7.1','2.7.0',
 ]);
});

test('2.0 release note describes the approved user-visible capabilities',()=>{
 const note=releaseMetadata.releases.find(row=>row.version==='2.0.0');
 assert.ok(note);
 assert.ok(note.en.some(text=>/Team-scoped access/i.test(text)));
 assert.ok(note.en.some(text=>/Connected Outcomes/i.test(text)));
 assert.ok(note.en.some(text=>/Workflow Automation/i.test(text)));
 assert.ok(note.en.some(text=>/SCIM|Google Groups/i.test(text)));
});

test('the daylight release describes both layouts and preserves the dated startup release',()=>{
 const daylight=noteFor('2.8.0'),startup=noteFor('2.7.2');
 assert.equal(daylight.date,'2026-12-15');
 assert.equal(daylight.version,'2.8.0');
 assert.equal(daylight.th.length,daylight.en.length);
 assert.match(daylight.th.join(' '),/แสง.*แนวตั้ง/);
 assert.match(daylight.en.join(' '),/daylight.*portrait/);
 for(const note of [daylight,startup]){
  for(const copy of [note.th,note.en])assert.match(copy.join(' '),/3D.*2D/);
  assert.equal(releaseMetadata.releases.filter(row=>row.version===note.version).length,1);
 }
 assert.equal(startup.date,'2026-12-15');
});

test('the filter patch describes keyboard access and retains the six-room release',()=>{
 const startup=noteFor('2.7.2'),patch=noteFor('2.7.1'),office=noteFor('2.7.0');
 assert.equal(startup.version,'2.7.2');
 assert.match(startup.th.join(' '),/ลายพื้น/);
 assert.match(startup.en.join(' '),/floor patterns/);
 assert.equal(patch.version,'2.7.1');
 for(const copy of [patch.th,patch.en])assert.match(copy.join(' '),/Enter/);
 assert.equal(office.version,'2.7.0');
 assert.equal(office.date,'2026-12-13');
 assert.match(office.th.join(' '),/6 ห้อง/);
 assert.match(office.en.join(' '),/six rooms/);
 for(const copy of [office.th,office.en])assert.match(copy.join(' '),/3D.*2D/);
});

test('the verified meeting brief and office sign release keeps its delivery date',()=>{
 const note=noteFor('2.10.0');
 assert.equal(note.date,'2026-12-26');
 assert.equal(note.en.length,note.th.length);
 for(const copy of [note.th,note.en]){
  assert.match(copy.join(' '),/Weekly Project Review.*ARSA.*3D.*Team.*Operations/);
 }
});

test('the verified walking patch keeps its date and camera continuity notes',()=>{
 const note=noteFor('2.9.1');
 assert.equal(note.version,'2.9.1');
 assert.equal(note.date,'2026-12-20');
 assert.match(note.th.join(' '),/เดิน.*3D.*ขนาด.*อยู่ที่เดิม/);
 assert.match(note.en.join(' '),/3D.*Walk.*position.*direction.*quality/);
});

test('2.9.0 retains the verified date and the Issue Log and Change Log notes',()=>{
 const note=noteFor('2.9.0');
 assert.equal(note.version,'2.9.0');
 assert.equal(note.date,'2026-12-19');
 for(const copy of [note.th,note.en])assert.match(copy.join(' '),/Issue Log.*Change Log/);
 assert.equal(new Set(releaseMetadata.releases.map(r=>r.version)).size,releaseMetadata.releases.length);
});

test('the focus patch describes the keyboard round trip in both languages',()=>{
 const note=noteFor('2.8.2');
 assert.equal(note.version,'2.8.2');
 assert.equal(note.date,'2026-12-17');
 assert.equal(releaseMetadata.releases.filter(row=>row.version===note.version).length,1);
 assert.equal(note.th.length,note.en.length);
 for(const copy of [note.th,note.en])assert.match(copy.join(' '),/3D.*2D.*Escape.*Enter/);
});

test('the Low quality release keeps its original date and both access modes',()=>{
 const note=noteFor('2.8.1');
 assert.equal(note.version,'2.8.1');
 assert.equal(note.date,'2026-12-16');
 assert.equal(releaseMetadata.releases.filter(row=>row.version===note.version).length,1);
 assert.equal(note.th.length,note.en.length);
 assert.match(note.th.join(' '),/Low.*ตัวกรอง/);
 assert.match(note.en.join(' '),/Low.*filter/);
 for(const copy of [note.th,note.en])assert.match(copy.join(' '),/3D.*2D/);
});

test('2.6.2 retains saved language startup in both languages',()=>{
 const note=releaseMetadata.releases.find(row=>row.version==='2.6.2');
 assert.ok(note);
 assert.ok(note.en.some(text=>/English saved.*second session request/i.test(text)));
 assert.ok(note.th.some(text=>/บันทึกภาษาอังกฤษ.*ซ้ำ/.test(text)));
});

test('2.6.1 retains faster task lists in both languages',()=>{
 const note=releaseMetadata.releases.find(row=>row.version==='2.6.1');
 assert.ok(note);
 assert.ok(note.en.some(text=>/Task lists open faster from Weekly Project Review/i.test(text)));
 assert.ok(note.th.some(text=>/รายการงานจาก Weekly Project Review ได้เร็วขึ้น/.test(text)));
});

test('2.6.0 retains the weekly review counts in both languages',()=>{
 const note=releaseMetadata.releases.find(row=>row.version==='2.6.0');
 assert.ok(note);
 assert.ok(note.en.some(text=>/task count.*Weekly Project Review/i.test(text)));
 assert.ok(note.th.some(text=>/จำนวนงาน.*Weekly Project Review/.test(text)));
});

test('2.5.0 retains the two weekly review links in both languages',()=>{
 const note=releaseMetadata.releases.find(row=>row.version==='2.5.0');
 assert.ok(note);
 assert.ok(note.en.some(text=>/open and completed tasks.*Weekly Project Review/i.test(text)));
 assert.ok(note.th.some(text=>/งานที่ยังเปิดและงานเสร็จ.*Weekly Project Review/.test(text)));
});

test('2.4.1 retains the operational read improvements in both languages',()=>{
 const note=releaseMetadata.releases.find(row=>row.version==='2.4.1');
 assert.ok(note);
 assert.ok(note.en.some(text=>/processing time in Action Center and Search/.test(text)));
 assert.ok(note.th.some(text=>/ลดเวลาประมวลผลงานใน Action Center และ Search/.test(text)));
});

test('2.4.0 retains the Weekly Project Review CSV count in both languages',()=>{
 const note=releaseMetadata.releases.find(row=>row.version==='2.4.0');
 assert.ok(note);
 assert.ok(note.en.some(text=>/without a due date.*Weekly Project Review CSV/.test(text)));
 assert.ok(note.th.some(text=>/ยังไม่มีกำหนดส่งใน CSV ของ Weekly Project Review/.test(text)));
});

test('2.3.0 retains the Weekly Project Review undated queue in both languages',()=>{
 const note=releaseMetadata.releases.find(row=>row.version==='2.3.0');
 assert.ok(note);
 assert.ok(note.en.some(text=>/without a due date.*Weekly Project Review/.test(text)));
 assert.ok(note.th.some(text=>/ยังไม่มีกำหนดส่งจาก Weekly Project Review/.test(text)));
});

test('2.2.0 retains the Weekly Project Review assignee filter in both languages',()=>{
 const note=releaseMetadata.releases.find(row=>row.version==='2.2.0');
 assert.ok(note);
 assert.ok(note.en.some(text=>/Weekly Project Review by assignee/.test(text)));
 assert.ok(note.th.some(text=>/ผู้รับผิดชอบใน Weekly Project Review/.test(text)));
});

test('2.1.0 describes the weekly review task queues in both languages',()=>{
 const note=releaseMetadata.releases.find(row=>row.version==='2.1.0');
 assert.ok(note);
 assert.ok(note.en.some(text=>/task queues.*Weekly Project Review/.test(text)));
 assert.ok(note.th.some(text=>/คิวงาน.*Weekly Project Review/.test(text)));
});

test('2.0.1 retains the operational hotfix in both languages',()=>{
 const note=releaseMetadata.releases.find(row=>row.version==='2.0.1');assert.ok(note);
 assert.ok(note.en.some(text=>/Scheduled automation.*authenticated/i.test(text)));
 assert.ok(note.en.some(text=>/Migration validation.*pending requests/i.test(text)));
 assert.equal(note.th.length,note.en.length);assert.ok(note.th.every(text=>text.trim().length>0));
});
