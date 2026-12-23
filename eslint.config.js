import js from '@eslint/js';
import globals from 'globals';
import ts from 'typescript-eslint';

const effects = ['fetch', 'XMLHttpRequest', 'localStorage', 'sessionStorage', 'indexedDB', 'caches', 'WebSocket'];
import {defineConfig} from 'eslint/config';
// Match a locator only when it drives an action. Assertions may check the actual copy.
const action = 'CallExpression[callee.property.name=/^(click|dblclick|fill|check|uncheck|setChecked|selectOption|press|type|hover|focus|tap|setInputFiles|pressSequentially)$/]';
const receiver = ' > MemberExpression.callee > CallExpression.object';
const labelAttribute = String.raw`Literal.arguments[value=/\[\s*(aria-label|placeholder|title|alt)\s*[*^$|~]?=/i]`;
const actionLocators = [
  '[callee.property.name=/^getBy(Text|Label|Placeholder|Title|AltText)$/]',
  '[callee.property.name="getByRole"] > ObjectExpression.arguments > Property[key.name="name"]',
  '[callee.property.name="locator"] > ' + labelAttribute,
];
const actionRestrictions = ['', '[callee.property.name=/^(first|last|nth)$/]' + receiver].flatMap(step =>
  actionLocators.map(locator => ({
    selector: action + receiver + step + locator,
    message: 'Use a scoped stable ID, data attribute or getByTestId for actions. Assert copy and accessible names separately.',
  }))
);
const domRestriction = {
  selector: 'CallExpression[callee.property.name=/^(querySelector|querySelectorAll|closest|matches)$/] > ' + labelAttribute,
  message: 'Use a stable ID or functional data attribute for DOM wiring. Preserve accessible labels.',
};

export default defineConfig([
  {
    files: ['web/**', 'extension/**', 'slide-recorder/src/**'],
    ignores: ['**/*.{test,spec}.*', '**/tests/**'],
    rules: {'no-restricted-syntax': ['error', domRestriction]},
  },
  {
    files: ['tests/**', '**/*.{test,spec}.*', 'slide-recorder/e2e/**'],
    rules: {'no-restricted-syntax': ['error', ...actionRestrictions]},
  },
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
