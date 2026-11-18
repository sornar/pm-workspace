export interface WorkMapViewState {
 team:string;
 project:string;
 status:string;
 manualFlat:boolean|null;
 turn:number;
 manualPlaying:boolean|null;
 resetId:number;
 selected:string;
}

export interface WorkMapMemory {scope:string;state:WorkMapViewState;}

/** Retain presentation choices only for the same scope; reject unavailable filters. */
export function restoreWorkMapView(
 memory:WorkMapMemory|null,scope:string,query:{teamId?:string|null;projectId?:string|null},
 availableTeams:readonly string[],availableProjects:readonly string[]
):WorkMapViewState {
 const saved=memory?.scope===scope?memory.state:null;
 const team=saved?.team??query.teamId??'',project=saved?.project??query.projectId??'';
 return {
  team:availableTeams.includes(team)?team:'',
  project:availableProjects.includes(project)?project:'',
  status:saved?.status??'IN_PROGRESS',
  manualFlat:saved?.manualFlat??null,
  turn:saved?.turn??0,
  manualPlaying:saved?.manualPlaying??null,
  resetId:saved?.resetId??0,
  selected:saved?.selected??''
 };
}
