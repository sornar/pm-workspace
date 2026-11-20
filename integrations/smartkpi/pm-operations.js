/* Durable requests are scoped to the PM account. No credentials are stored here. */
(function(root){
 let pending=null,busy=false,unavailable=false,key='',generation=0;const volatilePending=new Map(),unsentPending=new Map();
 const el=(tag,text,className)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(className)node.className=className;return node;};
 const button=(text,fn,primary=false)=>{const node=el('button',text,'btn '+(primary?'btn-primary':'btn-secondary'));node.type='button';node.addEventListener('click',()=>{const active=generation;return Promise.resolve(fn()).catch(error=>{if(active===generation)notice(error.message);});});return node;};
 const writeBlocked=()=>!navigator.locks||!!pending||busy||unavailable||!navigator.onLine||SmartKpiAuth.getContext()?.canCreateKpis!==true;
 const writeButton=(text,fn,primary=false)=>{const node=button(text,fn,primary);node.dataset.kpiWriteAction='';node.disabled=writeBlocked();return node;};
 const canReadRecovery=()=>SmartKpiAuth.getContext()?.canReadKpiRecovery===true;
 const heldMessage='Your previous request is kept on this device. Editing and recovery are unavailable until your recovery access is confirmed.';
 function markRecoveryText(node,key){node.dataset.kpiRecoveryI18n=key;node.textContent=typeof root.PmKpiLocale?.t==='function'?root.PmKpiLocale.t(key):key;return node;}
 function notice(message,fixed=false){let node=document.getElementById('kpiRecoveryStatus');if(!node){node=el('div',undefined,'pm-recovery-status');node.id='kpiRecoveryStatus';node.setAttribute('role','status');document.querySelector('.container')?.prepend(node);}const text=el('span',message);if(fixed&&message)markRecoveryText(text,message);node.replaceChildren(text);if(pending){if(navigator.locks&&canReadRecovery()&&!busy)node.append(markRecoveryText(button('Check outcome',recover),'Check outcome'));}else if(unavailable)node.append(markRecoveryText(button('Reconnect',reconnect),'Reconnect'));node.hidden=!message;}
 function sync(){const canWrite=SmartKpiAuth.getContext()?.canCreateKpis===true,blocked=writeBlocked();document.body.classList.toggle('kpi-readonly',blocked);document.querySelectorAll('.viewer-write-control,#kpiForm input,#kpiForm select,#kpiForm textarea,#kpiForm button[type="submit"],[data-kpi-write-action]').forEach(node=>{node.disabled=blocked||node.dataset.kpiTeamsPending==='true';});if(blocked)notice(!navigator.locks?'Read-only compatibility mode: this browser does not support Web Locks.':pending?!canReadRecovery()?heldMessage:busy?'Saving or checking outcome — edits are locked until the previous request is reconciled.':'The outcome is not confirmed. Recovery checks will not resend the request. Edits stay locked; use Check outcome to check again.':!navigator.onLine||unavailable?'Read-only — connection unavailable. Loaded data may be out of date.':!canWrite?'Read-only — your account cannot edit KPIs.':'Saving…',true);else notice('');}
 function snapshot(){const context=SmartKpiAuth.getContext();if(!context||!key)throw Error('Sign in before changing KPIs.');return {key,generation,actorId:context.id,workspaceId:context.workspaceId};}
 function owns(owner){const context=SmartKpiAuth.getContext();return owner.generation===generation&&owner.key===key&&context?.id===owner.actorId&&context?.workspaceId===owner.workspaceId;}
 function requireOwner(owner){if(!owns(owner))throw Error('Account changed while checking the request.');}
 const sidecarKey=owner=>'pm-journal-sidecar:v2:'+encodeURIComponent(owner.key);
 const isObject=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
 function validEnvelope(value){if(!isObject(value)||typeof value.requestId!=='string'||!/^[a-zA-Z0-9_-]{8,120}$/.test(value.requestId)||!isObject(value.command)||typeof value.command.type!=='string')throw Error('Pending request is invalid. Reconciliation is required.');return value;}
 function inspect(owner){
  requireOwner(owner);const primaryRaw=localStorage.getItem(owner.key),sideRaw=localStorage.getItem(sidecarKey(owner));
  const primary=primaryRaw===null?null:validEnvelope(JSON.parse(primaryRaw));let side=null;
  if(sideRaw!==null){
   side=JSON.parse(sideRaw);
   if(!isObject(side)||!['pending','settled','shape-acknowledged','first-rejected'].includes(side.state))throw Error('Invalid recovery sidecar. Reconciliation is required.');
   if(side.state==='pending'){
    if(![2,3].includes(side.version)||Object.keys(side).length!==3)throw Error('Invalid recovery sidecar. Reconciliation is required.');
    validEnvelope(side.envelope);
   }else if(side.state==='settled'){
    if(side.version!==3||Object.keys(side).length!==4||typeof side.requestId!=='string'||!/^[a-zA-Z0-9_-]{8,120}$/.test(side.requestId)||typeof side.commandHash!=='string'||!/^[a-f0-9]{64}$/.test(side.commandHash))throw Error('Invalid recovery sidecar. Reconciliation is required.');
   }else if(side.version!==2||Object.keys(side).length!==3||typeof side.requestId!=='string'||!/^[a-zA-Z0-9_-]{8,120}$/.test(side.requestId))throw Error('Invalid recovery sidecar. Reconciliation is required.');
  }
  if(primary&&side&&(side.state!=='pending'||JSON.stringify(primary)!==JSON.stringify(side.envelope)))throw Error('Pending request changed. Reconciliation is required.');
  return {side,pending:side?.state==='pending'?side.envelope:primary,primary,legacy:side?.state==='shape-acknowledged'||side?.state==='first-rejected'};
 }
 function writeChecked(name,value){localStorage.setItem(name,value);if(localStorage.getItem(name)!==value)throw Error('Could not verify recovery storage. Keep the original request.');}
 function persist(owner,value){
  validEnvelope(value);const current=inspect(owner),json=JSON.stringify(value);
  if(current.pending&&JSON.stringify(current.pending)!==json)throw Error('Check the previous request outcome before editing.');
  writeChecked(sidecarKey(owner),JSON.stringify({version:3,state:'pending',envelope:value}));writeChecked(owner.key,json);pending=value;
 }
 function clear(owner,envelope,hash){
  const current=inspect(owner);if(!current.pending||JSON.stringify(current.pending)!==JSON.stringify(envelope))throw Error('Pending request changed. Reconciliation is required.');
  if(!current.side)writeChecked(sidecarKey(owner),JSON.stringify({version:3,state:'pending',envelope:current.pending}));
  if(current.primary)localStorage.removeItem(owner.key);
  if(localStorage.getItem(owner.key)!==null)throw Error('Could not clear the pending request. Reconciliation is required.');
  writeChecked(sidecarKey(owner),JSON.stringify({version:3,state:'settled',requestId:envelope.requestId,commandHash:hash}));
  volatilePending.delete(owner.key);unsentPending.delete(owner.key);pending=null;
 }
 function reconcile(owner,intended){
  const current=inspect(owner),stored=current.pending,retained=volatilePending.get(owner.key)??intended;
  if(current.legacy&&(!retained||current.side.requestId!==retained.requestId))throw Error('Legacy recovery marker cannot be verified. Reconciliation is required.');
  if(retained&&stored&&JSON.stringify(retained)!==JSON.stringify(stored))throw Error('Pending request changed. Reconciliation is required.');
  if(retained&&!stored&&current.side&&current.side.requestId!==retained.requestId&&unsentPending.get(owner.key)!==retained.requestId)throw Error('Pending request changed. Reconciliation is required.');
  if(retained&&(!stored||!current.primary||!current.side||current.side.version!==3))persist(owner,retained);if(retained)volatilePending.delete(owner.key);return retained??stored;
 }
 function retain(owner,envelope){if(!owns(owner))return;pending=envelope;try{pending=reconcile(owner,envelope);}catch{volatilePending.set(owner.key,envelope);}}
 function assertPending(owner,envelope){const current=inspect(owner);if(!current.pending||JSON.stringify(current.pending)!==JSON.stringify(envelope))throw Error('Pending request changed. Reconciliation is required.');}
 async function hashCommand(command){
  if(!root.crypto?.subtle||typeof TextEncoder==='undefined')throw Error('Secure request verification is unavailable.');
  const stable=value=>value&&typeof value==='object'?(Array.isArray(value)?value.map(stable):Object.fromEntries(Object.keys(value).sort().map(key=>[key,stable(value[key])]))):value;
  const serialized=JSON.stringify(stable(JSON.parse(JSON.stringify(command)))),bytes=await root.crypto.subtle.digest('SHA-256',new TextEncoder().encode(serialized));
  return Array.from(new Uint8Array(bytes),value=>value.toString(16).padStart(2,'0')).join('');
 }
 const validRevision=value=>typeof value==='string'&&/^[a-f0-9]{64}$/i.test(value);
 function validResult(envelope,result,actorId){
  const command=envelope.command;
  switch(command.type){
   case 'save':{if(!Array.isArray(command.rows)||!Array.isArray(result)||result.length!==command.rows.length)return false;const expected=command.rows.map(row=>row?.id),actual=result.map(row=>row?.id);return expected.length>0&&expected.every(id=>Number.isSafeInteger(id)&&id>0)&&new Set(expected).size===expected.length&&new Set(actual).size===actual.length&&result.every(row=>isObject(row)&&expected.includes(row.id)&&validRevision(row.revision));}
   case 'delete':return isObject(result)&&result.ok===true;
   case 'restore':return Number.isSafeInteger(command.id)&&command.id>0&&isObject(result)&&result.id===command.id&&validRevision(result.revision);
   case 'previewImport':return isObject(result)&&result.id===envelope.requestId&&result.actorId===actorId&&Array.isArray(command.rows)&&Array.isArray(result.rows)&&result.rows.length===command.rows.length;
   case 'previewUndo':return typeof command.importId==='string'&&!!command.importId&&isObject(result)&&result.id===command.importId&&Array.isArray(result.rows);
   case 'applyImportRow':case 'undoImportRow':return isObject(result)&&Number.isInteger(command.index)&&command.index>=0&&result.line===command.index+2;
   default:return false;
  }
 }
 const rejectionStatuses={VALIDATION:400,KPI_CONFLICT:409,ARCHIVED:409,FORBIDDEN:403,NOT_FOUND:404,EXPIRED:409,CONFLICT:409};
 function validRejection(envelope,error){
  if(!isObject(error)||!Object.hasOwn(rejectionStatuses,error.code)||error.status!==rejectionStatuses[error.code])return false;
  if(error.code!=='KPI_CONFLICT')return !Object.hasOwn(error,'conflictId');
  const command=envelope.command,ids=command.type==='save'?command.rows?.map(row=>row.id):command.type==='delete'?command.ids:command.type==='restore'?[command.id]:[];
  return Number.isSafeInteger(error.conflictId)&&error.conflictId>0&&Array.isArray(ids)&&ids.includes(error.conflictId);
 }
 function modal(title){document.getElementById('pmOperationDialog')?.remove();const dialog=el('dialog',undefined,'pm-operation-dialog');dialog.id='pmOperationDialog';const heading=el('h2',title);dialog.append(heading);dialog.setAttribute('aria-label',title);const content=el('div',undefined,'pm-operation-content');dialog.append(content,button('Close',()=>dialog.close()));document.body.append(dialog);dialog.showModal();return {dialog,content};}
 function download(name,value){const blob=new Blob([JSON.stringify(value,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),link=el('a');link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
 function showConflict(command,current){
  const {content}=modal('Compare changes — your draft is preserved');const draft=command.rows?.find(r=>r.id===current?.id)??command.rows?.[0];
  content.append(el('p',current?'Review the differences below, then continue editing your draft. Saving again uses this reviewed version.':'This KPI was deleted. Copy your draft before closing the form.'));
  if(draft){const table=el('table');const header=el('tr');['Field','Your draft','Latest saved value'].forEach(v=>header.append(el('th',v)));table.append(header);for(const field of Object.keys(draft)){if(JSON.stringify(draft[field])!==JSON.stringify(current?.[field])){const row=el('tr');[field,JSON.stringify(draft[field]),JSON.stringify(current?.[field]??null)].forEach(v=>row.append(el('td',v)));table.append(row);}}content.append(table,button('Download draft',()=>download('kpi-draft.json',draft)));}
  if(current)content.append(button('I reviewed these changes — keep my draft',()=>{const existing=getKpiById(current.id);if(existing){const records=getKpiData();records.find(r=>r.id===current.id).revision=current.revision;setKpiCache(records);acceptKpiConflictRevision(current.id,current.revision);}document.getElementById('pmOperationDialog').close();}));
 }
 async function boundOutcome(owner,envelope){
  requireOwner(owner);assertPending(owner,envelope);
  const outcome=await SmartKpiAuth.request('/api/kpi/outcome?requestId='+encodeURIComponent(envelope.requestId));
  requireOwner(owner);assertPending(owner,envelope);
  if(!isObject(outcome)||outcome.requestId!==envelope.requestId||outcome.actorId!==owner.actorId||outcome.workspaceId!==owner.workspaceId)throw Error('Unable to confirm the request outcome.');
  if(outcome.status==='unfinished')return {status:'unfinished'};
  if(!['completed','rejected'].includes(outcome.status))throw Error('Unable to confirm the request outcome.');
  const hash=await hashCommand(envelope.command);requireOwner(owner);assertPending(owner,envelope);
  if(outcome.commandHash!==hash)throw Error('The request outcome does not match the saved command.');
  if(outcome.status==='completed'&&!validResult(envelope,outcome.result,owner.actorId))throw Error('Unable to confirm the result. Check the previous request outcome.');
  if(outcome.status==='rejected'&&!validRejection(envelope,outcome.error))throw Error('Unable to confirm the rejection. Check the previous request outcome.');
  return {status:outcome.status,outcome,hash};
 }
 async function settle(owner,envelope,proof){
  requireOwner(owner);assertPending(owner,envelope);
  if(proof.status==='completed'){clear(owner,envelope,proof.hash);unavailable=false;return {kind:'completed',result:proof.outcome.result};}
  const rejected=proof.outcome.error;let current=null;
  if(rejected.code==='KPI_CONFLICT'){
   await loadKpiData(SmartKpiAuth.getGeneration());requireOwner(owner);assertPending(owner,envelope);
   const latest=getKpiById(rejected.conflictId);
   if(latest){current={...mapKpiToSupabaseRow(latest),revision:latest.revision};const draft=envelope.command.type==='save'?envelope.command.rows?.find(row=>row.id===rejected.conflictId):null;if(draft)restoreKpiConflictDraft(draft,envelope.command.expected?.[rejected.conflictId]);}
  }
  clear(owner,envelope,proof.hash);unavailable=false;
  if(rejected.code==='KPI_CONFLICT')showConflict(envelope.command,current);
  const error=Error(rejected.code==='KPI_CONFLICT'?'This KPI changed. Your draft is preserved; compare it with the latest record.':'The KPI request was rejected. Review the data and try again.');
  error.code=rejected.code;error.status=rejected.status;error.outcome='rejected';return {kind:'rejected',error};
 }
 async function send(owner,envelope){
  try{
   requireOwner(owner);assertPending(owner,envelope);unsentPending.delete(owner.key);
   let originalError=null;
   try{await SmartKpiAuth.request('/api/kpi/commands',{method:'POST',body:JSON.stringify(envelope)});}catch(error){originalError=error;}
   requireOwner(owner);assertPending(owner,envelope);
   const proof=await boundOutcome(owner,envelope);
   if(proof.status==='unfinished')throw originalError??Error('The request outcome is not yet confirmed.');
   const result=await settle(owner,envelope,proof);if(result.kind==='rejected')throw result.error;return result.result;
  }catch(error){if(owns(owner)){if(pending){retain(owner,envelope);unavailable=true;}else unavailable=false;}throw error;}
  finally{if(owns(owner))sync();}
 }
 async function command(command){
  if(!navigator.locks)throw Error('This browser needs Web Locks to coordinate safe saves.');
  const owner=snapshot(),intended=pending;
  return navigator.locks.request(owner.key,async()=>{
   requireOwner(owner);try{pending=reconcile(owner,intended);}catch(error){if(owns(owner)){unavailable=true;sync();}throw error;}
   if(pending)throw Error('Check the previous request outcome before editing.');
   if(unavailable||!navigator.onLine||SmartKpiAuth.getContext()?.canCreateKpis!==true)throw Error('Read-only until the connection and write access are restored.');
   busy=true;sync();try{
    const envelope=validEnvelope(JSON.parse(JSON.stringify({requestId:crypto.randomUUID(),command})));
    await hashCommand(envelope.command);requireOwner(owner);
    unsentPending.set(owner.key,envelope.requestId);
    try{persist(owner,envelope);}catch(error){if(owns(owner)){retain(owner,envelope);unavailable=true;}throw error;}
    return await send(owner,envelope);
   }finally{if(owns(owner)){busy=false;sync();}}
  });
 }
 async function recover(){
  if(!key||!navigator.locks||!canReadRecovery())return;const owner=snapshot(),intended=pending;
  return navigator.locks.request(owner.key,async()=>{
   requireOwner(owner);if(!canReadRecovery())return;
   try{pending=reconcile(owner,intended);}catch(error){if(owns(owner)){unavailable=true;sync();}throw error;}
   if(!pending)return reconnect();busy=true;sync();const envelope=pending;let rejectionMessage='';
   try{
    const proof=await boundOutcome(owner,envelope);
    requireOwner(owner);if(!canReadRecovery())return;
    // An absent receipt does not establish that the original request stopped.
    if(proof.status==='unfinished')return;
    const result=await settle(owner,envelope,proof);if(result.kind==='rejected'){rejectionMessage=result.error.message;return;}
    requireOwner(owner);if(envelope.command.type==='save')closeModal();if(envelope.command.type==='delete')closeDeleteModal();
    unavailable=false;await loadKpiData(SmartKpiAuth.getGeneration());requireOwner(owner);refreshUi({refreshFilters:true});
   }catch(error){if(owns(owner)){if(pending){retain(owner,envelope);unavailable=true;}else unavailable=false;notice(error.message);}}
   finally{if(owns(owner)){busy=false;sync();if(rejectionMessage&&!pending)notice(rejectionMessage,true);}}
  });
 }
 async function reconnect(){const owner=snapshot();try{await SmartKpiAuth.refresh();if(!owns(owner))return;pending=reconcile(owner,pending);await loadKpiData(SmartKpiAuth.getGeneration());requireOwner(owner);refreshUi({refreshFilters:true});unavailable=false;}catch(error){if(owns(owner))unavailable=true;throw error;}finally{if(owns(owner))sync();}}

 const columns={kpiname:'name',owner:'owner',team:'team',teamid:'team_id',workstreamid:'workstream_id',department:'department',target:'target',actual:'actual',unit:'unit',startdate:'start_date',enddate:'end_date',remark:'remark',midyearcomment:'midyear_comment',yearendcomment:'yearend_comment',ratingjustification:'rating_justification',lastyearresult:'last_year_result',ratinggrade:'rating_grade'};
 const numeric=new Set(['target','actual','last_year_result','rating_grade']);
 function importRows(rows){return rows.map(row=>{const fields={},smart={},rating={},input={id:null,fields,clear:[]};for(const [header,raw] of Object.entries(row)){const key=normalizeImportHeaderKey(header),value=String(raw??'').trim();if(key==='kpiid'){input.id=value||null;continue;}if(!value)continue;const field=columns[key];if(field)fields[field]=numeric.has(field)?(Number.isFinite(Number(value.replace(/,/g,'').replace(/%/g,'')))?Number(value.replace(/,/g,'').replace(/%/g,'')):value):['start_date','end_date'].includes(field)?normalizeDateValue(value):value;
   else if(['specific','measurable','achievable','relevant','timebound'].includes(key))smart[key==='timebound'?'timeBound':key]=value;
   else if(/^rating[2-5]startsat$/.test(key))rating['rating'+key[6]+'Min']=Number(value.replace(/%/g,''));
  }if(Object.keys(smart).length)fields.smart=smart;if(Object.keys(rating).length)fields.rating_criteria=rating;return input;});}
 async function previewImport(rows){
  const inputs=importRows(rows);const {dialog,content}=modal('Preview KPI import');
  content.append(el('p','KPI ID matches only. Blank fields preserve existing values; 0 is a value. Select optional fields to clear explicitly. Nothing is applied before confirmation.'));
  const table=el('table');const header=el('tr');['CSV row','KPI ID','Fields supplied','Clear optional fields'].forEach(v=>header.append(el('th',v)));table.append(header);
  inputs.forEach((input,index)=>{const row=el('tr');row.append(el('td',String(index+2)),el('td',input.id||'New KPI'),el('td',JSON.stringify(input.fields)));const cell=el('td');if(input.id)for(const field of ['workstream_id','department','remark','last_year_result','midyear_comment','yearend_comment','rating_justification']){const label=el('label');const box=el('input');box.type='checkbox';box.addEventListener('change',()=>{input.clear=box.checked?[...input.clear,field]:input.clear.filter(v=>v!==field);});label.append(box,document.createTextNode(field));cell.append(label);}row.append(cell);table.append(row);});content.append(table,writeButton('Validate preview',async()=>{const owner=snapshot(),doc=await command({type:'previewImport',rows:inputs});requireOwner(owner);dialog.close();renderImport(doc);},true));
 }
 function renderImport(doc,undo=false){
  if(pending?.command?.importId===doc.id){doc=structuredClone(doc);const row=doc.rows[pending.command.index];if(row)row.status='checking';}
  const {content}=modal(undo?'Preview import undo':'Import results & preview');const counts={created:0,updated:0,skipped:0,failed:0,checking:0,ready:0};doc.rows.forEach(r=>{if(r.status==='invalid')counts.failed++;else if(counts[r.status]!==undefined)counts[r.status]++;});
  content.append(el('p',Object.entries(counts).map(([k,v])=>k+': '+v).join(' · ')),el('p','Import '+doc.id+' · '+doc.createdAt));
  const list=el('div');for(const row of doc.rows){const details=el('details'),summary=el('summary',`Row ${row.line} · ${row.id??'—'} · ${undo?(row.undoStatus==='undone'?'undone':row.undoEligible?'eligible':'skipped — changed, already undone, or not applied'):row.status}${row.reason?' · '+row.reason:''}`);details.append(summary,el('pre',JSON.stringify({before:row.before,after:row.saved??row.after,reason:row.reason,undoStatus:row.undoStatus},null,2)));list.append(details);}content.append(list,button('Download full row report',()=>download('kpi-import-'+doc.id+'.json',doc)));
  if(undo?doc.rows.some(r=>r.undoEligible):doc.rows.some(r=>r.status==='ready'))content.append(writeButton(undo?'Undo eligible rows':'Import valid rows',async()=>{
   const owner=snapshot(),failures=[];for(let index=0;index<doc.rows.length;index++){requireOwner(owner);const row=doc.rows[index];if(undo?!row.undoEligible:row.status!=='ready')continue;
    try{doc.rows[index]=await command({type:undo?'undoImportRow':'applyImportRow',importId:doc.id,index});}
    catch(error){if(pending){notice('Checking outcome. Resume this import after reconciliation.',true);break;}failures.push({line:row.line,reason:error.message});}
   }requireOwner(owner);renderImport(doc,undo);if(!pending){await loadKpiData(SmartKpiAuth.getGeneration());requireOwner(owner);refreshUi({refreshFilters:true});}if(failures.length)notice(failures.map(r=>'Row '+r.line+': '+r.reason).join(' · '));
  },true));
 }
 async function recoveryPanel(){
  if(!canReadRecovery())return;const owner=snapshot();
  const [imports,archives]=await Promise.all([SmartKpiAuth.request('/api/kpi/imports'),SmartKpiAuth.request('/api/kpi/archives')]);requireOwner(owner);if(!canReadRecovery())return;const {content}=modal('Imports & recovery');
  content.append(el('h3','Imports'));for(const doc of imports){const row=el('div',undefined,'pm-recovery-row');row.append(el('span',doc.createdAt+' · '+doc.rows.length+' rows'),button('Preview / resume',()=>{requireOwner(owner);if(canReadRecovery())renderImport(doc);}));if(SmartKpiAuth.getContext()?.canManageKpiRecovery)row.append(writeButton('Preview undo',async()=>{const result=await command({type:'previewUndo',importId:doc.id});requireOwner(owner);renderImport(result,true);}));content.append(row);}
  content.append(el('h3','Deleted KPIs — restore within 30 days'));for(const doc of archives){const row=el('div',undefined,'pm-recovery-row');row.append(el('span',doc.row.name+' · expires '+doc.expiresAt));if(SmartKpiAuth.getContext()?.canManageKpiRecovery)row.append(writeButton('Restore',async()=>{await command({type:'restore',id:doc.id});requireOwner(owner);await reconnect();requireOwner(owner);await recoveryPanel();}));content.append(row);}
 }
 root.SmartKpiOperations={command,previewImport,recover,unavailable(){unavailable=true;sync();}};
 SmartKpiAuth.onChange(({context})=>{document.getElementById('pmOperationDialog')?.remove();generation++;key=context?'pm:kpi:pending:'+location.origin+':'+context.workspaceId+':'+context.id:'';busy=false;const retained=key?volatilePending.get(key):null;pending=retained??null;unavailable=false;try{if(key){const current=inspect(snapshot()),stored=current.pending;if(current.legacy&&(!retained||current.side.requestId!==retained.requestId))throw Error('Legacy recovery marker cannot be verified. Reconciliation is required.');if(retained&&stored&&JSON.stringify(retained)!==JSON.stringify(stored))throw Error('Pending request changed. Reconciliation is required.');pending=retained??stored;}}catch{unavailable=true;}sync();});
 window.addEventListener('offline',sync);window.addEventListener('online',()=>{unavailable=true;sync();if(SmartKpiAuth.getContext()){const active=generation;void reconnect().catch(error=>{if(active===generation)notice(error.message);});}});
 window.addEventListener('storage',e=>{if(key&&(e.key===key||e.key===sidecarKey({key})||e.key===null)){
  const retained=volatilePending.get(key)??pending;if(retained)volatilePending.set(key,retained);
  try{const current=inspect(snapshot()),stored=current.pending;if(current.legacy&&(!retained||current.side.requestId!==retained.requestId))throw Error('Legacy recovery marker cannot be verified. Reconciliation is required.');if(retained&&stored&&JSON.stringify(retained)!==JSON.stringify(stored))throw Error('Pending request changed. Reconciliation is required.');pending=retained??stored;}catch{unavailable=true;}sync();
 }});
 document.addEventListener('DOMContentLoaded',()=>document.getElementById('kpiRecoveryBtn')?.addEventListener('click',()=>recoveryPanel().catch(e=>notice(e.message))));
})(globalThis);
