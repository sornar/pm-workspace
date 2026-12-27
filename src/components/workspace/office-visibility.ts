import {Box3,Frustum,Matrix4,Mesh,InstancedMesh,Vector3,type Camera,type Group} from 'three';

// This envelope covers a seated or walking worker, their status badge and the
// complete chair travel, in world space. Individual bone bounds are unreliable.
export const workstation=new Box3(new Vector3(-3.19,-.25,-6.06),new Vector3(.47,2.62,-2.46));

export function officeView(){
 const frustum=new Frustum(),current=new Matrix4(),next=new Matrix4();
 let revision=0;
 return {
  frustum,
  get revision(){return revision},
  update(camera:Camera){
   camera.updateMatrixWorld();
   next.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
   if(revision&&next.equals(current))return;
   current.copy(next);
   frustum.setFromProjectionMatrix(current);
   revision++;
  }
 };
}
export type OfficeView=ReturnType<typeof officeView>;

// Cache exact world bounds once per stationary kit. Thin partitions and long
// floor planes intersect Three's default sphere test even behind the camera.
export function stationaryBounds(kit:Group,panels:Group){
 const boxes=new Map<Mesh,Box3>();
 for(const group of [kit,panels]){
  group.updateWorldMatrix(true,true);
  for(const mesh of group.children){
   if(!(mesh instanceof Mesh))continue;
   const source=mesh instanceof InstancedMesh?mesh:mesh.geometry;
   if(!source.boundingBox)source.computeBoundingBox();
   if(source.boundingBox)boxes.set(mesh,source.boundingBox.clone().applyMatrix4(mesh.matrixWorld).expandByScalar(.002));
  }
 }
 return boxes;
}
