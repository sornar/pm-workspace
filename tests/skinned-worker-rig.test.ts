import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {Group,Vector3,SkinnedMesh} from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {MeshoptDecoder} from 'three/addons/libs/meshopt_decoder.module.js';
import {clone} from 'three/addons/utils/SkeletonUtils.js';
import {HUMAN_ASSETS,SkinnedWorkerRig} from '../src/components/workspace/skinned-worker-rig.ts';
import {humanWorkerPose} from '../src/components/workspace/worker-rig.ts';

// Native rig tests decode the real geometry/skin/motion. Browser checks decode and render the images.
Object.defineProperty(globalThis,'self',{value:globalThis,configurable:true});
Object.defineProperty(globalThis,'createImageBitmap',{value:async()=>({width:1024,height:1024,close(){}}),configurable:true});
if(!globalThis.ProgressEvent)Object.defineProperty(globalThis,'ProgressEvent',{value:class extends Event {loaded=0;total=0;lengthComputable=false;},configurable:true});
const loader=new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
async function load(url:string){const data=await readFile('public'+url);return loader.parseAsync(data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength),'');}
const models=await Promise.all(HUMAN_ASSETS.map(async asset=>({asset,model:await load(asset.model),motion:await load(asset.walk)})));

test('shipped humans retain MIT provenance, self-contained textures and mobile geometry budget',async()=>{
 let bytes=0;
 for(const url of new Set(HUMAN_ASSETS.flatMap(a=>[a.model,a.walk]))){
  const data=await readFile('public'+url);bytes+=data.length;assert.equal(data.readUInt32LE(0),0x46546c67);assert.equal(data.readUInt32LE(8),data.length);
  const doc=JSON.parse(data.subarray(20,20+data.readUInt32LE(12)).toString('utf8'));
  assert.equal(doc.asset.extras.license,'MIT');assert.match(doc.asset.copyright,/2020 Microsoft/);assert.match(doc.asset.extras.licenseText,/Permission is hereby granted/);
  assert.ok(!(doc.extensionsRequired??[]).includes('EXT_meshopt_compression'));assert.ok(!(doc.extensionsUsed??[]).includes('EXT_meshopt_compression'));
  assert.ok((doc.images??[]).every((i:{uri?:string})=>i.uri?.startsWith('data:image/webp;base64,')));assert.ok((doc.buffers??[]).every((b:{uri?:string})=>!b.uri));
  if(url.includes('business-')){assert.ok(doc.skins[0].joints.length>=70);assert.ok(doc.images.length>=3);assert.ok(doc.meshes.reduce((n:number,m:{primitives:{indices:number}[]})=>n+m.primitives.reduce((p:number,q:{indices:number})=>p+doc.accessors[q.indices].count/3,0),0)<10000);}
 }
 assert.ok(bytes<4000000);
 assert.match(await readFile('public/models/workers/LICENSE.txt','utf8'),/Copyright \(c\) 2020 Microsoft/);
});

test('native human rigs place hands over the keyboard and feet at the floor in rotated stations',()=>{
 for(const {model,motion} of models){
  const visual=clone(model.scene),rig=new SkinnedWorkerRig(visual,motion.animations[0]),actor=new Group(),station=new Group();
  actor.position.z=.65;actor.rotation.y=Math.PI;station.position.set(5,0,3);station.rotation.y=-Math.PI/2;station.add(actor);actor.add(visual);
  rig.update(2,0,humanWorkerPose('NOT_STARTED',2,0));station.updateMatrixWorld(true);
  for(const side of ['L','R']){
   const hand=station.worldToLocal(visual.getObjectByName('Bip01_'+side+'_Hand')!.getWorldPosition(new Vector3()));
   assert.ok(Math.abs(hand.x)<.16);assert.ok(hand.y>.975&&hand.y<1.01,JSON.stringify(hand));assert.ok(hand.z>.10&&hand.z<.18);
   const foot=station.worldToLocal(visual.getObjectByName('Bip01_'+side+'_Foot')!.getWorldPosition(new Vector3()));assert.ok(foot.y>.14&&foot.y<.18,JSON.stringify(foot));
   const knee=station.worldToLocal(visual.getObjectByName('Bip01_'+side+'_Calf')!.getWorldPosition(new Vector3()));assert.ok(knee.y>.40&&knee.y<.76);
  }
  assert.ok(visual.getObjectByName('Bip01_Head')!.getWorldPosition(new Vector3()).y>1.25);rig.dispose();
 }
});

