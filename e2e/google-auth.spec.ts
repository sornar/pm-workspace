import {test,expect,type Page} from '@playwright/test';

// UI contract tests use a GIS double; no real Google token or account is used.
async function googleLogin(page:Page){
 await page.route('**/api/data',route=>route.fulfill({status:401,json:{error:{code:'UNAUTHENTICATED',message:'กรุณาเข้าสู่ระบบ'}}}));
 await page.route('**/api/auth/config',route=>route.fulfill({json:{mode:'google',clientId:'test-client',nonce:'test-nonce'}}));
 await page.route('https://accounts.google.com/gsi/client',route=>route.fulfill({contentType:'application/javascript',body:`
 window.google={accounts:{id:{
  initialize(options){this.options=options},
  renderButton(element,options){const button=document.createElement('button');button.textContent=options.text==='signup_with'?'Sign up with Google':'Sign in with Google';button.onclick=()=>this.options.callback({credential:'test-credential'});element.appendChild(button)},
  disableAutoSelect(){}
 }}};
 `}));
}

test('Google signup displays pending approval and can return to sign in',async({page})=>{
 await googleLogin(page);let intent='',requested=false;
 await page.route('**/api/auth/status',route=>route.fulfill(requested?{json:{status:'pending',csrf:'test-csrf'}}:{status:401,json:{error:{code:'UNAUTHENTICATED',message:'Sign in'}}}));
 await page.route('**/api/auth/logout',route=>{requested=false;return route.fulfill({json:{ok:true}});});
 await page.route('**/api/auth/google',async route=>{intent=route.request().postDataJSON().intent;requested=true;await route.fulfill({status:202,json:{status:'pending'}});});
 await page.goto('/');await page.getByRole('button',{name:'สมัครสมาชิก',exact:true}).click();
 await page.getByRole('button',{name:'Sign up with Google',exact:true}).click();
 await expect(page.getByRole('heading',{name:'รอ PM อนุมัติ',exact:true})).toBeVisible();
 expect(intent).toBe('signup');
 await expect(page.getByRole('heading',{name:'ภาพรวมการทำงาน',exact:true})).toHaveCount(0);
 await page.getByRole('button',{name:'ตรวจสอบสถานะ',exact:true}).click();
 await expect(page.getByRole('heading',{name:'รอ PM อนุมัติ',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'ใช้บัญชีอื่น',exact:true}).click();
 await page.getByRole('button',{name:'เข้าสู่ระบบ',exact:true}).click();
 await expect(page.getByRole('button',{name:'Sign in with Google',exact:true})).toBeVisible();
});

test('unknown Google account is guided to explicit signup and rejected requests show an error',async({page})=>{
 await googleLogin(page);
 await page.route('**/api/auth/google',route=>route.fulfill({status:403,json:{error:{code:'NOT_REGISTERED',message:'ยังไม่มีสมาชิก กรุณาสมัครสมาชิก'}}}));
 await page.goto('/');await page.getByRole('button',{name:'Sign in with Google',exact:true}).click();
 await expect(page.getByRole('button',{name:'Sign up with Google',exact:true})).toBeVisible();
 await expect(page.locator('.login-card').getByRole('alert')).toContainText('กรุณาสมัครสมาชิก');
 await page.route('**/api/auth/google',route=>route.fulfill({status:403,json:{error:{code:'SIGNUP_REJECTED',message:'คำขอสมัครไม่ได้รับอนุมัติ กรุณาติดต่อ PM'}}}));
 await page.getByRole('button',{name:'Sign up with Google',exact:true}).click();
 await expect(page.locator('.login-card').getByRole('alert')).toContainText('ไม่ได้รับอนุมัติ');
});

test('PM can review signup requests from Settings',async({page})=>{
 let reviewed=false;
 await page.route('**/api/data',async route=>{
  const response=await route.fetch();const payload=await response.json();
  if(payload.data){payload.data.members.push({id:'signup-browser',name:'Browser Applicant',email:'browser@gmail.com',role:'MEMBER',active:reviewed,version:reviewed?2:1,createdAt:'2026-09-14T00:00:00Z',signupStatus:reviewed?'approved':'pending'});}
  await route.fulfill({response,json:payload});
 });
 await page.route('**/api/commands',async route=>{
  const body=route.request().postDataJSON();
  expect(body.command).toEqual({type:'REVIEW_SIGNUP',id:'signup-browser',version:1,approved:true});
  reviewed=true;await route.fulfill({json:{result:{id:'signup-browser',version:2}}});
 });
 await page.goto('/settings');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 const requests=page.getByRole('region',{name:'คำขอสมัครสมาชิก'});
 await expect(requests.getByText('browser@gmail.com')).toBeVisible();
 await requests.getByRole('button',{name:'อนุมัติ browser@gmail.com',exact:true}).click();
 await expect(requests.getByText('ไม่มีคำขอที่รออนุมัติ')).toBeVisible();
 expect(reviewed).toBe(true);
});

