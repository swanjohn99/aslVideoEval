// Enhance Class and Unit breadcrumb selects without changing their values or
// navigation handlers. Keep the native dropdown available for ordinary browsing.
export function filterBreadcrumbOptions(options, query) {
  const words = String(query).trim().toLowerCase().split(/\s+/).filter(Boolean);
  return options.filter(option => words.every(word => option.label.toLowerCase().includes(word)));
}

export function searchableBreadcrumb(select, label) {
  if (!['Class', 'Unit'].includes(label)) return select;
  const panel = document.createElement('div');
  if (typeof panel.showPopover !== 'function') return select;

  const wrapper = document.createElement('span');
  wrapper.style.cssText = 'display:inline-flex;align-items:center;gap:2px;flex:none';
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'quiet';
  trigger.setAttribute('aria-haspopup', 'dialog');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.title = label === 'Class' ? 'Search classes' : 'Search units';
  trigger.setAttribute('aria-label', trigger.title);
  trigger.style.cssText = 'min-height:34px;padding:5px 8px;display:inline-flex;align-items:center;justify-content:center';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', 'M21 21l-5-5 M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0');
  svg.append(path);
  trigger.append(svg);

  panel.setAttribute('popover', 'auto');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', trigger.title);
  panel.style.cssText = 'position:fixed;inset:auto;margin:0;padding:8px;width:min(320px,calc(100vw - 16px));max-height:calc(100vh - 16px);overflow:auto;white-space:normal;background:var(--panel);color:var(--text);border:1px solid var(--line);border-radius:9px;box-shadow:0 6px 24px #0004';
  const input = document.createElement('input');
  input.type = 'search';
  input.placeholder = label === 'Class' ? 'Search classes…' : 'Search units…';
  input.setAttribute('aria-label', trigger.title);
  input.style.cssText = 'width:100%;padding:7px 9px;margin-bottom:6px';
  const results = document.createElement('div');
  results.style.cssText = 'display:grid;gap:3px;max-height:240px;overflow:auto';
  const status = document.createElement('div');
  status.setAttribute('role', 'status');
  status.style.cssText = 'padding:6px;font-size:.85rem;color:var(--muted)';
  panel.append(input, results, status);
  wrapper.append(select, trigger, panel);

  function choose(option) {
    panel.hidePopover();
    trigger.focus({preventScroll:true});
    if (select.value === option.value) return;
    select.value = option.value;
    select.dispatchEvent(new Event('change', {bubbles:true}));
  }
  function render() {
    const options = Array.from(select.options).filter(option => !option.disabled && !option.hidden)
      .map(option => ({value:option.value,label:option.textContent}));
    const matches = filterBreadcrumbOptions(options, input.value);
    results.replaceChildren();
    status.textContent = matches.length ? '' : 'No matching ' + (label === 'Class' ? 'classes' : 'units');
    status.hidden = matches.length > 0;
    for (const option of matches) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'quiet small';
      item.style.cssText = 'text-align:left;white-space:normal;overflow-wrap:anywhere';
      item.textContent = option.label;
      if (option.value === select.value) {
        item.setAttribute('aria-current', 'true');
        item.style.fontWeight = '700';
      }
      item.addEventListener('click', () => choose(option));
      results.append(item);
    }
  }
  input.addEventListener('input', render);
  panel.addEventListener('keydown', event => {
    const buttons = Array.from(results.querySelectorAll('button'));
    const index = buttons.indexOf(document.activeElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      panel.hidePopover();
      trigger.focus({preventScroll:true});
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (event.key === 'ArrowUp' && index === 0) input.focus();
      else buttons[event.key === 'ArrowDown' ? Math.min(index + 1, buttons.length - 1) : index < 0 ? buttons.length - 1 : index - 1]?.focus();
    } else if (event.key === 'Enter' && event.target === input) {
      event.preventDefault();
      buttons[0]?.click();
    }
    // Prevent studio playback shortcuts from handling search keystrokes.
    event.stopPropagation();
  });
  trigger.popoverTargetElement = panel;
  panel.addEventListener('beforetoggle', event => {
    if (event.newState !== 'open') return;
    input.value = '';
    render();
  });
  panel.addEventListener('toggle', () => {
    const open = panel.matches(':popover-open');
    trigger.setAttribute('aria-expanded', String(open));
    if (!open) return;
    const rect = wrapper.getBoundingClientRect();
    const width = panel.offsetWidth;
    const height = panel.offsetHeight;
    panel.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)) + 'px';
    panel.style.top = Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - height - 8)) + 'px';
    input.focus({preventScroll:true});
  });
  return wrapper;
}
