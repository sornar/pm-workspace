'use client';
import {Component,useEffect,useMemo,useRef,useState,Suspense,type ReactNode} from 'react';
import {Canvas,useFrame,useThree,useLoader} from '@react-three/fiber';
import {Group,LoadingManager,TextureLoader,DoubleSide,type Mesh,type Texture} from 'three';
import {RoundedBoxGeometry} from 'three/addons/geometries/RoundedBoxGeometry.js';
import type {WorkplaceWorker} from '@/domain/work-map';
import {CameraRig,type Navigation} from './office-camera';
import {consolePose,consoleSegment,locationOf,rooms,profiles,officeFrameBudget,signHeight,type Room,type Level,type Quality} from './office-layout';
import {deskChair,fitOut} from './office-furniture';
import {deskContacts,desks,floorContacts,floor as floorSize,rearWindow} from './office-surfaces';
import {officeView,stationaryBounds,workstation,type OfficeView} from './office-visibility';
import {consoleGlass,flooring,partition,skyline,grain,roomReflections,signage,upholstery,type Display} from './office-materials';
import type {Choice} from './desk-filters';
import {humanWorkerPose} from './worker-rig';
import {HUMAN_ASSETS,SkinnedWorkerRig} from './skinned-worker-rig';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {clone} from 'three/addons/utils/SkeletonUtils.js';

// Embedded images use img-src data:, without relaxing the application's connect-src policy.
class OfficeHumanLoader extends GLTFLoader {
 constructor(){const manager=new LoadingManager();super(manager);manager.addHandler(new RegExp('^data:image/webp;base64,'),new TextureLoader(manager));}
}


interface Props extends Navigation {
 room:Room;worker?:WorkplaceWorker;onSelect:()=>void;playing:boolean;onFallback:()=>void;th:boolean;
 displays:Record<Room,Display>;onRoom:(room:Room)=>void;night:boolean;quality:Quality;
 desk?:{room:keyof typeof consolePose;choices:Choice[];note?:string;onChoose:(index:number)=>void};
}
type V3=[number,number,number];
const statusColor={IN_PROGRESS:'#3387c4',BLOCKED:'#d45858',IN_REVIEW:'#9268b8',NOT_STARTED:'#82939b',DONE:'#338769',CANCELLED:'#82939b'};
function Block({size,position=[0,0,0],color,rotation=[0,0,0],radius=.04}:{size:V3;position?:V3;color:string;rotation?:V3;radius?:number}){
 const [width,height,depth]=size,geometry=useMemo(()=>new RoundedBoxGeometry(width,height,depth,1,radius),[width,height,depth,radius]);
 useEffect(()=>()=>geometry.dispose(),[geometry]);
 return <mesh position={position} rotation={rotation} geometry={geometry} castShadow receiveShadow><meshStandardMaterial color={color} roughness={.7}/></mesh>;
}

