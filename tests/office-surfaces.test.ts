import assert from 'node:assert/strict';
import test from 'node:test';
import {MeshStandardMaterial,Texture,Vector3} from 'three';
import {rooms} from '../src/components/workspace/office-layout.ts';
import {fitOut} from '../src/components/workspace/office-furniture.ts';
import {deskContacts,desks,floor,floorContacts,planters,rearWindow} from '../src/components/workspace/office-surfaces.ts';

test('contact maps use linear one-channel storage, ground all six bays and align with tabletops',()=>{
 let bytes=0;
 for(const room of rooms){
  const ground=floorContacts(room),top=deskContacts(room);
  try{
   const sample=(side:typeof floor,texture:typeof ground,x:number,z:number)=>{
    const {data,width,height}=texture.image;
    const col=Math.floor((.5+(x-side.x)/side.width)*width);
    const row=Math.floor((.5-(z-side.z)/side.depth)*height);
    return (data as Uint8Array)[row*width+col];
   };
   for(const map of [ground,top]){
    const {data,width,height}=map.image;
    assert.ok(data instanceof Uint8Array);
    assert.equal(data.byteLength,width*height);
    assert.equal(map.flipY,false);assert.equal(map.generateMipmaps,false);
    bytes+=data.byteLength;
   }
   const desk=desks[room];
   for(const [x,z] of planters[room])assert.ok(sample(floor,ground,x,z)<50);
   if(room==='Review')assert.ok(sample(floor,ground,-2.62,-5.51)<50);
   assert.ok(sample(floor,ground,desk.x,desk.z)<140);
   assert.ok(sample(floor,ground,0,-.3)>235);
   if(room==='Review'){
    assert.ok(sample(desk,top,1.46,-4.34)<70);
    assert.ok(sample(desk,top,1.46,-4.34)<sample(desk,top,1.46,-3.41));
   }
   if(room==='Operations')assert.ok(sample(desk,top,1.79,-3.74)<80);
  }finally{ground.dispose();top.dispose()}
 }
 assert.ok(bytes<=240*1024,'Budget for all room-specific shadows');
});

test('each skyline crop stays inside the same atlas with upright glazing and no duplicate rear view',()=>{
 const offsets=new Set<number>();
 for(const room of rooms){
  const window=rearWindow(room);
  try{
   const uv=window.getAttribute('uv');
   const u=uv.getX(0);
   offsets.add(u);
   assert.ok(u>=0&&uv.getX(1)<=1&&Math.abs(uv.getX(1)-u-.6)<.00001);
   assert.equal(uv.getY(0),1);assert.equal(uv.getY(2),0);
  }finally{window.dispose()}
 }
 assert.equal(offsets.size,rooms.length);
});

test('soft furniture has indexed face grids with outward unit normals and unchanged bounds',()=>{
 const wood=new Texture(),fabric=new Texture();
 const kit=fitOut('Review',wood,false,true,fabric);
 try{
  const mesh=kit.batches.find(row=>row.material instanceof MeshStandardMaterial&&row.material.map===fabric);
  assert.ok(mesh);
  const g=mesh.geometry,positions=g.getAttribute('position'),normals=g.getAttribute('normal');
  assert.ok(positions.count<=96);
  assert.equal(g.index?.count,324);
  for(let i=0;i<positions.count;i++){
   const point=new Vector3().fromBufferAttribute(positions,i),normal=new Vector3().fromBufferAttribute(normals,i);
   assert.ok(point.dot(normal)>.98);
   assert.ok(Math.abs(normal.length()-1)<1e-5);
   assert.ok(point.toArray().every(v=>Math.abs(v)<=1.00001));
  }
 }finally{kit.dispose();wood.dispose();fabric.dispose()}
});
