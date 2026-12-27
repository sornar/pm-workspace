import {desks,planters} from './office-surfaces.ts';
import {BoxGeometry,CylinderGeometry,BufferGeometry,Float32BufferAttribute,DoubleSide,InstancedMesh,Group,Matrix4,Vector3,Euler,Quaternion,Color,MeshBasicMaterial,MeshStandardMaterial,type Texture} from 'three';
import {consolePose,rooms,signHeight,type Room} from './office-layout.ts';

type Point=[number,number,number];
type Part={matrix:Matrix4;color:Color};
// A creased blade with a centre vein. Each instance grows from its stem.
// Five cross sections share vertices in place of a closed 100-triangle ellipsoid.
export function leafBlade(){
 const geometry=new BufferGeometry(),vertices:number[]=[],indices:number[]=[],colors:number[]=[];
 const sections=[.016,.75,1,.68,.008];
 for(const [i,width] of sections.entries()){
  const t=i/(sections.length-1);
  for(const edge of [-1,0,1]){
   vertices.push(edge*width,t,.9*t*t+Math.abs(edge)*width*.25);
   const value=(.48+t*.52)*(edge===0?1:edge<0?.72:.86);
   colors.push(value,value,value);
  }
  if(i===0)continue;
  const v=(i-1)*3;
  for(const j of [v,v+1])indices.push(j,j+1,j+3,j+3,j+1,j+4);
 }
 geometry.setAttribute('position',new Float32BufferAttribute(vertices,3));
 geometry.setAttribute('color',new Float32BufferAttribute(colors,3));
 geometry.setIndex(indices);geometry.computeVertexNormals();
 return geometry;
}

const dark='#2c373c',metal='#89928f';
// Muted stains distinguish the rooms without another set of textures.
const joinery:Record<Room,string>={
 Projects:'#b6dbca',Team:'#efe8d8',Executive:'#bb8868',
 Review:'#edc9a3',KPI:'#8cabbf',Operations:'#c4cbd1'
};

// Three strips per axis preserve the bevels and UV seams of the seat. Sharing
// vertices within each face cuts 324 vertex records to 96 without losing triangles.
function cushion(){
 const mesh=new BoxGeometry(2,2,2,3,3,3);
 const p=mesh.getAttribute('position'),n=mesh.getAttribute('normal');
 const corner=new Vector3(),normal=new Vector3(),radius=.34;
 for(let i=0;i<p.count;i++){
  corner.fromBufferAttribute(p,i);
  normal.set(
   Math.abs(corner.x)>.9?Math.sign(corner.x):0,
   Math.abs(corner.y)>.9?Math.sign(corner.y):0,
   Math.abs(corner.z)>.9?Math.sign(corner.z):0
  ).normalize();
  corner.set(Math.sign(corner.x),Math.sign(corner.y),Math.sign(corner.z));
  corner.multiplyScalar(1-radius).addScaledVector(normal,radius);
  p.setXYZ(i,corner.x,corner.y,corner.z);
  n.setXYZ(i,normal.x,normal.y,normal.z);
 }
 return mesh;
}