interface Sight {viewState:OfficeView;shadows:boolean}
function Person({worker,seed,playing,aisleDirection,chair,viewState,shadows}:Sight&{worker:WorkplaceWorker;seed:number;playing:boolean;aisleDirection:1|-1;chair:{current:Group|null}}){
 const asset=HUMAN_ASSETS[seed%HUMAN_ASSETS.length];
 const [model,motion]=useLoader(OfficeHumanLoader,[asset.model,asset.walk]);
 const rig=useMemo(()=>new SkinnedWorkerRig(clone(model.scene),motion.animations[0]),[model,motion]);
 const root=useRef<Group>(null),label=useRef<Group>(null),time=useRef(0);
 // In demand mode, camera moves do not need to rebuild a resting skeleton.
 const posed=useRef<{rig:SkinnedWorkerRig;status:WorkplaceWorker['status']}|null>(null);
 useEffect(()=>()=>rig.dispose(),[rig]);
 // Restart on play or re-entry. Once hidden, only a camera, scene or
 // visibility change needs to wake the canvas again.
 const wake=useThree(state=>state.invalidate);
 useEffect(()=>{if(playing)wake()},[playing,wake,rig]);
 useFrame(({invalidate},delta)=>{
  // Freeze the visible pose and skip rig solves and skinning outside the
  // entire workstation envelope. Shadow profiles still need off-screen casters.
  const visible=shadows||viewState.frustum.intersectsBox(workstation);
  if(root.current)root.current.visible=visible;
  if(!visible){posed.current=null;return}
  if(playing){time.current+=Math.min(delta,.05);invalidate()}
  const same=posed.current?.rig===rig&&posed.current.status===worker.status;
  if(!playing&&same)return;
  if(!same)posed.current={rig,status:worker.status};
  const pose=humanWorkerPose(worker.status,time.current,seed,aisleDirection);
  if(root.current){root.current.position.set(pose.root[0],0,pose.root[2]);root.current.rotation.set(0,pose.yaw,0);root.current.updateMatrixWorld(true);}
  rig.update(time.current,seed,pose);
  if(chair.current){chair.current.position.z=.76+.42*pose.stand;chair.current.rotation.y=pose.stand*.10;}
  if(label.current)label.current.position.y=1.79+.42*pose.stand;
 });
 return <group ref={root} position={[0,0,.65]} rotation={[0,Math.PI,0]} name="licensed-human-worker">
  <primitive object={rig.object} dispose={null}/>
  {worker.status==='IN_REVIEW'&&<group position={[0,.94,.48]} rotation={[-.35,0,0]} scale={1.24}><Block size={[.25,.30,.018]} color="#b59873"/><Block size={[.22,.26,.006]} position={[0,0,.013]} color="#fffdf5"/>{[0,1,2].map(i=><Block key={i} size={[.14,.008,.004]} position={[0,.06-i*.05,.018]} color="#7c9b9e" radius={.002}/>)}</group>}
  <group ref={label} position={[0,1.98,0]}>
   <mesh><sphereGeometry args={[.045,12,10]}/><meshBasicMaterial color={statusColor[worker.status]}/></mesh>
  </group>
 </group>;
}

function Representative({worker,onSelect,playing,fabric,viewState,shadows}:Sight&Pick<Props,'worker'|'onSelect'|'playing'>&{fabric:Texture}){
 const model=useMemo(()=>deskChair(fabric),[fabric]);
 useEffect(()=>()=>model.dispose(),[model]);
 const chair=useRef<Group>(null);
 return <group position={[-.89,0,-3.81]} rotation={[0,Math.PI,0]} onClick={e=>{e.stopPropagation();if(e.delta<6)onSelect()}}>
  <group ref={chair} position={[0,0,.76]}><primitive object={model.group} dispose={null}/></group>
  {worker&&<Suspense fallback={null}><Person worker={worker} viewState={viewState} shadows={shadows} seed={0} playing={playing} aisleDirection={1} chair={chair}/></Suspense>}
 </group>;
}
function TableScreen({room,choices,note,onChoose}:NonNullable<Props['desk']>){
 const {width,height,y,z,tilt}=consolePose[room];
 const texture=useMemo(()=>consoleGlass(choices,note),[choices,note]);
 // Move the highlight between segments without repainting the console
 // texture on every pointer event or keeping a demand canvas awake.
 const line=useRef<Mesh>(null),invalidate=useThree(state=>state.invalidate);
 const highlight=(index:number|null)=>{
  if(!line.current)return;
  const x=index===null?0:(index-1)*width/3;
  if(line.current.visible===(index!==null)&&line.current.position.x===x)return;
  line.current.visible=index!==null;line.current.position.x=x;invalidate();
 };
 useEffect(()=>()=>texture.dispose(),[texture]);
 return <mesh position={[0,y,z]} rotation={[tilt,0,0]}
  onPointerOver={e=>{e.stopPropagation();(e.nativeEvent.target as HTMLElement).style.cursor=note?'grab':'pointer'}}
  onPointerMove={e=>{e.stopPropagation();highlight(!note&&e.uv?consoleSegment(e.uv.x):null)}}
  onPointerOut={e=>{highlight(null);(e.nativeEvent.target as HTMLElement).style.cursor='grab'}}
  onClick={e=>{
   e.stopPropagation();
   if(note)return;
   const index=e.uv&&consoleSegment(e.uv.x);
   // The first choice is the all-items reset, available by pressing the active segment.
   if(index!=null&&e.delta<6)onChoose(choices[index+1].active?0:index+1);
  }}>
  <planeGeometry args={[width,height]}/><meshBasicMaterial map={texture} toneMapped={false}/>
  {!note&&<mesh ref={line} visible={false} position={[0,.019-height/2,.003]} raycast={()=>{}}>
   <planeGeometry args={[width/3-.06,.019]}/><meshBasicMaterial color="#fff6c6" toneMapped={false}/>
  </mesh>}
 </mesh>;
}

