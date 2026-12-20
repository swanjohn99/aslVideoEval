# Local staging browser tests

Use the same staging-only authentication as the manual GitHub Actions Classes
workflow. No application authentication changes or deployment are required.

## Setup

Use Node.js 22 or newer in the repository checkout:

```sh
npm ci
npx playwright install chromium
```

In PowerShell 7, set the existing staging test secret without echoing it:

```powershell
$env:STAGING_TEST_AUTH_SECRET = Read-Host "Staging test secret" -MaskInput
```

### macOS Keychain

On each Mac, open **Keychain Access**, select **login**, and create a new
password item with **Command-N**. Use `aslVideoEval-staging-test-auth` for the
**Keychain Item Name**, your Mac username (shown by `id -un`) for the
**Account Name**, and the existing staging secret for **Password**.

`npm run test:staging` and its headed and debug variants read this item when
`STAGING_TEST_AUTH_SECRET` is unset or empty. On the first run, macOS may ask
for your Mac password. Choose **Always Allow** for `/usr/bin/security` so
later runs can read the item while the login keychain is unlocked. This also
allows other scripts running as your Mac user to retrieve this item through
`/usr/bin/security`. If you edit or recreate the item, macOS may ask again.

### Shell environment

Use an explicit environment variable for the manual browser shortcuts and
the destructive stress suite. You can also use it to supply the credential
for the role tests on any platform. In Bash or Zsh:

```sh
printf 'Staging test secret: '
read -rs STAGING_TEST_AUTH_SECRET
export STAGING_TEST_AUTH_SECRET
echo
```

Use the value already configured on the staging Worker and in GitHub Actions.
Do not paste it into source, command arguments, reports or chat. If lost,
coordinate rotation on both systems. Remove the environment variable after use
if you set it in your shell.

## Commands

| Command | Behavior |
| --- | --- |
| `npm run test:staging` | Automated non-destructive role/session checks, headless |
| `npm run test:staging:headed` | Same checks, visible Chromium with 250 ms operation delay |
| `npm run test:staging:debug` | Same checks, visible Chromium with inspector pause after each role opens |
| `npm run staging:teacher` | Open the staging test teacher Classes page |
| `npm run staging:student` | Open the staging test student Classes page |
| `npm run staging:both` | Open both roles in independent browser contexts |

For manual browsers, press Enter in the terminal to attempt logout and close
the browser. Sessions expire after one hour and are not refreshed automatically.
The role test also creates sessions and logs out, so it is not strictly
read-only, but does not create or delete classes. Manual browser interactions
can change staging data. Do not run concurrent tests or interact with the same
test accounts while another staging test is running.

## Destructive stress suite

**The stress suite deletes all existing classes accessible to the configured
test teacher.** Only use it on the dedicated disposable staging account, after
explicitly deciding to delete its data:

```sh
npm run test:classes:staging
npm run test:classes:staging -- --headed
npm run test:classes:staging -- --debug
```

The GitHub workflow remains unchanged: roles is the default; stress is a
separate manual selection. All scripts use the existing fixed staging origin,
preconfigured role identities, server-issued cookies and isolated browser
contexts. The auth helper refuses redirects and does not print response bodies.

## Offline helper checks

```sh
node --test tests/classes-data/browser/staging-browser-auth.test.js
```

These use fake request contexts and do not access staging.
