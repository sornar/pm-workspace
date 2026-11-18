export type TopbarScope={
 token:string|null;
 ready:boolean;
 refreshing:boolean;
 isCurrent:()=>boolean;
 isOwnerCurrent:()=>boolean;
 onRetry:()=>void;
};