interface BayProps extends Sight {
 room:Room;wood:Texture;fabric:Texture;sky:Texture;floor:Texture;glass:Texture;night:boolean;
 detail:boolean;display:Display;onRoom:Props['onRoom'];desk?:Props['desk'];
}
function Bay({room,wood,fabric,sky,floor,glass,night,detail,shadows,display,onRoom,desk,viewState}:BayProps){
 const {x,side}=locationOf(room);
 const outfit=useMemo(()=>fitOut(room,wood,night,detail,fabric),[room,wood,night,detail,fabric]);
 const panels=useRef<Group>(null);
 const rear=useMemo(()=>rearWindow(room),[room]);
 const floorShadow=useMemo(()=>floorContacts(room),[room]);
 const tableShadow=useMemo(()=>deskContacts(room),[room]);
 useEffect(()=>()=>{floorShadow.dispose();tableShadow.dispose();rear.dispose()},[floorShadow,tableShadow,rear]);
 const surface=desks[room];
 const clip=useRef<{group:Group;revision:number;boxes:ReturnType<typeof stationaryBounds>;shadows:boolean}|null>(null);
 useFrame(()=>{
  if(!panels.current)return;
  if(clip.current?.group!==outfit.group||clip.current.shadows!==shadows){
   clip.current={group:outfit.group,revision:-1,boxes:stationaryBounds(outfit.group,panels.current),shadows};
  }
  const frame=clip.current;
  if(frame.revision===viewState.revision)return;
  frame.revision=viewState.revision;
  for(const [mesh,box] of frame.boxes){
   mesh.visible=(shadows&&mesh.castShadow)||viewState.frustum.intersectsBox(box);
  }
 });
 const {title,stat,caption,alert,basis,secondary,ratio}=display;
 const sign=useMemo(()=>signage(room,{title,stat,caption,alert,basis,secondary,ratio}),[room,title,stat,caption,alert,basis,secondary,ratio]);
 useEffect(()=>()=>outfit.dispose(),[outfit]);
 useEffect(()=>()=>sign.dispose(),[sign]);
 return <group position={[x,0,0]} rotation={[0,side===1?0:Math.PI,0]}>
  <primitive object={outfit.group} dispose={null}/>
  {desk&&<TableScreen {...desk}/>}
  <group ref={panels}>
  <mesh position={[0,0,floorSize.z]} rotation={[-Math.PI/2,0,0]} receiveShadow onClick={e=>{if(e.delta<6){e.stopPropagation();onRoom(room)}}}>
   <planeGeometry args={[floorSize.width,floorSize.depth]}/>
   {shadows?<meshStandardMaterial map={floor} aoMap={floorShadow} roughness={.72}/>
    :<meshBasicMaterial map={floor} aoMap={floorShadow} toneMapped={false}/>}
  </mesh>
  <mesh position={[surface.x,surface.height+surface.thickness/2+.0005,surface.z]} rotation={[-Math.PI/2,0,0]} receiveShadow>
   <planeGeometry args={[surface.width,surface.depth]}/>
   {shadows?<meshStandardMaterial map={wood} aoMap={tableShadow} roughness={.39} polygonOffset polygonOffsetFactor={-1}/>
    :<meshBasicMaterial map={wood} aoMap={tableShadow} color={night?'#c89276':'#fff0de'} toneMapped={false} polygonOffset polygonOffsetFactor={-1}/>}
  </mesh>
  <mesh position={[0,1.68,-6.87]} geometry={rear}><meshBasicMaterial map={sky} toneMapped={false}/></mesh>
  <mesh position={[0,signHeight(room),-6.237]} onClick={e=>{e.stopPropagation();if(e.delta<6)onRoom(room)}}
   onPointerOver={e=>{e.stopPropagation();(e.nativeEvent.target as HTMLElement).style.cursor='pointer'}}
   onPointerOut={e=>{(e.nativeEvent.target as HTMLElement).style.cursor='grab'}}>
   <planeGeometry args={[3.04,1.52]}/><meshBasicMaterial map={sign} polygonOffset polygonOffsetFactor={-1} polygonOffsetUnits={-4} toneMapped={false}/>
  </mesh>
  <mesh position={[-3.36,1.68,-4.02]} rotation={[0,Math.PI/2,0]}>
   <planeGeometry args={[5.29,3.3]}/>
   <meshBasicMaterial map={glass} transparent opacity={night?.84:.65} depthWrite={false} side={DoubleSide} forceSinglePass toneMapped={false}/>
  </mesh>
  </group>
 </group>;
}
function FrameBudget({level,active,playing,travelling,lower}:{level:Level;active:boolean;playing:boolean;travelling:{current:boolean};lower:(level:Level)=>void}){
 const sample=useMemo(()=>officeFrameBudget(level),[level]);
 const firstFrame=useRef(true);
 useFrame(({gl,scene,camera},delta)=>{
  // Queue the compact room's shaders together before the first draw queries
  // each linked program. Keep adaptive downgrades and shadow passes unchanged.
  if(firstFrame.current){
   firstFrame.current=false;
   if(level==='Low')gl.compile(scene,camera);
  }
  if(level==='Low')return;
  const next=sample(active&&(playing||travelling.current),delta);
  if(next)lower(next);
 });
 return null;
}
function ContextGuard({lost,th}:{lost:()=>void;th:boolean}){
 const {gl}=useThree();
 useEffect(()=>{
  const el=gl.domElement;
  el.setAttribute('aria-label',th?'สำรวจสำนักงานด้วยปุ่มลูกศร':'Explore the office with the arrow keys');
  const failure=(e:Event)=>{e.preventDefault();lost()};
  el.addEventListener('webglcontextlost',failure);
  return()=>el.removeEventListener('webglcontextlost',failure);
 },[gl,lost,th]);
 return null;
}
function Reflections({sky,night}:{sky:Texture;night:boolean}){
 const cube=useMemo(()=>roomReflections(sky,night),[sky,night]);
 useEffect(()=>()=>cube.dispose(),[cube]);
 return <primitive attach="environment" object={cube} dispose={null}/>;
}
function Interior(props:Props&{level:Level;travelling:{current:boolean}}){
 const {night,displays,onRoom,level}=props;
 const viewState=useMemo(officeView,[]);
 const fabric=useMemo(upholstery,[]);
 useEffect(()=>()=>fabric.dispose(),[fabric]);
 const wood=useMemo(grain,[]),sky=useMemo(()=>skyline(night),[night]);
 const floors=useMemo(()=>flooring(night),[night]);
 const glass=useMemo(()=>partition(sky,night),[sky,night]);
 useEffect(()=>()=>glass.dispose(),[glass]);
 useEffect(()=>()=>floors.dispose(),[floors]);
 useEffect(()=>()=>wood.dispose(),[wood]);
 useEffect(()=>()=>sky.dispose(),[sky]);
 const shadows=profiles[level].shadow;
 return <>
  <color attach="background" args={[night?'#172331':'#c2d7de']}/>
  <hemisphereLight args={[night?'#c5d5f6':'#e2efff',night?'#9d7254':'#caa785',night?.72:1.43]}/>
  <directionalLight position={[6,7,-8]} color={night?'#ffbd82':'#ffecd1'} intensity={night?.64:2.39} castShadow={!!shadows}
   shadow-mapSize={[shadows||512,shadows||512]} shadow-camera-left={-12} shadow-camera-right={12} shadow-camera-top={10} shadow-camera-bottom={-10} shadow-bias={-.00045}/>
  <directionalLight position={[3,4,5]} color={night?'#86a5e3':'#e3f5ff'} intensity={night?.46:1.04}/>
  <pointLight position={[locationOf(props.room).x,2.6,-3.85*locationOf(props.room).side]} intensity={night?11:4.5} distance={7} color="#ffcd94"/>
  {!!shadows&&<Reflections sky={sky} night={night}/>}
  <CameraRig {...props} viewState={viewState}/>
  {rooms.map(room=><Bay key={room} room={room} viewState={viewState} glass={glass} floor={room==='Team'?floors.team:floors.standard} wood={wood} fabric={fabric} sky={sky} night={night} detail={level!=='Low'} shadows={!!shadows} display={displays[room]} onRoom={onRoom} desk={room===props.desk?.room?props.desk:undefined}/>)}
  {[-1,1].map(s=><mesh key={s} rotation={[0,-s*Math.PI/2,0]} position={[s*10.24,1.7,0]}><planeGeometry args={[13.8,3.54]}/><meshBasicMaterial map={sky} toneMapped={false}/></mesh>)}
  <Representative {...props} fabric={fabric} viewState={viewState} shadows={!!shadows}/>
 </>;
}
class SceneBoundary extends Component<{children:ReactNode;fallback:ReactNode},{failed:boolean}>{
 state={failed:false};static getDerivedStateFromError(){return {failed:true};}render(){return this.state.failed?this.props.fallback:this.props.children;}
}

