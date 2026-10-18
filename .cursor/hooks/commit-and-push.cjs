// Find Python on Windows or macOS before dispatching the existing optional hook.
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {findPython} = require('../../scripts/dev-runtime.cjs');

try {
  const root = path.resolve(__dirname, '../..');
  const python = findPython(root);
  spawnSync(python.command, [...python.args, path.join(__dirname, 'commit-and-push.py')], {
    cwd: root, stdio: 'inherit', windowsHide: true,
  });
} catch {
  // Preserve the existing hook's fail-open behavior when developer tools are missing.
}
