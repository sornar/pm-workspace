'use client';
import {Inbox} from 'lucide-react';
import {useI18n} from '@/lib/i18n/provider';
import type {Command,CommandResult,Envelope,SessionInfo,WorkspaceData,Status,Priority} from '@/domain/model';
import {STATUS_LABEL,PRIORITY_LABEL} from '@/domain/model';import type {ReactNode} from 'react';
export type MutateOptions={deferRefresh?:boolean;integrationSecret?:string;scimToken?:string;expectedPending?:Envelope;scopeGuard?:()=>boolean};
export type Mutate=(command:Command,requestId?:string,options?:MutateOptions)=>Promise<CommandResult|null>;
export interface ViewProps {data:WorkspaceData;session:SessionInfo;mutate:Mutate;refresh:()=>Promise<void>;busy:boolean;onOpenTask:(id:string)=>void;}
export function Avatar({name,small=false}:{name:string;small?:boolean}){
return <span className={`avatar ${small?'small':''}`} aria-hidden="true">{Array.from(name.trim())[0]?.toUpperCase()??'?'}</span>;}
export function StatusBadge({status}:{status:Status}){
 const {tr}=useI18n();
return <span className={`status-badge status-${status.toLowerCase()}`}><i/>{tr(STATUS_LABEL[status])}</span>;}
export function PriorityBadge({priority}:{priority:Priority}){
 const {tr}=useI18n();
return <span className={`priority priority-${priority.toLowerCase()}`}>{tr(PRIORITY_LABEL[priority])}</span>;}
export function Empty({title,description,action}:{title:string;description?:string;action?:ReactNode}){
return <div className="empty-state"><div className="empty-mark" aria-hidden="true"><Inbox size={24}/></div><h3>{title}</h3>{description&&<p>{description}</p>}{action}</div>;}
export function Field({label,children,hint}:{label:string;children:ReactNode;hint?:string}){
return <label className="form-field"><span>{label}</span>{children}{hint&&<small>{hint}</small>}</label>;}
export const memberName=(data:WorkspaceData,id:string)=>data.members.find(m=>m.id===id)?.name??'ไม่พบสมาชิก';

export const workstreamName=(data:WorkspaceData,id:string)=>data.workstreams.find(w=>w.id===id)?.name??'ไม่พบกลุ่มงาน';

