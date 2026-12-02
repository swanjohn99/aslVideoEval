// One repository-switcher-style control per breadcrumb segment. The original
// select remains the source of truth for existing navigation and permission logic.
export function filterBreadcrumbOptions(options, query) {
  const words = String(query).trim().toLowerCase().split(/\s+/).filter(Boolean);
  return options.filter(option => words.every(word => option.label.toLowerCase().includes(word)));
}

const plurals = {Class:'classes', Unit:'units', Assignment:'assignments', Lesson:'lessons'};

export function searchableBreadcrumb(select, label, organization=null) {
  if (!Object.hasOwn(plurals, label)) return select;
  const panel = document.createElement('div');
  if (typeof panel.showPopover !== 'function') return select;

  const noun = label.toLowerCase(), plural = plurals[label];
  const wrapper = document.createElement('span');
  wrapper.style.cssText = 'display:inline-flex;align-items:center;flex:none;max-width:min(42vw,330px);vertical-align:middle';
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'quiet breadcrumb-switcher';
  trigger.setAttribute('aria-haspopup', 'dialog');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.style.cssText = 'display:inline-flex;align-items:center;gap:8px;max-width:100%;min-width:0;min-height:34px;padding:5px 9px;font-size:inherit;line-height:1.35';
  const title = document.createElement('span');
  title.style.cssText = 'min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
  const chevron = document.createElement('span');
  chevron.setAttribute('aria-hidden', 'true');
  chevron.style.cssText = 'flex:none;width:7px;height:7px;border-right:1.5px solid currentColor;border-bottom:1.5px solid currentColor;transform:rotate(45deg);margin:0 2px 4px';
  trigger.append(title, chevron);

  const heading = document.createElement('div');
  heading.textContent = 'Switch ' + noun;
  heading.style.cssText = 'padding:10px 12px 6px;font-size:.9rem;font-weight:600';
  panel.setAttribute('popover', 'auto');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', heading.textContent);
  panel.style.cssText = 'position:fixed;inset:auto;margin:0;padding:0;width:min(360px,calc(100vw - 16px));max-height:calc(100vh - 16px);overflow:auto;white-space:normal;background:var(--panel);color:var(--text);border:1px solid var(--line);border-radius:9px;box-shadow:0 8px 24px #0004;font-size:.86rem;line-height:1.4;box-sizing:border-box';
  const searchArea = document.createElement('div');
  searchArea.style.cssText = 'padding:4px 8px 8px;border-bottom:1px solid var(--line)';
  const input = document.createElement('input');
  input.type = 'search';
  input.placeholder = 'Find ' + (label === 'Assignment' ? 'an ' : 'a ') + noun + '…';
  input.setAttribute('aria-label', 'Search ' + plural);
  input.style.cssText = 'box-sizing:border-box;width:100%;min-width:0;padding:7px 9px;font:inherit';
  searchArea.append(input);
  if(organization?.selection.inactive){
    const years=document.createElement('div');years.className='studio-breadcrumb-years';years.setAttribute('role','group');years.setAttribute('aria-label','Inactive class year');
    for(const year of organization.years()){
      const b=document.createElement('button');b.type='button';b.className='small secondary';b.textContent=year;b.setAttribute('aria-pressed',String(year===organization.selection.year));b.onclick=()=>organization.setYear(year);years.append(b);
    }
    searchArea.append(years);
  }
  const results = document.createElement('div');
  results.style.cssText = 'display:grid;gap:1px;padding:4px;max-height:min(280px,40vh);overflow:auto';
  const status = document.createElement('div');
  status.setAttribute('role', 'status');
  status.style.cssText = 'padding:10px 12px;color:var(--muted)';
  panel.append(heading, searchArea, results, status);

  // Keep the original control in the DOM for existing consumers, but expose
  // only the visible switcher to keyboard and assistive technology users.
  select.hidden = true;
  select.style.display = 'none';
  wrapper.append(select, trigger, panel);

  function syncTrigger() {
    const selected = select.selectedOptions[0];
    title.textContent = selected?.textContent || 'Select ' + noun;
    trigger.title = title.textContent;
    trigger.setAttribute('aria-label', 'Switch ' + noun + ': ' + title.textContent);
    trigger.disabled = select.disabled && !organization?.selection.inactive;
  }
  function choose(option) {
    panel.hidePopover();
    trigger.focus({preventScroll:true});
    if (select.value === option.value) return;
    select.value = option.value;
    select.dispatchEvent(new Event('change', {bubbles:true}));
    // Tabbed Studio resets the native value until guarded navigation succeeds.
    // Never display an optimistic selection that could be rejected.
    syncTrigger();
  }
  function render() {
    const options = Array.from(select.options).filter(option => !option.disabled && !option.hidden)
      .map(option => ({value:option.value,label:option.textContent}));
    const matches = filterBreadcrumbOptions(options, input.value);
    results.replaceChildren();
    status.textContent = matches.length ? '' : 'No matching ' + plural;
    status.hidden = matches.length > 0;
    for (const option of matches) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'quiet small breadcrumb-switcher-option';
      item.style.cssText = 'display:grid;grid-template-columns:18px minmax(0,1fr);align-items:start;gap:6px;width:100%;min-height:34px;padding:7px 8px;border:1px solid transparent;border-radius:6px;text-align:left;white-space:normal;overflow-wrap:anywhere;font:inherit';
      const check = document.createElement('span');
      check.setAttribute('aria-hidden', 'true');
      const name = document.createElement('span');
      name.textContent = option.label;
      if (option.value === select.value) {
        item.setAttribute('aria-current', 'true');
        check.textContent = '✓';
        item.style.fontWeight = '600';
      }
      item.append(check, name);
      item.addEventListener('click', () => choose(option));
      const course=organization?.classes().find(c=>String(c.id)===option.value);
      if(course){
        const row=document.createElement('div');row.className='studio-breadcrumb-class-row class-organization-scope';
        const labels=organization.assigned(course).map(l=>l.name);
        if(labels.length){const detail=document.createElement('small');detail.className='muted';detail.textContent=labels.join(' · ');name.append(document.createElement('br'),detail);}
        row.append(item,organization.favorite(course),organization.tagAction(course));results.append(row);
      }else results.append(item);
    }
  }
  select.addEventListener('change', syncTrigger);
  syncTrigger();
  input.addEventListener('input', render);
  panel.addEventListener('keydown', event => {
    const buttons = Array.from(results.querySelectorAll('.breadcrumb-switcher-option'));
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
      if (!event.isComposing) buttons[0]?.click();
    }
    // Search and navigation keys must not trigger Studio playback shortcuts.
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
    const rect = trigger.getBoundingClientRect();
    const width = panel.offsetWidth, height = panel.offsetHeight;
    panel.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)) + 'px';
    const top = rect.bottom + 4 + height <= window.innerHeight - 8
      ? rect.bottom + 4 : rect.top - height - 4;
    panel.style.top = Math.max(8, Math.min(top, window.innerHeight - height - 8)) + 'px';
    input.focus({preventScroll:true});
  });
  return wrapper;
}
