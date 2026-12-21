(function (global) {
  'use strict';

  const state = {
    calendar: {
      done: Object.create(null),
    },
    skills: {
      enabled: {
        brief: true,
        recall: true,
        sources: true,
        review: false,
        summary: false,
      },
    },
    recall: {
      feedback: Object.create(null),
    },
    team: {
      filter: 'all',
    },
    stats: {
      period: '7d',
    },
    storage: {
      cacheMB: 128,
      lastBackup: '尚未备份',
      backupCount: 0,
    },
    advanced: {
      query: '',
      enabled: {
        confirmWrite: true,
        requireSource: true,
        compactDensity: false,
        keyboardHints: true,
        localOnly: true,
        debugTrace: false,
      },
    },
  };

  const calendarItems = [
    { id: 'standup', time: '09:30', title: '整理晨会要确认的 3 个问题' },
    { id: 'inbox', time: '11:00', title: '清理「星河笔记」灵感收件箱' },
    { id: 'homepage', time: '14:30', title: '评审首页记忆面板与长摘要展示' },
    { id: 'summary', time: '17:20', title: '同步本周结论并标注来源缺失项' },
  ];

  const skillItems = [
    { id: 'brief', name: '会话简报', desc: '在新会话开头整理上次结论与未完成事项。' },
    { id: 'recall', name: '主动唤起', desc: '发现相关项目时，短暂展示可核对的旧记忆。' },
    { id: 'sources', name: '来源核验', desc: '优先展示原文位置，来源缺失时明确提示。' },
    { id: 'review', name: '反馈复看', desc: '把待定与需修正的记忆集中到反馈记录。' },
    { id: 'summary', name: '周报归纳', desc: '每周按主线汇总进展、阻塞与下一步。' },
  ];

  const recallItems = [
    {
      id: 'recall-sidebar',
      title: '上次讨论过记忆面板导航',
      text: '“保留现有侧栏，允许用户手动收起；重新展开后回到原滚动位置。”',
      source: '星河笔记 · 导航优化访谈 · 12月21日',
    },
    {
      id: 'recall-source',
      title: '来源缺失的展示约定',
      text: '“找不到原文时直接标注来源缺失，不能把摘要当作原话。”',
      source: '星河笔记 · A 线评审 · 12月21日',
    },
    {
      id: 'recall-undo',
      title: '反馈撤销恢复备注',
      text: '“撤销选择时，选项、备注和候选版本关联要一起恢复。”',
      source: '星河笔记 · 白板走查 · 12月21日',
    },
  ];

  const members = [
    { id: 'lin', name: '林澄', role: '产品', team: 'product', status: '在线', color: '#4f7cff' },
    { id: 'zhou', name: '周沐', role: '产品', team: 'product', status: '专注中', color: '#8b6fe8' },
    { id: 'chen', name: '陈屿', role: '前端', team: 'engineering', status: '在线', color: '#2f9e77' },
    { id: 'xu', name: '徐川', role: '后端', team: 'engineering', status: '离线', color: '#60758f' },
    { id: 'su', name: '苏禾', role: '交互', team: 'design', status: '在线', color: '#d97757' },
    { id: 'gu', name: '顾宁', role: '视觉', team: 'design', status: '专注中', color: '#d6a03d' },
  ];

  const teamFilters = [
    { id: 'all', label: '全部' },
    { id: 'product', label: '产品' },
    { id: 'engineering', label: '研发' },
    { id: 'design', label: '设计' },
  ];

  const statsData = {
    '7d': { label: '最近 7 天', memories: 128, tasks: 24, recall: 82, bar: 64 },
    '30d': { label: '最近 30 天', memories: 642, tasks: 96, recall: 79, bar: 79 },
    all: { label: '全部时间', memories: 2148, tasks: 312, recall: 76, bar: 92 },
  };

  const advancedItems = [
    { id: 'confirmWrite', name: '写入前确认', desc: '正式记忆写入前先展示候选陈述与依据。' },
    {
      id: 'requireSource',
      name: '要求可追溯来源',
      desc: '没有来源的摘要不主动唤起，只保留为待核对内容。',
    },
    { id: 'compactDensity', name: '紧凑信息密度', desc: '减少列表留白，适合同时浏览多条记忆。' },
    { id: 'keyboardHints', name: '显示键盘提示', desc: '在当前页面展示可用的聚焦与切换快捷键。' },
    { id: 'localOnly', name: '仅保留本地演示数据', desc: '本样稿不接入真实记忆，也不发起网络请求。' },
    { id: 'debugTrace', name: '显示调试追踪', desc: '在反馈记录中附加状态变更的演示编号。' },
  ];

  function make(doc, tag, className, text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = String(text);
    return node;
  }

  function makePanel(doc) {
    const panel = make(doc, 'div', 'panel');
    panel.style.cssText = 'padding:4px 14px;display:flex;flex-direction:column;min-width:0;';
    return panel;
  }

  function makeRow(doc, last) {
    const row = make(doc, 'div', 'line');
    row.style.cssText =
      'gap:12px;align-items:center;padding:11px 0;min-width:0;' +
      (last ? '' : 'border-bottom:1px solid var(--line);');
    return row;
  }

  function makeText(doc, tag, className, text, style) {
    const node = make(doc, tag, className, text);
    if (style) node.style.cssText = style;
    return node;
  }

  function makeButton(doc, label, primary) {
    const button = make(doc, 'button', primary ? 'primary' : '', label);
    button.type = 'button';
    return button;
  }

  function setPressed(button, active) {
    button.classList.toggle('primary', !!active);
    button.setAttribute('aria-pressed', active ? 'true' : 'false');
  }

  function makeEmpty(doc, text) {
    return makeText(doc, 'div', 'muted', text, 'padding:18px 0;text-align:center;');
  }

  function makeChoices(doc, options, active, onPick) {
    const bar = make(doc, 'div', 'line');
    bar.style.cssText = 'gap:8px;flex-wrap:wrap;padding:4px 0 12px;';
    options.forEach(function (option) {
      const button = makeButton(doc, option.label, active === option.id);
      button.dataset.id = option.id;
      button.style.minWidth = '58px';
      button.addEventListener('click', function () {
        onPick(option.id);
      });
      bar.appendChild(button);
    });
    return bar;
  }

  function renderCalendar(root) {
    const doc = root.ownerDocument || global.document;
    const panel = makePanel(doc);
    const summary = makeText(doc, 'div', 'muted', '', 'padding:8px 0 10px;');

    calendarItems.forEach(function (item, index) {
      const row = makeRow(doc, index === calendarItems.length - 1);
      const label = make(doc, 'label', 'grow');
      label.style.cssText = 'display:flex;align-items:center;gap:10px;min-width:0;cursor:pointer;';
      const check = make(doc, 'input');
      check.type = 'checkbox';
      check.checked = !!state.calendar.done[item.id];
      check.style.accentColor = 'var(--blue)';
      check.addEventListener('change', function () {
        state.calendar.done[item.id] = check.checked;
        update();
      });
      const title = makeText(doc, 'span', '', item.title, 'min-width:0;overflow-wrap:anywhere;');
      label.appendChild(check);
      label.appendChild(title);
      const time = makeText(
        doc,
        'span',
        'muted',
        item.time,
        'font-variant-numeric:tabular-nums;flex:0 0 auto;',
      );
      row.appendChild(label);
      row.appendChild(time);
      panel.appendChild(row);
    });

    const footer = make(doc, 'div', 'line');
    footer.style.cssText = 'gap:10px;padding:10px 0;align-items:center;';
    footer.appendChild(summary);
    const all = makeButton(doc, '全部完成', false);
    all.addEventListener('click', function () {
      calendarItems.forEach(function (item) {
        state.calendar.done[item.id] = true;
      });
      render(root, 'calendar');
    });
    footer.appendChild(all);
    panel.appendChild(footer);
    root.appendChild(panel);

    function update() {
      const count = calendarItems.filter(function (item) {
        return state.calendar.done[item.id];
      }).length;
      summary.textContent = '已完成 ' + count + ' / ' + calendarItems.length + ' 项';
    }
    update();
  }

  function renderSkills(root) {
    const doc = root.ownerDocument || global.document;
    const panel = makePanel(doc);

    panel.appendChild(
      makeText(doc, 'div', 'muted', '星河笔记 · 技能配置', 'padding:8px 0 2px;font-size:12px;'),
    );
    skillItems.forEach(function (item, index) {
      const row = makeRow(doc, index === skillItems.length - 1);
      const info = make(doc, 'div', 'grow');
      info.style.minWidth = '0';
      info.appendChild(makeText(doc, 'div', '', item.name, 'font-weight:600;'));
      info.appendChild(makeText(doc, 'div', 'muted', item.desc, 'font-size:12px;margin-top:2px;'));
      const button = makeButton(doc, '', !!state.skills.enabled[item.id]);
      button.style.flex = '0 0 auto';
      button.style.minWidth = '68px';
      function sync() {
        const on = !!state.skills.enabled[item.id];
        button.textContent = on ? '已启用' : '已关闭';
        setPressed(button, on);
      }
      button.addEventListener('click', function () {
        state.skills.enabled[item.id] = !state.skills.enabled[item.id];
        sync();
      });
      sync();
      row.appendChild(info);
      row.appendChild(button);
      panel.appendChild(row);
    });

    root.appendChild(panel);
  }

  function renderRecall(root) {
    const doc = root.ownerDocument || global.document;
    const panel = makePanel(doc);

    recallItems.forEach(function (item, index) {
      const row = makeRow(doc, index === recallItems.length - 1);
      row.style.alignItems = 'flex-start';
      const info = make(doc, 'div', 'grow');
      info.style.minWidth = '0';
      info.appendChild(makeText(doc, 'div', '', item.title, 'font-weight:600;'));
      info.appendChild(makeText(doc, 'div', '', item.text, 'margin:5px 0;overflow-wrap:anywhere;'));
      info.appendChild(makeText(doc, 'div', 'muted', item.source, 'font-size:12px;'));

      const actions = make(doc, 'div');
      actions.style.cssText =
        'display:flex;gap:6px;flex:0 0 auto;flex-wrap:wrap;justify-content:flex-end;';
      [
        { id: 'helpful', label: '有帮助' },
        { id: 'wrong', label: '需修正' },
      ].forEach(function (choice) {
        const selected = state.recall.feedback[item.id] === choice.id;
        const button = makeButton(doc, choice.label, selected);
        button.addEventListener('click', function () {
          state.recall.feedback[item.id] = choice.id;
          render(root, 'recall');
        });
        actions.appendChild(button);
      });
      row.appendChild(info);
      row.appendChild(actions);
      panel.appendChild(row);
    });

    const count = recallItems.filter(function (item) {
      return !!state.recall.feedback[item.id];
    }).length;
    const footer = makeText(
      doc,
      'div',
      'muted',
      '已反馈 ' + count + ' / ' + recallItems.length + ' 条唤起回顾',
      'padding:10px 0 4px;',
    );
    panel.appendChild(footer);
    root.appendChild(panel);
  }

  function renderTeam(root) {
    const doc = root.ownerDocument || global.document;
    const panel = makePanel(doc);
    panel.appendChild(
      makeChoices(doc, teamFilters, state.team.filter, function (id) {
        state.team.filter = id;
        render(root, 'team');
      }),
    );

    const visible = members.filter(function (member) {
      return state.team.filter === 'all' || member.team === state.team.filter;
    });

    visible.forEach(function (member, index) {
      const row = makeRow(doc, index === visible.length - 1);
      const avatar = make(doc, 'span', '', member.name.slice(0, 1));
      avatar.style.cssText =
        'width:30px;height:30px;border-radius:50%;display:grid;place-items:center;' +
        'flex:0 0 auto;color:#fff;font-size:12px;font-weight:700;background:' +
        member.color +
        ';';
      const info = make(doc, 'div', 'grow');
      info.style.minWidth = '0';
      info.appendChild(makeText(doc, 'div', '', member.name, 'font-weight:600;'));
      info.appendChild(makeText(doc, 'div', 'muted', '星河笔记 · ' + member.role, 'font-size:12px;'));
      const status = makeText(
        doc,
        'span',
        member.status === '离线' ? 'muted' : '',
        '● ' + member.status,
        'font-size:12px;flex:0 0 auto;color:' +
          (member.status === '在线'
            ? 'var(--blue)'
            : member.status === '专注中'
              ? 'var(--sub)'
              : 'var(--sub)') +
          ';',
      );
      row.appendChild(avatar);
      row.appendChild(info);
      row.appendChild(status);
      panel.appendChild(row);
    });

    root.appendChild(panel);
  }

  function renderStats(root) {
    const doc = root.ownerDocument || global.document;
    const data = statsData[state.stats.period] || statsData['7d'];
    const panel = makePanel(doc);
    panel.appendChild(
      makeChoices(
        doc,
        [
          { id: '7d', label: '7 天' },
          { id: '30d', label: '30 天' },
          { id: 'all', label: '全部' },
        ],
        state.stats.period,
        function (id) {
          state.stats.period = id;
          render(root, 'stats');
        },
      ),
    );

    [
      { label: '新增记忆', value: data.memories + ' 条' },
      { label: '完成任务', value: data.tasks + ' 项' },
      { label: '唤起有效率', value: data.recall + '%' },
    ].forEach(function (metric, index) {
      const row = makeRow(doc, index === 2);
      row.appendChild(makeText(doc, 'span', 'grow', metric.label, ''));
      row.appendChild(makeText(doc, 'strong', '', metric.value, 'font-variant-numeric:tabular-nums;'));
      panel.appendChild(row);
    });

    const meter = make(doc, 'div');
    meter.style.cssText =
      'height:5px;border-radius:99px;background:var(--line);overflow:hidden;margin:2px 0 12px;';
    const fill = make(doc, 'div');
    fill.style.cssText =
      'height:100%;border-radius:inherit;background:var(--blue);width:' + data.bar + '%;';
    meter.appendChild(fill);
    panel.appendChild(meter);
    panel.appendChild(
      makeText(
        doc,
        'div',
        'muted',
        data.label + ' · 星河笔记项目',
        'padding-bottom:4px;font-size:12px;',
      ),
    );
    root.appendChild(panel);
  }

  function renderStorage(root) {
    const doc = root.ownerDocument || global.document;
    const panel = makePanel(doc);
    const usedGB = 1.24;
    const totalGB = 5;
    const percent = Math.round((usedGB / totalGB) * 100);

    const heading = make(doc, 'div', 'line');
    heading.style.cssText = 'gap:10px;padding:8px 0 5px;align-items:baseline;';
    heading.appendChild(makeText(doc, 'strong', 'grow', '星河笔记 · 本地演示存储', ''));
    heading.appendChild(
      makeText(doc, 'span', 'muted', usedGB.toFixed(2) + ' GB / ' + totalGB + ' GB', 'font-size:12px;'),
    );
    panel.appendChild(heading);

    const meter = make(doc, 'div');
    meter.style.cssText =
      'height:6px;border-radius:99px;background:var(--line);overflow:hidden;margin:3px 0 10px;';
    const fill = make(doc, 'div');
    fill.style.cssText =
      'height:100%;border-radius:inherit;background:var(--blue);width:' + percent + '%;';
    meter.appendChild(fill);
    panel.appendChild(meter);

    [
      { label: '记忆与事件快照', value: '1.08 GB' },
      { label: '可清理缓存', value: state.storage.cacheMB + ' MB' },
      { label: '最近备份', value: state.storage.lastBackup },
    ].forEach(function (item, index) {
      const row = makeRow(doc, index === 2);
      row.appendChild(makeText(doc, 'span', 'grow', item.label, ''));
      row.appendChild(
        makeText(doc, 'span', 'muted', item.value, 'font-size:12px;font-variant-numeric:tabular-nums;'),
      );
      panel.appendChild(row);
    });

    const footer = make(doc, 'div', 'line');
    footer.style.cssText = 'gap:8px;padding:10px 0;flex-wrap:wrap;';
    const backup = makeButton(doc, '创建演示备份', true);
    const clear = makeButton(doc, state.storage.cacheMB ? '清理缓存' : '缓存已清理', false);
    clear.disabled = !state.storage.cacheMB;
    backup.addEventListener('click', function () {
      state.storage.backupCount += 1;
      state.storage.lastBackup = '刚刚 · 本地备份 #' + state.storage.backupCount;
      render(root, 'storage');
    });
    clear.addEventListener('click', function () {
      state.storage.cacheMB = 0;
      render(root, 'storage');
    });
    footer.appendChild(backup);
    footer.appendChild(clear);
    footer.appendChild(makeText(doc, 'span', 'muted', '仅模拟，不占用真实磁盘', 'font-size:12px;'));
    panel.appendChild(footer);
    root.appendChild(panel);
  }

  function renderAdvanced(root) {
    const doc = root.ownerDocument || global.document;
    const panel = makePanel(doc);
    panel.appendChild(
      makeText(doc, 'div', 'muted', '星河笔记 · 高级设置', 'padding:8px 0 0;font-size:12px;'),
    );
    const searchWrap = make(doc, 'div');
    searchWrap.style.padding = '8px 0';
    const search = make(doc, 'input');
    search.type = 'search';
    search.placeholder = '搜索高级设置…';
    search.value = state.advanced.query;
    search.setAttribute('aria-label', '搜索高级设置');
    search.style.width = '100%';
    searchWrap.appendChild(search);
    panel.appendChild(searchWrap);

    const list = make(doc, 'div');
    const empty = makeEmpty(doc, '没有匹配的高级设置');
    empty.hidden = true;

    advancedItems.forEach(function (item, index) {
      const row = makeRow(doc, index === advancedItems.length - 1);
      row.dataset.search = (item.name + ' ' + item.desc).toLowerCase();
      const info = make(doc, 'div', 'grow');
      info.style.minWidth = '0';
      info.appendChild(makeText(doc, 'div', '', item.name, 'font-weight:600;'));
      info.appendChild(makeText(doc, 'div', 'muted', item.desc, 'font-size:12px;margin-top:2px;'));
      const toggle = makeButton(doc, '', !!state.advanced.enabled[item.id]);
      toggle.style.flex = '0 0 auto';
      toggle.style.minWidth = '68px';
      function sync() {
        const on = !!state.advanced.enabled[item.id];
        toggle.textContent = on ? '已启用' : '已关闭';
        setPressed(toggle, on);
      }
      toggle.addEventListener('click', function () {
        state.advanced.enabled[item.id] = !state.advanced.enabled[item.id];
        sync();
      });
      sync();
      row.appendChild(info);
      row.appendChild(toggle);
      list.appendChild(row);
    });
    panel.appendChild(list);
    panel.appendChild(empty);

    const footer = makeText(doc, 'div', 'muted', '', 'padding:9px 0 4px;font-size:12px;');
    panel.appendChild(footer);
    root.appendChild(panel);

    function filter() {
      const query = state.advanced.query.trim().toLowerCase();
      let shown = 0;
      Array.prototype.forEach.call(list.children, function (row) {
        const match = !query || row.dataset.search.indexOf(query) !== -1;
        row.hidden = !match;
        if (match) shown += 1;
      });
      empty.hidden = shown !== 0;
      footer.textContent = '显示 ' + shown + ' / ' + advancedItems.length + ' 项';
      footer.hidden = shown === 0;
    }

    search.addEventListener('input', function () {
      state.advanced.query = search.value;
      filter();
    });
    filter();
  }

  const renderers = {
    calendar: renderCalendar,
    skills: renderSkills,
    recall: renderRecall,
    team: renderTeam,
    stats: renderStats,
    storage: renderStorage,
    advanced: renderAdvanced,
  };

  function render(root, key) {
    root.replaceChildren();
    const renderer = renderers[key];
    if (renderer) {
      renderer(root);
      return;
    }
    const doc = root.ownerDocument || global.document;
    const panel = makePanel(doc);
    panel.appendChild(makeEmpty(doc, '暂不支持的工作台模块：' + String(key || '未指定')));
    root.appendChild(panel);
  }

  global.extras = function extras(key, root) {
    if (!root || typeof root.replaceChildren !== 'function') return;
    render(root, String(key || '').toLowerCase());
  };
})(typeof window !== 'undefined' ? window : globalThis);
