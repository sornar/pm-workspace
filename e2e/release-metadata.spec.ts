import {test,expect} from '@playwright/test';
import manifest from '../package.json' with {type:'json'};

test('About uses release metadata for version and build identity',async({page})=>{
 await page.goto('/settings');
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await page.getByRole('button',{name:'English',exact:true}).click();
 await expect(page.getByTestId('app-version')).toHaveText(manifest.version);
 await expect(page.getByTestId('build-sha')).toHaveText(/local|[0-9a-f]{7}/);
 await expect(page.getByRole('heading',{name:/2\.0\.0/})).toHaveCount(0);
 await page.getByRole('link',{name:'View Change Log'}).click();
 await expect(page).toHaveURL(/\/changelog$/);
 const versionHeading=(version:string)=>page.getByRole('heading',{name:'v'+version,exact:true});
 await expect(versionHeading(manifest.version)).toBeVisible();
 await expect(versionHeading('2.0.0')).toBeVisible();
 await expect(page.getByText(/Production persistence on Supabase PostgreSQL/)).toBeVisible();
 const search=page.getByRole('searchbox',{name:'Search changes'});
 await search.fill('Escape');
 await expect(versionHeading('2.8.2')).toBeVisible();
 await expect(versionHeading('2.9.1')).toHaveCount(0);
 await expect(versionHeading('2.9.0')).toHaveCount(0);
 await search.clear();
 // Use known releases for category checks. The current version may itself be a fix.
 await expect(versionHeading('2.9.0')).toBeVisible();
 await page.getByRole('button',{name:'Bug Fix',exact:true}).click();
 await expect(versionHeading('2.8.2')).toBeVisible();
 await expect(versionHeading('2.9.1')).toBeVisible();
 await expect(versionHeading('2.9.0')).toHaveCount(0);
 await page.getByRole('button',{name:'All',exact:true}).click();
 await expect(versionHeading('2.9.0')).toBeVisible();
 await page.setViewportSize({width:390,height:844});
 await page.getByRole('button',{name:'ภาษาไทย',exact:true}).click();
 await expect(page.getByRole('searchbox',{name:'ค้นหาการเปลี่ยนแปลง'})).toBeVisible();
 await expect(page.getByText(/บันทึกปัญหาและติดตามผู้รับผิดชอบ/)).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
});

test('PM saves both languages and cannot change trusted release fields',async({page})=>{
 await page.goto('/changelog');
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await page.getByRole('button',{name:'English',exact:true}).click();
 const release=page.getByRole('article').first();
 await expect(release).toContainText('Awaiting verification');
 await release.getByRole('button',{name:'Edit notes'}).click();
 const en=release.getByRole('group',{name:'English',exact:true});
 const th=release.getByRole('group',{name:'ภาษาไทย',exact:true});
 await en.getByLabel('Title').fill('Demo release notes');
 await en.getByLabel('Description').fill('Browse updates by category.');
 await th.getByLabel('Title').fill('ตัวอย่างบันทึกรุ่น');
 await th.getByLabel('Description').fill('ค้นหาตามประเภทการเปลี่ยนแปลง');
 await release.getByRole('button',{name:'Save notes'}).click();
 await expect(release.getByRole('heading',{name:'Demo release notes'})).toBeVisible();
 await expect(release).toContainText('Awaiting verification');
 await page.reload();
 await page.getByRole('button',{name:'ภาษาไทย',exact:true}).click();
 await expect(release.getByRole('heading',{name:'ตัวอย่างบันทึกรุ่น'})).toBeVisible();
 const response=await page.request.get('/api/changelog?latest=1');
 expect(response.ok()).toBe(true);
 expect(await response.json()).toBeNull();
 const data=await (await page.request.get('/api/data')).json();
 const forged=await page.request.post('/api/commands',{
  headers:{Origin:'http://localhost:3100','X-CSRF-Token':data.session.csrf},
  data:{requestId:crypto.randomUUID(),command:{type:'release.verify',release:manifest.version,status:'PRODUCTION_VERIFIED'}}
 });
 expect(forged.status()).toBe(400);
});
