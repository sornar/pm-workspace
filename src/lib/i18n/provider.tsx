'use client';
import {createContext,useContext,useEffect,useState,useMemo,type ReactNode} from 'react';
import english from './en.json';
import {translateText} from './translate';
export type Language='th'|'en';
const dictionary:Record<string,string>=english;
export const translate=(source:string|undefined,language:Language,values:Record<string,unknown>={})=>translateText(source,language,dictionary,values);

function dateFormat(value:string,language:Language,full=false){
 if(!value)return translate(full?'ยังไม่มีประวัติเข้าสู่ระบบ':'ไม่ระบุกำหนด',language);
 const date=new Date(full?value:`${value}T00:00:00+07:00`);if(!Number.isFinite(date.getTime()))return '—';
 return new Intl.DateTimeFormat(language==='th'?'th-TH':'en-GB',{timeZone:'Asia/Bangkok',year:full?'numeric':'2-digit',month:'short',day:'numeric',...(full?{hour:'2-digit',minute:'2-digit',second:'2-digit'} as const:{})}).format(date);
}
const ignoreLanguageChange:(value:Language)=>void=()=>{};
const defaultContext={languageReady:true,language:'th' as Language,setLanguage:ignoreLanguageChange,tr:(source:string|undefined,values?:Record<string,unknown>)=>translate(source,'th',values),formatDate:(value:string)=>dateFormat(value,'th'),formatTime:(value:string)=>dateFormat(value,'th',true)};
const LanguageContext=createContext(defaultContext);
export function LanguageProvider({children}:{children:ReactNode}){
 const [preference,setValue]=useState<Language|null>(null);
 const language=preference??'th';
 const languageReady=preference!==null;
 useEffect(()=>{
  let saved:Language='th';
  try{if(localStorage.getItem('pm-language')==='en')saved='en';}catch{/* Keep Thai if storage is unavailable. */}
  setValue(saved);
 },[]);
 useEffect(()=>{document.documentElement.lang=language;},[language]);
 const context=useMemo(()=>({language,languageReady,setLanguage:(value:Language)=>{setValue(value);try{localStorage.setItem('pm-language',value);}catch{/* The selection still applies to this page. */}},tr:(source:string|undefined,values?:Record<string,unknown>)=>translate(source,language,values),formatDate:(value:string)=>dateFormat(value,language),formatTime:(value:string)=>dateFormat(value,language,true)}),[language,languageReady]);
 return <LanguageContext.Provider value={context}>{children}</LanguageContext.Provider>;
}
export const useI18n=()=>useContext(LanguageContext);
export function LanguageToggle(){const {language,setLanguage}=useI18n();return <div className="language-toggle" role="group" aria-label="Language / ภาษา"><button type="button" lang="th" aria-label="ภาษาไทย" aria-pressed={language==='th'} onClick={()=>setLanguage('th')}>TH</button><button type="button" lang="en" aria-label="English" aria-pressed={language==='en'} onClick={()=>setLanguage('en')}>EN</button></div>;}
