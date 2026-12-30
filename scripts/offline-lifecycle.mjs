export async function bounded(name, operation, milliseconds=30000) {
  const started = Date.now();
  process.emit('offline-operation', name);
  let timer;
  try {
    return await Promise.race([Promise.resolve().then(operation), new Promise((_,reject) => {
      timer = setTimeout(()=>reject(Error(name+' timeout after '+milliseconds+'ms')),milliseconds);
    })]);
  } finally {
    clearTimeout(timer);
    process.emit('offline-operation', undefined);
    if (process.env.OFFLINE_EVENTS) console.log('[offline]', name, Date.now()-started+'ms');
  }
}

// A timed-out Playwright launch or server start can still resolve later.
export async function acquire(name, operation, milliseconds) {
  const pending = Promise.resolve().then(operation);
  try { return await bounded(name, () => pending, milliseconds); }
  catch (error) {
    pending.then(resource => bounded('late close '+name, () => resource.close(), 10000), () => {})
      .catch(closeError => console.error(closeError));
    throw error;
  }
}

export async function cleanup(steps, milliseconds=10000) {
  const errors = [];
  for (const [name, operation, timeout=milliseconds] of steps) {
    try { await bounded(name,operation,timeout); }
    catch (error) { errors.push(new Error(name+': '+error.message,{cause:error})); }
  }
  if (errors.length) throw new AggregateError(errors,errors.map(error=>error.message).join(', '));
}
