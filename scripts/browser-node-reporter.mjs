import {inspect} from 'node:util';
import {formatStatus} from './browser-test-output.mjs';

function testLabel({name, nesting}) {
  return '  '.repeat(nesting) + name;
}

export default async function* reportTests(events) {
  let finished = 0;
  for await (const {type, data} of events) {
    switch (type) {
      case 'test:dequeue':
        yield formatStatus('START', testLabel(data)) + '\n';
        break;
      case 'test:pass':
      case 'test:fail': {
        const status = data.skip !== undefined ? 'SKIP' : data.todo !== undefined ? 'TODO' : type === 'test:pass' ? 'PASS' : 'FAIL';
        const progress = data.details.type === 'suite' ? '' : '[' + (++finished) + ' finished] ';
        const reason = typeof data.skip === 'string' ? ' (' + data.skip + ')' : '';
        yield formatStatus(status, progress + testLabel(data) + reason, data.details.duration_ms) + '\n';
        if (status === 'FAIL' && data.details.error) {
          yield inspect(data.details.error, {depth: 4}) + '\n';
        }
        break;
      }
      case 'test:diagnostic':
        if (data.file) yield '  ' + data.message + '\n';
        break;
      case 'test:stdout':
        yield data.message;
        break;
      case 'test:stderr':
        process.stderr.write(data.message);
        break;
      case 'test:summary': {
        if (data.file) break;
        const {passed, failed, skipped, cancelled, todo, suites, tests} = data.counts;
        yield 'Node tests: ' + passed + ' passed, ' + failed + ' failed, ' + skipped +
          ' skipped, ' + cancelled + ' cancelled, ' + todo + ' todo (' + tests + ' tests, ' +
          suites + ' suites, ' + data.duration_ms.toFixed(1) + ' ms).\n';
        break;
      }
    }
  }
}
