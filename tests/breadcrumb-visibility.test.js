import test from 'node:test';
import assert from 'node:assert/strict';
import {visibleBreadcrumbClasses,visibleBreadcrumbUnits} from '../web/breadcrumb-visibility.js';
const unit={id:'unit',assignments:[{id:'a'}],breadcrumb_hidden:1};
const shown={id:'shown',relationship:'teaching',units:[unit,{id:'other'}]};
const hidden={id:'hidden',relationship:'teaching',breadcrumb_hidden:1,units:[{id:'u'}]};
const student={...hidden,id:'student',relationship:'participating',units:[unit]};
test('hidden teaching classes and units are excluded without altering the hierarchy',()=>{
  const classes=[shown,hidden,student];
  assert.deepEqual(visibleBreadcrumbClasses(classes),[shown,student]);
  assert.deepEqual(visibleBreadcrumbUnits(shown).map(u=>u.id),['other']);
  assert.deepEqual(visibleBreadcrumbUnits(hidden),[]);
  assert.equal(shown.units.length,2);
  assert.equal(classes.length,3);
  assert.equal(unit.assignments[0].id,'a');
});
test('student navigation and legacy records are unaffected',()=>{
  assert.deepEqual(visibleBreadcrumbUnits(student),[unit]);
  assert.deepEqual(visibleBreadcrumbClasses([student]),[student]);
  const legacy={id:'old',relationship:'teaching',units:[{id:'old-unit'}]};
  assert.deepEqual(visibleBreadcrumbClasses([legacy]),[legacy]);
  assert.deepEqual(visibleBreadcrumbUnits(legacy),legacy.units);
});
test('unhiding a class restores only units that were not independently hidden',()=>{
  const restored={...hidden,breadcrumb_hidden:0,units:shown.units};
  assert.deepEqual(visibleBreadcrumbClasses([restored]),[restored]);
  assert.deepEqual(visibleBreadcrumbUnits(restored).map(u=>u.id),['other']);
  assert.deepEqual(visibleBreadcrumbUnits({...restored,units:[{...unit,breadcrumb_hidden:0}]}).map(u=>u.id),['unit']);
});
