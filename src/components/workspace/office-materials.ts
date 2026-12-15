import {CanvasTexture,SRGBColorSpace,RepeatWrapping} from 'three';
import {rooms,type Room} from './office-layout';

function paint(w:number,h:number,draw:(c:CanvasRenderingContext2D)=>void){
 const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
 const c=canvas.getContext('2d');if(!c)throw Error('Canvas unavailable');
 draw(c);
 return canvas;
}
function surface(w:number,h:number,draw:(c:CanvasRenderingContext2D)=>void){
 const texture=new CanvasTexture(paint(w,h,draw));texture.colorSpace=SRGBColorSpace;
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
  }else if(room==='Review'||room==='Executive'){
   for(const x of room==='Review'?[-1.17,0,1.17]:[-.57,.57])for(const z of [-4.9,-3.02])contact(x,z,58,57);
  }else if(room==='Operations')contact(-1.87,-4.21,126,51);
  else for(let x=-1;x<=1;x++)contact(x,-3.1,50,54);
  for(const [x,z] of [[-2.62,-5.51],[2.57,-5.31]]){
   contact(x,z,65,54);contact(x,z,35,31);
  }
  const half=room==='Executive'?1.07:room==='Review'?1.57:room==='Team'?1.66:room==='Operations'?1.14:1.44;
  for(const side of [-1,1])contact((room==='Operations'?1.22:0)+side*half,room==='Team'?-3.64:-3.96,17,room==='Executive'||room==='Review'?86:65);
  contact(0,-6.08,277,75);
 }));
}
export function skyline(night:boolean){
 const rand=randomSequence();
 return surface(1536,512,c=>{
  const sky=c.createLinearGradient(0,0,0,512);
  sky.addColorStop(0,night?'#10162e':'#83b9d8');sky.addColorStop(.62,night?'#45506c':'#fff5de');sky.addColorStop(1,night?'#161b29':'#adc2c5');
  c.fillStyle=sky;c.fillRect(0,0,1536,512);
  for(let layer=0;layer<4;layer++){
   for(let x=0;x<1536;){
    const w=18+Math.floor(rand()*36+layer*12),y=Math.floor(140+rand()*178+layer*45);
    c.fillStyle=(night?['#343d55','#283249','#1c283b','#111b2b']:['#d6e1e3','#b9cbd0','#97b1be','#67889d'])[layer];
    c.fillRect(x,y,w,520-y);c.fillStyle='#182d442b';c.fillRect(x,y,w*.22,520-y);
    if(rand()>.4)c.fillRect(x+w*.7,y-19,1,20);
    for(let j=y+5;j<512;j+=7)for(let k=x+3;k<x+w-3;k+=6){
     c.fillStyle=night?(rand()>.76?'#ffe1a8bd':'#a4cce91c'):(rand()>.4?'#fff4':'#122a411c');c.fillRect(k,j,4,4);
    }
    x+=w+rand()*11;
   }
  }
 });
}
export type Display={title:string;stat:string;caption:string;alert:boolean;ratio?:number;basis?:string;secondary?:string};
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
