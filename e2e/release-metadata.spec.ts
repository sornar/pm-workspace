import {test,expect} from '@playwright/test';
import manifest from '../package.json' with {type:'json'};

for(const mobile of [false,true])test(`About shows a truthful build identity ${mobile?'mobile':'desktop'}`,async({page})=>{
 await page.setViewportSize(mobile?{width:390,height:844}:{width:1440,height:960});
 const pendingAuth=new Set<object>();
 page.on('request',request=>{if(new URL(request.url()).pathname==='/api/auth/config')pendingAuth.add(request);});
 page.on('requestfinished',request=>pendingAuth.delete(request));page.on('requestfailed',request=>pendingAuth.delete(request));
 await page.goto('/settings');const login=page.getByRole('button',{name:/Pakkad · Demo PM/});
 await expect(login).toBeVisible();await expect.poll(()=>pendingAuth.size).toBe(0);
 await expect(page.getByText(/กำลังเตรียมการเข้าสู่ระบบ|Preparing sign-in/i)).toHaveCount(0);await login.click();
 await expect(page.getByTestId('desktop-sidebar')).toBeAttached({timeout:15000});
 await page.getByRole('button',{name:'English',exact:true}).click();
 await expect(page.getByTestId('app-version')).toHaveText(manifest.version);
 await expect(page.getByRole('heading',{name:new RegExp(manifest.version.replaceAll('.','\\.'))})).toBeVisible();
 const identity=page.getByTestId('build-sha'),expected=process.env.SMARTKPI_EXPECT_BUILD_KIND;
 await expect(identity).toHaveAttribute('data-build-kind',/^(commit|deployment|local|unknown)$/);
 if(expected==='deployment'){
  await expect(identity).toHaveAttribute('data-build-kind','deployment');
  await expect(identity).toHaveText(`Deployment ID ${process.env.SMARTKPI_EXPECT_DEPLOYMENT_ID}`);
 }else if(expected==='unknown'){
  await expect(identity).toHaveAttribute('data-build-kind','unknown');await expect(identity).toHaveText('Build ID unavailable');
 }else if(expected==='local'){
  await expect(identity).toHaveAttribute('data-build-kind','local');await expect(identity).toHaveText('local');
 }else if(expected==='commit'){
  const commit=process.env.SMARTKPI_EXPECT_COMMIT_SHA??'';
  await expect(identity).toHaveAttribute('data-build-kind','commit');await expect(identity).toHaveText(commit.slice(0,7));
  await expect(identity).toHaveAttribute('title',commit);
 }
 await page.getByRole('button',{name:'ภาษาไทย',exact:true}).click();
 if(expected==='deployment')await expect(identity).toHaveText(`รหัสการเผยแพร่ ${process.env.SMARTKPI_EXPECT_DEPLOYMENT_ID}`);
 if(expected==='unknown')await expect(identity).toHaveText('ไม่ทราบรหัสบิลด์');
 const withinViewport=await identity.evaluate(element=>{const box=element.getBoundingClientRect();return box.left>=0&&box.right<=window.innerWidth;});
 expect(withinViewport).toBe(true);
 await expect(page.getByRole('heading',{name:/2\.0\.0/})).toBeVisible();
});
