import {chromium} from 'playwright';
import {launchCovered} from './coverage/launch.mjs';

// Tooling-only hook: retain the existing suites and assertions verbatim.
if (process.env.CHROMIUM_COVERAGE_DIR) {
  chromium.launch = async (options = {}) => {
    const {browser, collector, dispose} = await launchCovered(chromium, options, process.env.CHROMIUM_COVERAGE_DIR);
    const settle = async page => {
      if (!page.isClosed()) {
        await page.waitForLoadState('networkidle');
        await page.evaluate(() => Promise.resolve());
      }
    };
    const wrapPage = page => {
      for (const name of ['goto', 'reload', 'goBack', 'goForward', 'close']) {
        const operation = page[name].bind(page);
        page[name] = async (...args) => {
          if (name === 'close') await settle(page);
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
