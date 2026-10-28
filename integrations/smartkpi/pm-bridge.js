// Two-way handshake: either document may install its message listener first.
let fileBridgeReady=false;
let errorStatusReady=false;
let hostErrorMessage=null;
const pendingImports=new Map();
const KPI_TRANSLATIONS={th:{'Team KPI Tracking':'ติดตาม KPI ทีม','Add KPI':'เพิ่ม KPI'}};
Object.assign(KPI_TRANSLATIONS.th,{'Manage Users':'จัดการผู้ใช้','Import File':'นำเข้าไฟล์','Imports & recovery':'นำเข้าและกู้คืน','Export CSV':'ส่งออก CSV','CSV template':'เทมเพลต CSV','Dashboard Summary':'สรุปแดชบอร์ด','Total KPIs':'KPI ทั้งหมด','On-track KPIs':'KPI ตามเป้า','At-risk KPIs':'KPI เสี่ยง'});
Object.assign(KPI_TRANSLATIONS.th,{'Off-track KPIs':'KPI หลุดเป้า','Completed KPIs':'KPI สำเร็จ','Avg Rating':'คะแนนเฉลี่ย','Progress Overview':'ภาพรวมความคืบหน้า','Search And Filter':'ค้นหาและกรอง','Clear Filters':'ล้างตัวกรอง','KPI Records':'รายการ KPI','Comfortable':'สบายตา','Compact':'กระชับ','Delete Selected':'ลบที่เลือก'});
Object.assign(KPI_TRANSLATIONS.th,{'Cancel':'ยกเลิก','Save KPI':'บันทึก KPI','Delete KPI':'ลบ KPI','KPI Details':'รายละเอียด KPI','Close':'ปิด','Add New KPI':'เพิ่ม KPI ใหม่','Edit KPI':'แก้ไข KPI','All Years':'ทุกปี','All Teams':'ทุกทีม','All Workstreams':'ทุกกลุ่มงาน','All Owners':'ทุกผู้รับผิดชอบ','All Status':'ทุกสถานะ'});
Object.assign(KPI_TRANSLATIONS.th,{'Completed':'สำเร็จ','On-track':'ตามเป้า','At-risk':'เสี่ยง','Off-track':'หลุดเป้า','KPI records table':'ตารางรายการ KPI','Row density':'ความหนาแน่นของแถว','Active filters':'ตัวกรองที่ใช้อยู่'});
Object.assign(KPI_TRANSLATIONS.th,{'Search KPI records':'ค้นหารายการ KPI','Filter by year':'กรองตามปี','Filter by team':'กรองตามทีม','Filter by workstream':'กรองตามกลุ่มงาน','Filter by owner':'กรองตามผู้รับผิดชอบ','Filter by status':'กรองตามสถานะ'});
Object.assign(KPI_TRANSLATIONS.th,{'Search KPI name, owner, team, or workstream...':'ค้นหาชื่อ KPI ผู้รับผิดชอบ ทีม หรือกลุ่มงาน...','Fill in all required fields marked with an asterisk before saving.':'กรอกข้อมูลที่จำเป็นซึ่งมีเครื่องหมายดอกจันให้ครบก่อนบันทึก','Target must be a valid number.':'Target ต้องเป็นตัวเลขที่ถูกต้อง','Actual must be a valid number.':'Actual ต้องเป็นตัวเลขที่ถูกต้อง'});
Object.assign(KPI_TRANSLATIONS.th,{'End date must be the same as or later than the start date.':'วันที่สิ้นสุดต้องตรงกับหรืออยู่หลังวันที่เริ่มต้น','Select a rating from 1 to 5.':'เลือกคะแนนตั้งแต่ 1 ถึง 5','Your PM Workspace access has changed. Refresh the page.':'สิทธิ์ PM Workspace มีการเปลี่ยนแปลง กรุณารีเฟรชหน้า','Keep the rating ranges in ascending order: Rating 2 < Rating 3 < Rating 4 < Rating 5.':'กำหนดช่วงคะแนนให้เรียงจากน้อยไปมาก: Rating 2 < Rating 3 < Rating 4 < Rating 5','Add a short justification when the final rating differs from the rating guide.':'ระบุเหตุผลสั้น ๆ เมื่อคะแนนสุดท้ายต่างจากเกณฑ์แนะนำ'});
Object.assign(KPI_TRANSLATIONS.th,{'KPI Name *':'ชื่อ KPI *','Owner *':'ผู้รับผิดชอบ *','Team *':'ทีม *','Workstream':'กลุ่มงาน','Department':'หน่วยงาน','Target *':'เป้าหมาย *','Actual *':'ผลจริง *','Last Year Result':'ผลปีก่อน','Unit *':'หน่วย *','Start Date *':'วันที่เริ่มต้น *','End Date *':'วันที่สิ้นสุด *','Remark':'หมายเหตุ','Close KPI form':'ปิดฟอร์ม KPI','Dismiss error message':'ปิดข้อความแจ้งข้อผิดพลาด'});
let kpiLanguage='en';
function kpiTranslate(value){return KPI_TRANSLATIONS[kpiLanguage]?.[value]??value;}
const KPI_STATIC_TEXT=[
 ['#appTitle','Team KPI Tracking'],['#manageUsersBtn','Manage Users'],['#importFileBtn','Import File'],['#kpiRecoveryBtn','Imports & recovery'],['#exportCsvBtn','Export CSV'],['#templateCsvBtn','CSV template'],['#addKpiBtn','Add KPI'],
 ['.dashboard-section > h2','Dashboard Summary'],['.summary-cards .card:nth-child(1) .card-label','Total KPIs'],['.summary-cards .card:nth-child(2) .card-label','On-track KPIs'],['.summary-cards .card:nth-child(3) .card-label','At-risk KPIs'],['.summary-cards .card:nth-child(4) .card-label','Off-track KPIs'],['.summary-cards .card:nth-child(5) .card-label','Completed KPIs'],['.summary-cards .card:nth-child(6) .card-label','Avg Rating'],
 ['.progress-section .section-heading h2','Progress Overview'],['.filter-section .filter-heading h2','Search And Filter'],['#clearFiltersBtn','Clear Filters'],['.kpi-list-section .section-heading h2','KPI Records'],['#tableComfortableBtn','Comfortable'],['#tableCompactBtn','Compact'],['#bulkDeleteBtn','Delete Selected'],['#cancelBtn','Cancel'],['#kpiForm button[type="submit"]','Save KPI']
];
KPI_STATIC_TEXT.push(...[['kpiName','KPI Name *'],['kpiOwner','Owner *'],['kpiTeam','Team *'],['kpiWorkstream','Workstream'],['kpiDepartment','Department'],['kpiTarget','Target *'],['kpiActual','Actual *'],['kpiLastYearResult','Last Year Result'],['kpiUnit','Unit *'],['kpiStartDate','Start Date *'],['kpiEndDate','End Date *'],['kpiRemark','Remark']].map(([id,key])=>[`label[for="${id}"]`,key]));
const KPI_STATIC_ATTRIBUTES=[
 ['#closeModalBtn','aria-label','Close KPI form'],
 ['#appStatusDismiss','aria-label','Dismiss error message'],
 ['#modalHostErrorDismiss','aria-label','Dismiss error message'],
 ['#searchInput','placeholder','Search KPI name, owner, team, or workstream...'],['#searchInput','aria-label','Search KPI records'],['.density-toggle','aria-label','Row density'],['.table-responsive','aria-label','KPI records table'],['#activeFilterChips','aria-label','Active filters']
];
function applyKpiLocale(language){
 kpiLanguage=language==='th'?'th':'en';const root=document.documentElement;root.lang=kpiLanguage;root.dataset.language=kpiLanguage;
 for(const [selector,key] of KPI_STATIC_TEXT){const element=document.querySelector(selector);if(element)element.textContent=kpiTranslate(key);}
 for(const [selector,attribute,key] of KPI_STATIC_ATTRIBUTES){const element=document.querySelector(selector);if(element?.setAttribute)element.setAttribute(attribute,kpiTranslate(key));}
 // Only application-owned message nodes are retranslated; form values stay untouched.
 for(const selector of ['#modalTitle','#formFeedback']){const element=document.querySelector(selector),key=element?.dataset?.kpiI18n;if(key)element.textContent=kpiTranslate(key);}
}
window.PmKpiLocale={get language(){return kpiLanguage;},t:kpiTranslate,apply:applyKpiLocale};
window.PmKpiStatus={
 get currentError(){return hostErrorMessage;},
 showError(message){if(!errorStatusReady||typeof message!=='string'||!message.trim())return false;parent.postMessage({type:'pm-kpi-status-error',message},location.origin);return true;},
 dismiss(message){if(!errorStatusReady||typeof message!=='string'||message!==hostErrorMessage)return false;parent.postMessage({type:'pm-kpi-status-dismiss',message},location.origin);return true;},
 reportModalVisibility(message,visible){if(!errorStatusReady||typeof message!=='string'||message!==hostErrorMessage||typeof visible!=='boolean')return false;parent.postMessage({type:'pm-kpi-status-in-dialog',message,visible},location.origin);return true;},
 reset(){hostErrorMessage=null;window.syncModalStatus?.();if(errorStatusReady)parent.postMessage({type:'pm-kpi-status-reset'},location.origin);},
};
function setFileBridgeReady(){if(fileBridgeReady)return;fileBridgeReady=true;document.documentElement.dataset.fileBridge='ready';document.getElementById('importFileInput').disabled=false;}
window.PmKpiFiles={parse(file){return new Promise((resolve,reject)=>{
 if(!fileBridgeReady){reject(new Error('File import is still connecting. Please try again.'));return;}
 const requestId=crypto.randomUUID();
 const timer=setTimeout(()=>{pendingImports.delete(requestId);reject(new Error('File parsing timed out. Please select the file again.'));},30000);
 pendingImports.set(requestId,{resolve,reject,timer});
 parent.postMessage({type:'pm-kpi-import-file',requestId,file},location.origin);
});}};
window.addEventListener('message',event=>{
 if(event.origin!==location.origin||event.source!==parent)return;
 if(event.data?.type==='pm-kpi-locale'){applyKpiLocale(event.data.language);return;}
 if(event.data?.type==='pm-kpi-host-ready'){errorStatusReady=event.data.errorStatus===true;if(!errorStatusReady){hostErrorMessage=null;window.syncModalStatus?.();}setFileBridgeReady();return;}
 if(event.data?.type==='pm-kpi-status-current'){
  const message=event.data.message;
  if(errorStatusReady&&(message===null||(typeof message==='string'&&message.trim()&&message.length<=2048))){hostErrorMessage=message;window.syncModalStatus?.();}
  return;
 }
 if(event.data?.type!=='pm-kpi-import-parsed')return;
 const pending=pendingImports.get(event.data.requestId);if(!pending)return;
 pendingImports.delete(event.data.requestId);clearTimeout(pending.timer);
 if(event.data.error)pending.reject(new Error(String(event.data.error)));
 else if(Array.isArray(event.data.rows))pending.resolve(event.data.rows);
 else pending.reject(new Error('Invalid file parser response.'));
});
const allowedTokens=new Set(['--bg','--surface','--surface-soft','--text','--muted','--line','--accent','--accent-soft','--button-foreground','--radius','--shadow']);
window.addEventListener('message',event=>{
 if(event.origin!==location.origin||event.source!==parent||event.data?.type!=='pm-kpi-theme')return;
 const root=document.documentElement;root.classList.toggle('dark',event.data.dark===true);
 for(const [key,value] of Object.entries(event.data.tokens||{}))if(allowedTokens.has(key)&&typeof value==='string'&&value)root.style.setProperty(key,value);
 if(typeof event.data.font==='string')root.style.setProperty('--pm-font',event.data.font);
 if(Number.isFinite(event.data.viewportTop))root.style.setProperty('--pm-viewport-top',event.data.viewportTop+'px');
 if(Number.isFinite(event.data.viewportHeight))root.style.setProperty('--pm-viewport-height',event.data.viewportHeight+'px');
});
let lastHeight=0,pending=0;
function reportSize(){pending=0;const content=document.querySelector('#authenticatedApp:not([hidden]) .container')||document.getElementById('authGate');const height=Math.ceil(content.getBoundingClientRect().bottom+scrollY+2);if(height!==lastHeight){lastHeight=height;parent.postMessage({type:'pm-kpi-size',height},location.origin);}}
const observer=new ResizeObserver(()=>{if(!pending)pending=requestAnimationFrame(reportSize);});
observer.observe(document.querySelector('.container'));observer.observe(document.getElementById('authGate'));
parent.postMessage({type:'pm-kpi-ready'},location.origin);reportSize();
