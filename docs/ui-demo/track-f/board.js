(function board() {
  'use strict';
  const $ = (s) => document.querySelector(s),
    api = window.FBoard;
  const panel = $('#feedback'),
    dialog = $('#dialog'),
    query = $('#query');
  const drafts = new Map(),
    expanded = new Set();
  const labels = { reject: '否定', defer: '待定', confirm: '确认' };
  const paths = {
    reject: 'M6 6l12 12M18 6L6 18',
    confirm: 'M4 12l5 5L20 6',
    defer: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2',
    records: 'M5 3h14v18H5zM9 8h6M9 12h6M9 16h3',
    undo: 'M9 4L3 10l6 6M3 10h11a7 7 0 0 1 7 7v2',
    up: 'M6 15l6-6 6 6',
    down: 'M6 9l6 6 6-6',
    right: 'M9 6l6 6-6 6',
    note: 'M4 16L17 3l4 4L8 20H4zM14 6l4 4M13 20h8',
    lock: 'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v3',
    moon: 'M21 14A9 9 0 0 1 10 3a9 9 0 1 0 11 11Z',
    sun: 'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1',
    search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',
    check: 'M12 2l9 4v6q-1 6-9 10-8-4-9-10V6zM8 12l3 3 5-6',
    flag: 'M5 21V4q4-2 8 0t7 0v10q-3 2-7 0t-8 0',
  };
  const icon = (k) =>
    `<svg aria-hidden="true" class="${k === 'right' ? 'chev' : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[k]}"/></svg>`;
  const esc = (s) => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  let state = api.load(),
    tab = 'current',
    folded = false,
    editing = null,
    current,
    timer,
    lastClick = -Infinity;
  const record = (id) => state.records.find((r) => r.id === id);
  const card = (id) => api.cards.find((c) => c.id === id);
  function notify(msg) {
    clearTimeout(timer);
    $('#toast').textContent = msg;
    timer = setTimeout(() => ($('#toast').textContent = ''), 1900);
  }
  function warn(ok) {
    $('#warning').hidden = ok;
    $('#warning').textContent = ok
      ? ''
      : '浏览器存储不可用，变更仅在本页有效。重新打开时可能恢复旧记录。';
  }
  function renderCard() {
    const pending = api.cards.filter((c) => !record(c.id));
    current = card(editing) || pending[0];
    const previous = current && record(current.id);
    $('#records').innerHTML =
      `${icon('records')}反馈记录 <span class="counter">${state.records.length}</span>`;
    panel.hidden = tab !== 'current' || !!query.value.trim();
    const slim = folded || !current;
    panel.classList.toggle('slim', slim);
    panel.innerHTML = `<svg class="waves" viewBox="0 0 420 180" fill="none" stroke="currentColor" aria-hidden="true">${Array.from({ length: 13 }, (_, i) => `<path d="M0 ${-65 + i * 5} C180 ${-60 + i * 8} 230 ${230 - i * 9} 450 ${70 - i * 5}"/>`).join('')}</svg>
      <div class="card-head"><h2 tabindex="-1">${icon('check')}${!current ? '本轮已完成' : previous ? '修改反馈' : '待确认'}</h2>
      <span class="left-count">${previous ? '上次' + labels[previous.choice] : current ? `还剩 ${pending.length} 条` : ''}</span><span class="spacer"></span>
      <button id="undo" title="撤销上一次反馈" aria-label="撤销上一次反馈" ${state.stack.length ? '' : 'disabled'}>${icon('undo')}<span class="undo-label">撤销</span></button>
      ${!current ? '<button id="review">查看记录</button>' : previous ? '<button id="cancel">取消修改</button>' : `<button id="fold" aria-expanded="${!folded}">${folded ? '展开' : '收起'}${icon(folded ? 'down' : 'up')}</button>`}</div>`;
    if (slim) return;
    const c = current,
      e = api.events.find((v) => v.id === c.eventId),
      p = e.points.find((v) => v.id === c.pointId);
    const note = drafts.get(c.id) ?? previous?.note ?? '';
    panel.insertAdjacentHTML(
      'beforeend',
      `<div class="card-body">
      <div class="context flex">${icon('flag')}${esc(e.title)} · ${p.time}</div>
      <h3 class="statement" tabindex="-1">${esc(c.statement)}</h3>
      ${p.source ? `<blockquote class="quote">“${esc(c.quote)}”</blockquote>` : '<p class="quote missing">来源缺失，只有检查点摘要可供参考。</p>'}
      <div class="meta"><button id="more" aria-controls="evidence" aria-expanded="false">${p.source ? '查看完整依据' : '查看摘要'}${icon('down')}</button>
      <button id="add" aria-controls="notes" aria-expanded="${!!note}">${icon('note')}${note ? '收起备注' : '添加备注'}</button></div>
      <div class="evidence" tabindex="0" id="evidence" hidden><span class="source">${esc(p.source || '来源缺失')} · 检查点摘要</span>${esc(p.text)}</div>
      <div class="note-area" id="notes" ${note ? '' : 'hidden'}><textarea aria-label="备注" placeholder="哪里需要补充或纠正？（选填）"></textarea></div></div>
      <div class="actions">${Object.entries(labels)
        .map(([k, v]) => `<button data-choice="${k}">${icon(k)}${v}</button>`)
        .join('')}</div>
      <div class="foot">${icon('lock')}仅在本地记录反馈，不改写记忆</div>`,
    );
    $('textarea').value = note;
    $('textarea').oninput = (ev) => drafts.set(c.id, ev.target.value);
    $('#more').onclick = () => {
      const el = $('#evidence');
      el.hidden = !el.hidden;
      $('#more').setAttribute('aria-expanded', !el.hidden);
      $('#more').innerHTML =
        (el.hidden ? (p.source ? '查看完整依据' : '查看摘要') : '收起' + (p.source ? '依据' : '摘要')) +
        icon(el.hidden ? 'down' : 'up');
    };
    $('#add').onclick = () => {
      const n = $('#notes');
      n.hidden = !n.hidden;
      $('#add').setAttribute('aria-expanded', !n.hidden);
      $('#add').innerHTML =
        icon('note') + (n.hidden ? ($('textarea').value ? '编辑备注' : '添加备注') : '收起备注');
      if (!n.hidden) $('textarea').focus();
    };
  }
  function focusCard() {
    (panel.querySelector('.statement') || panel.querySelector('h2')).focus({ preventScroll: true });
    if (panel.getBoundingClientRect().top < 0) panel.scrollIntoView();
  }
  panel.onclick = (ev) => {
    const b = ev.target.closest('button');
    if (!b) return;
    if (b.id === 'review') return showRecords();
    if (b.id === 'fold') {
      folded = !folded;
      renderCard();
      return $('#fold').focus();
    }
    if (b.id === 'cancel') editing = null;
    else if (b.id === 'undo') {
      const r = api.undo(state);
      if (!r) return;
      editing = r.id;
      folded = false;
      if (!record(r.id) && !drafts.has(r.id)) drafts.set(r.id, r.note);
      warn(api.save(state));
      notify('已撤销上一次反馈');
      lastClick = -Infinity;
    } else if (b.dataset.choice) {
      if (ev.detail > 1 || performance.now() - lastClick < 350) return;
      lastClick = performance.now();
      api.decide(state, current.id, b.dataset.choice, $('textarea').value);
      drafts.delete(current.id);
      editing = null;
      warn(api.save(state));
      notify('已选择「' + labels[b.dataset.choice] + '」');
    } else return;
    renderCard();
    focusCard();
  };
  const sections = { goal: '目标', progress: '进展', block: '阻塞与弯路', next: '下一步' };
  function row(e) {
    const closed = e.status === 'closed';
    const attrs = (id) => `data-key="${id}" ${expanded.has(id) ? 'open' : ''}`;
    return `<details ${attrs(e.id)}><summary class="row">${icon('right')}<strong>${esc(e.title)}</strong>
      <span class="count">${icon('flag')}${e.points.length} 个检查点</span><span class="status ${closed ? 'closed' : ''}">${closed ? '已结束' : '进行中'}</span><time>${e.time}</time></summary>
      <div class="detail"><dl>${Object.entries(sections)
        .map(([k, v]) => `<dt>${v}</dt><dd>${esc(e[k])}</dd>`)
        .join('')}</dl>
      <h4>检查点</h4>${e.points.map((p) => `<details class="point" ${attrs(p.id)}><summary>${icon('right')}<span class="time">${p.time}</span><span>${esc(p.text)}</span></summary><p><span class="source">${esc(p.source || '来源缺失 · 仅有摘要')}</span>${esc(p.text)}</p></details>`).join('')}</div></details>`;
  }
  function renderEvents() {
    const q = query.value.trim().toLowerCase();
    panel.hidden = tab !== 'current' || !!q;
    document
      .querySelectorAll('[data-tab]')
      .forEach((b) => b.setAttribute('aria-pressed', b.dataset.tab === tab));
    const events = api.events
      .filter((e) => tab === 'tracks' || e.status === (tab === 'current' ? 'active' : 'closed'))
      .filter((e) =>
        [
          e.title,
          e.track,
          ...Object.keys(sections).map((k) => e[k]),
          ...e.points.flatMap((p) => [p.text, p.source]),
        ]
          .join(' ')
          .toLowerCase()
          .includes(q),
      );
    const groups = tab === 'tracks' ? [...new Set(events.map((e) => e.track))] : [''];
    $('#events').innerHTML =
      `<div class="section-head"><h2>${q ? '搜索结果' : { current: '进行中的事件', tracks: '按主线查看', history: '已结束的事件' }[tab]}</h2><span class="num">${events.length}</span></div>` +
      (events.length
        ? groups
            .map(
              (g) =>
                `<div class="group">${g ? `<h3>${esc(g)}</h3>` : ''}<div class="panel list">${events
                  .filter((e) => !g || e.track === g)
                  .map(row)
                  .join('')}</div></div>`,
            )
            .join('')
        : '<div class="empty">当前视图没有匹配的事件 <button class="link" id="clear">清空搜索</button></div>');
    if ($('#clear'))
      $('#clear').onclick = () => {
        query.value = '';
        renderEvents();
        query.focus();
      };
  }
  $('#events').addEventListener(
    'toggle',
    ({ target: t }) => {
      if (t.open) expanded.add(t.dataset.key);
      else expanded.delete(t.dataset.key);
    },
    true,
  );
  document.querySelectorAll('[data-tab]').forEach(
    (b) =>
      (b.onclick = () => {
        tab = b.dataset.tab;
        renderEvents();
      }),
  );
  query.oninput = renderEvents;
  $('#glass').innerHTML = icon('search');
  document.onkeydown = (e) => {
    if (
      e.key === '/' &&
      !dialog.open &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !e.target.matches('input,textarea')
    ) {
      e.preventDefault();
      query.select();
      query.focus();
    }
  };
  function modal(title, html) {
    dialog.innerHTML = `<div class="titleline"><h2 id="dialog-title">${title}</h2><button autofocus aria-label="关闭" id="close">${icon('reject')}</button></div>${html}`;
    $('#close').onclick = () => dialog.close();
    dialog.showModal();
    dialog.scrollTop = 0;
  }
  function showRecords() {
    modal(
      '反馈记录',
      state.records.length
        ? [...state.records]
            .sort((a, b) => b.at - a.at)
            .map(
              (r) => `<article class="record">
      <div class="flex"><span class="tag ${r.choice}">${labels[r.choice]}</span><span class="time">${new Date(r.at).toLocaleString('zh-CN')}</span><button class="link" data-edit="${r.id}">重新处理</button></div>
      <strong>${esc(card(r.id).statement)}</strong>${r.note ? `<p>${esc(r.note)}</p>` : ''}</article>`,
            )
            .join('')
        : '<p class="empty">还没有反馈，选择后可以在这里复查。</p>',
    );
    dialog.querySelectorAll('[data-edit]').forEach(
      (b) =>
        (b.onclick = () => {
          dialog.close();
          editing = b.dataset.edit;
          folded = false;
          tab = 'current';
          query.value = '';
          renderEvents();
          renderCard();
          focusCard();
        }),
    );
  }
  $('#records').onclick = showRecords;
  $('#reset').onclick = () => {
    modal(
      '重置演示？',
      '<p>清除本演示的反馈、备注和撤销记录，恢复初始事件列表。</p><footer><button id="back">取消</button><button class="primary" id="yes">确认重置</button></footer>',
    );
    $('#back').onclick = () => dialog.close();
    $('#yes').onclick = () => {
      dialog.close();
      warn(api.reset());
      state = { records: [], stack: [] };
      drafts.clear();
      expanded.clear();
      editing = null;
      folded = false;
      tab = 'current';
      query.value = '';
      lastClick = -Infinity;
      renderCard();
      renderEvents();
      window.scrollTo(0, 0);
      focusCard();
      notify('已重置本页演示');
    };
  };
  function theme(dark) {
    document.documentElement.dataset.mode = dark ? 'dark' : 'light';
    $('#theme').innerHTML = icon(dark ? 'sun' : 'moon');
    $('#theme').title = dark ? '切换为浅色' : '切换为深色';
    $('#theme').setAttribute('aria-label', $('#theme').title);
  }
  $('#theme').onclick = () => theme(document.documentElement.dataset.mode !== 'dark');
  theme(matchMedia('(prefers-color-scheme: dark)').matches);
  renderCard();
  renderEvents();
})();
