import type {NextConfig} from 'next';

const buildSha=process.env.VERCEL_GIT_COMMIT_SHA??'local';
const rawDeploymentId=process.env.VERCEL_DEPLOYMENT_ID??'';
const buildDeploymentId=/^dpl_[A-Za-z0-9]{1,128}$/.test(rawDeploymentId)?rawDeploymentId:'';
const vercelEnvironment=process.env.VERCEL_ENV;
const buildContext=vercelEnvironment==='preview'||vercelEnvironment==='production'
 ? vercelEnvironment
 : vercelEnvironment==='development'||process.env.NODE_ENV==='development'?'local':'unknown';
const releasedAt=process.env.VERCEL_ENV==='production'
 ? new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Bangkok',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())
 : '';

const outputFileTracingIncludes={
 '/api/*':[
  './integrations/smartkpi/index.html','./integrations/smartkpi/style.css','./integrations/smartkpi/pm-theme.css',
  './integrations/smartkpi/script.js','./integrations/smartkpi/permissions.js','./integrations/smartkpi/pm-auth.js',
  './integrations/smartkpi/pm-bridge.js','./integrations/smartkpi/pm-operations.js'
 ]
};

function browserSecurityHeaders(){
 const headers=[
  {key:'X-Content-Type-Options',value:'nosniff'},
  {key:'X-Frame-Options',value:'DENY'},
  {key:'Referrer-Policy',value:'strict-origin-when-cross-origin'},
  {key:'Permissions-Policy',value:'camera=(), microphone=(), geolocation=()'}
 ];
 if(process.env.NODE_ENV==='production'){
  const contentSecurityPolicy=[
   "default-src 'self'",
   "base-uri 'self'",
   "object-src 'none'",
   "frame-ancestors 'none'",
   "form-action 'self'",
   "script-src 'self' 'unsafe-inline' https://accounts.google.com",
   "style-src 'self' 'unsafe-inline' https://accounts.google.com",
   "frame-src 'self' https://accounts.google.com",
   "connect-src 'self' https://accounts.google.com",
   "img-src 'self' data: https://*.googleusercontent.com",
   "font-src 'self' data:",
   'upgrade-insecure-requests'
  ].join('; ');
  headers.push(
   {key:'Strict-Transport-Security',value:'max-age=31536000; includeSubDomains'},
   {key:'Content-Security-Policy',value:contentSecurityPolicy}
  );
 }
 return headers;
}

const config:NextConfig={
 poweredByHeader:false,
 reactStrictMode:true,
 transpilePackages:['three'],
 outputFileTracingIncludes,
 env:{
  NEXT_PUBLIC_BUILD_SHA:buildSha,
  NEXT_PUBLIC_BUILD_DEPLOYMENT_ID:buildDeploymentId,
  NEXT_PUBLIC_BUILD_CONTEXT:buildContext,
  NEXT_PUBLIC_RELEASED_AT:releasedAt
 },
 async headers(){return [{source:'/:path*',headers:browserSecurityHeaders()}];}
};
export default config;
