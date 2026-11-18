/** The caller supplies a fresh, authorized snapshot for the same project. */
export type ProjectSnapshot=Readonly<{title:string;ownerId:string;version:number}>;
export type FieldState=
 | Readonly<{mode:'following';source:string}>
 | Readonly<{mode:'edited';source:string;baseline:string;value:string;settledSource:string|null}>;
export type FieldName='title'|'owner';
export type ReplanFields=Readonly<{title:FieldState;owner:FieldState;observedProjectVersion:number;reviewedProjectVersion:number}>;

function assertVersion(version:number):void{
 if(!Number.isSafeInteger(version)||version<1)throw new RangeError('Project version must be a positive safe integer');
}
export function createReplanFields(snapshot:ProjectSnapshot):ReplanFields{
 assertVersion(snapshot.version);
 return {title:{mode:'following',source:snapshot.title},owner:{mode:'following',source:snapshot.ownerId},observedProjectVersion:snapshot.version,reviewedProjectVersion:snapshot.version};
}
function refreshField(field:FieldState,source:string):FieldState{
 if(field.source===source)return field;
 if(field.mode==='following')return {mode:'following',source};
 return {...field,source,settledSource:null};
}
export function fieldValue(field:FieldState):string{return field.mode==='following'?field.source:field.value;}
export function hasConflict(field:FieldState):boolean{
 return field.mode==='edited'&&field.source!==field.baseline&&field.source!==field.value&&field.source!==field.settledSource;
}
export function hasAnyConflict(state:ReplanFields):boolean{return hasConflict(state.title)||hasConflict(state.owner);}
function reviewed(state:ReplanFields):ReplanFields{
 return hasAnyConflict(state)?state:{...state,reviewedProjectVersion:state.observedProjectVersion};
}
export function refreshReplanFields(state:ReplanFields,snapshot:ProjectSnapshot):ReplanFields{
 assertVersion(snapshot.version);
 if(snapshot.version<state.observedProjectVersion)return state;
 return reviewed({...state,title:refreshField(state.title,snapshot.title),owner:refreshField(state.owner,snapshot.ownerId),observedProjectVersion:snapshot.version});
}
export function editField(state:ReplanFields,name:FieldName,value:string):ReplanFields{
 const field=state[name];
 const edited:FieldState=field.mode==='following'?{mode:'edited',source:field.source,baseline:field.source,value,settledSource:null}:{...field,value};
 return reviewed({...state,[name]:edited});
}
export function followLatestSource(state:ReplanFields,name:FieldName):ReplanFields{
 return reviewed({...state,[name]:{mode:'following',source:state[name].source}});
}
export function keepMine(state:ReplanFields,name:FieldName):ReplanFields{
 const field=state[name];
 if(field.mode!=='edited'||!hasConflict(field))return state;
 return reviewed({...state,[name]:{...field,settledSource:field.source}});
}