test('existing blocked and review gestures remain tied to the original presentation poses',()=>{
 for(const {model,motion} of models){
  const visual=clone(model.scene),rig=new SkinnedWorkerRig(visual,motion.animations[0]);
  rig.update(2,0,humanWorkerPose('BLOCKED',2,0));const raised=visual.getObjectByName('Bip01_R_Hand')!.getWorldPosition(new Vector3()).y;
  assert.ok(raised>1.25&&raised<1.55);
  rig.update(2,0,humanWorkerPose('IN_REVIEW',2,0));
  for(const side of ['L','R']){const hand=visual.getObjectByName('Bip01_'+side+'_Hand')!.getWorldPosition(new Vector3());assert.ok(hand.y>.89&&hand.y<1.0);assert.ok(hand.z>.30&&hand.z<.40);}
  rig.dispose();
 }
});

test('authored walk changes real skeletal limbs and clone animation stays independent',()=>{
 for(const {model,motion} of models){
  const one=clone(model.scene),two=clone(model.scene),a=new SkinnedWorkerRig(one,motion.animations[0]),b=new SkinnedWorkerRig(two,motion.animations[0]);
  const fixed=humanWorkerPose('IN_PROGRESS',8,0);a.update(8,0,fixed);b.update(8,0,fixed);
  const before=one.getObjectByName('Bip01_L_Calf')!.quaternion.toArray(),untouched=two.getObjectByName('Bip01_L_Calf')!.quaternion.toArray();
  a.update(8.6,0,humanWorkerPose('IN_PROGRESS',8.6,0));assert.notDeepEqual(one.getObjectByName('Bip01_L_Calf')!.quaternion.toArray(),before);assert.deepEqual(two.getObjectByName('Bip01_L_Calf')!.quaternion.toArray(),untouched);
  const meshA=a.skinnedMeshes[0],meshB=b.skinnedMeshes[0];assert.ok(meshA instanceof SkinnedMesh);assert.notEqual(meshA.skeleton,meshB.skeleton);assert.equal(meshA.geometry,meshB.geometry);assert.equal(meshA.material,meshB.material);
  a.dispose();b.update(9,0,humanWorkerPose('IN_PROGRESS',9,0));assert.ok(meshB.skeleton.bones.every(bone=>bone.matrixWorld.elements.every(Number.isFinite)));b.dispose();
 }
});

test('authored walk cadence follows distance rather than sliding against an unrelated clock',()=>{
 for(const {model,motion} of models){
  const visual=clone(model.scene),rig=new SkinnedWorkerRig(visual,motion.animations[0]),pose=humanWorkerPose('IN_PROGRESS',8,0);
  rig.update(8,0,pose);const first=rig.mixer.time;rig.update(8.4,0,pose);assert.equal(rig.mixer.time,first);
  rig.update(9,0,humanWorkerPose('IN_PROGRESS',9,0));assert.ok(rig.mixer.time>first);
  rig.dispose();
 }
});

test('absolute rig time stays identical while paused and bounded throughout the activity cycle',()=>{
 for(const {model,motion} of models){
  const visual=clone(model.scene),rig=new SkinnedWorkerRig(visual,motion.animations[0]);
  for(let t=0;t<16;t+=.25){
   const pose=humanWorkerPose('IN_PROGRESS',t,0);rig.update(t,0,pose);
   const snapshot=rig.skinnedMeshes[0].skeleton.bones.map(bone=>bone.matrixWorld.elements.slice());rig.update(t,0,pose);
   assert.deepEqual(rig.skinnedMeshes[0].skeleton.bones.map(bone=>bone.matrixWorld.elements.slice()),snapshot);
   for(const mesh of rig.skinnedMeshes)for(const bone of mesh.skeleton.bones)assert.ok(bone.matrixWorld.elements.every(Number.isFinite));
   assert.ok(Math.abs(visual.position.y)<.6);
  }
  rig.dispose();
 }
});