function AdaptiveOffice(props:Props){
 const travelling=useRef(false);
 const [visible,setVisible]=useState(true),[inView,setInView]=useState(true);
 const [lost,setLost]=useState(false),node=useRef<HTMLDivElement>(null);
 const [auto,setAuto]=useState<Level>(()=>window.innerWidth<768||navigator.hardwareConcurrency<4?'Low':'Medium');
 const level=props.quality==='Auto'?auto:props.quality;
 const profile=profiles[level],active=visible&&inView;
 // WebGL fixes the sample count at context creation. Reserve smoothing
 // for desktops with spare cores, retaining compact buffers on mobile.
 const [smooth]=useState(()=>props.quality==='Auto'
  ?window.innerWidth>=1024&&window.innerWidth<=1920&&navigator.hardwareConcurrency>=8
  :Boolean(profile.samples));
 const limit=level==='Low'&&props.quality==='Auto'&&window.innerWidth>=768?.55:profile.dpr;
 const playing=props.playing&&active&&!!props.worker&&props.room==='Team';
 useEffect(()=>{
  const update=()=>setVisible(document.visibilityState==='visible');update();
  document.addEventListener('visibilitychange',update);
  const observer=new IntersectionObserver(([entry])=>setInView(entry.isIntersecting));
  if(node.current)observer.observe(node.current);
  return()=>{document.removeEventListener('visibilitychange',update);observer.disconnect()};
 },[]);
 const fallback=<div className="workplace-unavailable" role="status"><p>{props.th?'ไม่สามารถแสดงสำนักงาน 3D ได้':'The 3D scene is unavailable on this device.'}</p><button className="button secondary" onClick={props.onFallback}>{props.th?'เปิดรายการ 2D':'Open 2D list'}</button></div>;
 return <div className="office-renderer" ref={node}>
  <SceneBoundary fallback={fallback}>{lost?fallback:
   <Canvas className="workplace-canvas" role="group" aria-label={props.th?'สำนักงาน 3D':'3D office'} frameloop={active?'demand':'never'}
    dpr={Math.min(Math.max(1,window.devicePixelRatio||1)*(level==='Ultra'?1.5:1),limit)} shadows={profile.shadow?'percentage':false}
    camera={{fov:54,near:.12,far:48}} gl={{antialias:smooth,alpha:false,powerPreference:'default'}}>
    <ContextGuard th={props.th} lost={()=>setLost(true)}/>
    <Interior {...props} level={level} playing={playing} travelling={travelling}/>
    <FrameBudget level={level} active={active&&props.quality==='Auto'} playing={playing} travelling={travelling} lower={setAuto}/>
   </Canvas>}</SceneBoundary>
  {!lost&&<span className="office-quality" aria-hidden="true">{level.toUpperCase()}</span>}
 </div>;
}
export default function WorkplaceScene(props:Props){
 return <AdaptiveOffice key={props.quality} {...props}/>;
}
