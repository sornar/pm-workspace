import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';

const read=(path:string)=>readFileSync(path,'utf8');

test('shared design tokens define one self-hosted Thai/English font and zero-motion accessibility contract',()=>{
 assert.equal(existsSync('public/design-tokens.css'),true,'missing shared design token stylesheet');
 const tokens=read('public/design-tokens.css');
 assert.match(tokens,/font-family:\s*['"]Noto Sans Thai['"]/);
 assert.match(tokens,/--font-family-sans:\s*['"]Noto Sans Thai['"]/);
 assert.match(tokens,/--font-size-xs:/);
 assert.match(tokens,/--font-weight-semibold:\s*600/);
 assert.match(tokens,/--line-height-normal:/);
 assert.match(tokens,/--motion-duration-fast:/);
 assert.match(tokens,/--motion-duration-normal:/);
 assert.match(tokens,/prefers-reduced-motion:\s*reduce/);
 assert.match(tokens,/--motion-duration-fast:\s*0ms/);
 assert.match(tokens,/--motion-duration-normal:\s*0ms/);
 assert.match(tokens,/\/fonts\/noto-sans-thai-[^'")]+\.woff2/);
});

test('Workspace and Smart KPI consume the canonical typography and motion contract without Inter or width animation',()=>{
 const workspace=read('src/app/globals.css');
 const brand=read('src/app/brand.css');
 const kpiBase=read('integrations/smartkpi/style.css');
 const kpiTheme=read('integrations/smartkpi/pm-theme.css');
 for(const [name,source] of Object.entries({workspace,brand,kpiBase,kpiTheme})){
  assert.doesNotMatch(source,/\bInter\b/,name+' still references Inter');
 }
 assert.match(workspace,/font-family:var\(--font-family-sans\)/);
 assert.doesNotMatch(workspace,/transition:\s*width\b/);
 assert.match(brand,/var\(--motion-(?:surface|fade|transform|duration-normal)\)/);
 assert.match(kpiTheme,/--pm-font:var\(--font-family-sans\)/);
 assert.match(kpiBase,/font-family:\s*var\(--font-sans\)/);
 assert.doesNotMatch(kpiBase,/font-family:\s*-apple-system/);
});
