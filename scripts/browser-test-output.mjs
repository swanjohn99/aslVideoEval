import {styleText} from 'node:util';

const colors = {START: 'cyan', PASS: 'green', FAIL: 'red', SKIP: 'yellow', TODO: 'yellow'};

export function formatStatus(status, description, duration) {
  const elapsed = duration === undefined ? '' : ' (' + duration.toFixed(1) + ' ms)';
  return styleText(colors[status], status) + ' ' + description + elapsed;
}
