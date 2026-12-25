(() => {
  const root = document.querySelector('[data-dam-settings-content]');
  if (!root) return;
  const enhance = (scope = root) => {
    scope.querySelectorAll('select[data-dam-select]').forEach(select => {
      if (select.dataset.dshChoice === 'on') return;
      const options = [...select.options].map(o => ({ value: o.value, label: o.textContent.trim() }));
      if (options.length < 2 || options.length > 4) return;
      select.dataset.dshChoice = 'on';
      const wrap = select.closest('.i5-setting-control') || select.parentElement;
      if (!wrap) return;
      const field = select.closest('[data-i5-field]');
      const fieldName = field?.dataset.i5Field || select.getAttribute('aria-label') || '选项';
      const group = document.createElement('div');
      group.className = 'dsh-choice';
      group.dataset.for = fieldName;
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', select.getAttribute('aria-label') || fieldName);
      options.forEach(opt => {
        const bt = document.createElement('button');
        bt.type = 'button';
        bt.className = 'dsh-choice-btn';
        bt.dataset.value = opt.value;
        bt.textContent = opt.label;
        bt.setAttribute('aria-pressed', String(select.value === opt.value));
        if (select.disabled) bt.disabled = true;
        group.append(bt);
      });
      const sync = () => group.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.value === select.value)));
      select.hidden = true;
      select.tabIndex = -1;
      select.setAttribute('aria-hidden', 'true');
      wrap.append(group);
      group.addEventListener('click', e => {
        const b = e.target.closest('button'); if (!b || b.disabled) return;
        if (select.value === b.dataset.value) return;
        select.value = b.dataset.value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        sync();
      });
      select.addEventListener('change', sync);
      if (window.MutationObserver) {
        new MutationObserver(sync).observe(select, { attributes: true, attributeFilter: ['value', 'disabled'] });
      }
    });
  };
  let scheduled = false;
  const run = () => { if (scheduled) return; scheduled = true; requestAnimationFrame(() => { scheduled = false; enhance(); }); };
  enhance();
  new MutationObserver(run).observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['value', 'disabled'] });
})();