// A room and the articulated workstation use the same part library. Only the
// moving chair needs its own transform. Instances and finishes belong to the kit.
function furnishings(wood:Texture|null,fabric:Texture|null,detail=true){
 const group=new Group(),meshes:InstancedMesh[]=[];
 const finishes={
  stone:new MeshStandardMaterial({roughness:.83}),
  oak:new MeshStandardMaterial({map:wood,roughness:.56,vertexColors:true}),
  bronze:new MeshStandardMaterial({metalness:.29,roughness:.31,vertexColors:true}),
  glow:new MeshBasicMaterial({toneMapped:false}),
  textile:new MeshStandardMaterial({map:fabric,roughness:.86}),
  leaf:new MeshStandardMaterial({roughness:.46,side:DoubleSide,vertexColors:true}),
  pot:new MeshStandardMaterial({roughness:.42,vertexColors:true})
 };
 type Finish=keyof typeof finishes;
 const batches=new Map<Finish,Part[]>();
 const solid=(finish:Finish,position:Point,size:Point,color:string,rotation:Point=[0,0,0])=>{
  const matrix=new Matrix4().compose(new Vector3(...position),new Quaternion().setFromEuler(new Euler(...rotation,finish==='leaf'?'YXZ':'XYZ')),new Vector3(...size));
  const parts=batches.get(finish)??[];parts.push({matrix,color:new Color(color)});batches.set(finish,parts);
 };
 const seat=(x:number,z:number,dir:number,color:string,back='#384c4f',moving=false)=>{
  solid('textile',[x,moving?.462:.475,z],[.31,.078,.29],color);
  solid('textile',[x,.814,z+.302*dir],[.292,.338,.036],back,[-.12*dir,0,0]);
  solid('textile',[x,.809,z+.247*dir],[.306,.348,.073],color,[-.12*dir,0,0]);
  // A raised bolster, stitched back and powder-coated upright share the existing batches.
  solid('textile',[x,.756,z+.172*dir],[.258,.083,.026],color,[-.12*dir,0,0]);
  for(const edge of [-1,1]){
   solid('textile',[x+edge*.237,.817,z+.341*dir],[.008,.208,.012],color,[-.12*dir,0,0]);
  }
  solid('bronze',[x,.68,z+.35*dir],[.067,.29,.03],dark,[-.12*dir,0,0]);
  solid('pot',[x,.23,z],[.07,.43,.07],metal);
  solid('bronze',[x,.53,z+.24*dir],[.062,.51,.043],dark);
  for(const s of [-1,1]){
   solid('bronze',[x+s*.32,.56,z],[.029,.33,.032],dark);
   solid('textile',[x+s*.32,.71,z],[.031,.026,.17],'#333639');
  }
  for(let i=0;i<5;i++){const a=i*Math.PI*.4;solid('bronze',[x+Math.sin(a)*.145,.084,z+Math.cos(a)*.145],[.04,.045,.31],dark,[0,a,0]);
   solid('pot',[x+Math.sin(a)*.29,.049,z+Math.cos(a)*.29],[.098,.059,.098],dark,[0,a,Math.PI/2]);
  }
 };
 const build=()=>{
  for(const [finish,parts] of batches){
   const geometry=finish==='pot'?new CylinderGeometry(.5,.44,1,detail?14:10):
    finish==='textile'?cushion():finish==='leaf'?leafBlade():new BoxGeometry();
   if(finishes[finish].vertexColors&&finish!=='leaf'){
    // Ground-facing surfaces receive weaker, warmer bounce from the floor.
    const position=geometry.getAttribute('position'),normal=geometry.getAttribute('normal');
    const colors=new Float32Array(position.count*3);
    for(let i=0;i<position.count;i++){
     const weight=(position.getY(i)+.5)*.34+.66;
     const light=weight*(.93+.07*normal.getY(i));
     colors[i*3]=light;colors[i*3+1]=light*weight;colors[i*3+2]=light*weight*weight;
    }
    geometry.setAttribute('color',new Float32BufferAttribute(colors,3));
   }
   const mesh=new InstancedMesh(geometry,finishes[finish],parts.length);
   parts.forEach((p,i)=>{mesh.setMatrixAt(i,p.matrix);mesh.setColorAt(i,p.color)});
   mesh.castShadow=finish!=='glow'&&finish!=='stone';mesh.receiveShadow=true;
   mesh.computeBoundingBox();mesh.computeBoundingSphere();
   mesh.matrixAutoUpdate=false;group.add(mesh);meshes.push(mesh);
  }
  return {group,batches:meshes,dispose(){
   for(const m of group.children)if(m instanceof InstancedMesh){m.dispose();m.geometry.dispose()}
   Object.values(finishes).forEach(m=>m.dispose());
  }};
 };
 return {solid,seat,build};
}

export function deskChair(fabric:Texture){
 const {seat,build}=furnishings(null,fabric);
 seat(0,0,1,'#527e87','#385b6b',true);
 return build();
}

