import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright';
import {launchBrowser} from '../scripts/browser-launch.cjs';
import {renderLoginArtifact} from '../scripts/prototype-login-artifact.mjs';

test('standalone HTML renders four sign-in links offline and rejects expired or invalid payloads', async t => {
  const accounts = ['Teacher', 'Student 1', 'Student 2', 'Student 3'].map((name, index) => ({
    name,
    url: 'https://clipresponse-prototype.michelle-boruah.workers.dev/prototype-login#' + String(index + 1).repeat(64),
  }));
  const html = await renderLoginArtifact({accounts, expiresAt: Date.now() + 600000});
  await assert.rejects(renderLoginArtifact({accounts: [], expiresAt: Date.now() + 600000}), /four accounts/);
  await assert.rejects(
    renderLoginArtifact({accounts: accounts.map((a, i) => i ? a : {name: a.name, url: 'https://evil.example/prototype-login#' + '1'.repeat(64)}), expiresAt: Date.now() + 600000}),
    /invalid destination/
  );
  const dir = await mkdtemp(join(tmpdir(), 'prototype-artifact-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const file = join(dir, 'prototype-logins.html');
  await writeFile(file, html);
  const browser = await launchBrowser(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage();
  const network = [];
  page.on('request', request => { if (/^https?:/.test(request.url())) network.push(request.url()); });
  await page.goto(pathToFileURL(file).href);
  await page.getByRole('link', {name: 'Sign in as Teacher'}).waitFor();
  assert.deepEqual(await page.getByRole('link').evaluateAll(links => links.map(link => link.href)), accounts.map(account => account.url));
  assert.deepEqual(network, []);

  // Expired artifact displays an alert and renders no sign-in links.
  const expiredHtml = await renderLoginArtifact({accounts, expiresAt: Date.now() - 1000});
  await writeFile(file, expiredHtml);
  await page.reload();
  await page.getByRole('alert').waitFor({state: 'visible'});
  assert.equal(await page.getByRole('link').count(), 0);
});
