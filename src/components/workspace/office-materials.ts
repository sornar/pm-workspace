import {CanvasTexture,CubeTexture,SRGBColorSpace,RepeatWrapping,type Texture} from 'three';
import {rooms,type Room} from './office-layout';
import type {Choice} from './desk-filters';

function paint(w:number,h:number,draw:(c:CanvasRenderingContext2D)=>void){
 const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
 const c=canvas.getContext('2d');if(!c)throw Error('Canvas unavailable');
 draw(c);
 return canvas;
}
function surface(w:number,h:number,draw:(c:CanvasRenderingContext2D)=>void){
 const texture=new CanvasTexture(paint(w,h,draw));texture.colorSpace=SRGBColorSpace;
 if(w===768&&h===384||w===960&&h===216)texture.anisotropy=4;
 return texture;
}
function randomSequence(){
 let n=72233;
 return ()=>{n=(n*16807)%2147483647;return n/2147483647;};
}
export function grain(){
 const rand=randomSequence();
 const map=surface(512,256,c=>{
  c.fillStyle='#d29c6c';c.fillRect(0,0,512,256);
  for(let i=0;i<2200;i++){
   const y=rand()*256;
   c.strokeStyle=rand()>.48?'rgba(71,34,11,.10)':'rgba(255,228,188,.13)';
   c.lineWidth=rand()*1.8;c.beginPath();c.moveTo(0,y);
   c.bezierCurveTo(175,y+rand()*5,370,y-rand()*5,512,y);c.stroke();
  }
 });
 map.wrapS=map.wrapT=RepeatWrapping;return map;
}

export function upholstery(){
 const rand=randomSequence();
 const weave=surface(96,96,c=>{
  const image=c.createImageData(96,96),pixels=image.data;
  for(let y=0;y<96;y++)for(let x=0;x<96;x++){
   const i=(y*96+x)*4;
   const value=187+rand()*24+((x+y)%4<2?(x%2)*38:(y%2)*38);
   pixels[i]=pixels[i+1]=pixels[i+2]=value;pixels[i+3]=255;
  }
  c.putImageData(image,0,0);
 });
 weave.wrapS=weave.wrapT=RepeatWrapping;
 return weave;
}

// Approximate bounce light and glass reflections from the actual fittings.
// The probe contains no signs or business content and requires no offscreen
// scene render. Only High and Ultra build it.
export function roomReflections(sky:Texture,night:boolean){
 const city=sky.image;
 if(!(city instanceof HTMLCanvasElement))throw Error('Reflection canvas unavailable');
 const faces=Array.from({length:6},(_,face)=>paint(192,192,c=>{
  const warm=night?'#ffd697':'#fff4dc';
  if(face===2){
   c.fillStyle=night?'#534233':'#c4b6a3';c.fillRect(0,0,192,192);
   for(const x of [26,160]){c.fillStyle=warm;c.fillRect(x,6,6,180)}
  }else if(face===3){
   c.fillStyle=night?'#382f29':'#99785c';c.fillRect(0,0,192,192);
   c.fillStyle=night?'#20212a':'#4e5858';c.fillRect(13,40,166,109);
  }else{
   c.fillStyle=night?'#403433':'#967459';c.fillRect(0,0,192,192);
   c.drawImage(city,(face%4)*304,0,512,512,0,36,192,116);
   if(face>3){
    c.fillStyle=night?'#382922':'#896346';c.fillRect(45,36,102,116);
    c.fillStyle='#132832';c.fillRect(52,55,88,46);
   }
   c.fillStyle='#18242e';
   for(const x of [4,47,142,185])c.fillRect(x,36,3,116);
   c.fillStyle=warm;c.fillRect(40,31,112,4);
   c.fillStyle=night?'#25232a':'#474541';c.fillRect(0,152,192,40);
  }
 }));
 const probe=new CubeTexture(faces);
 probe.colorSpace=SRGBColorSpace;probe.needsUpdate=true;
 return probe;
}

const floorSize=768;
const rug={x:72,y:145,width:624,height:358};

