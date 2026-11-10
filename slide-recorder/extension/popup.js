const recorderSelect = document.querySelector('#recorder-tabs');
const arrangeSlidesSelect = document.querySelector('#arrange-slide-tabs');
const arrangementStatus = document.querySelector('#arrangement-status');
const startButton = document.querySelector('#start');
const realignButton = document.querySelector('#realign');
const restoreButton = document.querySelector('#restore');
const authorizationStatus = document.querySelector('#authorization-status');
let currentArrangement = null;
let activeTabId = null;
let busy = false;

function request(message) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Chrome did not respond. Reload this extension at chrome://extensions and try again.')), 25000);
    chrome.runtime.sendMessage(message, (response) => {
      clearTimeout(timeout);
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      if (!response?.ok) return reject(new Error(response?.error ?? 'The extension request failed.'));
      resolve(response.value);
    });
  });
}

function updateControls() {
  recorderSelect.disabled = busy;
  arrangeSlidesSelect.disabled = busy;
  startButton.textContent = busy ? 'Starting…' : 'Start';
  startButton.disabled = busy || recorderSelect.value === '' || arrangeSlidesSelect.value === '';
  realignButton.disabled = busy || currentArrangement?.status !== 'arranged';
  restoreButton.disabled = busy || !Number.isInteger(currentArrangement?.slideTabId);
}

async function refresh() {
  try {
    const [workspace, activeTabs] = await Promise.all([
      request({ type: 'get-workspace' }),
      chrome.tabs.query({ active: true, lastFocusedWindow: true }),
    ]);
    renderArrangement(workspace, activeTabs[0]?.id ?? null);
  } catch (error) {
    arrangementStatus.textContent = error.message;
    arrangementStatus.dataset.state = 'error';
    updateControls();
  }
}

function replaceOptions(element, tabs, emptyLabel, selectedId) {
  element.replaceChildren();
  const items = tabs.length ? tabs : [{ id: '', title: emptyLabel }];
  for (const tab of items) {
    const option = new Option(tab.title, String(tab.id));
    element.add(option);
  }
  if (selectedId != null && tabs.some(({ id }) => id === selectedId)) element.value = String(selectedId);
}

function updateAuthorization() {
  const targetId = Number(arrangeSlidesSelect.value);
  const authorizedHere = Number.isInteger(targetId) && activeTabId === targetId;
  authorizationStatus.textContent = authorizedHere
    ? 'The selected presentation is authorized for optional shortcuts. Select Start, then use the recorder dock or close this popup and use a shortcut.'
    : 'Select Start to arrange the page. The recorder dock uses Chrome\'s tab picker; shortcut capture may require opening this extension from the active presentation.';
  authorizationStatus.dataset.state = authorizedHere ? 'ready' : 'needed';
}

function renderArrangement(workspace, selectedActiveTabId) {
  currentArrangement = workspace.arrangement;
  activeTabId = selectedActiveTabId;
  replaceOptions(recorderSelect, workspace.recorderTabs, 'Open the Slide Camera Recorder page', workspace.recorderTabs.find(({ active }) => active)?.id ?? workspace.arrangement.recorderTabId);
  replaceOptions(arrangeSlidesSelect, workspace.slidesTabs, 'No eligible presentation tabs are open', workspace.arrangement.slideTabId ?? workspace.slidesTabs.find(({ active }) => active)?.id);
  arrangementStatus.textContent = workspace.arrangement.message;
  arrangementStatus.dataset.state = workspace.arrangement.status === 'error' ? 'error' : workspace.arrangement.status;
  updateAuthorization();
  updateControls();
}

async function runArrangement(message) {
  busy = true;
  startButton.disabled = true;
  realignButton.disabled = true;
  restoreButton.disabled = true;
  arrangementStatus.textContent = message.type === 'extension-arrange' ? 'Preparing the camera view and arranging the page…' : message.type === 'extension-restore' ? 'Restoring the page tab…' : 'Realigning the page…';
  arrangementStatus.dataset.state = 'working';
  try {
    const result = await request(message);
    arrangementStatus.textContent = result.message;
    await refresh();
  } catch (error) {
    arrangementStatus.textContent = error.message;
    arrangementStatus.dataset.state = 'error';
  } finally {
    busy = false;
    updateControls();
  }
}
startButton.addEventListener('click', () => runArrangement({ type: 'extension-arrange', recorderTabId: Number(recorderSelect.value), slideTabId: Number(arrangeSlidesSelect.value) }));
realignButton.addEventListener('click', () => runArrangement({ type: 'extension-realign' }));
restoreButton.addEventListener('click', () => runArrangement({ type: 'extension-restore' }));
recorderSelect.addEventListener('change', updateControls);
arrangeSlidesSelect.addEventListener('change', () => { updateAuthorization(); updateControls(); });
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.arrangementState) {
    currentArrangement = changes.arrangementState.newValue;
    arrangementStatus.textContent = currentArrangement.message;
    arrangementStatus.dataset.state = currentArrangement.status === 'error' ? 'error' : currentArrangement.status;
    updateControls();
  }
});
void refresh();
