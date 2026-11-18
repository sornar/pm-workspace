import {AnimationMixer, Bone, Object3D, Quaternion, SkinnedMesh, Vector3, type AnimationClip} from 'three';
import {clone} from 'three/addons/utils/SkeletonUtils.js';
import {solveLimb,WORKER_SCALE, type JointPoint} from './worker-rig.ts';

// Stock character selection is illustrative; it does not infer a member's appearance or presence.
export const HUMAN_ASSETS = [
 {model:'/models/workers/business-male-01.glb',walk:'/models/workers/m_walk_neutral_01.glb'},
 {model:'/models/workers/business-male-02.glb',walk:'/models/workers/m_walk_neutral_01.glb'},
 {model:'/models/workers/business-female-04.glb',walk:'/models/workers/f_walk_neutral_01.glb'},
] as const;
export const HUMAN_SCALE = 1.14;
const Y = new Vector3(0,1,0), X = new Vector3(1,0,0);
interface RestNode {node:Object3D;animated:Object3D;position:Vector3;quaternion:Quaternion;walkPosition:Vector3;walkQuaternion:Quaternion;}
interface Limb {upper:Object3D;lower:Object3D;end:Object3D;upperLength:number;lowerLength:number;endWorld:Quaternion;}
type WorkerPose = {stand:number;lean:number;headPitch:number;headYaw:number;typing?:boolean;root?:JointPoint;arms?:{end:JointPoint;fingers:number[]}[]};
const point = (v:Vector3):JointPoint => [v.x,v.y,v.z];

/** Retargets the authored adult Biped rig without modifying the shared GLB geometry or materials. */
export class SkinnedWorkerRig {
 readonly object:Object3D;
 readonly mixer:AnimationMixer;
 readonly skinnedMeshes:SkinnedMesh[] = [];
 private readonly nodes:RestNode[] = [];
 private readonly animationObject:Object3D;
 private readonly bones = new Map<string,Object3D>();
 private readonly arms:Limb[];
 private readonly legs:Limb[];
 private readonly hipHeight:number;
 private readonly walkSecondsPerMetre:number;
 private readonly baseWorld = new Quaternion();
 private scale = 1;
 private readonly world = new Quaternion();
 private readonly delta = new Quaternion();
 private readonly parentWorld = new Quaternion();
 private readonly a = new Vector3();
 private readonly b = new Vector3();
 private readonly c = new Vector3();
 private readonly direction = new Vector3();
 private readonly target = new Vector3();
 private readonly pole = new Vector3();

 constructor(object:Object3D,clip:AnimationClip) {
  this.object=object;
  this.animationObject=clone(object);
  object.updateMatrixWorld(true);
  object.traverse(node=>{
   this.bones.set(node.name,node);
   if(node instanceof Bone || node.name==='Bip01')this.nodes.push({node,animated:this.animationObject.getObjectByName(node.name)!,position:node.position.clone(),quaternion:node.quaternion.clone(),walkPosition:node.position.clone(),walkQuaternion:node.quaternion.clone()});
   if(node instanceof SkinnedMesh){node.castShadow=true;node.receiveShadow=true;node.frustumCulled=false;this.skinnedMeshes.push(node);}
  });
  if(this.skinnedMeshes.length===0)throw new Error('Human asset has no skinned meshes');
  this.hipHeight=this.required('Bip01_L_Thigh').getWorldPosition(this.a).y;
  this.arms=['L','R'].map(side=>this.limb(side,'UpperArm','Forearm','Hand'));
  this.legs=['L','R'].map(side=>this.limb(side,'Thigh','Calf','Foot'));
  const walk=clip.clone();
  walk.tracks=walk.tracks.filter(track=>this.bones.has(track.name.split('.')[0]));
  // Retain authored hip bob; the existing authorized illustration path owns horizontal movement.
  for(const track of walk.tracks)if(track.name==='Bip01.position')for(let i=0;i<track.values.length;i+=3){track.values[i]=0;track.values[i+2]=0;}
  this.mixer=new AnimationMixer(this.animationObject);
  this.mixer.clipAction(walk).play();
  // Match the authored foot excursion to the existing illustration's travelled metres.
  let min=Infinity,max=-Infinity;const foot=this.animationObject.getObjectByName('Bip01_L_Foot')!;
  for(let i=0;i<=32;i++){this.mixer.setTime(i*walk.duration/32);const z=foot.getWorldPosition(this.a).z;min=Math.min(min,z);max=Math.max(max,z);}
  this.walkSecondsPerMetre=walk.duration/(Math.max(.35,max-min)*HUMAN_SCALE);
  this.mixer.setTime(0);
 }

