import test from 'node:test';
import assert from 'node:assert/strict';
import {Matrix4,PerspectiveCamera,Raycaster,Texture,Vector3} from 'three';
import {deskChair,fitOut,leafBlade} from '../src/components/workspace/office-furniture.ts';
import {officeZoom,overviewEye,rooms,signHeight,consolePose,consoleSegment} from '../src/components/workspace/office-layout.ts';

test('the moving desk chair shares the room design in three local batches and keeps its seat aligned',()=>{
 const fabric=new Texture();
 let released=false;fabric.addEventListener('dispose',()=>{released=true});
 const chair=deskChair(fabric);
 try{
  assert.equal(chair.batches.length,3);
  assert.ok(chair.batches.reduce((count,b)=>count+b.count,0)>=19);
  for(const b of chair.batches)assert.ok(b.boundingBox&&b.boundingBox.min.y>=-.0001&&b.boundingBox.max.y<1.26);
  const wheels=chair.batches.find(m=>m.geometry.type==='CylinderGeometry')!;
  for(let i=1;i<wheels.count;i++){
   const transform=new Matrix4();
   wheels.getMatrixAt(i,transform);
   assert.ok(Math.abs(transform.elements[5])<1e-6,'axle parallel to the floor');
   assert.ok(Math.abs(transform.elements[13]-.049)<1e-6,'caster touches the floor');
  }
  const cloth=chair.batches.find(m=>!Array.isArray(m.material)&&'map' in m.material&&m.material.map===fabric);
  assert.ok(cloth);
  const nearest=(x:number,z:number)=>{
   const ray=new Raycaster(new Vector3(x,1.5,z),new Vector3(0,-1,0));
   return ray.intersectObject(cloth)[0]?.point.y;
  };
  assert.ok(Math.abs(nearest(0,0)-.54)<.012,'no gap at the seat');
  assert.ok(nearest(0,.29)>1.05,'back behind the sitter');
  assert.equal(nearest(0,-.4),undefined);
 }finally{chair.dispose()}
 assert.equal(released,false);
 fabric.dispose();
});

test('the review table exposes three distinct touch targets, including tablet edges',()=>{
 assert.deepEqual([0,.16,.49,.8,1].map(consoleSegment),[0,0,1,2,2]);
 for(const u of [NaN,-.01,1.05,Infinity])assert.equal(consoleSegment(u),null);
});

for(const bay of ['Review','KPI'] as const)test(bay+' entry and turn presets leave the console unobstructed',()=>{
 const wood=new Texture();
 const {width,height,y,z,tilt}=consolePose[bay];
 for(const detail of [true,false]){
  const room=fitOut(bay,wood,false,detail);
  try{
   room.group.updateMatrixWorld(true);
   const eyes=[new Vector3(0,1.69,-1.23),new Vector3(.68,1.69,-1.23)];
   for(const ratio of [534/868,420/354,574/284])for(const turn of [-12,0,12]){
    eyes.push(new Vector3(...overviewEye(bay,ratio,turn)));
   }
   for(const eye of eyes)for(const u of [.07,.17,.28,.42,.50,.58,.72,.83,.93])for(const v of [.12,.50,.88]){
    const dy=(v-.5)*height;
    const delta=new Vector3((u-.5)*width,y+dy*Math.cos(tilt),z+dy*Math.sin(tilt)).sub(eye);
    const ray=new Raycaster(eye,delta.clone().normalize(),0,delta.length()-.007);
    assert.equal(ray.intersectObjects(room.batches,false).length,0,`table blocked from ${eye.toArray()} at ${u},${v}`);
   }
  }finally{room.dispose()}
 }
 wood.dispose();
});

test('room turns and the walk entry keep sign content clear of fixtures at both detail levels',()=>{
 const wood=new Texture();
 try{
  for(const room of rooms)for(const detail of [true,false]){
   const outfit=fitOut(room,wood,!detail,detail);
   try{
    outfit.group.updateMatrixWorld(true);
    const eyes=[new Vector3(.68,1.69,-1.23)];
    for(const aspect of [534/868,420/354])for(const turn of [-12,-8,-4,0,4,8,12]){
     eyes.push(new Vector3(...overviewEye(room,aspect,turn)));
    }
    for(const eye of eyes){
     for(const u of [43,95,230,375,562,685,712])for(const v of [34,45,57,155,252,315,339]){
      const delta=new Vector3((u/768-.5)*3.04,signHeight(room)+(.5-v/384)*1.52,-6.237).sub(eye);
      const ray=new Raycaster(eye,delta.clone().normalize(),0,delta.length()-.01);
      assert.equal(ray.intersectObjects(outfit.batches,false).length,0,`${room} sign at ${u},${v} from ${eye.toArray()}`);
     }
    }
   }finally{outfit.dispose();}
  }
 }finally{wood.dispose();}
});

