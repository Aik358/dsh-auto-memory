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
    '7d': { label: '最近 7 天', memories: 128, tasks: 24, recall: 82 },
    '30d': { label: '最近 30 天', memories: 642, tasks: 96, recall: 79 },
    all: { label: '全部时间', memories: 2148, tasks: 312, recall: 76 },
  };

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
    button.classList.toggle('primary', !!active && !button.classList.contains('setting'));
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
      setPressed(button, active === option.id);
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
        state.calendar.previous = null;
        all.textContent = '全部完成';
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
    const all = makeButton(doc, state.calendar.previous ? '撤销全部完成' : '全部完成', false);
    all.addEventListener('click', function () {
      if (state.calendar.previous) {
        state.calendar.done = state.calendar.previous;
        state.calendar.previous = null;
        render(root, 'calendar');
        return;
      }
      state.calendar.previous = { ...state.calendar.done };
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
        button.classList.add('setting');
        button.setAttribute('aria-label', item.name);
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
      row.classList.add('reviewRow');
      actions.style.cssText =
        'display:flex;gap:6px;flex:0 0 auto;flex-wrap:wrap;justify-content:flex-end;';
      [
        { id: 'helpful', label: '有帮助' },
        { id: 'wrong', label: '需修正' },
      ].forEach(function (choice) {
        const selected = state.recall.feedback[item.id] === choice.id;
        const button = makeButton(doc, choice.label, selected);
        setPressed(button, selected);
        button.addEventListener('click', function () {
          if (selected) delete state.recall.feedback[item.id];
          else state.recall.feedback[item.id] = choice.id;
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
      '已反馈 ' + count + ' / ' + recallItems.length + ' 条记忆回顾',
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
      'height:100%;border-radius:inherit;background:var(--blue);width:' + data.recall + '%;';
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
    const usedGB = 1.24 - (128 - state.storage.cacheMB) / 1024;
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
    const clear = makeButton(doc, state.storage.cacheMB ? '模拟清理缓存' : '撤销模拟清理', false);

    backup.addEventListener('click', function () {
      state.storage.backupCount += 1;
      state.storage.lastBackup = '刚刚 · 本地备份 #' + state.storage.backupCount;
      render(root, 'storage');
    });
    clear.addEventListener('click', function () {
      state.storage.cacheMB = state.storage.cacheMB ? 0 : 128;
      render(root, 'storage');
    });
    footer.appendChild(backup);
    footer.appendChild(clear);
    footer.appendChild(makeText(doc, 'span', 'muted', '仅模拟，不占用真实磁盘', 'font-size:12px;'));
    panel.appendChild(footer);
    root.appendChild(panel);
  }

  const renderers = {
    calendar: renderCalendar,
    skills: renderSkills,
    recall: renderRecall,
    team: renderTeam,
    stats: renderStats,
    storage: renderStorage,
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

  global.workSummary = () => ({
    recall: recallItems.length - Object.keys(state.recall.feedback).length + ' 条待反馈',
    skills: Object.values(state.skills.enabled).filter(Boolean).length + ' 项启用',
    team: members.filter((m) => m.status === '在线').length + ' 人在线',
    storage:
      '7 天新增 ' +
      statsData['7d'].memories +
      ' 条 · ' +
      (1.24 - (128 - state.storage.cacheMB) / 1024).toFixed(2) +
      ' GB',
  });
  global.extras = function extras(key, root) {
    if (!root || typeof root.replaceChildren !== 'function') return;
    render(root, String(key || '').toLowerCase());
  };
})(typeof window !== 'undefined' ? window : globalThis);
