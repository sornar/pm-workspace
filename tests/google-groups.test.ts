import test from 'node:test';
import assert from 'node:assert/strict';
import {MemoryStore,Repository} from '../server/store.ts';
import {GoogleGroupsProvisioner,type GoogleGroupDirectory,type GoogleGroupMemberPage} from '../server/google-groups.ts';
import {emptyAccessState} from '../src/domain/access.ts';
import {emptyProvisioningState} from '../src/domain/provisioning.ts';
import {fixture,NOW} from './fixtures.ts';
import type {State} from '../src/domain/model.ts';

class FakeDirectory implements GoogleGroupDirectory {
 calls:Array<{groupKey:string;pageToken:string|undefined;pageSize:number}>=[];
 pages=new Map<string,GoogleGroupMemberPage[]>();
 async listMembers(groupKey:string,pageToken:string|undefined,pageSize:number):Promise<GoogleGroupMemberPage>{
  this.calls.push({groupKey,pageToken,pageSize});
  const pageIndex=pageToken?Number(pageToken):0;
  const pages=this.pages.get(groupKey)??[{members:[]}];
  const page=pages[pageIndex]??{members:[]};
  return {...page,nextPageToken:page.nextPageToken??(pageIndex+1<pages.length?String(pageIndex+1):undefined)};
 }
}

function googleState():State{
 const state=fixture();
 state.access=emptyAccessState();
 state.access.cutover={mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:'pm'};
 state.provisioning={...emptyProvisioningState(),mode:'GOOGLE_GROUP',version:1,updatedAt:NOW,updatedBy:'pm',groupMappings:[
  {id:'gg-team-a',externalId:'team-a@example.com',displayName:'Team A',source:'GOOGLE_GROUP',role:'TEAM_MEMBER',teamId:'MASTER_ORDER_ALLOCATION',version:1,createdAt:NOW,updatedAt:NOW},
  {id:'gg-admins',externalId:'admins@example.com',displayName:'Admins',source:'GOOGLE_GROUP',role:'WORKSPACE_ADMIN',teamId:null,version:1,createdAt:NOW,updatedAt:NOW}
 ]};
 return state;
}

test('Google Group sync queries only explicit configured mappings and grants no access for unknown users/groups',async()=>{
 const directory=new FakeDirectory();
 directory.pages.set('team-a@example.com',[{members:[{email:'ALICE@gmail.com',type:'USER'},{email:'unknown@example.com',type:'USER'},{email:'nested@example.com',type:'GROUP'}]}]);
 directory.pages.set('admins@example.com',[{members:[]}]);
 directory.pages.set('unconfigured@example.com',[{members:[{email:'bob@gmail.com',type:'USER'}]}]);
 const repo=new Repository(new MemoryStore(googleState()));
 const result=await new GoogleGroupsProvisioner(repo,directory,{now:()=>new Date(NOW)}).sync();
 const state=await repo.read();
 assert.deepEqual(directory.calls.map(call=>call.groupKey).sort(),['admins@example.com','team-a@example.com']);
 assert.equal(result.groups,2);assert.equal(result.assignments,1);
 assert.equal(state.provisioning?.assignments.length,1);
 const membership=state.access?.teamMemberships.find(row=>row.memberId==='alice'&&row.teamId==='MASTER_ORDER_ALLOCATION');
 assert.equal(membership?.role,'TEAM_MEMBER');assert.equal(membership?.source,'GOOGLE_GROUP');assert.equal(membership?.active,true);
 assert.equal(state.access?.teamMemberships.some(row=>row.memberId==='bob'),false);
});