// Rasterize the seeded wood streaks and rug fibres once for both palettes.
// Accumulate a premultiplied grey value and coverage until the final RGBA pass.
function floorGrain(rand:()=>number){
 return paint(floorSize,floorSize,c=>{
  const layer=c.createImageData(floorSize,floorSize),pixels=layer.data;
  function mark(x:number,y:number,w:number,h:number,tone:number){
   const right=Math.min(floorSize,x+w),bottom=Math.min(floorSize,y+h);
   for(let row=Math.floor(y);row<bottom;row++){
    const height=Math.min(row+1,bottom)-Math.max(row,y);
    for(let col=Math.floor(x);col<right;col++){
     const i=(row*floorSize+col)*4;
     // Fractional pixel coverage times the original 0x11 / 255 opacity.
     const alpha=height*(Math.min(col+1,right)-Math.max(col,x))/15;
     pixels[i]+=(tone-pixels[i])*alpha;
     pixels[i+3]+=(255-pixels[i+3])*alpha;
    }
   }
  }
  for(let i=0;i<24000;i++){
   const tone=rand()>.5?255:0;
   mark(rand()*floorSize,rand()*floorSize,rand()*55,.9,tone);
  }
  // The opaque rug covers the grain beneath it.
  for(let y=rug.y;y<rug.y+rug.height;y++){
   const start=(y*floorSize+rug.x)*4;
   pixels.fill(0,start,start+rug.width*4);
  }
  for(let i=0;i<65000;i++){
   const tone=rand()>.5?238:0;
   mark(rug.x+rand()*(rug.width-3),rug.y+rand()*(rug.height-3),2,2.5,tone);
  }
  for(let i=0;i<pixels.length;i+=4){
   const alpha=pixels[i+3];
   if(!alpha)continue;
   const grey=pixels[i]*255/alpha;
   pixels[i]=grey;pixels[i+1]=grey;pixels[i+2]=grey;
  }
  c.putImageData(layer,0,0);
 });
}
function makeFloorPainter(night:boolean){
 const rand=randomSequence();
 const boards=paint(floorSize,floorSize,c=>{
  c.fillStyle=night?'#7d7063':'#d9d2bf';c.fillRect(0,0,floorSize,floorSize);
  for(let y=0;y<floorSize;y+=32){
   for(let x=-Math.floor(rand()*275);x<floorSize;x+=275){
    c.fillStyle='rgba(109,75,37,'+rand()*.16+')';c.fillRect(x,y,275,32);
    c.strokeStyle='rgba(50,34,24,.18)';c.lineWidth=.8;c.strokeRect(x,y,275,32);
   }
  }
 });
 const grainLayer=floorGrain(rand);
 return (c:CanvasRenderingContext2D,team:boolean)=>{
  c.drawImage(boards,0,0);
  c.fillStyle=team?'#565e60':'#555251';c.fillRect(rug.x,rug.y,rug.width,rug.height);
  c.drawImage(grainLayer,0,0);
  // Bake sunlight and penumbra before contact occlusion. No extra GPU pass.
  if(!night){
   c.save();c.globalCompositeOperation='screen';
   const light=c.createLinearGradient(0,0,0,680);
   light.addColorStop(0,'rgba(255,220,158,.45)');light.addColorStop(1,'rgba(255,241,207,0)');
   c.fillStyle=light;c.shadowColor='rgba(255,219,144,.42)';c.shadowBlur=13;
   for(let i=0;i<3;i++){
    const x=586+i*68;
    c.beginPath();c.moveTo(x,0);c.lineTo(x+60,0);c.lineTo(x-276,680);c.lineTo(x-336,680);c.fill();
   }
   c.restore();
  }
 };
}
// Five rooms share the same seeded boards, rug and sunlight. Copy the opaque pixels
// before adding room-specific contact shadows. Only Team has a different rug.
export function flooring(night:boolean){
 const pattern=makeFloorPainter(night);
 const standard=paint(floorSize,floorSize,c=>pattern(c,false));
 return rooms.map(room=>surface(floorSize,floorSize,c=>{
  if(room==='Team')pattern(c,true);
  else c.drawImage(standard,0,0);
  const shade=(x:number,y:number,w:number,h:number,alpha:number)=>{
   c.save();c.translate(x,y);c.scale(w,h);const g=c.createRadialGradient(0,0,0,0,0,1);
   g.addColorStop(0,'rgba(20,12,9,'+alpha+')');g.addColorStop(1,'rgba(23,14,10,0)');
   c.fillStyle=g;c.fillRect(-1,-1,2,2);c.restore();
  };
  shade(384,0,720,120,.86);shade(0,350,58,850,.65);shade(768,350,58,850,.65);
  shade(384,318,350,186,.71);
  const contact=(x:number,z:number,w:number,d:number)=>shade((x+3.4)*113,(6.8+z)*113,w,d,.9);
  if(room==='Team'){
   for(const x of [-.89,.89])contact(x,-4.43,64,47);
   for(const x of [-1.66,1.66])contact(x,-3.64,24,84);
  }else if(room==='Review'){
   for(const x of [-1.17,0,1.17])contact(x,-5.11,58,57);
   for(const x of [-1.76,1.76])contact(x,-2.86,65,57);
   for(const x of [-1.37,1.37])contact(x,-3.96,57,92);
  }else if(room==='Executive'){
   for(const x of [-.57,.57])for(const z of [-4.9,-3.02])contact(x,z,58,57);
  }else if(room==='Operations')contact(-1.87,-4.21,126,51);
  else if(room==='KPI')for(const x of [-1.43,1.43])contact(x,-3.1,50,54);
  else for(let x=-1;x<=1;x++)contact(x,-3.1,50,54);
  for(const [x,z] of [[-2.62,-5.51],[2.57,-5.31]]){
   contact(x,z,65,54);contact(x,z,35,31);
  }
  const half=room==='Executive'?1.07:room==='Review'?1.37:room==='Team'?1.66:room==='Operations'?1.14:1.44;
  for(const side of [-1,1])contact((room==='Operations'?1.22:0)+side*half,room==='Team'?-3.64:-3.96,17,room==='Executive'||room==='Review'?86:65);
  contact(0,-6.08,277,75);
 }));
}
// A seeded window sheet keeps the cost proportional to buildings, not floors.
// Each elevation samples a different crop. All glass and lights are procedural.
function windowSheet(night:boolean,rand:()=>number){
 return paint(192,432,c=>{
  const image=c.createImageData(192,432),pixels=image.data;
  for(let row=0;row<432;row+=8){
   const occupied=rand(),stripe=rand();
   for(let col=0;col<192;col+=6){
    const lit=night&&rand()>.84-occupied*.19;
    const closed=rand()<.25,gleam=rand();
    const tint=lit?(stripe>.36?[255,212,148]:[174,221,253]):gleam>.48?[238,249,255]:[19,41,65];
    const opacity=lit?130+rand()*110:night?14+rand()*23:28+gleam*43;
    for(let y=1;y<7;y++)for(let x=1;x<6;x++){
     const i=((row+y)*192+col+x)*4;
     pixels[i]=tint[0];pixels[i+1]=tint[1];pixels[i+2]=tint[2];
     pixels[i+3]=opacity*(closed&&y<4?.38:1)*(y===1?.52:1);
    }
   }
  }
  c.putImageData(image,0,0);
 });
}
export function skyline(night:boolean){
 const rand=randomSequence(),sheet=windowSheet(night,randomSequence());
 const tiers=night?['#495475','#323f5d','#1f3049','#101e32']:['#d1dfe2','#abbfc9','#819eae','#456577'];
 return surface(1536,512,c=>{
  const sky=c.createLinearGradient(0,0,0,512);
  sky.addColorStop(0,night?'#08132d':'#689ec8');
  sky.addColorStop(.32,night?'#29426a':'#c2deef');
  sky.addColorStop(.59,night?'#b37571':'#ffefd1');
  sky.addColorStop(1,tiers[3]);
  c.fillStyle=sky;c.fillRect(0,0,1536,512);
  const glow=c.createRadialGradient(1168,156,10,1168,156,324);
  glow.addColorStop(0,night?'#fbb79a30':'#fff9e6dc');glow.addColorStop(1,'#ffdfb000');
  c.fillStyle=glow;c.fillRect(0,0,1536,512);
  for(let i=0;i<30;i++){
   c.fillStyle=night?'#e9d8ff08':'#fffcf41e';
   c.beginPath();c.ellipse(rand()*1536,40+rand()*186,55+rand()*148,2+rand()*7,-.03,0,2*Math.PI);c.fill();
  }
  for(const [layer,color] of tiers.entries()){
   for(let x=-14;x<1536;){
    const w=Math.floor(26+rand()*44+layer*14),side=Math.round(w*(.21+rand()*.18));
    const top=Math.floor(132+rand()*157+layer*48),h=512-top;
    const offset=6*Math.floor(rand()*10),tall=rand()>.64;
    c.fillStyle=color;c.fillRect(x,top,w,h);
    c.fillRect(x+w*.16,top-5,w*.64,6);
    if(tall){
     c.fillRect(x+side,top-11,w*.32,7);c.fillRect(x+side+3,top-33,1.4,24);
     if(night){c.fillStyle='#ff8b6b';c.fillRect(x+side+3,top-34,2,2)}
    }
    c.globalAlpha=.3+layer*.2;
    c.drawImage(sheet,offset,0,w,h,x+1,top+2,w-2,h-2);
    c.globalAlpha=1;
    const edge=x<1168?x:x+w-side;
    c.fillStyle=night?'#07102780':'#142e4e4d';c.fillRect(edge,top,side,h);
    const glass=c.createLinearGradient(x,top,x+w*.35,top+h);
    glass.addColorStop(0,night?'#a8bafb28':'#fff6e391');
    glass.addColorStop(.49,'#f5faff00');glass.addColorStop(1,night?'#0b243a3a':'#243c502e');
    c.fillStyle=glass;c.fillRect(x,top,w,h);
    c.fillStyle=night?'#c8e6f650':'#f6fcffb0';c.fillRect(edge===x?x+side:x+w-side,top,1.5,h);
    if(!tall){c.fillRect(x,top+5,w,1.5);c.fillRect(x,top+9,w,1)}
    x+=w+Math.round(rand()*18-6);
   }
  }
 });
}
export type Display={title:string;stat:string;caption:string;alert:boolean;ratio?:number;basis?:string;secondary?:string};
export function consoleGlass(choices:Choice[],note?:string){
 return surface(960,216,c=>{
  c.fillStyle='#101c20';c.fillRect(0,0,960,216);
  c.textAlign='center';
  if(note){
   c.fillStyle='#91f7d8';c.font='600 40px system-ui';c.fillText('SmartKPI',480,70);
   c.fillStyle='#f7fbfa';c.font='600 66px system-ui';c.fillText(note,480,158,886);
   return;
  }
  for(const [i,{label,count,active,key}] of choices.slice(1).entries()){
   const x=i*320,tint=key==='MET'?'#8befc9':['#ff9d78','#ffda8c','#9de4ff'][i];
   const gradient=c.createLinearGradient(x,0,x+50,215);
   gradient.addColorStop(0,active?tint:'#203e46');
   gradient.addColorStop(1,active?'#e3fbef':'#0a222e');
   c.fillStyle=gradient;
   c.beginPath();c.roundRect(x+4,4,312,208,14);c.fill();
   c.fillStyle=active?'#092428':tint;
   c.fillRect(x+22,10,276,7);
   c.font='700 103px system-ui';c.fillText(String(count),x+160,115,278);
   c.fillStyle=active?'#092428':'#f7fbfa';
   c.font='600 48px system-ui';c.fillText(label,x+160,182,278);
  }
 });
}
export function signage(room:Room,display:Display){
 return surface(768,384,c=>{
  const bg=c.createLinearGradient(0,0,768,384);bg.addColorStop(0,'#092532');bg.addColorStop(1,'#13494d');c.fillStyle=bg;c.fillRect(0,0,768,384);
  // The smoked glass fascia carries only values from the scoped display.
  const rim=c.createLinearGradient(0,0,0,384);
  rim.addColorStop(0,'#cdeeff1c');rim.addColorStop(.55,'#d7f3ff00');rim.addColorStop(1,'#0217225c');
  c.fillStyle=rim;c.fillRect(0,0,768,384);
  c.fillStyle=display.alert?'#fdbb81':'#78e6cd';c.fillRect(0,0,9,384);
  c.fillStyle='#a4d6d629';c.fillRect(43,78,408,2);c.fillRect(43,288,675,2);
  if(display.secondary&&display.ratio===undefined){
   c.fillStyle='#b4efe811';c.beginPath();c.roundRect(486,66,250,191,22);c.fill();
  }
  c.fillStyle='#91f7d8';c.font='600 24px system-ui';c.fillText('SmartKPI     /     '+room.toUpperCase(),42,57);
  c.fillStyle='#f3fcfc';c.font='600 56px system-ui';c.fillText(display.title,40,146,429);
  c.fillStyle=display.alert?'#ffbd83':'#97ead0';c.font='600 104px system-ui';c.fillText(display.stat,42,260,420);
  if(display.ratio!==undefined){
   const arc=(to:number,color:string)=>{
    c.strokeStyle=color;c.lineWidth=14;c.beginPath();c.arc(614,149,84,-Math.PI/2,Math.PI*(to*2-.5));c.stroke();
   };
   arc(1,'#3d656d');if(display.ratio>0)arc(display.ratio,display.alert?'#ffbc89':'#74e9d1');
   c.fillStyle='#fcffff';c.font='600 44px system-ui';c.textAlign='center';c.fillText(Math.round(display.ratio*100)+'%',614,164);
  }else if(display.secondary){
   c.font='600 94px system-ui';c.fillStyle='#a7eddc';c.textAlign='center';c.fillText(display.secondary,614,177);
  }
  if(display.basis){
   c.font='500 30px system-ui';c.fillStyle='#ddf8f4';c.textAlign='center';c.fillText(display.basis,614,display.ratio===undefined?234:279,240);
  }
  c.textAlign='left';
  c.fillStyle='#e4f4f8';c.font='500 36px system-ui';c.fillText(display.caption,44,334,670);
 });
}
