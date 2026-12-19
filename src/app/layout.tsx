import {LanguageProvider} from '@/lib/i18n/provider';
import {Suspense} from 'react';import {WorkspaceApp} from '@/components/workspace/app';
import type {Metadata} from 'next';import type {ReactNode} from 'react';import './globals.css';import './brand.css';
import '../styles/issues.css';
import '../styles/change-log.css';
import '../styles/issue-files.css';
export const metadata:Metadata={icons:{icon:'/brand/scd-emblem.png',apple:'/brand/scd-emblem.png'},title:'PM Workspace | Supply Chain Development',description:'พื้นที่ติดตามงาน Master Data, Ordering และ Allocation Management'};
export default function RootLayout({children}:{children:ReactNode}){return <html lang="th" suppressHydrationWarning><head><link rel="stylesheet" href="/design-tokens.css"/></head><body><Suspense fallback={<div className="app-loading">กำลังเปิดพื้นที่ทำงาน…</div>}><LanguageProvider><WorkspaceApp/>{children}</LanguageProvider></Suspense></body></html>;}


