import {CornerUpLeft} from 'lucide-react';
import {useI18n} from '@/lib/i18n/provider';

export type Choice<K extends string=string>={key:K;label:string;count:number;active:boolean};

export function deskChoices<K extends string>(
 keys:readonly K[],labels:Record<K,string>,counts:Record<K,number>,selected:K,
):Choice<K>[]{
 return keys.map(key=>({key,label:labels[key],count:counts[key],active:selected===key}));
}

export function DeskFilters<K extends string>({title,kind,choices,onFilter}:{
 title:string;kind:'agenda'|'performance';choices:Choice<K>[];onFilter:(key:K)=>void;
}){
 return <div className="agenda-filters" role="group" aria-label={title}>
  {choices.map(({key,label,count,active})=><button key={key} type="button"
   data-agenda-filter={kind==='agenda'?key:undefined} data-performance-filter={kind==='performance'?key:undefined}
   aria-pressed={active} onClick={()=>onFilter(key)}>
   <span>{label}</span><b>{count}</b>
  </button>)}
 </div>;
}

export function ReturnToRoom({onReturn}:{onReturn:()=>void}){
 const {language}=useI18n();
 return <button type="button" className="agenda-back" onClick={onReturn}><CornerUpLeft size={15} aria-hidden="true"/>{language==='th'?'กลับไปที่ห้อง':'Back to room'}</button>;
}
