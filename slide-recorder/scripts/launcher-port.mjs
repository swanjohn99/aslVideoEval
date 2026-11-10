import { createServer } from 'node:net';

export const PREFERRED_PORT = 59_972;

function probePort(port) {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.unref();
    probe.once('error', reject);
    probe.listen({ host: '127.0.0.1', port, exclusive: true }, () => {
      const address = probe.address();
      const selectedPort = typeof address === 'object' && address ? address.port : null;
      probe.close((error) => error ? reject(error) : resolve(selectedPort));
    });
  });
}

export async function findAvailablePort(preferredPort = PREFERRED_PORT) {
  try {
    return await probePort(preferredPort);
  } catch (error) {
    if (!['EADDRINUSE', 'EACCES'].includes(error?.code)) throw error;
    return probePort(0);
  }
}
