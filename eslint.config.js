import js from '@eslint/js';
import globals from 'globals';
import ts from 'typescript-eslint';

const effects = ['fetch', 'XMLHttpRequest', 'localStorage', 'sessionStorage', 'indexedDB', 'caches', 'WebSocket'];
import {defineConfig} from 'eslint/config';
export default defineConfig([
  {ignores: ['**/vendor/**', '**/dist/**', '**/*.min.js']},
  {linterOptions: {noInlineConfig: true}, languageOptions: {globals: globals.browser}},
  {files: ['**/*.{js,cjs,mjs}'], rules: {...js.configs.recommended.rules, 'no-unused-vars': ['error', {ignoreRestSiblings: true}]}},
  {files: ['**/*.{ts,tsx,mts,cts}'], extends: ts.configs.recommended},
  {files: ['scripts/**', 'tests/**', '**/*.mjs', '**/*.cjs'], languageOptions: {globals: globals.node}},
  {files: ['cloudflare/**'], languageOptions: {globals: globals.serviceworker}},
  {files: ['extension/**'], languageOptions: {globals: globals.webextensions}},
  {rules: {'no-eval': 'error', 'no-implied-eval': 'error', eqeqeq: ['error', 'always', {null: 'ignore'}]}},
  {
    files: ['web/classes-data/views/**'],
    rules: {
      'no-restricted-globals': ['error', {globals: effects, checkGlobalObject: true}],
    },
  },
  {files: ['shared/**'], rules: {
    'no-restricted-globals': ['error', {
      globals: [...effects, 'window', 'document', 'navigator', 'location'],
      checkGlobalObject: true,
    }],
    'no-restricted-imports': ['error', {patterns: ['node:*']}],
  }},
]);
