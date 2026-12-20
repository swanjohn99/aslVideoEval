import {spawnSync} from 'node:child_process';
import {userInfo} from 'node:os';

if (process.platform === 'darwin' && !process.env.STAGING_TEST_AUTH_SECRET?.trim()) {
  const item = 'aslVideoEval-staging-test-auth';
  const account = userInfo().username;
  const result = spawnSync('/usr/bin/security', [
    'find-generic-password', '-s', item, '-a', account, '-w',
  ], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 60_000,
  });
  const secret = result.stdout?.trim();
  if (result.status !== 0 || !secret) {
    console.error(`Cannot read the Keychain item "${item}" for account "${account}". Unlock your login keychain and check access for /usr/bin/security. See docs/local-staging-browser-tests.md.`);
    process.exit(1);
  }
  process.env.STAGING_TEST_AUTH_SECRET = secret;
}
