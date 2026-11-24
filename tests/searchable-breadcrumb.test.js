import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {filterBreadcrumbOptions, searchableBreadcrumb} from '../web/searchable-breadcrumb.js';

const options = [
  {value:'1', label:'ASL 101 — Teacher'},
  {value:'2', label:'ASL 201 — Student'},
  {value:'3', label:'Introduction to fingerspelling'},
  {value:'4', label:'ASL 101 — Student'},
];
test('breadcrumb search matches case-insensitive substrings in original order', () => {
  assert.deepEqual(filterBreadcrumbOptions(options, 'asl 101'), [options[0], options[3]]);
  assert.deepEqual(filterBreadcrumbOptions(options, 'FINGER'), [options[2]]);
  assert.deepEqual(filterBreadcrumbOptions(options, 'student 101'), [options[3]]);
});
test('empty search retains all available choices and no match is empty', () => {
  assert.deepEqual(filterBreadcrumbOptions(options, '  '), options);
  assert.deepEqual(filterBreadcrumbOptions(options, 'not found'), []);
});
test('other breadcrumb selectors retain the native select', () => {
  const select = {};
  for (const label of ['Assignment', 'Lesson', 'Folder']) {
    assert.equal(searchableBreadcrumb(select, label), select);
  }
});
test('both studio paths and the legacy student path use the shared component', () => {
  const app = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
  const lms = readFileSync(new URL('../web/lms.js', import.meta.url), 'utf8');
  assert.equal((app.match(/box\.append\(searchableBreadcrumb\(control, label\)\)/g) || []).length, 2);
  assert.match(lms, /return searchableBreadcrumb\(select, label\)/);
});
