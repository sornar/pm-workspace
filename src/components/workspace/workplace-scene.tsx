'use client';
import {Component,useEffect,useMemo,useRef,useState,Suspense,type ReactNode} from 'react';
import {Canvas,useFrame,useThree,useLoader} from '@react-three/fiber';
import {CanvasTexture,Group,LoadingManager,TextureLoader,SRGBColorSpace,Vector3} from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {RoundedBoxGeometry} from 'three/addons/geometries/RoundedBoxGeometry.js';
import {workplaceLayout,type WorkplaceWorker} from '@/domain/work-map';

import {humanWorkerPose} from './worker-rig';
import {HUMAN_ASSETS,SkinnedWorkerRig} from './skinned-worker-rig';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {clone} from 'three/addons/utils/SkeletonUtils.js';

// Embedded images use img-src data:, without relaxing the application's connect-src policy.
class OfficeHumanLoader extends GLTFLoader {
 constructor(){const manager=new LoadingManager();super(manager);manager.addHandler(new RegExp('^data:image/webp;base64,'),new TextureLoader(manager));}
}

interface Props {workers:WorkplaceWorker[];selected:string;onSelect:(key:string)=>void;playing:boolean;turn:number;resetId:number;onFallback:()=>void;th:boolean;}
type V3=[number,number,number];
type OfficeZone=ReturnType<typeof workplaceLayout>['zones'][number];
function deskPosition(zone:OfficeZone,index:number):V3{
 if(zone.workers.length===1)return[-.55,0,-.35];
 return[(index%zone.columns-(zone.columns-1)/2)*2.65,0,(Math.floor(index/zone.columns)-(zone.rows-1)/2)*2.65+.35];
}
const statusColor={IN_PROGRESS:'#3387c4',BLOCKED:'#d45858',IN_REVIEW:'#9268b8',NOT_STARTED:'#82939b',DONE:'#338769',CANCELLED:'#82939b'};
function Block({size,position=[0,0,0],color,rotation=[0,0,0],radius=.04}:{size:V3;position?:V3;color:string;rotation?:V3;radius?:number}){
 const [width,height,depth]=size,geometry=useMemo(()=>new RoundedBoxGeometry(width,height,depth,2,radius),[width,height,depth,radius]);
 useEffect(()=>()=>geometry.dispose(),[geometry]);
 return <mesh position={position} rotation={rotation} geometry={geometry} castShadow receiveShadow><meshStandardMaterial color={color} roughness={.7}/></mesh>;
}
function Plant({position,small=false}:{position:V3;small?:boolean}){
 return <group position={position} scale={small?.38:1}>
  <mesh castShadow position={[0,.2,0]}><cylinderGeometry args={[.25,.19,.4,16]}/><meshStandardMaterial color="#f7f5eb"/></mesh>
  <mesh position={[0,.7,0]}><cylinderGeometry args={[.022,.022,1,6]}/><meshStandardMaterial color="#59734f"/></mesh>
  {[0,1,2,3,4,5].map(i=><mesh key={i} position={[Math.sin(i*2.4)*.20,.65+i*.105,Math.cos(i*2.4)*.2]} rotation={[.35,i*2.4,.55]} scale={[.19,.38,.075]} castShadow><sphereGeometry args={[1,12,8]}/><meshStandardMaterial color={i%2?'#68965b':'#38694b'}/></mesh>)}
 </group>;
}
function NameTag({name,color,position=[0,2.22,.15],scale=[2.35,.39,1]}:{name:string;color:string;position?:V3;scale?:V3}){
 const texture=useMemo(()=>{
  const canvas=document.createElement('canvas');canvas.width=768;canvas.height=128;const ctx=canvas.getContext('2d');if(!ctx)return null;
  ctx.fillStyle='#ffffff';ctx.beginPath();ctx.roundRect(2,2,764,124,22);ctx.fill();ctx.strokeStyle='#cbdcde';ctx.lineWidth=3;ctx.stroke();
  ctx.fillStyle=color;ctx.beginPath();ctx.arc(38,64,13,0,Math.PI*2);ctx.fill();
  ctx.fillStyle='#18384e';ctx.font='600 49px system-ui';ctx.textBaseline='middle';ctx.fillText(name.length>25?name.slice(0,24)+'…':name,67,65,674);
  const map=new CanvasTexture(canvas);map.colorSpace=SRGBColorSpace;return map;
 },[name,color]);
 useEffect(()=>()=>texture?.dispose(),[texture]);
 return texture?<sprite position={position} scale={scale} renderOrder={2}><spriteMaterial map={texture} depthTest={false} toneMapped={false}/></sprite>:null;
}
function Chair({position,rotation=0,stool=false,motionRef}:{position:V3;rotation?:number;stool?:boolean;motionRef?:{current:Group|null}}){
 return <group ref={motionRef} position={position} rotation={[0,rotation,0]}>
  <Block size={[.56,.10,.51]} position={[0,.49,0]} color="#527e87" radius={.09}/>
  {stool?[-1,1].map(x=>[-1,1].map(z=><Block key={x+':'+z} size={[.045,.45,.045]} position={[x*.19,.225,z*.18]} color="#a38d70" rotation={[z*.10,0,-x*.10]}/>)):
   <>
    <Block size={[.53,.57,.11]} position={[0,.86,.25]} rotation={[-.1,0,0]} color="#385b6b" radius={.10}/>
    <Block size={[.45,.38,.03]} position={[0,.89,.175]} color="#527e87" radius={.08}/>
    {[-1,1].map(side=><group key={side}><Block size={[.035,.22,.035]} position={[side*.31,.59,.08]} color="#314c5d"/><Block size={[.08,.055,.34]} position={[side*.31,.72,.02]} color="#314c5d"/></group>)}
    <mesh position={[0,.25,0]}><cylinderGeometry args={[.045,.06,.44,10]}/><meshStandardMaterial color="#617986" metalness={.6} roughness={.35}/></mesh>
    {[0,1,2,3,4].map(i=><group key={i} rotation={[0,i*Math.PI*2/5,0]}><Block size={[.055,.045,.33]} position={[0,.09,.14]} color="#334c59"/><mesh position={[0,.065,.29]} rotation={[0,0,Math.PI/2]}><cylinderGeometry args={[.055,.055,.06,10]}/><meshStandardMaterial color="#273c48"/></mesh></group>)}
   </>}
 </group>;
}
function MeetingNook({position,small=false}:{position:V3;small?:boolean}){
 return <group position={position}>
  <mesh castShadow receiveShadow position={[0,.70,0]}><cylinderGeometry args={[small?.52:.67,small?.52:.67,.085,36]}/><meshStandardMaterial color="#d4b990" roughness={.65}/></mesh>
  <mesh position={[0,.35,0]} castShadow><cylinderGeometry args={[.08,.24,.65,12]}/><meshStandardMaterial color="#efeee6"/></mesh>
  {(small?[0,Math.PI]:[0,Math.PI/2,Math.PI,Math.PI*1.5]).map(angle=><Chair key={angle} position={[Math.sin(angle)*.94,0,Math.cos(angle)*.94]} rotation={angle} stool/>)}
  <Block size={[.25,.035,.32]} position={[.2,.76,.05]} color="#1c6672" rotation={[0,.2,0]} radius={.01}/>
  <Block size={[.23,.035,.29]} position={[.2,.79,.05]} color="#efeadb" rotation={[0,.1,0]} radius={.01}/>
  <Plant position={[-.15,.75,-.12]} small/>
 </group>;
}
function Bookshelf({position}:{position:V3}){
 return <group position={position}>
  <Block size={[.42,1.65,1.65]} position={[0,.825,0]} color="#c7af8a"/>
  <Block size={[.36,1.46,1.45]} position={[.06,.86,0]} color="#f5f4ec"/>
  {[.37,.89,1.4].map(y=><group key={y}><Block size={[.40,.06,1.5]} position={[.10,y-.12,0]} color="#c7af8a"/>{[0,1,2,3,4].map(i=><Block key={i} size={[.26,.28+(i%2)*.1,.13]} position={[.17,y+.05,-.5+i*.22]} color={['#234766','#668f8d','#e4d6b9','#b47e5a','#849f73'][i]} radius={.005}/>)}</group>)}
  <Plant position={[0,1.66,-.45]} small/>
 </group>;
}
function OfficeWindow({position,span}:{position:V3;span:number}){
 const view=useMemo(()=>{
  const canvas=document.createElement('canvas');canvas.width=512;canvas.height=512;const ctx=canvas.getContext('2d');if(!ctx)return null;
  const sky=ctx.createLinearGradient(0,0,0,512);sky.addColorStop(0,'#bedde9');sky.addColorStop(.65,'#eef3de');sky.addColorStop(1,'#a4bd8b');ctx.fillStyle=sky;ctx.fillRect(0,0,512,512);
  ctx.fillStyle='#dae6df';[0,1,2,3,4].forEach(i=>ctx.fillRect(i*118-30,190+(i%3)*32,85,230));
  [0,1,2,3,4,5,6].forEach(i=>{ctx.fillStyle=i%2?'#a2bd89':'#bdd1a0';ctx.beginPath();ctx.ellipse(i*83-10,390+(i%2)*25,75,120,0,0,Math.PI*2);ctx.fill();});
  const texture=new CanvasTexture(canvas);texture.colorSpace=SRGBColorSpace;return texture;
 },[]);
 useEffect(()=>()=>view?.dispose(),[view]);
 return <group position={position}>
  <Block size={[.065,2.05,span]} position={[0,1.45,0]} color="#cfebee" radius={.015}/>
  <mesh position={[.041,1.45,0]} rotation={[0,Math.PI/2,0]}><planeGeometry args={[span-.15,1.88]}/><meshBasicMaterial map={view} color="#ffffff" toneMapped={false}/></mesh>
  {[-1,0,1].map(i=><Block key={i} size={[.13,.055,span+.12]} position={[.06,1.45+i,0]} color="#f7faf7" radius={.01}/>)}
  {[-1,-.5,0,.5,1].map(i=><Block key={i} size={[.13,2.18,.055]} position={[.06,1.45,i*span/2]} color="#f7faf7" radius={.01}/>)}
  <Block size={[.45,.075,span+.22]} position={[.13,.40,0]} color="#e9e9dd"/>
  <Plant position={[.13,.45,span*.37]} small/>
 </group>;
}
function OfficeStorage({position}:{position:V3}){
 return <group position={position}>
  <Block size={[.87,.78,.56]} position={[0,.40,0]} color="#e7eae3"/>
  <Block size={[.94,.06,.62]} position={[0,.82,0]} color="#c9ad86"/>
  {[.23,.48,.70].map(y=><group key={y}><Block size={[.76,.018,.015]} position={[0,y,.29]} color="#c2cfc9" radius={.005}/><Block size={[.15,.025,.03]} position={[0,y-.07,.31]} color="#68808a" radius={.008}/></group>)}
  <Block size={[.54,.25,.40]} position={[0,1.00,0]} color="#f4f5ef"/>
  <Block size={[.39,.035,.28]} position={[0,1.145,-.02]} color="#2c4756"/>
  <Block size={[.36,.025,.23]} position={[0,1.17,-.02]} color="#fffdf5" rotation={[.10,0,0]}/>
  <Block size={[.32,.035,.045]} position={[0,.98,.21]} color="#37515e" radius={.005}/>
  <Block size={[.14,.05,.07]} position={[.16,1.08,.19]} color="#7fb4bb" radius={.009}/>
 </group>;
}
function DeskDetails(){
 return <group>
  <Block size={[.43,.54,.48]} position={[-.52,.30,-.29]} color="#edf0e9"/>
  {[.18,.37,.51].map(y=><Block key={y} size={[.13,.022,.02]} position={[-.52,y,-.04]} color="#82989c" radius={.005}/>)}
  <mesh position={[-.72,.98,-.54]}><cylinderGeometry args={[.08,.08,.035,12]}/><meshStandardMaterial color="#294c5c"/></mesh>
  <Block size={[.025,.29,.025]} position={[-.72,1.13,-.54]} color="#294c5c" rotation={[0,0,-.28]}/>
  <Block size={[.22,.025,.025]} position={[-.59,1.28,-.54]} color="#294c5c" rotation={[0,0,-.14]}/>
  <mesh position={[-.48,1.25,-.54]} rotation={[0,0,.25]}><coneGeometry args={[.10,.11,14,1,true]}/><meshStandardMaterial color="#4e7b81"/></mesh>
  <mesh position={[.48,1.01,-.38]}><cylinderGeometry args={[.055,.047,.14,12]}/><meshStandardMaterial color="#c7ac82"/></mesh>
  {[-1,0,1].map(i=><Block key={i} size={[.012,.19,.012]} position={[.48+i*.022,1.12,-.38]} rotation={[i*.1,0,i*.09]} color={['#234766','#d4a05f','#668b79'][i+1]} radius={.003}/>)}
  <Block size={[.22,.012,.28]} position={[-.59,1.007,-.12]} color="#f9f6ea" rotation={[0,.12,0]} radius={.004}/>
  <mesh position={[.36,.962,.01]} scale={[1,.5,1.5]}><sphereGeometry args={[.045,12,8]}/><meshStandardMaterial color="#294657"/></mesh>
 </group>;
}
function Person({worker,seed,playing,aisleDirection,selected,th,chair}:{worker:WorkplaceWorker;seed:number;playing:boolean;aisleDirection:1|-1;selected:boolean;th:boolean;chair:{current:Group|null}}){
 const asset=HUMAN_ASSETS[seed%HUMAN_ASSETS.length];
 const [model,motion]=useLoader(OfficeHumanLoader,[asset.model,asset.walk]);
 const rig=useMemo(()=>new SkinnedWorkerRig(clone(model.scene),motion.animations[0]),[model,motion]);
 const root=useRef<Group>(null),label=useRef<Group>(null),time=useRef(0);
 useEffect(()=>()=>rig.dispose(),[rig]);
 useFrame((_,delta)=>{
  if(playing)time.current+=Math.min(delta,.05);
  const pose=humanWorkerPose(worker.status,time.current,seed,aisleDirection);
  if(root.current){root.current.position.set(pose.root[0],0,pose.root[2]);root.current.rotation.set(0,pose.yaw,0);root.current.updateMatrixWorld(true);}
  rig.update(time.current,seed,pose);
  if(chair.current){chair.current.position.z=.76+.42*pose.stand;chair.current.rotation.y=pose.stand*.10;}
  if(label.current)label.current.position.y=1.98+.42*pose.stand;
 });
 return <group ref={root} position={[0,0,.65]} rotation={[0,Math.PI,0]} name="licensed-human-worker">
  <primitive object={rig.object} dispose={null}/>
  {worker.status==='IN_REVIEW'&&<group position={[0,.94,.48]} rotation={[-.35,0,0]} scale={1.24}><Block size={[.25,.30,.018]} color="#b59873"/><Block size={[.22,.26,.006]} position={[0,0,.013]} color="#fffdf5"/>{[0,1,2].map(i=><Block key={i} size={[.14,.008,.004]} position={[0,.06-i*.05,.018]} color="#7c9b9e" radius={.002}/>)}</group>}
  <group ref={label} position={[0,1.98,0]}>
   {selected?<NameTag name={worker.name??(th?'สมาชิกที่ไม่แสดงชื่อ':'Name unavailable')} color={statusColor[worker.status]} position={[0,0,0]} scale={[2.15,.35,1]}/>:<mesh><sphereGeometry args={[.065,12,10]}/><meshBasicMaterial color={statusColor[worker.status]}/></mesh>}
  </group>
 </group>;
}
function Workstation({worker,index,position,rotation,selected,onSelect,playing,th}:{worker:WorkplaceWorker;index:number;position:V3;rotation:number;selected:boolean;onSelect:()=>void;playing:boolean;th:boolean}){
 const color=statusColor[worker.status],chair=useRef<Group>(null);
 return <group position={position} rotation={[0,rotation,0]} onClick={event=>{event.stopPropagation();onSelect();}} onPointerOver={event=>{event.stopPropagation();(event.nativeEvent.target as HTMLCanvasElement).style.cursor='pointer';}} onPointerOut={event=>{(event.nativeEvent.target as HTMLCanvasElement).style.cursor='grab';}}>
  <Block size={[2.45,.025,2.40]} position={[0,.025,.1]} color={selected?'#c8e4df':'#e5eeeb'} radius={.13}/>
  <Block size={[1.78,.10,.82]} position={[0,.88,-.27]} color="#dfc49e" radius={.05}/>
  {[-.73,.73].map(x=><Block key={x} size={[.075,.82,.56]} position={[x,.43,-.28]} color="#f5f5ed"/>)}
  <Block size={[.78,.51,.065]} position={[0,1.30,-.53]} color="#203f54"/>
  <Block size={[.69,.40,.016]} position={[0,1.31,-.487]} color="#dcebef" radius={.01}/>
  <Block size={[.23,.03,.17]} position={[0,.98,-.51]} color="#355568" radius={.01}/><Block size={[.045,.25,.045]} position={[0,1.09,-.52]} color="#355568" radius={.01}/>
  {[0,1,2,3].map(i=><Block key={i} size={[.40-i*.05,.018,.008]} position={[-.04,1.43-i*.073,-.472]} color={i===0?color:'#8fb0bb'} radius={.003}/>)}
  <Block size={[.55,.027,.18]} position={[0,.953,-.02]} color="#f8faf4" radius={.014}/>
  <Chair position={[0,0,.76]} motionRef={chair}/>
  <mesh position={[.62,1,-.07]}><cylinderGeometry args={[.065,.055,.13,14]}/><meshStandardMaterial color="#fcfcf5"/></mesh>
  <mesh position={[.69,1,-.07]} rotation={[Math.PI/2,0,0]}><torusGeometry args={[.044,.012,6,12]}/><meshStandardMaterial color="#fcfcf5"/></mesh>
  <Block size={[.22,.05,.29]} position={[-.62,.97,-.16]} color="#47878b" radius={.01}/><Plant position={[.65,.94,-.53]} small/>
  <DeskDetails/>
  <Suspense fallback={null}><Person worker={worker} seed={index} playing={playing} aisleDirection={rotation===Math.PI?-1:1} selected={selected} th={th} chair={chair}/></Suspense>
  {selected&&<mesh position={[0,.052,.1]} rotation={[-Math.PI/2,0,0]}><ringGeometry args={[1.13,1.17,48]}/><meshBasicMaterial color="#07959e"/></mesh>}
 </group>;
}
function CameraControls({width,depth,occupied,turn,resetId}:{width:number;depth:number;occupied:string;turn:number;resetId:number}){
 const {camera,gl,invalidate,size}=useThree(),control=useRef<OrbitControls|null>(null);
 useEffect(()=>{
  const controls=new OrbitControls(camera,gl.domElement);control.current=controls;controls.enablePan=false;controls.minPolarAngle=.25;controls.maxPolarAngle=Math.PI*.46;controls.minDistance=3;const changed=()=>invalidate();controls.addEventListener('change',changed);
  return()=>{controls.removeEventListener('change',changed);controls.dispose();control.current=null;};
 },[camera,gl,invalidate]);
 useEffect(()=>{
  let radius=Math.max(4.8,Math.max(width,depth)*.60)*Math.max(1,.78/(size.width/size.height));const angle=.66+turn*.065,target=new Vector3(0,1.05,-.10);
  // Fit actual workers and signs. Empty floor/window edges may crop, as in the office reference.
  const bounds=(JSON.parse(occupied) as V3[]).map(point=>new Vector3(...point));
  for(let attempt=0;attempt<24;attempt++){
   camera.far=Math.max(100,radius*4);camera.updateProjectionMatrix();camera.position.set(Math.sin(angle)*radius,radius*.56,Math.cos(angle)*radius);camera.lookAt(target);camera.updateMatrixWorld();
   if(bounds.every(point=>{const projected=point.clone().project(camera);return Math.abs(projected.x)<=.97&&Math.abs(projected.y)<=.97;}))break;
   radius*=1.06;
  }
  if(control.current){control.current.maxDistance=Math.max(50,radius*2);control.current.target.copy(target);control.current.update();}invalidate();
 },[camera,width,depth,occupied,turn,resetId,invalidate,size.width,size.height]);
 return null;
}
function ProjectBoard({workers,th,position}:{workers:WorkplaceWorker[];th:boolean;position:V3}){
 const projects=[...new Map(workers.flatMap(worker=>worker.projects).map(project=>[project.id,project])).values()],labels=projects.map(project=>project.name??(project.kind==='routine'?(th?'งานประจำ':'Routine work'):(th?'ไม่มีชื่อโปรเจกต์ในขอบเขตนี้':'Project name unavailable')));
 const text=JSON.stringify(labels);
 const texture=useMemo(()=>{
  const canvas=document.createElement('canvas');canvas.width=1024;canvas.height=640;const ctx=canvas.getContext('2d');if(!ctx)return null;
  ctx.fillStyle='#fcfdf8';ctx.fillRect(0,0,1024,640);ctx.fillStyle='#193d59';ctx.font='600 72px system-ui';ctx.fillText(th?'โปรเจกต์':'Projects',50,100,924);
  (JSON.parse(text) as string[]).slice(0,3).forEach((label,index)=>{const y=148+index*142;ctx.fillStyle=index%2?'#e8eef4':'#e4efeb';ctx.beginPath();ctx.roundRect(40,y,944,120,14);ctx.fill();ctx.fillStyle='#215264';ctx.font='500 64px system-ui';ctx.fillText(label.length>36?label.slice(0,35)+'…':label,65,y+80,894);});
  const map=new CanvasTexture(canvas);map.colorSpace=SRGBColorSpace;return map;
 },[text,th]);
 useEffect(()=>()=>texture?.dispose(),[texture]);
 return <group position={position}>
  <Block size={[3,1.72,.09]} position={[0,1.5,0]} color="#92adb4"/>
  <mesh position={[0,1.5,.058]}><planeGeometry args={[2.87,1.59]}/><meshBasicMaterial map={texture} color="#ffffff" toneMapped={false}/></mesh>
  {[-1.1,1.1].map(x=><Block key={x} size={[.04,.7,.04]} position={[x,.35,0]} color="#78979f"/>)}
 </group>;
}
function Office({workers,selected,onSelect,playing,turn,resetId,th}:Omit<Props,'onFallback'>){
 const {width,depth,zones}=workplaceLayout(workers);
 // Stable primitive dependency: selecting a member must not reset the user's camera.
 const occupied=JSON.stringify(zones.flatMap(zone=>[
  ...[-1.2,1.2].flatMap(dx=>[-1.2,1.2].map(dz=>[zone.x+dx,2.90,zone.z-zone.depth/2+.1+dz])),
  ...zone.workers.flatMap((_,index)=>{
   const [x,,z]=deskPosition(zone,index),angle=index%2===0?Math.PI:-Math.PI/2;
   return [[0,0],[1.15,0],[1.15,-.8]].flatMap(([walkX,walkZ])=>{
    const localX=walkX*(angle===Math.PI?-1:1),localZ=.65+walkZ,worldX=zone.x+x+Math.cos(angle)*localX+Math.sin(angle)*localZ,worldZ=zone.z+z-Math.sin(angle)*localX+Math.cos(angle)*localZ;
    return [...[-.3,.3].flatMap(dx=>[-.3,.3].map(dz=>[worldX+dx,.02,worldZ+dz])),...[-.85,.85].flatMap(dx=>[-.85,.85].map(dz=>[worldX+dx,2.55,worldZ+dz]))];
   });
  })
 ]));
 return <>
  <color attach="background" args={['#eaf2f5']}/><ambientLight intensity={.65}/><hemisphereLight args={['#ffffff','#bdd3d6',1.2]}/>
  <directionalLight castShadow position={[-5,9,6]} color="#fff4e2" intensity={2.2} shadow-mapSize={[1024,1024]} shadow-camera-left={-20} shadow-camera-right={20} shadow-camera-top={20} shadow-camera-bottom={-20} shadow-bias={-.0005}/>
  <CameraControls width={width} depth={depth} occupied={occupied} turn={turn} resetId={resetId}/>
  <Block size={[width,.22,depth]} position={[0,-.17,0]} color="#c3d4df" radius={.12}/><Block size={[width-.1,.05,depth-.1]} position={[0,-.035,0]} color="#f2f6f3" radius={.10}/>
  {zones.map(zone=><group key={zone.id} position={[zone.x,0,zone.z]}>
   <Block size={[zone.width-.1,.013,zone.depth-.1]} position={[0,.005,0]} color="#ecf1ec" radius={.08}/>
   <Block size={[zone.width,1.2,.09]} position={[0,.56,-zone.depth/2+.04]} color="#dce8e7" radius={.02}/>
   <OfficeWindow position={[-zone.width/2+.04,0,-.10]} span={zone.depth-.9}/>
   <Bookshelf position={[-zone.width/2+.34,0,-.15]}/>
   <Plant position={[zone.width/2-.4,0,-zone.depth/2+.5]}/>
   <OfficeStorage position={[zone.width/2-.58,0,-zone.depth/2+1.48]}/>
   <Plant position={[-zone.width/2+.5,0,zone.depth/2-.55]}/>
   {Array.from({length:Math.max(1,Math.floor(zone.depth/1.3))},(_,i)=><Block key={i} size={[zone.width-.2,.006,.012]} position={[0,.018,-zone.depth/2+.5+i*1.3]} color="#dce5df" radius={.002}/>)}
   <NameTag name={zone.workers[0].teamName} color="#193d59" position={[0,2.65,-zone.depth/2+.1]} scale={[3.1,.43,1]}/>
   <ProjectBoard workers={zone.workers} th={th} position={[.25,0,-zone.depth/2+.38]}/>
   {zone.workers.map((worker,index)=>{
    return <Workstation key={worker.key} worker={worker} index={workers.indexOf(worker)} position={deskPosition(zone,index)} rotation={index%2===0?Math.PI:-Math.PI/2} selected={selected===worker.key} onSelect={()=>onSelect(worker.key)} playing={playing} th={th}/>;
   })}
   {zone.workers.length===1?<MeetingNook position={[1.45,0,1.25]} small/>:zone.workers.length<zone.columns*zone.rows?<MeetingNook position={[(zone.columns-1)/2*2.65,0,(zone.rows-1)/2*2.65+.35]}/>:null}
  </group>)}
 </>;
}
class SceneBoundary extends Component<{children:ReactNode;fallback:ReactNode},{failed:boolean}>{
 state={failed:false};static getDerivedStateFromError(){return {failed:true};}render(){return this.state.failed?this.props.fallback:this.props.children;}
}
export default function WorkplaceScene(props:Props){
 const [visible,setVisible]=useState(true);
 useEffect(()=>{const update=()=>setVisible(document.visibilityState==='visible');update();document.addEventListener('visibilitychange',update);return()=>document.removeEventListener('visibilitychange',update);},[]);
 return <SceneBoundary fallback={<div className="workplace-unavailable" role="status"><p>{props.th?'อุปกรณ์นี้ยังแสดงฉาก 3D ไม่ได้':'The 3D scene is unavailable on this device.'}</p><button className="button secondary" onClick={props.onFallback}>{props.th?'เปิดรายการ 2D':'Open 2D list'}</button></div>}>
  <Canvas className="workplace-canvas" role="img" aria-label={props.th?'สำนักงาน 3D พร้อมตัวแทนสมาชิกและงาน':'3D office with member workers and assigned tasks'} frameloop={props.playing&&visible?'always':'demand'} dpr={[1,1.5]} shadows="percentage" camera={{fov:42,near:.1,far:100}} gl={{antialias:true,alpha:false}}><Office {...props} playing={props.playing&&visible}/></Canvas>
 </SceneBoundary>;
}
