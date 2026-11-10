import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  acquireInstanceLock,
  releaseInstanceLock,
  updateInstanceLock,
  waitForInstanceUrl,
} from './launcher-lock.mjs';
import { findAvailablePort, PREFERRED_PORT } from './launcher-port.mjs';

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const noBrowser = process.argv.includes('--no-browser') || process.env.SLIDE_RECORDER_NO_BROWSER === '1';

function launchDetached(command, args) {
  const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
  child.on('error', () => undefined);
  child.unref();
}

function openInChrome(url) {
  if (noBrowser) return;

  if (process.platform === 'win32') {
    const candidates = [
      process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      process.env.PROGRAMFILES && join(process.env.PROGRAMFILES, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      process.env['PROGRAMFILES(X86)'] && join(process.env['PROGRAMFILES(X86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ].filter(Boolean);
    const chrome = candidates.find(existsSync);
    if (chrome) launchDetached(chrome, [url]);
    else launchDetached('cmd.exe', ['/d', '/c', 'start', '', url]);
    return;
  }

  if (process.platform === 'darwin') {
    const child = spawn('open', ['-a', 'Google Chrome', url], { stdio: 'ignore' });
    child.on('error', (error) => {
      console.error(`Could not open Google Chrome: ${error.message}. Open ${url} in Chrome manually.`);
    });
    child.on('exit', (code) => {
      if (code !== 0) console.error(`Could not find Google Chrome. Install it or open ${url} in Chrome manually.`);
    });
    return;
  }

  launchDetached('xdg-open', [url]);
}

async function createRecorderServer() {
  const { createServer } = await import('vite');
  let lastError;

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const port = await findAvailablePort();
    const server = await createServer({
      root: projectRoot,
      server: { host: '127.0.0.1', port, strictPort: true },
    });
    try {
      await server.listen();
      return { server, port };
    } catch (error) {
      lastError = error;
      await server.close().catch(() => undefined);
      if (!String(error?.message).includes('already in use')) throw error;
    }
  }

  throw lastError ?? new Error('Could not find an unused local port.');
}

async function main() {
  const ownership = await acquireInstanceLock(projectRoot);
  if (!ownership.acquired) {
    const url = ownership.instance.url ?? await waitForInstanceUrl(ownership.lockPath, ownership.instance.pid);
    if (url) {
      console.log(`Slide Camera Recorder is already running at ${url}`);
      openInChrome(url);
    } else {
      console.log('Slide Camera Recorder is already starting. Please try again in a moment.');
    }
    return;
  }

  const { lock } = ownership;
  let server;
  try {
    const started = await createRecorderServer();
    server = started.server;
    const url = `http://127.0.0.1:${started.port}/`;
    updateInstanceLock(lock, {
      pid: process.pid,
      status: 'running',
      projectRoot,
      url,
      startedAt: new Date().toISOString(),
    });

    console.log(`Slide Camera Recorder is running at ${url}`);
    if (started.port !== PREFERRED_PORT) console.log(`Preferred port ${PREFERRED_PORT} was unavailable; using ${started.port} instead.`);
    console.log('Close this window or press Ctrl+C to stop it.');
    openInChrome(url);

    await new Promise((resolve) => {
      process.once('SIGINT', resolve);
      process.once('SIGTERM', resolve);
    });
  } finally {
    if (server) await server.close().catch(() => undefined);
    releaseInstanceLock(lock);
  }
}

main().catch((error) => {
  console.error(`Could not launch Slide Camera Recorder: ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
});
