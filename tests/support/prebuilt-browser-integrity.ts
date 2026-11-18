import {createHash} from 'node:crypto';
import {cp,lstat,mkdir,mkdtemp,readFile,readdir,readlink,realpath,symlink,writeFile} from 'node:fs/promises';
import {basename,dirname,join,relative,resolve} from 'node:path';

type Entry={type:'file';bytes:number;sha256:string}|{type:'link';target:string;rawTarget:string};
type Manifest={format:string;source:Record<string,Entry>;artifacts:Record<string,Entry>;artifactDigest:string};
const dirs=['src','server','public','integrations','scripts','tests'];
const files=['package.json','package-lock.json','next.config.ts','postcss.config.mjs','tsconfig.json','next-env.d.ts','.gitignore'];
const sha=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
const digest=(value:unknown)=>sha(Buffer.from(JSON.stringify(value)));
const canonical=(path:string)=>process.platform==='win32'?path.replaceAll('\\','/').toLowerCase():path;
const sourcePaths=[...dirs,...files];
const buildPaths=async(root:string)=>(await readdir(join(root,'.next')))
 .filter(name=>!['cache','diagnostics','trace'].includes(name)).sort().map(name=>join('.next',name));

async function inventory(root:string,paths:string[],repo:string,links=false){
 const entries:Record<string,Entry>={};
 const allowed=links?canonical(await realpath(join(repo,'node_modules'))+'/'):undefined;
 async function visit(relative:string):Promise<void>{
  const path=join(root,relative),stat=await lstat(path),key=relative.replaceAll('\\','/');
  if(stat.isSymbolicLink()){
   if(!links)throw Error('Unexpected build-input symlink: '+key);
   const target=await realpath(path);
   if(!allowed||!canonical(target).startsWith(allowed))throw Error('Unexpected build-output symlink: '+key);
   entries[key]={type:'link',target:canonical(target),rawTarget:await readlink(path)};
  }else if(stat.isDirectory())for(const name of (await readdir(path)).sort())await visit(join(relative,name));
  else if(stat.isFile()){
   if(/^\.env(?:\.|$)/i.test(key.split('/').at(-1)??''))throw Error('Environment file in build inputs');
   entries[key]={type:'file',bytes:stat.size,sha256:sha(await readFile(path))};
  }else throw Error('Unsupported build entry: '+key);
 }
 for(const path of paths)await visit(path);
 return entries;
}

/** Stage the completed local build for the browser fixtures in the same CI job. */
export async function preparePrebuiltBrowserRoot(){
 const repo=resolve('.'),data=join(repo,'.data');
 await mkdir(data,{recursive:true});
 if(canonical(await realpath(data))!==canonical(data))throw Error('Unexpected synthetic build parent');
 const config=JSON.parse(await readFile(join(repo,'.next','required-server-files.json'),'utf8'));
 if(Object.keys(config.config?.env??{}).some(key=>!['NEXT_PUBLIC_BUILD_SHA','NEXT_PUBLIC_RELEASED_AT'].includes(key)))
  throw Error('Unexpected build env key; inspect before test runtime.');
 const paths=await buildPaths(repo);
 if(!paths.includes(join('.next','BUILD_ID')))throw Error('A completed Next.js build is required.');
 const source=await inventory(repo,sourcePaths,repo),original=await inventory(repo,paths,repo,true);
 const root=await mkdtemp(join(data,'smartkpi-built-browser-'));
 await writeFile(join(root,'OWNER.txt'),'synthetic-prebuilt-browser-20261114',{flag:'wx'});
 await mkdir(join(root,'.next'));
 await symlink(join(repo,'node_modules'),join(root,'node_modules'),process.platform==='win32'?'junction':'dir');
 const copyOptions={recursive:true,errorOnExist:true,force:false};
 for(const path of sourcePaths)await cp(join(repo,path),join(root,path),copyOptions);
 for(const path of paths)await cp(join(repo,path),join(root,path),{...copyOptions,
  filter:from=>original[relative(repo,from).replaceAll('\\','/')]?.type!=='link'});
 for(const [path,entry] of Object.entries(original)){
  if(entry.type!=='link')continue;
  const target=await realpath(join(repo,path));
  if(canonical(target)!==entry.target)throw Error('Build dependency target changed: '+path);
  const stat=await lstat(target);
  if(!stat.isDirectory()&&!stat.isFile())throw Error('Unsupported build dependency: '+path);
  await symlink(target,join(root,path),stat.isDirectory()?(process.platform==='win32'?'junction':'dir'):'file');
 }
 const artifacts=await inventory(root,paths,repo,true),artifactDigest=digest(artifacts);
 const content=(entries:Record<string,Entry>)=>Object.entries(entries).map(([path,entry])=>[path,entry.type==='file'?entry:{type:entry.type,target:entry.target}]);
 // Copying a relative dependency link can rebase its path. The resolved package file must match.
 if(digest(content(original))!==digest(content(artifacts)))throw Error('Build copy differs from completed output');
 if(digest(original)!==digest(await inventory(repo,await buildPaths(repo),repo,true)))throw Error('Completed output changed during staging');
 await writeFile(join(root,'BROWSER-BUILD-INTEGRITY.json'),JSON.stringify({format:'synthetic-prebuilt-browser-v1',source,artifacts,artifactDigest})+'\n',{flag:'wx'});
 return await verifyPrebuiltBrowserRoot(root);
}

/** Local diagnostic identity only: this does not establish an independent observer. */
export async function verifyPrebuiltBrowserRoot(input:string){
 const repo=resolve('.'),data=await realpath(join(repo,'.data')),root=resolve(input),actual=await realpath(root);
 if(canonical(actual)!==canonical(root)||canonical(dirname(root))!==canonical(data)||!/^smartkpi-built-browser-[A-Za-z0-9]+$/.test(basename(root)))throw Error('Unexpected synthetic build root');
 if(await readFile(join(root,'OWNER.txt'),'utf8')!=='synthetic-prebuilt-browser-20261114')throw Error('Unexpected synthetic build marker');
 if(canonical(await realpath(join(root,'node_modules')))!==canonical(await realpath(join(repo,'node_modules'))))throw Error('Unexpected dependency target');
 const manifest=JSON.parse(await readFile(join(root,'BROWSER-BUILD-INTEGRITY.json'),'utf8')) as Manifest;
 if(manifest.format!=='synthetic-prebuilt-browser-v1'||!manifest.source||!manifest.artifacts||typeof manifest.artifactDigest!=='string')throw Error('Invalid build integrity manifest');
 const primary=await inventory(repo,sourcePaths,repo),copy=await inventory(root,sourcePaths,repo);
 if(digest(primary)!==digest(manifest.source)||digest(copy)!==digest(manifest.source))throw Error('Build source changed');
 const artifacts=await inventory(root,await buildPaths(root),repo,true);
 if(digest(artifacts)!==manifest.artifactDigest||digest(manifest.artifacts)!==manifest.artifactDigest)throw Error('Build artifact changed');
 return {root,sourceDigest:digest(primary),artifactDigest:manifest.artifactDigest,sourceFiles:Object.keys(primary).length,artifactFiles:Object.keys(artifacts).length};
}
