import {formatStatus} from './browser-test-output.mjs';

// The built-in list reporter handles outcomes, step durations, errors and the final summary.
export default class BrowserPlaywrightReporter {
  onBegin(_config, suite) {
    this.total = suite.allTests().length;
    this.started = 0;
  }

  onTestBegin(test, result) {
    const progress = result.retry ? '[retry ' + result.retry + '] ' : '[' + (++this.started) + '/' + this.total + '] ';
    console.log(formatStatus('START', progress + test.titlePath().filter(Boolean).join(' › ')));
  }

  onStepBegin(test, _result, step) {
    if (step.category === 'test.step') {
      console.log(formatStatus('START', test.title + ' › ' + step.title));
    }
  }

  printsToStdio() {
    return true;
  }
}
