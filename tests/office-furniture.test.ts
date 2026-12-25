import test from 'node:test';
import assert from 'node:assert/strict';
import {Matrix4,Raycaster,Texture,Vector3} from 'three';
import {fitOut,leafBlade} from '../src/components/workspace/office-furniture.ts';
import {overviewEye,rooms,signHeight} from '../src/components/workspace/office-layout.ts';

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