test('compact and expanded portrait views fit every sign after the orbit distance limit, including walk entry',()=>{
 const target=new Vector3(0,1.47,-4.51);
 for(const [width,height] of [[868,534],[354,420],[284,420],[354,574],[284,574],[284,780],[394,662]]){
  for(const room of rooms)for(const walk of [false,true])for(const turn of walk?[0]:[-12,-8,-4,0,4,8,12]){
   const camera=new PerspectiveCamera(54,width/height,.12,48);
   camera.zoom=officeZoom(width,height,walk);
   if(width>=height||(!walk&&width===354&&height===420))assert.equal(camera.zoom,1);
   if(walk){
    camera.position.set(.68,1.69,-1.23);
   }else{
    // Mirror OrbitControls.update() with the radius measured from the target in 3D.
    camera.position.set(...overviewEye(room,height/width,turn)).sub(target).clampLength(1.9,5.1).add(target);
    camera.lookAt(target);
   }
   camera.updateProjectionMatrix();camera.updateMatrixWorld();
   for(const x of [-1.52,1.52])for(const dy of [-.76,.76]){
    const p=new Vector3(x,signHeight(room)+dy,-6.237).project(camera);
    assert.ok(Math.max(Math.abs(p.x),Math.abs(p.y),Math.abs(p.z))<1,
     `${room}, ${width}x${height}, walk=${walk}, turn=${turn}, projected ${p.toArray()}`);
   }
  }
 }
});

test('leaf keeps a creased silhouette within the indexed geometry budget',()=>{
 const blade=leafBlade();
 try{
  const vertices=blade.getAttribute('position');
  assert.equal(vertices.count,15);
  assert.equal(blade.index?.count,48);
  for(const n of blade.index!.array)assert.ok(n<vertices.count);
  for(const attr of ['color','normal','position'])assert.ok(blade.getAttribute(attr).array.every(Number.isFinite));
  for(let i=0;i<vertices.count;i+=3){
   assert.ok(vertices.getZ(i)>vertices.getZ(i+1));
   assert.ok(vertices.getX(i)<0&&vertices.getX(i+2)>0);
  }
 }finally{blade.dispose()}
});

test('foliage varies by bay without changing on an environment switch or adding batches',()=>{
 const wood=new Texture();
 try{
  const signatures=rooms.map(room=>{
   const signature=(night:boolean)=>{
    const kit=fitOut(room,wood,night,true);
    try{
     const plants=kit.batches.filter(batch=>batch.geometry.getAttribute('position').count===15);
     assert.equal(plants.length,1);
     assert.equal(plants[0].count,56);
     assert.ok(plants[0].boundingBox!.max.y<3.31);
     assert.ok(plants[0].boundingBox!.max.z< -3.6);
     return [...plants[0].instanceMatrix.array].join(',');
    }finally{kit.dispose()}
   };
   const day=signature(false);
   assert.equal(signature(true),day);
   return day;
  });
  assert.equal(new Set(signatures).size,rooms.length);
 }finally{wood.dispose()}
});

test('all six bays bound their instances, release geometry and preserve the shared oak map',()=>{
 const wood=new Texture();
 let released=0;wood.addEventListener('dispose',()=>{released++});
 for(const room of rooms)for(const detail of [true,false]){
  const outfit=fitOut(room,wood,!detail,detail);
  let geometryDisposals=0,meshDisposals=0;
  assert.ok(outfit.batches.length>0&&outfit.batches.length<=7);
  for(const mesh of outfit.batches){
   assert.ok(mesh.boundingBox&&!mesh.boundingBox.isEmpty());
   assert.ok(mesh.boundingSphere&&Number.isFinite(mesh.boundingSphere.radius));
   mesh.addEventListener('dispose',()=>{meshDisposals++});
   mesh.geometry.addEventListener('dispose',()=>{geometryDisposals++});
   mesh.geometry.computeBoundingBox();
   const matrix=new Matrix4();
   for(let i=0;i<mesh.count;i++){
    mesh.getMatrixAt(i,matrix);
    assert.ok(mesh.boundingBox.containsBox(mesh.geometry.boundingBox!.clone().applyMatrix4(matrix)),room);
   }
  }
  outfit.dispose();
  assert.equal(geometryDisposals,outfit.batches.length);
  assert.equal(meshDisposals,outfit.batches.length);
  assert.equal(released,0);
 }
 wood.dispose();
 assert.equal(released,1);
});

test('oak battens frame the sign without crossing its face or adding a render batch',()=>{
 const wood=new Texture();
 try{
  for(const room of rooms)for(const detail of [true,false]){
   const outfit=fitOut(room,wood,!detail,detail);
   try{
    const oak=outfit.batches.filter(mesh=>!Array.isArray(mesh.material)&&'map' in mesh.material&&mesh.material.map===wood);
    assert.equal(oak.length,1);
    const matrix=new Matrix4();
    let lower=0,upper=0,outer=0;
    for(let i=0;i<oak[0].count;i++){
     oak[0].getMatrixAt(i,matrix);
     const m=matrix.elements;
     if(Math.abs(m[14]+6.48)>.001)continue;
     const bottom=m[13]-m[5]/2,top=m[13]+m[5]/2;
     if(Math.abs(m[12])-m[0]/2>=1.52){
      assert.ok(bottom<.03&&top>3.47);
      outer++;
     }else if(top<=signHeight(room)-.76){
      assert.ok(bottom<.03&&top>=signHeight(room)-.82);
      lower++;
     }else{
      assert.ok(bottom>=signHeight(room)+.76&&bottom<=signHeight(room)+.83&&top>3.47,room+' batten crosses sign or leaves a gap');
      upper++;
     }
    }
    assert.deepEqual({lower,upper,outer},{lower:31,upper:31,outer:4});
   }finally{outfit.dispose()}
  }
 }finally{wood.dispose()}
});
