'use client';
import {useRouter} from 'next/navigation';
import {User,Users,Settings,LayoutDashboard,LogOut,ChevronDown,Palette,Bell,Moon,Sun,Monitor} from 'lucide-react';
import {useI18n} from '@/lib/i18n/provider';
import {Button} from './button';
import {DropdownMenu,DropdownMenuTrigger,DropdownMenuContent,DropdownMenuLabel,DropdownMenuItem,DropdownMenuSeparator,DropdownMenuSub,DropdownMenuSubTrigger,DropdownMenuPortal,DropdownMenuSubContent,DropdownMenuRadioGroup,DropdownMenuRadioItem} from './dropdown-menu';
export type ThemePreference='light'|'dark'|'system';
export default function AccountMenu({name,theme,onTheme,onLogout,busy=false}:{name:string;theme:ThemePreference;onTheme:(theme:ThemePreference)=>void;onLogout:()=>void;busy?:boolean}){
 const {tr}=useI18n();const router=useRouter();
 return <DropdownMenu><DropdownMenuTrigger asChild><Button variant="outline" className="account-menu-trigger" aria-label={tr('เมนูบัญชี')} disabled={busy}><User size={18}/><span>{name.split(' · ')[0]}</span><ChevronDown size={14}/></Button></DropdownMenuTrigger>
  <DropdownMenuContent align="end" className="account-menu-content" collisionPadding={12}>
   <DropdownMenuLabel>{name}</DropdownMenuLabel>
   <DropdownMenuItem onSelect={()=>router.push('/')}><LayoutDashboard/>{tr('ภาพรวม')}</DropdownMenuItem>
   <DropdownMenuItem onSelect={()=>router.push('/tasks')}><Users/>{tr('งานของทีม')}</DropdownMenuItem>
   <DropdownMenuItem onSelect={()=>router.push('/settings')}><Settings/>{tr('ตั้งค่า')}</DropdownMenuItem>
   <DropdownMenuSeparator/><DropdownMenuLabel>{tr('การแสดงผลและการแจ้งเตือน')}</DropdownMenuLabel>
   <DropdownMenuSub><DropdownMenuSubTrigger><Palette/>{tr('ธีม')}</DropdownMenuSubTrigger><DropdownMenuPortal><DropdownMenuSubContent className="account-menu-content account-submenu" collisionPadding={12}>
    <DropdownMenuRadioGroup value={theme} onValueChange={value=>{if(value==='light'||value==='dark'||value==='system')onTheme(value);}}>
     <DropdownMenuRadioItem value="light"><Sun/>{tr('สว่าง')}</DropdownMenuRadioItem><DropdownMenuRadioItem value="dark"><Moon/>{tr('มืด')}</DropdownMenuRadioItem><DropdownMenuRadioItem value="system"><Monitor/>{tr('ตามระบบ')}</DropdownMenuRadioItem>
    </DropdownMenuRadioGroup>
   </DropdownMenuSubContent></DropdownMenuPortal></DropdownMenuSub>
   <DropdownMenuSub><DropdownMenuSubTrigger><Bell/>{tr('การแจ้งเตือน')}</DropdownMenuSubTrigger><DropdownMenuPortal><DropdownMenuSubContent className="account-menu-content account-submenu" collisionPadding={12}>
    <DropdownMenuLabel>{tr('ยังไม่ได้ตั้งค่าบริการแจ้งเตือน')}</DropdownMenuLabel>
    {['Email','Push','SMS'].map(channel=><DropdownMenuItem key={channel} disabled>{channel}</DropdownMenuItem>)}
   </DropdownMenuSubContent></DropdownMenuPortal></DropdownMenuSub>
   <DropdownMenuSeparator/><DropdownMenuItem className="account-logout" onSelect={onLogout}><LogOut/>{tr('ออกจากระบบ')}</DropdownMenuItem>
  </DropdownMenuContent>
 </DropdownMenu>;
}
