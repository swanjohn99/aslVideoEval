import {chromium} from 'playwright';
import {launchCovered} from './coverage/launch.mjs';

// Tooling-only hook: retain the existing suites and assertions verbatim.
if (process.env.CHROMIUM_COVERAGE_DIR) {
  chromium.launch = async (options = {}) => {
    const {browser, collector, dispose} = await launchCovered(chromium, options, process.env.CHROMIUM_COVERAGE_DIR);
    const activity = new WeakMap();
    const requestsSeen = new WeakSet(), requestCounts = new Map();
    const settle = async page => {
      if (!page.isClosed() && page.url() !== 'about:blank') {
        const state = activity.get(page);
        if (!state) throw Error('Missing native page request checkpoint');
        const deadline = Date.now() + 30000;
        while (state.pending.size || Date.now() - state.last < 500) {
          // A missing finish marker needs actual native completion evidence.
          for (const request of state.pending) {
            const workerLoaded = request.resourceType() === 'script' && [...collector.targets.values()].some(target => !target.detached && target.initialized && ['worker', 'shared_worker', 'service_worker'].includes(target.type) && [...target.scripts.values()].some(script => script.url === request.url() && target.observed.has(JSON.stringify([script.scriptId, script.url]))));
            if (workerLoaded || collector.requestCompleted(request.url(), requestCounts.get(request.url()))) {state.pending.delete(request); state.last = Date.now();}
          }
          if (Date.now() >= deadline) throw Error('Native request checkpoint timed out with ' + state.pending.size + ' pending requests');
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        await page.evaluate(() => Promise.resolve());
      }
    };
    const wrapPage = page => {
      if (activity.has(page)) return;
      const state = {pending: new Set(), last: Date.now()};
      activity.set(page, state);
      page.on('request', request => {
        if (!requestsSeen.has(request)) {requestsSeen.add(request); requestCounts.set(request.url(), (requestCounts.get(request.url()) || 0) + 1);}
        state.pending.add(request); state.last = Date.now();
      });
      const finished = request => {state.pending.delete(request); state.last = Date.now();};
      page.on('requestfinished', finished);
      page.on('requestfailed', finished);
      for (const name of ['goto', 'reload', 'goBack', 'goForward', 'close']) {
        const operation = page[name].bind(page);
        page[name] = async (...args) => {
          await settle(page);
          await collector.flush(); return operation(...args);
        };
      }
    };
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async (...args) => {
      const context = await newContext(...args);
      context.on('page', wrapPage);
      const close = context.close.bind(context);
      context.close = async (...args) => {
        for (const page of context.pages()) await settle(page);
        await collector.flush(); return close(...args);
      };
      return context;
    };
    const close = browser.close.bind(browser);
    browser.close = async (...args) => {
      try {
        for (const context of browser.contexts()) for (const page of context.pages()) {
          try {await settle(page);}
          catch (error) {if (!page.isClosed()) collector.errors.push('Target teardown checkpoint failed: ' + error.message);}
        }
        await collector.finish();
      }
      catch (error) {console.error('Required Chromium coverage failed: ' + error.message);}
      finally {try {await dispose();} finally {await close(...args);}}
      // Collection errors remain in the required raw report. Reporting them
      // after normal test cleanup prevents a failed hook leaking local servers.
      // browserReport rejects failed/incomplete reports even if assertions pass.
    };
    return browser;
  };
}
