'use strict';

// Diagnostic instrumentation for an owned synthetic build only.
module.exports=function instrument(source,mode=false){
 function once(before,after){if(source.split(before).length!==2)throw Error('INSTRUMENTATION_POINT_CHANGED');source=source.replace(before,after);}
 const emit="document.dispatchEvent(new CustomEvent('synthetic-detail-trace',{detail:";
 once("const onNavigation=()=>{detailNavigation.current++;};",`const onNavigation=()=>{detailNavigation.current++;${emit}{phase:'pop',nav:detailNavigation.current,location:window.location.search}}));};`);
 if(mode===true)once("window.addEventListener('popstate',onNavigation);return()=>window.removeEventListener('popstate',onNavigation);","window.addEventListener('popstate',onNavigation,true);return()=>window.removeEventListener('popstate',onNavigation,true);");
 if(mode==='revision'){
  once('selectedRef.current=selected;',"selectedRef.current=selected;const [detailHistoryRevision,setDetailHistoryRevision]=useState(0),activeHistoryRevision=directTaskRequired?detailHistoryRevision:0;");
  once(`const onNavigation=()=>{detailNavigation.current++;${emit}{phase:'pop',nav:detailNavigation.current,location:window.location.search}}));};`,`const onNavigation=()=>{detailNavigation.current++;${emit}{phase:'pop',nav:detailNavigation.current,location:window.location.search}}));detailFreshRef.current=false;const url=new URL(window.location.href);if(url.searchParams.get('task')&&['/','/tasks','/mine','/reviews'].includes(url.pathname))setDetailHistoryRevision(value=>value+1);};`);
  once('},[path,refresh,language,aggregateRequired,narrowTaskTable,overviewRequired,directTaskRequired]);','},[path,refresh,language,aggregateRequired,narrowTaskTable,overviewRequired,directTaskRequired,activeHistoryRevision]);');
 }
 once("let readSequence=scopeReadSequence.current,readOwner:{key:string;epoch:number}|null=null;",`let readSequence=scopeReadSequence.current,readOwner:{key:string;epoch:number}|null=null;${emit}{phase:'start',id,readToken,nav:detailNav,task:directTaskId,location:window.location.search}}));`);
 once("const detail=await getTaskDetail(directTaskId,abort.signal);if(!owns()",`const detail=await getTaskDetail(directTaskId,abort.signal);${emit}{phase:'detail',id,readToken,navAtStart:detailNav,navNow:detailNavigation.current,task:directTaskId,location:window.location.search,generation:generation.current,fence:readFence.current,sequence:readSequence,currentSequence:scopeReadSequence.current,owns:owns()}}));if(!owns()`);
 once("finally{if(id===generation.current){setBooting(false);setRefreshing(false);}}",`finally{${emit}{phase:'finish',id,generation:generation.current,nav:detailNavigation.current,task:directTaskId,location:window.location.search}}));if(id===generation.current){setBooting(false);setRefreshing(false);}}`);
 return source;
};