test('Google Group reconciliation is source-owned, upgrades mapped role and revokes removed source membership without touching manual access',async()=>{
 const state=googleState();state.access!.teamMemberships.push({id:'manual-bob',memberId:'bob',teamId:'MASTER_ORDER_ALLOCATION',role:'TEAM_PM',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'});
 const directory=new FakeDirectory();directory.pages.set('team-a@example.com',[{members:[{email:'alice@gmail.com',type:'USER'}]}]);directory.pages.set('admins@example.com',[{members:[]}]);
 const repo=new Repository(new MemoryStore(state)),service=new GoogleGroupsProvisioner(repo,directory,{now:()=>new Date(NOW)});
 await service.sync();let after=await repo.read();const google=after.access!.teamMemberships.find(row=>row.memberId==='alice')!;assert.equal(google.active,true);
 after.provisioning!.groupMappings!.find(row=>row.id==='gg-team-a')!.role='TEAM_PM';
 const repo2=new Repository(new MemoryStore(after));await new GoogleGroupsProvisioner(repo2,directory,{now:()=>new Date('2026-09-20T00:00:00.000Z')}).sync();after=await repo2.read();assert.equal(after.access!.teamMemberships.find(row=>row.id===google.id)?.role,'TEAM_PM');
 const emptyDirectory=new FakeDirectory();emptyDirectory.pages.set('team-a@example.com',[{members:[]}]);emptyDirectory.pages.set('admins@example.com',[{members:[]}]);
 const repo3=new Repository(new MemoryStore(after));await new GoogleGroupsProvisioner(repo3,emptyDirectory,{now:()=>new Date('2026-09-20T01:00:00.000Z')}).sync();after=await repo3.read();
 assert.equal(after.access!.teamMemberships.find(row=>row.id===google.id)?.active,false);
 assert.equal(after.access!.teamMemberships.find(row=>row.id==='manual-bob')?.active,true);
});

test('Google Group sync is mutually exclusive with SCIM authority',async()=>{
 const state=googleState();state.provisioning!.mode='SCIM';
 const directory=new FakeDirectory(),repo=new Repository(new MemoryStore(state));
 await assert.rejects(()=>new GoogleGroupsProvisioner(repo,directory).sync(),/Google Group provisioning is not authoritative/);
 assert.equal(directory.calls.length,0);
});

test('Google Group sync bounds group count, page size and page count instead of silently truncating',async()=>{
 const state=googleState(),directory=new FakeDirectory();
 directory.pages.set('team-a@example.com',[{members:[],nextPageToken:'1'},{members:[],nextPageToken:'2'}]);directory.pages.set('admins@example.com',[{members:[]}]);
 const repo=new Repository(new MemoryStore(state));
 await assert.rejects(()=>new GoogleGroupsProvisioner(repo,directory,{maxPagesPerGroup:1,pageSize:500}).sync(),/bounded pagination/);
 assert.equal(directory.calls[0].pageSize,200);
 const tooMany=googleState();tooMany.provisioning!.groupMappings=Array.from({length:3},(_,i)=>({id:`gg-${i}`,externalId:`g${i}@example.com`,displayName:`G${i}`,source:'GOOGLE_GROUP' as const,role:'TEAM_MEMBER' as const,teamId:'MASTER_ORDER_ALLOCATION',version:1,createdAt:NOW,updatedAt:NOW}));
 const repo2=new Repository(new MemoryStore(tooMany));await assert.rejects(()=>new GoogleGroupsProvisioner(repo2,new FakeDirectory(),{maxGroups:2}).sync(),/configured Group limit/);
});

test('Workspace Admin mapping is derived from configured Google Group membership for an existing member',async()=>{
 const state=googleState(),directory=new FakeDirectory();directory.pages.set('team-a@example.com',[{members:[]}]);directory.pages.set('admins@example.com',[{members:[{email:'bob@gmail.com',type:'USER'}]}]);
 const repo=new Repository(new MemoryStore(state));await new GoogleGroupsProvisioner(repo,directory,{now:()=>new Date(NOW)}).sync();let after=await repo.read();
 assert.equal(after.access?.workspaceRoles.find(row=>row.memberId==='bob')?.role,'WORKSPACE_ADMIN');
 const empty=new FakeDirectory();empty.pages.set('team-a@example.com',[{members:[]}]);empty.pages.set('admins@example.com',[{members:[]}]);const repo2=new Repository(new MemoryStore(after));await new GoogleGroupsProvisioner(repo2,empty,{now:()=>new Date('2026-09-20T02:00:00.000Z')}).sync();after=await repo2.read();
 assert.equal(after.access?.workspaceRoles.find(row=>row.memberId==='bob')?.role,'USER');
});
