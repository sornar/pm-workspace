import {useLayoutEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {useWeeklyFte} from '@/components/workspace/weekly-fte';

type Snapshot={scope:string;week:string;hours:number|null;loading:boolean};
declare global {interface Window {weeklyFteSnapshots:Snapshot[]}}

function Harness(){
 const [scope,setScope]=useState('initial'),weekly=useWeeklyFte(scope);
 const hours=weekly.summary?.signals.capacityHours??null;
 useLayoutEffect(()=>{window.weeklyFteSnapshots.push({scope,week:weekly.weekStart,hours,loading:weekly.loading});},[scope,weekly.weekStart,hours,weekly.loading]);
 return <><p data-testid="week">{weekly.weekStart}</p><p data-testid="hours">{hours??'unavailable'}</p><p data-testid="loading">{String(weekly.loading)}</p><p data-testid="error">{weekly.error}</p><button onClick={()=>setScope('new-scope')}>Change scope</button></>;
}
window.weeklyFteSnapshots=[];
const root=document.getElementById('root');if(!root)throw Error('Missing test root');
createRoot(root).render(<Harness/>);
