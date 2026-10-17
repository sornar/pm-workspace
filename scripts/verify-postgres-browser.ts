import {workspaceScope} from '../server/workspace-scope.ts';
import assert from 'node:assert/strict';
import {chromium} from '@playwright/test';
import {PostgresStateStore} from '../server/postgres-state.ts';
import {issueSession} from '../server/auth.ts';
const store=new PostgresStateStore(process.env.SUPABASE_DB_URL!,workspaceScope(process.env));const state=await store.load();await store.close();
const pm=state.members.find(m=>m.active&&m.role==='PM'&&m.googleSub)!;const session=issueSession(pm,process.env.SESSION_SECRET!);
const browser=await chromium.launch({headless:true});try{const context=await browser.newContext({viewport:{width:1440,height:960}});await context.addCookies([{name:'pm_session',value:session.token,domain:'smartkpi.vercel.app',path:'/',secure:true,httpOnly:true,sameSite:'Lax'}]);const page=await context.newPage();
 await page.goto('https://smartkpi.vercel.app/');await page.locator('.workspace-footer').waitFor();assert.ok((await page.locator('.workspace-footer').innerText()).includes('Supabase'));
 await page.getByRole('button',{name:'English',exact:true}).click();await page.getByTestId('desktop-sidebar').hover();await page.getByRole('link',{name:'Activity log',exact:true}).click();await page.locator('.activity-tracking-list li').first().waitFor();assert.ok(await page.locator('.activity-tracking-list li').count());
 await page.screenshot({path:'.data/supabase-production-activity.png',fullPage:true});console.log('PASS: live production dashboard and Activity log render with the Supabase backend; read-only operator-session browser verification.');
}finally{await browser.close();}
