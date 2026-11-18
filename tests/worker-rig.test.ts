import test from 'node:test';
import assert from 'node:assert/strict';
import {humanWorkerPose,solveLimb,WORKER_CONTACT,WORKER_SCALE,type JointPoint} from '../src/components/workspace/worker-rig.ts';

const distance=(a:JointPoint,b:JointPoint)=>Math.hypot(...a.map((v,i)=>v-b[i]));
const near=(a:number,b:number,tolerance=1e-7)=>assert.ok(Math.abs(a-b)<tolerance,`${a} != ${b}`);
test('two-bone solver preserves segment lengths, reaches valid targets and never mutates inputs',()=>{
 for(const target of [[.12,1.12,.475],[-.29,1.47,.12],[0,.4,.33]] as JointPoint[]){
  const start:JointPoint=[.205,1.23,.04],copy=[...start],targetCopy=[...target],p=solveLimb(start,target,.27,.265,[.4,-1,0]);
  near(distance(p.start,p.joint),.27);near(distance(p.joint,p.end),.265);
  if(distance(start,target)<.535)near(distance(p.end,target),0);
  assert.deepEqual(start,copy);assert.deepEqual(target,targetCopy);
 }
});
test('coincident, collinear and unreachable targets remain finite with fixed bone lengths',()=>{
 for(const target of [[0,0,0],[0,-4,0],[0,-.3,0]] as JointPoint[]){
  const p=solveLimb([0,0,0],target,.36,.36,[0,-1,0]);
  assert.ok([...p.start,...p.joint,...p.end].every(Number.isFinite));
  near(distance(p.start,p.joint),.36);near(distance(p.joint,p.end),.36);
 }
});
test('seated pelvis meets chair, feet meet floor, wrists and fingertips reach keyboard height',()=>{
 for(const status of ['IN_PROGRESS','NOT_STARTED','BLOCKED','IN_REVIEW'] as const){
  const p=humanWorkerPose(status,0,0);
  near(p.root[1]+.76*WORKER_SCALE,WORKER_CONTACT.seat);
  for(const foot of p.legs)near(p.root[1]+(foot.end[1]-WORKER_CONTACT.sole)*WORKER_SCALE,WORKER_CONTACT.floor);
  if(status==='IN_PROGRESS')for(const hand of p.arms){
   const wrist=p.root[1]+hand.end[1]*WORKER_SCALE;
   assert.ok(wrist>=.988&&wrist<=.997);assert.ok(Math.abs(wrist-.022*WORKER_SCALE-WORKER_CONTACT.keyboard)<.008);
   assert.ok(Math.abs(p.root[2]-hand.end[2]*WORKER_SCALE-.06*WORKER_SCALE+.02)<.02);
  }
 }
});
test('every status and sampled gait keeps fixed limbs and feet above the platform',()=>{
 for(const status of ['IN_PROGRESS','NOT_STARTED','BLOCKED','IN_REVIEW','DONE','CANCELLED'] as const)for(let seed=0;seed<4;seed++)for(let t=0;t<16;t+=.025){
  const p=humanWorkerPose(status,t,seed);
  for(const arm of p.arms){near(distance(arm.start,arm.joint),.27);near(distance(arm.joint,arm.end),.265);}
  for(const leg of p.legs){
   near(distance(leg.start,leg.joint),.36);near(distance(leg.joint,leg.end),.36);
   const sole=p.root[1]+(leg.end[1]-WORKER_CONTACT.sole)*WORKER_SCALE;
   assert.ok(sole>=WORKER_CONTACT.floor-1e-6);
   if(leg.stance)near(sole,WORKER_CONTACT.floor,1e-6);
  }
  assert.ok(Math.abs(p.root[0])<=1.15+1e-6);assert.ok(p.root[2]>=.01-1e-6&&p.root[2]<=.81+1e-6);
  if(status!=='IN_PROGRESS'){assert.equal(p.walking,false);assert.equal(p.stand,0);}
 }
});
test('stand, sit and bounded walking transitions have continuous roots and joints',()=>{
 for(const boundary of [6.25,7,9.5,12,12.75,16]){
  const before=humanWorkerPose('IN_PROGRESS',boundary-1e-5,0),after=humanWorkerPose('IN_PROGRESS',boundary+1e-5,0);
  assert.ok(distance(before.root,after.root)<.0001);
  assert.ok(Math.abs(Math.sin((before.yaw-after.yaw)/2))<.0001);
  for(let i=0;i<2;i++){
   assert.ok(distance(before.arms[i].end,after.arms[i].end)<.0001);
   assert.ok(distance(before.legs[i].end,after.legs[i].end)<.0001);
  }
 }
});

test('walking support leg stays extended and planted feet do not slide along a straight aisle',()=>{
 for(let t=7.8;t<8.25;t+=.002){
  const a=humanWorkerPose('IN_PROGRESS',t,0),b=humanWorkerPose('IN_PROGRESS',t+.001,0);
  assert.ok(Math.max(...a.legs.map(l=>distance(l.start,l.end)))>.70);
  for(let i=0;i<2;i++){
   const x=a.legs[i],y=b.legs[i];if(!x.stance||!y.stance||distance(x.end,y.end)>.01)continue;
   // In this straight section body forward is world +X; the supporting sole remains fixed.
   near(a.root[0]+x.end[2]*WORKER_SCALE,b.root[0]+y.end[2]*WORKER_SCALE,1e-6);
   near(a.root[2]-x.end[0]*WORKER_SCALE,b.root[2]-y.end[0]*WORKER_SCALE,1e-6);
  }
 }
});

test('paused time is deterministic, aisle mirroring is symmetric and fingers alternate',()=>{
 const a=humanWorkerPose('IN_PROGRESS',2,1),b=humanWorkerPose('IN_PROGRESS',2,1);
 assert.deepEqual(a,b);assert.notDeepEqual(a.arms[0].fingers,a.arms[1].fingers);
 for(let t=7;t<12;t+=.25){
  const left=humanWorkerPose('IN_PROGRESS',t,0,-1),right=humanWorkerPose('IN_PROGRESS',t,0,1);
  near(left.root[0],-right.root[0]);near(left.root[1],right.root[1]);near(left.root[2],right.root[2]);near(left.yaw,-right.yaw);
 }
});
