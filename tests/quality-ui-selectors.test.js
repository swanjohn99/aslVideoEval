import test from 'node:test';
import assert from 'node:assert/strict';
import {ESLint} from 'eslint';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

const eslint = new ESLint();
async function violations(filePath, code) {
  const [result] = await eslint.lintText(code, {filePath});
  assert.equal(result.fatalErrorCount, 0);
  return result.messages.filter(m => m.ruleId === 'no-restricted-syntax');
}

test('functional actions use stable controls while copy and accessibility assertions remain valid', async () => {
  for (const path of ['tests/ui.test.js', 'tests/helpers/ui.mjs', 'extension/popup.test.js', 'slide-recorder/e2e/ui.spec.ts']) {
    for (const action of [
      "page.getByText('+Unit ⌄').click()",
      "dialog.getByRole('button', {name: 'Save', exact: true}).click()",
      "page.getByLabel('Name').fill('ASL')",
      "page.getByText('Edit').first().click()",
      "page.locator('[aria-label=\"Next\"]').click()"
    ]) assert.ok((await violations(path, action)).length, path + ' ' + action);
    const valid = [
      "page.locator('#add-class').click()",
      "row.getByTestId('duplicate').click()",
      "page.locator('[data-action=save]').click()",
      "expect(page.getByRole('button', {name: 'Save'})).toBeVisible()",
      "expect(page.getByText('Saved')).toHaveCount(1)",
      "expect(control).toHaveAccessibleName('Save')"
    ];
    assert.deepEqual(await violations(path, valid.join(';\n')), []);
  }
});

test('application lookups are independent of labels', async () => {
  for (const path of ['web/example.js', 'extension/popup.js', 'slide-recorder/src/App.tsx']) {
    for (const lookup of [
      "panel.querySelector('[aria-label=\"From\"]')",
      "panel.querySelectorAll('button[title *= \"Next\"]')",
      "field.closest('[placeholder=Name]')"
    ]) assert.ok((await violations(path, lookup)).length, path + ' ' + lookup);
    assert.deepEqual(await violations(path, "panel.querySelector('[data-next]'); field.setAttribute('aria-label', 'From');"), []);
  }
});

test('quality lint tolerates an unchanged selector but rejects a new occurrence', () => {
  const root = mkdtempSync(join(process.cwd(), 'selector-check-'));
  const git = (...args) => execFileSync('git', args, {cwd: root});
  const lint = () => spawnSync(process.execPath, [join(process.cwd(), 'scripts/quality.mjs'), '--lint', 'HEAD'], {cwd: root, encoding: 'utf8'});
  try {
    git('init', '--quiet');
    const file = join(root, 'ui.test.js');
    const legacy = "export function run(page) { page.getByText('Save').click(); }\n";
    writeFileSync(file, legacy);
    git('add', 'ui.test.js');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'baseline');
    writeFileSync(file, '// unchanged action\n' + legacy);
    const unchanged = lint();
    assert.equal(unchanged.status, 0, unchanged.stderr + unchanged.stdout);
    assert.equal(JSON.parse(unchanged.stdout).existing, 1);
    writeFileSync(file, legacy + legacy.replace('run(', 'again('));
    const added = lint();
    assert.equal(added.status, 1, added.stderr + added.stdout);
    assert.match(JSON.parse(added.stdout).new[0], /no-restricted-syntax/);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});
