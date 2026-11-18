import path from 'node:path';
import {createRequire} from 'node:module';

type Stats={hasErrors():boolean;toString(options:{all:boolean;errors:boolean;errorDetails:boolean}):string};
type Webpack=(config:unknown,callback:(error:Error|null,stats?:Stats)=>void)=>unknown;
const requireFromProject=createRequire(path.join(process.cwd(),'package.json'));
const candidate:unknown=requireFromProject('next/dist/compiled/webpack/webpack');
const webpack=(typeof candidate==='function'?candidate:(candidate as {webpack:Webpack}).webpack) as Webpack;

export async function buildPlanningFocus(outputFile:string):Promise<void>{
 const cwd=process.cwd();
 await new Promise<void>((resolve,reject)=>{
  webpack({mode:'development',target:'web',devtool:false,cache:false,
   entry:path.join(cwd,'tests/support/planning-focus-harness.tsx'),
   output:{path:path.dirname(outputFile),filename:path.basename(outputFile)},
   resolve:{extensions:['.tsx','.ts','.js'],alias:{'@':path.join(cwd,'src'),'next/link$':path.join(cwd,'tests/support/linked-outcomes-link.tsx'),'next/navigation$':path.join(cwd,'tests/support/planning-focus-navigation.ts')}},
   module:{rules:[{test:/\.[jt]sx?$/,include:[path.join(cwd,'src'),path.join(cwd,'tests/support')],use:path.join(cwd,'tests/support/outcomes-hook-ts-loader.cjs')},{test:/\.css$/,use:path.join(cwd,'tests/support/planning-focus-empty-css-loader.cjs')}]},
   optimization:{minimize:false},performance:{hints:false}
  },(error,stats)=>{
   if(error)return reject(error);
   if(!stats)return reject(new Error('Webpack returned no stats'));
   if(stats.hasErrors())return reject(new Error(stats.toString({all:false,errors:true,errorDetails:true})));
   resolve();
  });
 });
}
