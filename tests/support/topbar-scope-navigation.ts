import type {} from './topbar-scope-harness';

export function useRouter(){
 return {push:(href:string)=>window.__topbarScope.navigations.push(href)};
}
