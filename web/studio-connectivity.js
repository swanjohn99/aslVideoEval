// Studio connectivity is event-driven: no polling and no cloud reads on offline tile clicks.
export function createStudioConnectivity({navigator: nav = globalThis.navigator,
  window: win = globalThis.window, fetcher = globalThis.fetch} = {}) {
  let offline = nav?.onLine === false;
  const listeners = new Set();
  let probePromise = null;
  function update(next) {
    if (offline === next) return;
    offline = next;
    for (const listener of listeners) listener(offline);
    win?.dispatchEvent?.(new Event('still-studio-connectivity-change'));
    if (!offline) win?.dispatchEvent?.(new Event('still-studio-online'));
  }
  const isOffline = () => offline || nav?.onLine === false;
  const subscribe = listener => {
    listeners.add(listener);
    listener(isOffline());
    return () => listeners.delete(listener);
  };
  function reportFailure(error) {
    if (nav?.onLine === false || (error?.name !== 'AbortError' &&
      (error?.name === 'TypeError' || error?.code === 'NETWORK_ERROR')))
      update(true);
  }
  function reportSuccess() {
    if (nav?.onLine !== false) update(false);
  }
  async function probe() {
    if (nav?.onLine === false) {update(true); return false;}
    if (probePromise) return probePromise;
    probePromise = (async () => {
      try {
        // Even an HTTP error proves the network is reachable. Auth failures are
        // handled by the application, not mislabeled as offline.
        await fetcher('/api/auth/status', {credentials:'same-origin', cache:'no-store'});
        reportSuccess();
        return true;
      } catch (error) {
        reportFailure(error);
        return false;
      } finally {probePromise = null;}
    })();
    return probePromise;
  }
  function mount({header, label} = {}) {
    const render = value => {
      if (header) header.classList.toggle('studio-offline', value);
      if (label) {
        label.textContent = value ? 'Offline' : 'Online';
        label.dataset.connection = value ? 'offline' : 'online';
        label.title = value ? 'Working locally. Cloud changes are pending.' : 'Cloud connection available';
      }
    };
    const unsubscribe = subscribe(render);
    const onOffline = () => update(true);
    const onOnline = () => {void probe();};
    const onFocus = () => {if (isOffline() && nav?.onLine !== false) void probe();};
    win?.addEventListener?.('offline', onOffline);
    win?.addEventListener?.('online', onOnline);
    win?.addEventListener?.('focus', onFocus);
    return () => {
      unsubscribe();
      win?.removeEventListener?.('offline', onOffline);
      win?.removeEventListener?.('online', onOnline);
      win?.removeEventListener?.('focus', onFocus);
    };
  }
  return {isOffline, subscribe, reportFailure, reportSuccess, probe, mount};
}

export const studioConnectivity = createStudioConnectivity();

// The same upload scheduler runs in the student and recorder applications.
// Keep its shared connectivity state fresh even when the Studio header has
// not been mounted on the current page.
if (typeof window !== 'undefined') {
  window.addEventListener('offline', () => studioConnectivity.reportFailure({name:'TypeError'}));
  window.addEventListener('online', () => {void studioConnectivity.probe();});
  window.addEventListener('focus', () => {
    if (studioConnectivity.isOffline() && navigator.onLine !== false)
      void studioConnectivity.probe();
  });
}