export function fitOut(room:Room,wood:Texture,night:boolean,detail:boolean,fabric:Texture|null=null){
 const {solid,seat,build}=furnishings(wood,fabric,detail);
 const warm=night?'#ffcb87':'#fff4dc';
 const plant=(x:number,z:number,h:number)=>{
  const seed=(rooms.indexOf(room)+1)*1.79+(x<0?.42:2.87);
  solid('pot',[x,.28,z],[.56,.56,.56],x<0?'#7e8c88':'#b4ac96');
  solid('pot',[x,.535,z],[.562,.015,.562],'#967549');
  if(detail)for(const y of [.076,.098,.49])solid('pot',[x,y,z],[.50+y*.124,.009,.50+y*.124],'#bfa074');
  solid('pot',[x,.036,z],[.512,.072,.512],dark);
  solid('pot',[x,.56,z],[.568,.04,.568],'#dfd4c3');
  solid('pot',[x,.58,z],[.51,.025,.51],'#372b21');
  for(let i=0;i<(detail?28:16);i++){
   const a=i*2.4+seed,r=.124+Math.sin(i*3.17+seed)*.097;
   const crown=(i%9)/8;
   const reach=h*(.37+crown*.44+.068*Math.sin(a*4))*(.95+.05*Math.cos(seed+i));
   const dx=Math.sin(a)*r,dz=Math.cos(a)*r;
   const stem=reach*(.58+.14*crown);
   solid('stone',[x+dx*.5,.585+stem*.5,z+dz*.5],[.012,Math.hypot(r,stem),.012],'#405738',[Math.atan2(dz,stem),0,-Math.atan2(dx,Math.hypot(stem,dz))]);
   solid('leaf',[x+dx,.585+stem,z+dz],[.112+.037*Math.cos(seed+2*i),reach*(.68-.16*crown),.25+.09*Math.cos(a)],
    ['#498262','#78995b','#92a969','#30684b'][i%4],[.13+1.12*(1-crown),a,.34*Math.sin(a)]);
  }
 };
 // Rear wall, glazed side lights, oak acoustic battens and recessed lighting.
 solid('stone',[0,3.42,-3.42],[6.8,.14,6.84],night?'#92887a':'#f4f5f4');
 // A floating inset canopy and a warm indirect reveal, open over the gallery.
 solid('bronze',[0,3.328,-4.25],[3.71,.046,5.06],dark);
 solid('glow',[0,3.301,-4.25],[3.59,.012,4.98],warm);
 solid('stone',[0,3.274,-4.25],[3.5,.052,4.88],night?'#ac937e':'#f4eee2');
 solid('stone',[0,.15,-6.75],[6.8,.3,.15],'#bac4c8');
 solid('stone',[0,1.78,-6.63],[3.45,3.45,.2],'#3a2921');
 // Recess the display in the wall. Full-height batten edges behind its
 // opaque face can bleed through on multisampled WebGL renderers.
 const panelY=signHeight(room)+.002,panelHeight=1.641;
 const bottom=panelY-panelHeight/2,top=panelY+panelHeight/2;
 for(let i=-17;i<=17;i++){
  const x=i*.098,shade=.63+.061*((i+17)%5)+.15*Math.cos(x*3.4);
  const color='#'+new Color(joinery[room]).multiplyScalar(shade).getHexString();
  const batten=(from:number,to:number)=>solid('oak',[x,(from+to)/2,-6.48],[.074,to-from,.13],color);
  if(Math.abs(x)-.074/2>=1.52)batten(.02,3.48);
  else{
   batten(.02,bottom);
   batten(top,3.48);
  }
 }
 for(const side of [-1,1]){
  solid('bronze',[side*2.57,3.19,-6.61],[1.56,.18,.18],'#474843');
  for(let i=0;i<5;i++)solid('oak',[side*2.57,3.04-i*.095,-6.55],[1.54,.026,.134],'#e9dacc',[-.35,0,0]);
  solid('bronze',[side*2.57,.35,-6.62],[1.56,.032,.28],dark);
  solid('bronze',[side*1.77,1.7,-6.56],[.06,3.4,.15],dark);
  solid('glow',[side*1.73,1.7,-6.43],[.018,3.33,.018],warm);
  for(let i=0;i<3;i++)solid('bronze',[side*(1.85+i*.74),1.7,-6.7],[.047,3.4,.09],dark);
  for(let i=0;i<3;i++)solid('bronze',[side*3.36,1.68,-1.35-i*2.68],[.065,3.36,.065],dark);
  for(const y of [.055,3.31])solid('bronze',[side*3.36,y,-4.03],[.065,.093,5.4],dark);
  // The safety markings are carried by the glass, avoiding flashing coplanar stripes.
  solid('stone',[side*3.13,1.7,-1.37],[.47,3.4,.16],'#d3cfc5');
  solid('oak',[side*2.88,1.7,-1.34],[.076,3.4,.21],'#dfc7af');
  solid('bronze',[side*2.04,3.31,-3.49],[.13,.07,6.7],dark);
  solid('glow',[side*2.04,3.26,-3.49],[.052,.03,6.7],warm);
  for(let i=0;i<5;i++)solid('stone',[side*(1.75+i*.036),3.34,-3.38],[.016,.024,6.72],'#54585b');
  for(const z of [-2,-4.2,-5.9]){
   solid('pot',[side*2.67,3.27,z],[.15,.14,.15],dark);
   solid('glow',[side*2.67,3.19,z],[.12,.012,.12],warm);
  }
 }
 for(let i=0;i<3;i++)solid('stone',[0,3.343,-i*.81],[6.8,.018,.009],'#b4b5ae');
 solid('oak',[0,.41,-6.08],[3.57,.56,.67],joinery[room]);
 solid('stone',[0,.707,-6.08],[3.63,.042,.7],'#d1d2c7');
 solid('bronze',[0,.667,-5.74],[3.56,.038,.025],'#575449');
 solid('bronze',[0,.104,-6.09],[3.38,.205,.47],dark);
 for(let i=-2;i<=2;i++)solid('bronze',[i*.596,.43,-5.739],[.008,.55,.007],dark);
 solid('glow',[0,.131,-5.77],[3.4,.027,.02],warm);
 solid('glow',[0,panelY,-6.40],[3.166,panelHeight,.04],night?'#ffbd71':'#f7deb2');
 solid('stone',[0,panelY,-6.37],[3.13,1.6,.105],'#111a20');
 for(const [x,z,h] of planters[room])plant(x,z,h);
 if(detail){
  // Countertop lamp with a glazed base, shaded bulb and brass trim.
  const side=room==='Team'||room==='Executive'||room==='KPI'?-1:1;
  const x=side*1.4,z=-5.995;
  solid('pot',[x,.744,z],[.258,.032,.258],dark);
  solid('pot',[x,.819,z],[.16,.14,.16],'#ac8352');
  solid('pot',[x,.889,z],[.195,.014,.195],'#e1b176');
  solid('pot',[x,.982,z],[.286,.177,.286],night?'#ffdfa3':'#ece0ca');
  solid('glow',[x,.894,z],[.261,.014,.26],warm);
  solid('pot',[x,1.069,z],[.294,.012,.294],'#aa8b69');
  const books=['#42575c','#c5ac84','#7b4b39','#d1cec2'];
  for(let i=0;i<4;i++){
   const center=-x+side*(i%2)*.052,y=.749+i*.043;
   solid('stone',[center,y,z],[.44-i*.016,.042,.338],books[i],[0,.051*i*side,0]);
   solid('stone',[center,y,z+.005],[.412-i*.016,.029,.34],'#efe9d9',[0,.051*i*side,0]);
  }
  for(let i=-3;i<=2;i++)solid('bronze',[i*.596+.295,.528,-5.727],[.133,.018,.022],'#b5986c');
 }
 const surface=desks[room];
 const desk=()=>{
  const {x,z,width:w,depth:d,height,thickness}=surface;
  solid('oak',[x,height,z],[w,thickness,d],'#e7d6bf');
  solid('bronze',[x,height-.055,z],[w-.05,.041,d-.04],dark);
  for(const side of [-1,1]){
   const l=x+side*(w/2-.16);
   for(const front of [-1,1])solid('bronze',[l,height/2,z+front*(d/2-.08)],[.058,height,.058],dark);
   solid('bronze',[l,.035,z],[.062,.052,d-.08],dark);
  }
 };
 const coffee=(x:number,y:number,z:number,side:number)=>{
  const ceramic='#e9ddd1';
  solid('pot',[x,y+.057,z],[.105,.114,.105],ceramic);
  solid('pot',[x,y+.114,z],[.094,.004,.094],'#41251b');
  if(!detail)return;
  solid('pot',[x,y+.004,z],[.167,.008,.167],'#b1aa9b');
  solid('pot',[x,y+.112,z],[.111,.005,.111],ceramic);
  for(const direction of [-1,1])solid('stone',[x+side*.063,y+.06+direction*.028,z],[.045,.012,.014],ceramic,[0,0,-direction*side*.28]);
  solid('stone',[x+side*.083,y+.06,z],[.013,.052,.014],ceramic);
 };
 const light=(z:number)=>{
  // Shorten these pendants without moving their ceiling anchors.
  const raised=room==='Team'||room==='Operations'||room==='Review';
  const height=raised?2.98:2.73;
  const suspension=raised?.38:.62;
  for(const x of [-.93,.93])solid('bronze',[x,3.36-suspension/2,z],[.009,suspension,.009],dark);
  if(room==='Executive'||room==='Projects'){
   for(const x of [-.93,.93]){
    const shade=room==='Executive'?'#95693f':'#355454';
    solid('pot',[x,height+.059,z],[.094,.198,.094],shade);
    solid('pot',[x,height,z],[.364,.097,.364],shade);
    solid('glow',[x,height-.049,z],[.31,.03,.31],warm);
    solid('pot',[x,height-.029,z],[.339,.014,.339],'#e6b77c');
   }
   return;
  }
  solid('bronze',[0,height,z],[2.48,.096,.117],dark);
  solid('bronze',[0,height-.029,z+.06],[2.47,.012,.008],'#be9864');
  solid('glow',[0,height-.05,z],[2.45,.018,.113],warm);
 };
 const monitor=(x:number,z:number,y:number)=>{
  solid('bronze',[x,y+.025,z],[.33,.027,.18],metal);
  solid('bronze',[x,y+.19,z],[.052,.33,.049],metal);
  solid('stone',[x,y+.38,z],[.76,.435,.045],dark);
  solid('stone',[x,y+.38,z+.022],[.73,.40,.007],'#3f5054');
  solid('bronze',[x,y+.30,z+.055],[.139,.24,.064],metal);
  solid('bronze',[x,y+.155,z+.076],[.092,.24,.034],metal);
  solid('bronze',[x,y+.025,z+.062],[.346,.022,.147],dark);
  solid('stone',[x,y+.37,z+.088],[.049,.012,.008],'#b1ad9c');
  for(let i=-4;i<=4;i++)solid('stone',[x+.034*i,y+.549,z+.03],[.018,.004,.006],'#142023');
  solid('stone',[x,y+.05,z-.29],[.48,.028,.16],'#2f373b');
  if(detail)for(let i=0;i<12;i++)solid('stone',[x+i*.037-.20,y+.068,z-.29],[.026,.01,.12],'#50585a');
 };
 const consoleStand=(bay:keyof typeof consolePose,base:number)=>{
  const {width,height,y,z,tilt}=consolePose[bay];
  solid('bronze',[0,base,z-.065],[width+.06,.07,.51],dark);
  solid('bronze',[0,y+.033*Math.sin(tilt),z-.033*Math.cos(tilt)],[width+.068,height+.062,.054],dark,[tilt,0,0]);
  solid('glow',[0,base,z+.193],[2.11,.012,.009],night?'#7fe1d2':'#b7ede1');
 };
 light(-3.97);
 if(room==='Team'){
  desk();
  solid('bronze',[0,.793,-3.49],[2.94,.094,.205],dark);
  solid('oak',[0,.693,-3.427],[2.89,.231,.039],'#8f8173');
  solid('bronze',[0,.578,-3.403],[2.89,.017,.023],'#a37c4d');
  for(const x of [-1.08,.89])solid('stone',[x,.93,-3.57],[.87,.012,.455],'#444642');
  for(const x of [-1.08,.89])monitor(x,-3.32,.93);
  seat(.89,-4.31,-1,'#384b51');
  coffee(.29,.927,-3.65,1);
  solid('stone',[1.53,.957,-3.55],[.27,.048,.32],'#364a46',[0,-.22,0]);
  solid('stone',[1.53,.986,-3.55],[.256,.014,.30],'#efe3cf',[0,-.22,0]);
 }else if(room==='Review'){
  // A clear near edge leaves room for a presenter, with chairs set back from the console.
  solid('oak',[surface.x,surface.height,surface.z],[surface.width,surface.thickness,surface.depth],'#dfc7ac');
  solid('bronze',[0,.689,-3.96],[3.77,.037,1.38],'#836c56');
  solid('glow',[0,.665,-3.96],[3.66,.012,1.26],night?'#dfad68':'#ffe2ac');
  solid('bronze',[0,.622,-3.96],[3.56,.072,1.21],dark);
  for(const s of [-1,1]){
   solid('bronze',[s*1.37,.034,-3.96],[.49,.065,1.06],dark);
   solid('oak',[s*1.37,.32,-3.96],[.35,.55,.89],'#ab856a');
   for(let i=-4;i<=4;i++)solid('bronze',[s*1.37+.036*i,.32,-3.51],[.009,.51,.014],'#6d4c38');
   seat(1.17*s,-5.11,-1,'#275565');
   seat(1.76*s,-2.86,1,'#26515b');
   solid('stone',[s*1.506,.797,-3.85],[.53,.021,.59],'#2a4646',[0,.14*s,0]);
   solid('oak',[s*1.506,.832,-3.85],[.256,.044,.368],'#693722',[0,.14*s,0]);
   solid('stone',[s*1.506,.859,-3.85],[.249,.012,.36],'#fff1d8',[0,.14*s,0]);
   solid('bronze',[s*1.32,.817,-3.85],[.016,.015,.29],'#d1a675',[0,.14*s,0]);
   coffee(s*1.46,.785,-4.34,s);
  }
  seat(0,-5.11,-1,'#275565');
  consoleStand('Review',.823);
 }else if(room==='KPI'){
  desk();
  consoleStand('KPI',1.078);
  for(const s of [-1,1])seat(1.43*s,-3.10,1,'#475775');
 }else if(room==='Executive'){
  desk();
  for(const side of [-1,1])for(const x of [-.57,.57]){
   seat(x,-3.96+.94*side,side,'#915532','#81472e');
   solid('stone',[x,.8,-3.96+.36*side],[.33,.028,.24],'#f2ebdb');
   coffee(x+.27,.782,-3.96+.32*side,1);
  }
  solid('stone',[0,.818,-3.96],[1.24,.06,.18],dark);
 }else{
  const control=room==='Operations';
  desk();
  if(control){monitor(.67,-3.74,1.05);monitor(1.79,-3.74,1.05)}
  else for(let i=-1;i<2;i++){
   solid('bronze',[i,1.086,-3.96],[.51,.055,.33],dark,[.22,0,0]);
   solid('glow',[i,1.119,-3.97],[.46,.008,.27],'#93cbc7',[.22,0,0]);
   seat(i,-3.1,1,'#886749');
  }
  if(control)for(let j=0;j<4;j++){
   solid('oak',[-1.87,.52+j*.53,-4.21],[1.48,.042,.47],'#efeeeb');
   // A mix of labelled binders and flat folios for the records shelf.
   const y=.541+j*.53;
   const covers=['#43595a','#b4cac2','#e2d2af','#976546','#33616a','#cbc1ae'];
   for(let i=0;i<8;i++){
    const x=-2.447+i*.165,code=(i*5+j*2)%6,h=.307+.012*code;
    if(j%2===1&&i>=5)continue;
    solid('stone',[x,y+h/2,-4.21],[.155,h,.33],covers[code]);
    if(detail){
     solid('stone',[x,y+h-.081,-4.041],[.086,.126,.01],'#f5edd9');
     solid('bronze',[x,y+.065,-4.04],[.034,.034,.012],dark);
    }
   }
   if(j%2===1)for(let i=0;i<3;i++){
    solid('stone',[-1.45+.017*i,y+.04+i*.08,-4.21],[.425,.08,.31],covers[i+j]);
    solid('stone',[-1.45+.017*i,y+.04+i*.08,-4.2],[.41,.063,.3],'#ded9cd');
   }
   if(detail&&j>0)solid('glow',[-1.87,y-.045,-4.058],[1.37,.008,.032],warm);
   for(const side of [-1,1])solid('bronze',[-1.87+side*.72,.31+j*.53,-4.21],[.035,.62,.44],dark);
  }
 }
 return build();
}
