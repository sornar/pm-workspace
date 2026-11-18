import {useSyncExternalStore} from 'react';

const subscribe=(notify:()=>void)=>{window.addEventListener('popstate',notify);return()=>window.removeEventListener('popstate',notify);};
const search=()=>window.location.search;
export function useSearchParams(){return new URLSearchParams(useSyncExternalStore(subscribe,search,()=>''));}
