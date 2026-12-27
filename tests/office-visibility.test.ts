import assert from 'node:assert/strict';
import test from 'node:test';
import {Group,Mesh,MeshBasicMaterial,PerspectiveCamera,PlaneGeometry,Texture,Vector3} from 'three';
import {officeView,stationaryBounds,workstation} from '../src/components/workspace/office-visibility.ts';
import {locationOf,officeZoom,overviewEye,rooms,signHeight} from '../src/components/workspace/office-layout.ts';
import {fitOut} from '../src/components/workspace/office-furniture.ts';
import {humanWorkerPose} from '../src/components/workspace/worker-rig.ts';

test('shared projection follows the camera, keeps both banks of signs and skips only hidden actors',()=>{
 const view=officeView(),camera=new PerspectiveCamera(54,1,.12,48);
 const wood=new Texture(),sign=new Mesh(new PlaneGeometry(3.04,1.52),new MeshBasicMaterial());
 const main=new Group(),panels=new Group();
 panels.add(sign);main.add(panels);
 try{
  for(const room of rooms){
   const {x,side}=locationOf(room);
   const kit=fitOut(room,wood,false,true);
   main.position.x=x;main.rotation.y=side===1?0:Math.PI;
   sign.position.set(0,signHeight(room),-6.237);
   main.add(kit.group);
   try{
    const boxes=stationaryBounds(kit.group,panels);
    assert.equal(boxes.size,kit.batches.length+1);
    const target=boxes.get(sign)!;
    assert.ok(target.containsPoint(new Vector3(x,signHeight(room),-6.237*side)));
    for(const [width,height] of [[969,556],[354,420],[284,574]]){
     camera.aspect=width/height;
     camera.zoom=officeZoom(width,height,false);camera.updateProjectionMatrix();
     const [dx,y,z]=overviewEye(room,height/width,0);
     camera.position.set(x+side*dx,y,z*side);camera.lookAt(x,1.47,-4.51*side);
     const prev=view.revision;view.update(camera);view.update(camera);
     assert.equal(view.revision,prev+1);
     assert.ok(view.frustum.intersectsBox(target));
     if(room==='Team')assert.ok(view.frustum.intersectsBox(workstation));
     if(side===-1)assert.equal(view.frustum.intersectsBox(workstation),false);
     camera.lookAt(camera.position.x,y,side*20);view.update(camera);
     assert.equal(view.frustum.intersectsBox(target),false);
    }
   }finally{main.remove(kit.group);kit.dispose()}
  }
 }finally{wood.dispose();sign.geometry.dispose();sign.material.dispose()}
});

test('the visible worker envelope includes the aisle path, review props and raised badge',()=>{
 for(const status of ['IN_PROGRESS','NOT_STARTED','BLOCKED','IN_REVIEW'] as const){
  for(let i=0;i<=320;i++){
   const pose=humanWorkerPose(status,i*.05,0,1);
   const x=-.89-pose.root[0],z=-3.81-pose.root[2];
   for(const dx of [-.74,.74])for(const dz of [-.74,.74]){
    assert.ok(workstation.containsPoint(new Vector3(x+dx,0,z+dz)));
    assert.ok(workstation.containsPoint(new Vector3(x+dx,1.84+.42*pose.stand,z+dz)));
   }
  }
 }
});
