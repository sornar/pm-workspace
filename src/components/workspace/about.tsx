'use client';
import Link from 'next/link';
import {useI18n} from '@/lib/i18n/provider';
import {releaseMetadata} from '@/lib/release';

export function About(){
 const {tr,language}=useI18n();
 return <section className="panel settings-card" aria-label={tr('เกี่ยวกับระบบ')}>
  <img className="scd-about-logo" src="/brand/scd-horizontal.png" alt="Supply Chain Development" width="2126" height="364"/>
  <h2>{tr('เกี่ยวกับระบบ')}</h2>
  <p>
   <strong>PM Workspace</strong> · {tr('เวอร์ชัน')}{' '}
   <span data-testid="app-version">{releaseMetadata.version}</span>
   {' · '}
   <span data-testid="build-sha" title={releaseMetadata.commit}>{releaseMetadata.commit==='local'?'local':releaseMetadata.commit.slice(0,7)}</span>
  </p>
  <Link className="button secondary" href="/changelog">{language==='th'?'ดูประวัติการเปลี่ยนแปลง':'View Change Log'}</Link>
 </section>;
}