 private required(name:string):Object3D {
  const bone=this.bones.get(name);
  if(!bone)throw new Error('Human asset is missing required bone '+name);
  return bone;
 }

 private limb(side:string,upper:string,lower:string,end:string):Limb {
  const a=this.required('Bip01_'+side+'_'+upper),b=this.required('Bip01_'+side+'_'+lower),c=this.required('Bip01_'+side+'_'+end);
  return {upper:a,lower:b,end:c,upperLength:a.getWorldPosition(new Vector3()).distanceTo(b.getWorldPosition(new Vector3())),lowerLength:b.getWorldPosition(new Vector3()).distanceTo(c.getWorldPosition(new Vector3())),endWorld:c.getWorldQuaternion(new Quaternion())};
 }

 private setWorld(node:Object3D,quaternion:Quaternion) {
  node.parent!.getWorldQuaternion(this.parentWorld).invert();
  node.quaternion.copy(this.parentWorld).multiply(quaternion);
  node.updateWorldMatrix(false,true);
 }

 private aim(node:Object3D,child:Object3D,target:JointPoint) {
  node.getWorldPosition(this.a);child.getWorldPosition(this.b);
  this.b.sub(this.a).normalize();this.direction.set(...target).sub(this.a).normalize();
  this.delta.setFromUnitVectors(this.b,this.direction);
  node.getWorldQuaternion(this.world).premultiply(this.delta);
  this.setWorld(node,this.world);
 }

 private solve(limb:Limb,target:JointPoint,pole:JointPoint) {
  const start=point(limb.upper.getWorldPosition(this.c));
  const worldTarget=point(this.object.localToWorld(this.target.set(...target)));
  const worldPole=point(this.pole.set(...pole).transformDirection(this.object.matrixWorld));
  const pose=solveLimb(start,worldTarget,limb.upperLength*this.scale,limb.lowerLength*this.scale,worldPole);
  this.aim(limb.upper,limb.lower,pose.joint);
  this.aim(limb.lower,limb.end,pose.end);
 }

