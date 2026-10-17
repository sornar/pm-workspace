import js from '@eslint/js';
import {defineConfig} from 'eslint/config';
import tseslint from 'typescript-eslint';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';

export default defineConfig([
 {ignores:['**/node_modules/**','.data/**','.next/**','**/*.d.ts','integrations/**']},
 {
  files:['src/**/*.{ts,tsx}','server/**/*.ts','tests/**/*.ts','e2e/**/*.ts','scripts/**/*.ts','*.ts'],
  extends:[js.configs.recommended,tseslint.configs.recommended],
  languageOptions:{globals:{...globals.node,...globals.browser}},
  plugins:{'react-hooks':reactHooks},
  linterOptions:{reportUnusedDisableDirectives:'error'},
  rules:{
   '@typescript-eslint/no-explicit-any':'warn',
   '@typescript-eslint/no-unused-vars':'warn',
   'prefer-const':'warn',
   'no-empty':'warn',
   'no-control-regex':'warn',
   'no-empty-pattern':'warn'
  }
 },
 {
  files:['src/**/*.{ts,tsx}'],
  rules:{
   'react-hooks/rules-of-hooks':'error',
   'react-hooks/exhaustive-deps':'warn'
  }
 }
]);
