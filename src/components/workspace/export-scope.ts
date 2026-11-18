'use client';
import {createContext} from 'react';

/** A short-lived permission to start reads and a download from one rendered scope. */
export interface ExportLease {
 signal:AbortSignal;
 isCurrent:()=>boolean;
 assertCurrent:()=>void;
 cancel:()=>void;
 release:()=>void;
}
export interface ExportScope {
 ready:boolean;
 acquire:()=>ExportLease|null;
 captureFileScope:()=>{isCurrent:()=>boolean;revision:()=>number}|null;
}
export const ExportScopeContext=createContext<ExportScope|null>(null);
