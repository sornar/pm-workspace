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
function floorPattern(c:CanvasRenderingContext2D,night:boolean,team:boolean){
  const rand=randomSequence();
  c.fillStyle=night?'#7d7063':'#d9d2bf';c.fillRect(0,0,768,768);
  for(let y=0;y<768;y+=32){
   for(let x=-Math.floor(rand()*275);x<768;x+=275){
    c.fillStyle='rgba(109,75,37,'+rand()*.16+')';c.fillRect(x,y,275,32);
    c.strokeStyle='rgba(50,34,24,.18)';c.lineWidth=.8;c.strokeRect(x,y,275,32);
   }
  }
  for(let i=0;i<24000;i++){
   c.fillStyle=rand()>.5?'#fff1':'#0001';c.fillRect(rand()*768,rand()*768,rand()*55,.9);
  }
  c.fillStyle=team?'#646767':'#575d62';c.fillRect(72,145,624,358);
  for(let i=0;i<65000;i++){
   c.fillStyle=rand()>.5?'#eee2':'#0002';c.fillRect(72+rand()*621,145+rand()*355,2,2.5);
  }
}
// Five rooms share the same seeded boards and rug. Copy the opaque pixels
// before adding room-specific contact shadows. Only Team has a different rug.
export function flooring(night:boolean){
 const standard=paint(768,768,c=>floorPattern(c,night,false));
 return rooms.map(room=>surface(768,768,c=>{
  if(room==='Team')floorPattern(c,night,true);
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
  shade(88,140,65,53,.88);shade(673,167,59,57,.84);
  if(!night){
   c.fillStyle='rgba(255,237,186,.28)';
   for(let i=0;i<4;i++){const x=552+i*65;c.beginPath();c.moveTo(x,0);c.lineTo(x+58,0);c.lineTo(x-170,670);c.lineTo(x-229,670);c.fill()}
  }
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
  c.fillStyle='#7de3ca';c.font='600 24px system-ui';c.fillText('SmartKPI     /     '+room.toUpperCase(),42,57);
  c.fillStyle='#f3fcfc';c.font='600 56px system-ui';c.fillText(display.title,40,142,462);
  c.fillStyle=display.alert?'#ffbd83':'#97ead0';c.font='600 104px system-ui';c.fillText(display.stat,42,268,420);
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
   c.font='500 30px system-ui';c.fillStyle='#ddf8f4';c.textAlign='center';c.fillText(display.basis,614,278,250);
  }
  c.textAlign='left';
  c.fillStyle='#e4f4f8';c.font='500 36px system-ui';c.fillText(display.caption,44,334,670);
 });
}
