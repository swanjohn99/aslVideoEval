// The timer never keeps a healthy worker alive. Report leaks even after the tests finish.
export function watchWorker(milliseconds) {
  setTimeout(() => {
    console.error('Functional timeout after ' + milliseconds + 'ms in ' + process.argv[1] +
      '. Active resources: ' + process.getActiveResourcesInfo().join(', '));
    process.exit(1);
  }, milliseconds).unref();
}

if (process.env.NODE_TEST_CONTEXT && process.argv[1]?.endsWith('.test.js')) watchWorker(180000);