 /** Deterministic absolute time makes pause, reduced motion and independent clones stable. */
 update(seconds:number,seed:number,pose:WorkerPose) {
  const object=this.object;
  // Targets use the model's native metres; solve against its current office transform.
  object.position.set(0,0,0);object.quaternion.identity();object.scale.setScalar(1);object.updateWorldMatrix(true,true);
  object.getWorldQuaternion(this.baseWorld);this.scale=object.getWorldScale(this.a).x;
  for(const rest of this.nodes){rest.node.position.copy(rest.position);rest.node.quaternion.copy(rest.quaternion);}
  const phase=((seconds+seed*2.7)%16+16)%16;
  const distance=pose.root?Math.abs(pose.root[0])-(pose.root[2]-.65-.16*pose.stand):0;
  const travelled=phase<9.5?distance:3.9-distance;
  this.mixer.setTime(pose.stand>0?Math.max(0,travelled)*this.walkSecondsPerMetre:0);
  for(const rest of this.nodes){rest.walkPosition.copy(rest.animated.position);rest.walkQuaternion.copy(rest.animated.quaternion);rest.node.position.copy(rest.position);rest.node.quaternion.copy(rest.quaternion);}
  object.updateMatrixWorld(true);
  const rootY=.61-this.hipHeight*HUMAN_SCALE;
  const seatedTargetY=(.991-rootY)/HUMAN_SCALE;
  const spine=this.required('Bip01_Spine1');
  spine.getWorldQuaternion(this.world);this.delta.setFromAxisAngle(this.direction.copy(X).applyQuaternion(this.baseWorld),.075+Math.sin(seconds*1.25+seed)*.004);this.world.premultiply(this.delta);this.setWorld(spine,this.world);
  this.arms.forEach((limb,i)=>{
   const side=i===0?1:-1,source=pose.arms?.[1-i];
   const wrist:JointPoint=source&&pose.root&&pose.stand<.001
    ?[side*(.115+(Math.abs(source.end[0])-.12)*WORKER_SCALE)/HUMAN_SCALE,(pose.root[1]+source.end[1]*WORKER_SCALE-rootY)/HUMAN_SCALE,(.51+(source.end[2]-.475)*WORKER_SCALE)/HUMAN_SCALE]
    :[side*.115/HUMAN_SCALE,seatedTargetY,.51/HUMAN_SCALE];
   this.solve(limb,wrist,[side*.45,-.8,.08]);
   // Palm plane follows the keyboard while the wrist retains its native anatomical roll.
   limb.end.getWorldPosition(this.a);const finger=this.required('Bip01_'+(i===0?'L':'R')+'_Finger2');
   finger.getWorldPosition(this.b).sub(this.a).normalize();
   this.direction.set(0,-.08,1).normalize().applyQuaternion(this.baseWorld);this.delta.setFromUnitVectors(this.b,this.direction);
   limb.end.getWorldQuaternion(this.world).premultiply(this.delta);this.setWorld(limb.end,this.world);
  });
  this.legs.forEach((limb,i)=>{
   const side=i===0?1:-1;
   this.solve(limb,[side*.125,(.16-rootY)/HUMAN_SCALE,.36/HUMAN_SCALE],[side*.08,0,1]);
   this.world.copy(this.baseWorld).multiply(limb.endWorld);this.setWorld(limb.end,this.world);
  });
  const head=this.required('Bip01_Head');
  head.getWorldQuaternion(this.world);this.delta.setFromAxisAngle(this.direction.copy(X).applyQuaternion(this.baseWorld),pose.headPitch*.45);this.world.premultiply(this.delta);this.delta.setFromAxisAngle(this.direction.copy(Y).applyQuaternion(this.baseWorld),pose.headYaw*.45);this.world.premultiply(this.delta);this.setWorld(head,this.world);
  for(const rest of this.nodes){
   if(/Finger[1-4][12]$/.test(rest.node.name)){const side=rest.node.name.includes('_L_')?1:0,finger=Number(rest.node.name.slice(-2,-1))-1,press=pose.arms?.[side].fingers[finger]??.045;rest.node.quaternion.multiply(this.delta.setFromAxisAngle(new Vector3(0,0,1),.055+press*.5));}
   rest.node.quaternion.slerp(rest.walkQuaternion,pose.stand);
   rest.node.position.lerp(rest.walkPosition,pose.stand);
  }
  object.position.y=rootY*(1-pose.stand)+.047*pose.stand;
  object.scale.setScalar(HUMAN_SCALE);
  object.updateWorldMatrix(true,true);
  for(const mesh of this.skinnedMeshes)mesh.skeleton.update();
 }

 dispose() {
  this.mixer.stopAllAction();this.mixer.uncacheRoot(this.animationObject);
  // Skeletons belong to the clone. Cached meshes, materials and textures belong to the loader.
  const skeletons=new Set(this.skinnedMeshes.map(mesh=>mesh.skeleton));
  this.animationObject.traverse(node=>{if(node instanceof SkinnedMesh)skeletons.add(node.skeleton);});
  for(const skeleton of skeletons)skeleton.dispose();
 }
}
