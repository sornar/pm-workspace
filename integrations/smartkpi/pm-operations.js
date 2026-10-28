/* Durable requests are scoped to the PM account. No credentials are stored here. */
(function(root){
 let pending=null,busy=false,unavailable=false,key='',generation=0;
 const el=(tag,text,className)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(className)node.className=className;return node;};
 const button=(text,fn,primary=false)=>{const node=el('button',text,'btn '+(primary?'btn-primary':'btn-secondary'));node.type='button';node.addEventListener('click',()=>Promise.resolve(fn()).catch(error=>notice(error.message)));return node;};
 function notice(message){let node=document.getElementById('kpiRecoveryStatus');if(!node){node=el('div',undefined,'pm-recovery-status');node.id='kpiRecoveryStatus';node.setAttribute('role','status');document.querySelector('.container')?.prepend(node);}node.replaceChildren(el('span',message));if(pending&&navigator.locks)node.append(button('Check outcome',recover));else if(unavailable)node.append(button('Reconnect',reconnect));node.hidden=!message;}
 function sync(){const blocked=!navigator.locks||!!pending||busy||unavailable||!navigator.onLine;document.body.classList.toggle('kpi-readonly',blocked);document.querySelectorAll('.viewer-write-control,#kpiForm input,#kpiForm select,#kpiForm textarea,#kpiForm button[type="submit"]').forEach(node=>{node.disabled=blocked;});if(blocked)notice(!navigator.locks?'Read-only compatibility mode: this browser does not support Web Locks.':pending?'Checking outcome — edits are locked until the previous request is reconciled.':!navigator.onLine||unavailable?'Read-only — connection unavailable. Loaded data may be out of date.':'Saving…');else notice('');}
 function persist(value){localStorage.setItem(key,JSON.stringify(value));if(localStorage.getItem(key)!==JSON.stringify(value))throw Error('Could not preserve the request. Nothing was sent.');pending=value;}
 function clear(){localStorage.removeItem(key);pending=null;}
 function modal(title){document.getElementById('pmOperationDialog')?.remove();const dialog=el('dialog',undefined,'pm-operation-dialog');dialog.id='pmOperationDialog';const heading=el('h2',title);dialog.append(heading);dialog.setAttribute('aria-label',title);const content=el('div',undefined,'pm-operation-content');dialog.append(content,button('Close',()=>dialog.close()));dialog.addEventListener('close',()=>window.syncModalStatus?.());document.body.append(dialog);dialog.showModal();window.syncModalStatus?.();return {dialog,content};}
 function download(name,value){const blob=new Blob([JSON.stringify(value,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),link=el('a');link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
 function showConflict(command,current){
  const {content}=modal('Compare changes — your draft is preserved');const draft=command.rows?.find(r=>r.id===current?.id)??command.rows?.[0];
  content.append(el('p',current?'Review the differences below, then continue editing your draft. Saving again uses this reviewed version.':'This KPI was deleted. Copy your draft before closing the form.'));
  if(draft){const table=el('table');const header=el('tr');['Field','Your draft','Latest saved value'].forEach(v=>header.append(el('th',v)));table.append(header);for(const field of Object.keys(draft)){if(JSON.stringify(draft[field])!==JSON.stringify(current?.[field])){const row=el('tr');[field,JSON.stringify(draft[field]),JSON.stringify(current?.[field]??null)].forEach(v=>row.append(el('td',v)));table.append(row);}}content.append(table,button('Download draft',()=>download('kpi-draft.json',draft)));}
  if(current)content.append(button('I reviewed these changes — keep my draft',()=>{const existing=getKpiById(current.id);if(existing){const records=getKpiData();records.find(r=>r.id===current.id).revision=current.revision;setKpiCache(records);}document.getElementById('pmOperationDialog').close();}));
 }
 async function send(envelope){
  const active=generation;
  try{const result=await SmartKpiAuth.request('/api/kpi/commands',{method:'POST',body:JSON.stringify(envelope)});if(active!==generation)throw Error('Account changed while checking the request.');clear();unavailable=false;return result;}
  catch(error){if(active!==generation)throw error;if(error.status>=400&&error.status<500){clear();if(error.code==='KPI_CONFLICT')showConflict(envelope.command,error.details?.current);}else unavailable=true;throw error;}
  finally{sync();}
 }
 async function command(command){
  if(!navigator.locks)throw Error('This browser needs Web Locks to coordinate safe saves.');
  if(!key)throw Error('Sign in before changing KPIs.');
  return navigator.locks.request(key,async()=>{pending=JSON.parse(localStorage.getItem(key)||'null');if(pending)throw Error('Check the previous request outcome before editing.');if(unavailable||!navigator.onLine)throw Error('Read-only until the connection is restored.');busy=true;sync();try{const envelope={requestId:crypto.randomUUID(),command};persist(envelope);return await send(envelope);}finally{busy=false;sync();}});
 }
 async function recover(){if(!key)return;return navigator.locks.request(key,async()=>{pending=JSON.parse(localStorage.getItem(key)||'null');if(!pending)return reconnect();busy=true;sync();try{const original=pending.command;const outcome=await SmartKpiAuth.request('/api/kpi/outcome?requestId='+encodeURIComponent(pending.requestId));if(outcome.status==='completed')clear();else await send(pending);if(original.type==='save')closeModal();if(original.type==='delete')closeDeleteModal();unavailable=false;await loadKpiData(SmartKpiAuth.getGeneration());refreshUi({refreshFilters:true});}catch(error){unavailable=true;notice(error.message);}finally{busy=false;sync();}});}
 async function reconnect(){try{await SmartKpiAuth.request('/api/kpi/session');await loadKpiData(SmartKpiAuth.getGeneration());refreshUi({refreshFilters:true});unavailable=false;}catch(error){unavailable=true;throw error;}finally{sync();}}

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
  inputs.forEach((input,index)=>{const row=el('tr');row.append(el('td',String(index+2)),el('td',input.id||'New KPI'),el('td',JSON.stringify(input.fields)));const cell=el('td');if(input.id)for(const field of ['workstream_id','department','remark','last_year_result','midyear_comment','yearend_comment','rating_justification']){const label=el('label');const box=el('input');box.type='checkbox';box.addEventListener('change',()=>{input.clear=box.checked?[...input.clear,field]:input.clear.filter(v=>v!==field);});label.append(box,document.createTextNode(field));cell.append(label);}row.append(cell);table.append(row);});content.append(table,button('Validate preview',async()=>{const doc=await command({type:'previewImport',rows:inputs});dialog.close();renderImport(doc);},true));
 }
 function renderImport(doc,undo=false){
  if(pending?.command?.importId===doc.id){doc=structuredClone(doc);const row=doc.rows[pending.command.index];if(row)row.status='checking';}
  const {content}=modal(undo?'Preview import undo':'Import results & preview');const counts={created:0,updated:0,skipped:0,failed:0,checking:0,ready:0};doc.rows.forEach(r=>{if(r.status==='invalid')counts.failed++;else if(counts[r.status]!==undefined)counts[r.status]++;});
  content.append(el('p',Object.entries(counts).map(([k,v])=>k+': '+v).join(' · ')),el('p','Import '+doc.id+' · '+doc.createdAt));
  const list=el('div');for(const row of doc.rows){const details=el('details'),summary=el('summary',`Row ${row.line} · ${row.id??'—'} · ${undo?(row.undoStatus==='undone'?'undone':row.undoEligible?'eligible':'skipped — changed, already undone, or not applied'):row.status}${row.reason?' · '+row.reason:''}`);details.append(summary,el('pre',JSON.stringify({before:row.before,after:row.saved??row.after,reason:row.reason,undoStatus:row.undoStatus},null,2)));list.append(details);}content.append(list,button('Download full row report',()=>download('kpi-import-'+doc.id+'.json',doc)));
  if(undo?doc.rows.some(r=>r.undoEligible):doc.rows.some(r=>r.status==='ready'))content.append(button(undo?'Undo eligible rows':'Import valid rows',async()=>{
   const failures=[];for(let index=0;index<doc.rows.length;index++){const row=doc.rows[index];if(undo?!row.undoEligible:row.status!=='ready')continue;
    try{doc.rows[index]=await command({type:undo?'undoImportRow':'applyImportRow',importId:doc.id,index});}
    catch(error){if(pending){notice('Checking outcome. Resume this import after reconciliation.');break;}failures.push({line:row.line,reason:error.message});}
   }renderImport(doc,undo);if(!pending){await loadKpiData(SmartKpiAuth.getGeneration());refreshUi({refreshFilters:true});}if(failures.length)notice(failures.map(r=>'Row '+r.line+': '+r.reason).join(' · '));
  },true));
 }
 async function recoveryPanel(){
  const [imports,archives]=await Promise.all([SmartKpiAuth.request('/api/kpi/imports'),SmartKpiAuth.request('/api/kpi/archives')]);const {content}=modal('Imports & recovery');
  content.append(el('h3','Imports'));for(const doc of imports){const row=el('div',undefined,'pm-recovery-row');row.append(el('span',doc.createdAt+' · '+doc.rows.length+' rows'),button('Preview / resume',()=>renderImport(doc)));if(SmartKpiAuth.getContext()?.authority==='PM')row.append(button('Preview undo',async()=>renderImport(await command({type:'previewUndo',importId:doc.id}),true)));content.append(row);}
  content.append(el('h3','Deleted KPIs — restore within 30 days'));for(const doc of archives){const row=el('div',undefined,'pm-recovery-row');row.append(el('span',doc.row.name+' · expires '+doc.expiresAt));if(SmartKpiAuth.getContext()?.authority==='PM')row.append(button('Restore',async()=>{await command({type:'restore',id:doc.id});await reconnect();await recoveryPanel();}));content.append(row);}
 }
 root.SmartKpiOperations={command,previewImport,recover,unavailable(){unavailable=true;sync();}};
 SmartKpiAuth.onChange(({context})=>{generation++;key=context?'pm:kpi:pending:'+location.origin+':'+context.workspaceId+':'+context.id:'';pending=key?JSON.parse(localStorage.getItem(key)||'null'):null;unavailable=false;sync();});
 window.addEventListener('offline',sync);window.addEventListener('online',()=>{unavailable=true;sync();if(SmartKpiAuth.getContext())void reconnect().catch(error=>notice(error.message));});window.addEventListener('storage',e=>{if(e.key===key){pending=JSON.parse(e.newValue||'null');sync();}});
 document.addEventListener('DOMContentLoaded',()=>document.getElementById('kpiRecoveryBtn')?.addEventListener('click',()=>recoveryPanel().catch(e=>notice(e.message))));
})(globalThis);
