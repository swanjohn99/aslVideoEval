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

In Bash or Zsh:

```sh
printf 'Staging test secret: '
read -rs STAGING_TEST_AUTH_SECRET
export STAGING_TEST_AUTH_SECRET
echo
```

Use the value already configured on the staging Worker and in GitHub Actions.
Do not paste it into source, command arguments, reports or chat. If lost,
coordinate rotation on both systems. No credentials are persisted by these
scripts. Remove the environment variable after use.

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
