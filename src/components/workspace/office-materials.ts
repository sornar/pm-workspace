import {CanvasTexture,CubeTexture,SRGBColorSpace,RepeatWrapping,type Texture} from 'three';
import type {Room} from './office-layout';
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
  c.fillStyle='#c29974';c.fillRect(0,0,512,256);
  // Long pore lines follow the veneer. Local swirls keep individual boards distinct.
  for(let board=0;board<8;board++){
   const top=board*32,knot=48+rand()*420;
   c.fillStyle=board%2?'#4420080f':'#ffd6a816';c.fillRect(0,top,512,32);
   c.fillStyle='#4e2b1642';c.fillRect(0,top,512,.65);
   for(let line=0;line<90;line++){
    const y=top+rand()*32;
    const bend=(y-top-16)*.32;
    c.strokeStyle=rand()>.5?'#572e1824':'#ffe3ba38';
    c.lineWidth=.22+rand()*1.2;c.beginPath();c.moveTo(0,y);
    c.bezierCurveTo(knot*.76,y+rand()*2,knot-26,y+bend,knot,y+bend);
    c.bezierCurveTo(knot+32,y+bend,430,y-rand()*3,512,y);c.stroke();
   }
  }
  for(let i=0;i<700;i++){
   c.fillStyle=rand()>.6?'#ffd49c52':'#3e1c0e42';
   c.fillRect(rand()*512,rand()*256,1+rand()*6,.54);
  }
 });
 map.wrapS=map.wrapT=RepeatWrapping;map.anisotropy=4;
 return map;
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

// Rasterize once in a single pass. Sparse oak fibres follow each board and
// alternating loops form a melange weave inside the rug. Leave the base visible.
function floorGrain(rand:()=>number){
 return paint(floorSize,floorSize,c=>{
  const layer=c.createImageData(floorSize,floorSize),pixels=layer.data;
  for(let y=0;y<floorSize;y++){
   const carpet=y>=rug.y&&y<rug.y+rug.height;
   let streak=0;
   for(let x=0;x<floorSize;x++){
    const i=(y*floorSize+x)*4;
    if(carpet&&x>=rug.x&&x<rug.x+rug.width){
     const speck=rand();
     if(speck<.18)continue;
     const weft=(y%4<2?x:x+y)%5<2;
     const light=speck>(weft?.46:.68);
     pixels[i]=light?209:12;pixels[i+1]=light?198:24;pixels[i+2]=light?181:29;
     pixels[i+3]=8+rand()*(light?32:66);
    }else{
     if(x===0||rand()<.08)streak=rand()-.5;
     if(Math.abs(streak)<.11)continue;
     pixels[i]=streak>0?255:52;pixels[i+1]=streak>0?237:35;pixels[i+2]=streak>0?208:26;
     pixels[i+3]=Math.abs(streak)*(24+rand()*32);
    }
   }
  }
  c.putImageData(layer,0,0);
 });
}

export function flooring(night:boolean){
 const rand=randomSequence();
 const boards=paint(floorSize,floorSize,c=>{
  c.fillStyle=night?'#887260':'#d3c3a9';c.fillRect(0,0,floorSize,floorSize);
  for(let y=0;y<floorSize;y+=32){
   for(let x=-Math.floor(rand()*275);x<floorSize;x+=275){
    c.fillStyle='rgba(99,65,36,'+rand()*.19+')';c.fillRect(x,y,275,32);
    c.strokeStyle='rgba(50,34,24,.26)';c.lineWidth=.9;c.strokeRect(x,y,275,32);
    c.fillStyle='#fffbf230';c.fillRect(x+1,y+1,273,.7);
   }
  }
 });
 const grainLayer=floorGrain(rand);
 // Two shared full-resolution finishes. Small independent contact maps follow
 // the exact furniture in each room and stay resident on palette changes.
 function finish(team:boolean){
  return surface(floorSize,floorSize,c=>{
   c.drawImage(boards,0,0);
   c.save();
   c.shadowColor='#281d13a8';c.shadowBlur=6;c.shadowOffsetY=3;
   c.fillStyle=team?'#4a6163':'#5c5754';
   c.fillRect(rug.x,rug.y,rug.width,rug.height);c.restore();
   for(const inset of [2,9,12]){
    c.strokeStyle=inset===9?'#dbc59f73':'#191d1c7d';c.lineWidth=inset===2?4:1.3;
    c.strokeRect(rug.x+inset,rug.y+inset,rug.width-inset*2,rug.height-inset*2);
   }
   c.drawImage(grainLayer,0,0);
   const bounce=c.createLinearGradient(50,0,454,764);
   bounce.addColorStop(0,'#5a38211f');bounce.addColorStop(.44,night?'#261c2b69':'#1417272d');
   bounce.addColorStop(1,night?'#08142d98':'#25384b47');
   c.fillStyle=bounce;c.fillRect(0,0,768,768);
   c.save();
   if(night){
    const pool=c.createRadialGradient(384,290,36,384,290,393);
    pool.addColorStop(0,'#ffa85e4d');pool.addColorStop(1,'#ffa85e00');
    c.fillStyle=pool;c.fillRect(0,0,768,768);
   }else{
    c.globalCompositeOperation='screen';
    const light=c.createLinearGradient(0,0,0,664);
    light.addColorStop(0,'#ffdc9d96');light.addColorStop(.68,'#ffe7b33c');light.addColorStop(1,'#fff1cf00');
    c.fillStyle=light;c.shadowColor='#ffde864f';c.shadowBlur=15;
    for(let i=0;i<3;i++){
     const x=578+i*69;
     c.beginPath();c.moveTo(x,0);c.lineTo(x+61,0);c.lineTo(x-275,678);c.lineTo(x-336,678);c.fill();
    }
   }
   c.restore();
  });
 }
 const team=finish(true),standard=finish(false);
 return {team,standard,dispose(){team.dispose();standard.dispose()}};
}

// A faint reflection of the window wall and a pair of etched safety lines.
// One double-sided surface carries both. No extra scene or transmission pass.
export function partition(sky:Texture,night:boolean){
 const city=sky.image;
 if(!(city instanceof HTMLCanvasElement))throw Error('Window view unavailable');
 return surface(384,240,c=>{
  c.save();c.globalAlpha=night?.19:.15;c.translate(384,0);c.scale(-1,1);
  c.drawImage(city,205,0,946,512,0,0,384,240);c.restore();
  const glint=c.createLinearGradient(0,0,384,75);
  glint.addColorStop(0,'#85c0de46');glint.addColorStop(.3,'#bfe2f207');
  glint.addColorStop(.57,'#e9faff30');glint.addColorStop(.61,'#e9faff08');
  glint.addColorStop(1,'#6286902e');c.fillStyle=glint;c.fillRect(0,0,384,240);
  c.fillStyle=night?'#edcda68d':'#fff8dfa6';
  c.fillRect(19,16,343,1.75);c.fillRect(87,29,179,2.5);
  c.fillStyle='#dcf2fdb7';
  for(const y of [162,166])c.fillRect(0,y,384,1.35);
 });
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
  c.fillStyle='#a1ffdf';c.font='650 27px system-ui';c.fillText('NEXUS    /    '+room.toUpperCase(),42,56,415);
  c.fillStyle='#f3fcfc';c.font='650 60px system-ui';c.fillText(display.title,40,149,429);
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
  c.fillStyle='#effcff';c.font='550 39px system-ui';c.fillText(display.caption,44,338,676);
 });
}
