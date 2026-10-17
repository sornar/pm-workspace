'use client';
import {useEffect,useState,type KeyboardEvent} from 'react';
import {useRouter} from 'next/navigation';
import {Search} from 'lucide-react';
import type {SearchEntityKind,SearchResult} from '@/domain/search';
import {api} from '@/lib/client';
import {useI18n} from '@/lib/i18n/provider';
import {Dialog} from '@/components/ui/dialog';

const SEARCH_KIND_LABEL:Record<SearchEntityKind,{th:string;en:string}>={
 kpi:{th:'KPI',en:'KPI'},task:{th:'งาน',en:'Task'},project:{th:'โปรเจกต์',en:'Project'},member:{th:'สมาชิก',en:'Member'},
 workstream:{th:'กลุ่มงาน',en:'Workstream'},governance:{th:'การกำกับ',en:'Governance'},planning:{th:'แผน',en:'Planning'}
};

export function GlobalSearch({open,onClose}:{open:boolean;onClose:()=>void}){
 const {language}=useI18n(),router=useRouter();
 const [query,setQuery]=useState(''),[items,setItems]=useState<SearchResult[]>([]),[active,setActive]=useState(0),[error,setError]=useState(''),[loading,setLoading]=useState(false),[retry,setRetry]=useState(0),[resolvedQuery,setResolvedQuery]=useState('');
 const visibleItems=open&&!loading&&resolvedQuery===query.trim()?items:[];
 useEffect(()=>{
  const value=query.trim();setActive(0);
  if(!open||value.length<2){setItems([]);setResolvedQuery('');setError('');setLoading(false);return;}
  const controller=new AbortController();setLoading(true);setError('');setItems([]);setResolvedQuery('');
  const timer=setTimeout(()=>{
   api<{items:SearchResult[]}>(`/api/search?q=${encodeURIComponent(value)}&limit=20`,{signal:controller.signal})
    .then(result=>{if(!controller.signal.aborted){setItems(result.items);setResolvedQuery(value);}})
    .catch(reason=>{if(!controller.signal.aborted)setError(reason instanceof Error?reason.message:'Search failed');})
    .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
  },200);
  return()=>{clearTimeout(timer);controller.abort();};
 },[query,retry,open]);
 const choose=(item:SearchResult)=>{onClose();router.push(item.href);};
 const keydown=(event:KeyboardEvent<HTMLInputElement>)=>{
  if(event.key==='ArrowDown'){event.preventDefault();setActive(index=>Math.min(index+1,Math.max(0,visibleItems.length-1)));}
  else if(event.key==='ArrowUp'){event.preventDefault();setActive(index=>Math.max(index-1,0));}
  else if(event.key==='Enter'&&visibleItems[active]){event.preventDefault();choose(visibleItems[active]);}
 };
 if(!open)return null;
 const title=language==='th'?'ค้นหาในพื้นที่ทำงาน':'Search workspace';
 return <Dialog title={title} onClose={onClose} wide>
  <form className="global-search" onSubmit={event=>event.preventDefault()}>
   <label className="global-search-input" htmlFor="global-workspace-search"><Search size={19}/><input id="global-workspace-search" role="combobox" aria-label={title} aria-autocomplete="list" aria-expanded={query.trim().length>=2} aria-controls="global-search-results" aria-activedescendant={visibleItems[active]?`global-search-option-${active}`:undefined} maxLength={200} autoComplete="off" placeholder={language==='th'?'ค้นหางาน โปรเจกต์ สมาชิก กลุ่มงาน…':'Search tasks, projects, people, workstreams…'} value={query} onChange={event=>setQuery(event.target.value)} onKeyDown={keydown}/></label>
   <div className="global-search-meta"><span>{language==='th'?'พิมพ์อย่างน้อย 2 ตัวอักษร':'Type at least 2 characters'}</span><kbd>Ctrl / ⌘ K</kbd></div>
   {error&&<div className="error-banner" role="alert"><span>{error}</span><button type="button" className="button secondary small-button" onClick={()=>setRetry(value=>value+1)}>{language==='th'?'ลองอีกครั้ง':'Retry'}</button></div>}
   <p className="sr-only" role="status" data-testid="search-result-count">{!loading&&resolvedQuery===query.trim()&&query.trim().length>=2?(language==='th'?`${visibleItems.length} รายการ`:`${visibleItems.length} ${visibleItems.length===1?'result':'results'}`):''}</p>
   <div id="global-search-results" className="global-search-results" role="listbox" aria-label={language==='th'?'ผลการค้นหา':'Search results'}>
    {loading&&<p className="global-search-status" role="status">{language==='th'?'กำลังค้นหา…':'Searching…'}</p>}
    {!loading&&query.trim().length>=2&&!error&&!items.length&&<p className="global-search-status">{language==='th'?'ไม่พบรายการที่เข้าถึงได้':'No accessible results found'}</p>}
    {visibleItems.map((item,index)=><button type="button" role="option" id={`global-search-option-${index}`} aria-selected={index===active} className="global-search-result" key={item.kind+':'+item.id} onMouseEnter={()=>setActive(index)} onClick={()=>choose(item)}><span className="global-search-kind">{SEARCH_KIND_LABEL[item.kind][language]}</span><span className="global-search-copy"><strong>{item.title}</strong>{item.subtitle&&<small>{item.subtitle}</small>}</span></button>)}
   </div>
  </form>
 </Dialog>;
}
