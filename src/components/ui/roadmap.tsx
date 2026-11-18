'use client';
// Adapted from the roadmap supplied by the user: timeline cards, status tabs,
// expandable groups and progressive disclosure, connected to workspace data.
import {useMemo,useState} from 'react';
import {CalendarDays,Clock,Wrench,CheckCircle2,Archive,AlertCircle,ClipboardCheck} from 'lucide-react';
import {cn} from '@/lib/utils';
import {useI18n} from '@/lib/i18n/provider';
import {STATUSES,STATUS_LABEL,type Status} from '@/domain/model';
import {Card,CardHeader,CardTitle,CardDescription,CardContent} from './card';
import {Button} from './button';
import {Accordion,AccordionItem,AccordionTrigger,AccordionContent} from './accordion';
import {Tabs,TabsList,TabsTrigger,TabsContent} from './tabs';
import {Separator} from './separator';

export interface RoadmapItem {
 id:string;date:string;title:string;description?:string;status:Status;
 group:string;groupId:string;owner?:string;parentTitle?:string;
}
export interface RoadmapProps {items:RoadmapItem[];onOpen:(id:string)=>void;className?:string;initialVisiblePerGroup?:number;}
const icons={NOT_STARTED:Clock,IN_PROGRESS:Wrench,BLOCKED:AlertCircle,IN_REVIEW:ClipboardCheck,DONE:CheckCircle2,CANCELLED:Archive};
export function Roadmap({items,onOpen,className,initialVisiblePerGroup=4}:RoadmapProps){
 const {tr,formatDate}=useI18n();const [filter,setFilter]=useState('all');
 const [expanded,setExpanded]=useState<string[]|undefined>();const [counts,setCounts]=useState<Record<string,number>>({});
 const groups=useMemo(()=>{
  const map=new Map<string,{id:string;label:string;items:RoadmapItem[]}>();
  for(const item of items){if(filter!=='all'&&item.status!==filter)continue;const group=map.get(item.groupId)??{id:item.groupId,label:item.group,items:[]};group.items.push(item);map.set(item.groupId,group);}
  return [...map.values()];
 },[items,filter]);
 return <section aria-label={tr('แผนงานโครงการ')} className={cn('workspace-roadmap',className)}>
  <Card><CardHeader><CardTitle>{tr('แผนงานโครงการ')}</CardTitle><CardDescription>{tr('จัดกลุ่มตามโปรเจกต์ ดูสถานะและขยายเพื่อดูงานย่อย')}</CardDescription></CardHeader><Separator/>
   <CardContent className="pt-4"><Tabs value={filter} onValueChange={value=>{setFilter(value);setExpanded(undefined);}}>
    <TabsList className="roadmap-status-tabs" aria-label={tr('กรองสถานะแผนงาน')}><TabsTrigger value="all">{tr('ทั้งหมด')}</TabsTrigger>{STATUSES.map(status=><TabsTrigger key={status} value={status}>{tr(STATUS_LABEL[status])}</TabsTrigger>)}</TabsList>
    <TabsContent value={filter}>
     {!groups.length&&<p role="status" className="roadmap-empty">{tr('ไม่พบงานในมุมมองนี้')}</p>}
     <Accordion type="multiple" value={expanded??groups.slice(0,1).map(g=>g.id)} onValueChange={setExpanded}>
      {groups.map(group=>{const count=counts[group.id]??initialVisiblePerGroup;return <AccordionItem key={group.id} value={group.id}>
       <AccordionTrigger className="roadmap-group-trigger"><span>{group.label}</span><span className="count-pill">{group.items.length} {tr('งาน')}</span></AccordionTrigger>
       <AccordionContent><ul className="roadmap-timeline">
        {group.items.slice(0,count).map(item=>{const Icon=icons[item.status];return <li key={item.id} className={cn('roadmap-item',item.parentTitle&&'roadmap-subtask')}>
         <span className="roadmap-dot" aria-hidden="true"/>
         <Card className="roadmap-task-card"><CardHeader className="pb-2"><div className="roadmap-card-heading"><CardTitle><button className="task-title" onClick={()=>onOpen(item.id)}>{item.title}</button></CardTitle><span className={`status-badge status-${item.status.toLowerCase()}`}><Icon size={14}/>{tr(STATUS_LABEL[item.status])}</span></div>
          {item.parentTitle&&<p className="subtask-caption">↳ {tr('งานย่อยของ')}: {item.parentTitle}</p>}
          {item.description&&<CardDescription className="roadmap-description">{item.description}</CardDescription>}
         </CardHeader><CardContent className="roadmap-card-meta"><span><CalendarDays size={15}/>{item.date?<time dateTime={item.date}>{formatDate(item.date)}</time>:tr('ยังไม่ระบุกำหนดส่ง')}</span><span>{item.owner}</span></CardContent></Card>
        </li>;})}
       </ul>{count<group.items.length&&<Button className="button secondary roadmap-more" variant="outline" onClick={()=>setCounts(current=>({...current,[group.id]:count+initialVisiblePerGroup}))}>{tr('แสดงเพิ่มเติม')}</Button>}</AccordionContent>
      </AccordionItem>;})}
     </Accordion>
    </TabsContent>
   </Tabs></CardContent>
  </Card>
 </section>;
}
