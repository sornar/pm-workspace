'use client';
import {useI18n} from '@/lib/i18n/provider';
import {releaseMetadata,resolveBuildIdentity} from '@/lib/release';

export function About(){
 const {tr,language,formatDate}=useI18n();
 const unreleased=language==='th'?'ยังไม่เผยแพร่':'Unreleased';
 const identity=resolveBuildIdentity(releaseMetadata);
 const identityText=identity.kind==='commit'?identity.value.slice(0,7)
  :identity.kind==='deployment'?`${language==='th'?'รหัสการเผยแพร่':'Deployment ID'} ${identity.value}`
  :identity.kind==='local'?'local':language==='th'?'ไม่ทราบรหัสบิลด์':'Build ID unavailable';
 return <section className="panel settings-card" aria-label={tr('เกี่ยวกับระบบ')}>
  <img className="scd-about-logo" src="/brand/scd-horizontal.png" alt="Supply Chain Development" width="2126" height="364"/>
  <h2>{tr('เกี่ยวกับระบบ')}</h2>
  <p>
   <strong>PM Workspace</strong> · {tr('เวอร์ชัน')}{' '}
   <span data-testid="app-version">{releaseMetadata.version}</span>
   {' · '}
   <span data-testid="build-sha" data-build-kind={identity.kind} title={identity.value??undefined} style={{overflowWrap:'anywhere'}}>{identityText}</span>
  </p>
  <h3>{tr('ประวัติการเปลี่ยนแปลง')}</h3>
  <p className="muted">{tr('หมายเหตุรุ่นเก่าอธิบายความสามารถ ณ เวลาที่เผยแพร่ ปัจจุบัน Production จัดเก็บข้อมูลบน Supabase PostgreSQL')}</p>
  {releaseMetadata.releases.map(release=><article key={release.version}>
   <h4>{release.version} · {release.date?<time dateTime={release.date}>{formatDate(release.date)}</time>:<span>{unreleased}</span>}</h4>
   <ul>{release[language].map(item=><li key={item}>{item}</li>)}</ul>
  </article>)}
 </section>;
}
