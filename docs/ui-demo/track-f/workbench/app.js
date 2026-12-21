(function app() {
  'use strict';
  const $ = (s) => document.querySelector(s),
    root = $('.body'),
    dialog = $('dialog'),
    main = $('main'),
    narrow = matchMedia('(max-width:980px)'),
    phone = matchMedia('(max-width:760px)');
  const paths = {
    menu: 'M3 4h18v16H3zM9 4v16',
    library: 'M4 5q4-3 8 0 4-3 8 0v15q-4-3-8 0-4-3-8 0zM12 5v15',
    home: 'M2 11l10-9 10 9M5 9v12h5v-7h4v7h5V9',
    handoff: 'M4 7h15l-4-4m4 4-4 4M20 17H5l4-4m-4 4 4 4',
    calendar: 'M3 5h18v16H3zM3 10h18M7 3v4m10-4v4',
    skills: 'M12 2l3 7 7 3-7 3-3 7-3-7-7-3 7-3z',
    recall: 'M3 10a9 9 0 1 1 2 8M3 4v6h6m3-3v6l3 2',
    team: 'M15 21v-3a6 5 0 0 0-12 0v3M13 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M17 4q6 3 0 7m1 3q4 1 3 7',
    stats: 'M4 20V9m8 11V3m8 17v-7',
    storage: 'M3 4h18v6H3zM3 14h18v6H3zM7 7h1m-1 10h1',
    advanced: 'M3 7h6m4 0h8M9 4v6h4V4zM3 17h11m4 0h3m-7-3v6h4v-6z',
    packs: 'M12 2l10 5-10 5L2 7zM2 12l10 5 10-5M2 17l10 5 10-5',
    graph: 'M9 3h6v5H9zM3 16h6v5H3zm12 0h6v5h-6zM12 8v4m-6 4v-4h12v4',
    search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',
    focus: 'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6',
    add: 'M12 4v16M4 12h16',
    close: 'M5 5l14 14M19 5 5 19',
    back: 'M20 12H4l7-7m-7 7 7 7',
    theme: 'M21 14A9 9 0 0 1 10 3a9 9 0 1 0 11 11Z',
    note: 'M5 3h10l4 4v14H5zM9 11h6m-6 5h6',
    heart: 'M12 21L4 13C-3 5 7 0 12 7 17 0 27 5 20 13Z',
    right: 'M9 6l6 6-6 6',
  };
  const names = {
    home: '工作台',
    library: '记忆库',
    handoff: '接续',
    calendar: '日程',
    skills: '技能',
    recall: '唤起回顾',
    team: '团队协作',
    stats: '统计',
    storage: '存储与维护',
    advanced: '高级设置',
    graph: '工作区关系',
    packs: '功能包管理',
  };
  const packs = {
    graph: '在记忆库查看跨工作区的主题联系',
    calendar: '查看日程，勾选已完成的任务',
    skills: '选择当前工作区使用的技能',
    recall: '核对被唤起的内容是否有帮助',
    team: '查看协作成员与各自权限',
  };
  const defaults = ['graph', 'calendar', 'skills', 'recall'];
  let enabled = new Set(defaults);
  const icon = (k) =>
    `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[k]}"/></svg>`;
  const esc = (s) => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const btn = (a, t = '', i = '', cls = '', extra = '') =>
    `<button data-a="${a}" class="${cls}" ${extra}>${i ? icon(i) : ''}${t}</button>`;
  const tool = (a, t, i) => btn(a, '', i, 'bare', `title="${t}" aria-label="${t}"`);
  const line = (t, s, b = '') =>
    `<div class="line"><div class="grow"><strong>${t}</strong><div class="muted">${s}</div></div>${b}</div>`;
  const panel = (s) => `<div class="panel">${s}</div>`;
  const docs = [
    [
      '星河笔记 · 项目约定',
      '项目笔记',
      '今天 14:32',
      'note',
      'PROJECT.md',
      ['阅读体验', '默认打开上次阅读的位置，保留筛选条件。窄窗口先展示列表，选中笔记后再进入正文。'],
      ['导航与布局', '侧栏可以手动收起。专注阅读时隐藏导航，退出后恢复原来的工作区。'],
      ['下一步', '在小屏幕上验证长笔记的换行、返回位置和来源显示。'],
    ],
    [
      '我的写作偏好',
      '用户偏好',
      '昨天 18:20',
      'heart',
      'MEMORY.md',
      ['表达方式', '先讲结论，再说明依据。涉及多个方案时，用表格列出主要差异。'],
      ['代码示例', '优先提供能直接运行的最小示例，注明运行环境和预期输出。'],
    ],
    [
      '首页交互评审',
      '项目笔记',
      '12 月 19 日',
      'note',
      'notes/review.md',
      ['评审结论', '首页只保留最近在读的内容和接续入口。低频工具由功能查找提供。'],
      ['待验证', '试用时记录从工作台找到历史笔记所需的操作次数。'],
    ],
    [
      '窄屏阅读走查',
      '每日日志',
      '12 月 18 日',
      'calendar',
      'daily/12-18.md',
      ['测试记录', '在手机宽度下，目录和正文同时展示会挤压文字。改成单栏后，返回列表仍要保留原筛选。'],
    ],
    [
      '整理笔记来源',
      '每日日志',
      '12 月 17 日',
      'calendar',
      'daily/12-17.md',
      ['整理进展', '核对了三篇项目笔记的引用。缺少原始依据时，只显示已有摘要。'],
    ],
    [
      '关于默认展开的取舍',
      '反思',
      '12 月 16 日',
      'skills',
      'reviews/layout.md',
      ['观察', '新用户更容易识别带文字的导航。熟悉后可以收起侧栏，把空间留给内容。'],
    ],
  ];
  let page = 'graph',
    selected = 0,
    tab = '浏览',
    filter = '',
    full = '',
    compact = false,
    focus = false,
    reading = false,
    listTop = 0,
    articleTop = 0,
    zoom = 1,
    all = true,
    graphNode = 0,
    prior = 'library',
    resolved = '',
    timer,
    mainTop = 0;
  const art = `<svg class="art" aria-hidden="true" viewBox="0 0 520 180" preserveAspectRatio="xMaxYMax slice"><defs><linearGradient id="ridge" x2="0" y2="1"><stop stop-color="#8ab9fc"/><stop offset="1" stop-color="#e0eeff"/></linearGradient></defs><circle cx="386" cy="65" r="35" fill="#fff" opacity=".94"/><path fill="#d8e8ff" d="M0 160L110 80 160 99 218 54 234 62 259 49 358 112 455 49 520 82V180H0Z"/><path fill="url(#ridge)" d="M0 150L118 91 186 134 306 58 318 70 328 69 398 121 520 69V180H0Z"/><path fill="#fff" opacity=".8" d="M263 86L306 58 318 70 328 69 355 89 330 78 322 82 302 68 292 79 290 74Z"/><path fill="#75a8f4" opacity=".63" d="M0 162Q126 92 265 145T520 82V180H0Z"/><path fill="#508bea" opacity=".55" d="M142 180Q247 132 325 153T520 113V180Z"/><path fill="#eff7ff" d="M0 172L225 158 360 165 281 170 421 180H0Z"/><path d="M322 31l6 3 6-5m-27 15 4 2 5-4m42-22 4 2 5-4" fill="none" stroke="#668ac8" stroke-width="1.5"/></svg>`;
  function toast(t) {
    clearTimeout(timer);
    $('.msg').textContent = t;
    timer = setTimeout(() => ($('.msg').textContent = ''), 1900);
  }
  function shell() {
    document.body.classList.toggle('compact', compact && !narrow.matches);
    document.body.classList.toggle('focus', focus);
    if (!narrow.matches || focus) document.body.classList.remove('drawer');
    $('#top').innerHTML =
      tool('menu', '展开或收起导航', 'menu') +
      `<div class="brand"><span class="logo">${icon('packs')}</span>星河笔记</div><span class="tag">离线演示</span><div class="grow"></div>` +
      tool('find', '查找功能', 'search') +
      tool('theme', '切换明暗', 'theme') +
      btn('packs', '<span class="hide">功能包</span>', 'packs', 'bare', 'aria-label="功能包管理"');
    const nav = (keys) =>
      keys
        .map((k) =>
          btn(
            k,
            `<span>${names[k]}</span>`,
            k,
            k === page || (page === 'graph' && k === 'library') ? 'on' : '',
            `title="${names[k]}" aria-label="${names[k]}"`,
          ),
        )
        .join('');
    $('aside').innerHTML =
      (narrow.matches ? btn('menu', '收起导航', 'close', 'bare') : '') +
      `<nav><small>工作</small>${nav(['home', 'library', 'handoff'])}${[...enabled].some((k) => k !== 'graph') ? '<small>扩展</small>' + nav(Object.keys(packs).filter((k) => enabled.has(k) && k !== 'graph')) : ''}<small>管理</small>${nav(['stats', 'storage', 'advanced'])}</nav>`;
  }
  function remember() {
    if ($('.items')) listTop = $('.items').scrollTop;
    if ($('.article') && (!phone.matches || reading)) articleTop = $('.article').scrollTop;
  }
  function render() {
    shell();
    const lib = page === 'library';
    $('header').innerHTML =
      (page === 'graph' || page === 'packs' ? tool('return', '返回', 'back') : '') +
      `<h1 class="grow">${names[page]}</h1>` +
      (lib && enabled.has('graph') ? btn('graph', '关系图', 'graph') : '') +
      (lib ? btn('append', '追加笔记', 'add', 'primary') : '') +
      tool('focus', focus ? '退出专注' : '专注查看', 'focus');
    root.innerHTML = '';
    if (lib) library();
    else if (page === 'packs') settings();
    else if (page === 'graph') graph();
    else if (page === 'home' || page === 'handoff') overview();
    else window.extras(page, root);
  }
  function go(k) {
    remember();
    if (k in packs && !enabled.has(k)) k = 'packs';
    if (k === 'packs' && page !== 'packs') prior = page === 'graph' ? 'library' : page;
    if (page === 'library' && k !== 'library') mainTop = main.scrollTop;
    page = k;
    if (k !== 'graph' && k !== 'library') focus = false;
    document.body.classList.remove('drawer');
    render();
    main.scrollTop = k === 'library' ? mainTop : 0;
  }
  function library() {
    root.innerHTML = '';
    const select =
      '<select aria-label="记忆库视图" id="view">' +
      ['浏览', '日志', '反思', '冲突处置', '全文检索']
        .map((t) => '<option ' + (tab === t ? 'selected' : '') + '>' + t + '</option>')
        .join('') +
      '</select>';
    root.insertAdjacentHTML('afterbegin', select);
    $('#view').onchange = (e) => {
      tab = e.target.value;
      reading = false;
      filter = '';
      listTop = articleTop = 0;
      library();
      $('#filter')?.focus();
    };
    if (tab === '冲突处置') {
      root.insertAdjacentHTML(
        'beforeend',
        panel(
          line(
            '窄屏下是否自动收起导航',
            resolved ? '本次演示选择了「' + resolved + '」' : '两条示例偏好存在差异',
            resolved
              ? btn('resolve:', '撤销')
              : btn('resolve:自动收起', '自动收起') + btn('resolve:始终展开', '始终展开'),
          ),
        ),
      );
      return;
    }
    const search = tab === '全文检索';
    root.insertAdjacentHTML(
      'beforeend',
      `<div class="split ${reading ? 'reading' : ''}"><div class="panel list"><label class="filter">${icon('search')}<input type="search" id="filter" placeholder="${search ? '搜索全部笔记正文' : '筛选标题或路径'}"></label><div class="items"></div></div><section class="panel article"></section></div>`,
    );
    $('.list').prepend($('#view'));
    const q = $('#filter');
    q.value = search ? full : filter;
    q.oninput = () => {
      if (search) full = q.value;
      else filter = q.value;
      listTop = articleTop = 0;
      items();
    };
    items();
  }
  function items() {
    const q = $('#filter').value.trim().toLowerCase();
    const ids = docs
      .map((_, i) => i)
      .filter((i) => {
        const d = docs[i];
        return (
          (tab !== '日志' || d[1] === '每日日志') &&
          (tab !== '反思' || d[1] === '反思') &&
          (tab === '全文检索' ? d.flat() : [d[0], d[4]]).join(' ').toLowerCase().includes(q)
        );
      });
    if (!ids.includes(selected) && ids.length) {
      selected = ids[0];
      articleTop = 0;
    }
    if (!ids.length) {
      reading = false;
      $('.split').classList.remove('reading');
    }
    $('.items').innerHTML =
      `<small>${ids.length} 篇笔记</small>` +
      ids
        .map((i) => {
          const [title, type, date, sym] = docs[i];
          return btn(
            'doc:' + i,
            `<span class="symbol">${icon(sym)}</span><span class="grow"><b>${esc(title)}</b><em>${type} · ${date}</em></span>`,
            '',
            i === selected ? 'on' : '',
          );
        })
        .join('') +
      (!ids.length ? btn('clear', '清空筛选', 'close') : '');
    $('.items').scrollTop = listTop;
    if (!ids.length) {
      $('.article').innerHTML = '<p class="pad muted">没有匹配的笔记</p>';
      return;
    }
    const [title, type, date, , path, ...blocks] = docs[selected];
    $('.article').innerHTML =
      `<div class="hero">${art}${btn('back', '列表', 'back', 'back bare')}<span class="tag">${type}</span><h2>${esc(title)}</h2><div class="muted">${date} 更新</div></div><div class="prose">${blocks.map(([h, t]) => `<h3>${esc(h)}</h3><p>${esc(t)}</p>`).join('')}<div class="source muted">文件来源　${esc(path)}</div></div>`;
    $('.article').scrollTop = articleTop;
  }
  function settings() {
    root.innerHTML =
      panel(
        line('基础功能', '记忆库、接续、统计与维护始终可用。', '<span class="tag">内置</span>') +
          line(
            '本地模型',
            '模拟连接状态，模型可用时也不会自动添加入口。',
            '<span class="tag">在线 · 示例</span>',
          ),
      ) +
      `<h2 class="space">可选入口</h2><p class="muted">仅调整本页导航和工具栏，不会停用后台服务。刷新后恢复演示默认值。</p><div class="panel space">` +
      Object.keys(packs)
        .map((k) =>
          line(
            names[k],
            packs[k],
            btn(
              'toggle:' + k,
              '',
              '',
              'switch',
              `role="switch" aria-label="${names[k]}" aria-checked="${enabled.has(k)}"`,
            ),
          ),
        )
        .join('') +
      '</div><div class="row space">' +
      btn('library', '返回记忆库', 'library', 'primary') +
      btn('defaults', '恢复默认入口') +
      '</div>';
  }
  function overview() {
    const home = page === 'home';
    const hero = `<div class="hero">${art}<span class="tag">星河笔记</span><h2>${home ? '继续上次的工作' : '准备接续当前会话'}</h2><p>${home ? esc(docs[selected][0]) : '当前上下文已使用 62%'}</p><div class="row space">${home ? btn('doc:' + selected, '继续阅读', 'library', 'primary') + btn('handoff', '查看接续', 'handoff') : btn('preview', '预览交接材料', 'note', 'primary')}</div></div>`;
    root.innerHTML =
      panel(
        hero +
          (home
            ? line(
                '待处理的偏好差异',
                resolved ? '已选择' + resolved : '窄屏下是否收起导航',
                btn('conflict', '查看'),
              )
            : line('计划快照', '已完成阅读布局，下一步验证窄屏返回。', btn('doc:0', '打开项目约定'))),
      ) +
      `<h2 class="space">${home ? '最近笔记' : '交接来源'}</h2>` +
      panel(
        docs
          .slice(0, 3)
          .map((d, i) => line(esc(d[0]), d[1] + ' · ' + d[2], btn('doc:' + i, '打开', 'right')))
          .join(''),
      );
  }
  function graph() {
    const nodes = [
      ['星河笔记', '当前工作区', 'packs', 0],
      ['阅读布局', '窄屏阅读走查', 'library', 3],
      ['笔记来源', '整理笔记来源', 'note', 4],
      ['导航偏好', '默认展开的取舍', 'advanced', 5],
      ['设计规范', '关联工作区', 'skills'],
      ['资料归档', '关联工作区', 'storage'],
      ['项目评审', '首页交互评审', 'team', 2],
      ['写作习惯', '我的写作偏好', 'heart', 1],
    ];
    const pos = [
      [50, 48],
      [29, 24],
      [28, 74],
      [71, 25],
      [10, 47],
      [90, 49],
      [70, 75],
      [49, 88],
    ];
    const edges = [
      [0, 1],
      [0, 2],
      [0, 3],
      [0, 6],
      [0, 7],
      [1, 4],
      [2, 4],
      [3, 5],
      [6, 5],
    ];
    const visible = (i) => all || nodes[i][3] != null;
    if (!visible(graphNode)) graphNode = 0;
    const lines = edges
      .filter(([a, b]) => visible(b))
      .map(([a, b]) => {
        const [x, y] = pos[a],
          [u, v] = pos[b],
          lit = a === graphNode || b === graphNode;
        return `<path d="M${x} ${y} C${(x + u) / 2} ${y} ${(x + u) / 2} ${v} ${u} ${v}" fill="none" stroke="${lit ? 'var(--blue)' : 'var(--sub)'}" opacity="${lit ? 0.72 : 0.36}" stroke-width="${lit ? 2 : 1.5}" vector-effect="non-scaling-stroke" ${a ? 'stroke-dasharray="5 5"' : ''}/>`;
      })
      .join('');
    const buttons = nodes
      .map(([t, s, i], n) =>
        visible(n)
          ? btn(
              'node:' + n,
              `<span><strong>${t}</strong><small>${s}</small></span>`,
              i,
              (n === graphNode ? 'chosen ' : '') + (n === 0 ? 'hub' : ''),
              `aria-pressed="${n === graphNode}" style="left:${pos[n][0]}%;top:${pos[n][1]}%"`,
            )
          : '',
      )
      .join('');
    const [name, sub, , id] = nodes[graphNode];
    const intro =
      id == null ? '通过共享主题关联。当前演示只预览工作区，不加载外部笔记。' : docs[id][5][1];
    const viewport = $('.graph'),
      top = viewport?.scrollTop,
      left = viewport?.scrollLeft;
    root.innerHTML = panel(
      `<div class="bar graphTools"><select aria-label="查看范围" id="scope"><option value="all">全部工作区</option><option value="local">仅星河笔记</option></select><small class="wide">${all ? '3 个工作区' : '1 个工作区'} · 5 个主题</small><span class="grow"></span>${btn('minus', '−')}${btn('fit', Math.round(zoom * 100) + '% · 适应')}${btn('plus', '＋')}</div>
 <div class="graph"><div class="canvas" style="width:${zoom * 100}%;height:${zoom * 100}%">${art}<svg viewBox="0 0 100 100" preserveAspectRatio="none">${lines}</svg>${buttons}</div></div>` +
        line(
          name + '　<small>' + sub + '</small>',
          intro,
          id == null ? '' : btn('doc:' + id, '查看笔记', 'right', 'primary'),
        ),
    );
    const area = $('.graph');
    area.scrollLeft = left ?? (area.scrollWidth - area.clientWidth) / 2;
    area.scrollTop = top ?? 0;
    $('#scope').value = all ? 'all' : 'local';
    $('#scope').onchange = (e) => {
      all = e.target.value === 'all';
      graph();
    };
  }
  function modal(t, html) {
    dialog.innerHTML =
      `<div class="row"><h2 class="grow" id="heading">${t}</h2>${tool('close', '关闭', 'close')}</div>` +
      html;
    dialog.showModal();
  }
  function find() {
    modal(
      '查找功能',
      '<input autofocus type="search" id="find" placeholder="输入功能名，如关系图、备份"><div class="results"></div>',
    );
    const map = {
      graph: '关系图',
      storage: '备份 恢复 迁移',
      advanced: '设置 诊断',
      handoff: '交接 计划快照',
      library: '笔记',
    };
    const q = $('#find');
    q.oninput = () =>
      ($('.results').innerHTML =
        Object.keys(names)
          .filter((k) => (names[k] + (map[k] || '')).includes(q.value.trim()))
          .map((k) =>
            btn(
              k,
              names[k] +
                (k in packs && !enabled.has(k) ? '<span class="muted">未显示 · 去管理</span>' : ''),
              k,
              'bare',
            ),
          )
          .join('') || '<p class="muted">没有匹配的功能</p>');
    q.oninput();
    q.focus();
    q.onkeydown = (e) => {
      if (e.key === 'Enter') $('.results button')?.click();
    };
  }
  function openDoc(i) {
    if (page !== 'library' || tab === '冲突处置') {
      tab = '浏览';
      filter = '';
      listTop = 0;
    } else {
      remember();
      if (phone.matches && !reading) mainTop = main.scrollTop;
    }
    selected = i;
    reading = true;
    articleTop = 0;
    page = 'library';
    render();
    main.scrollTop = 0;
  }
  document.addEventListener('click', (ev) => {
    const trigger = ev.target.closest('[data-a]');
    if (!trigger) return;
    const [a, k] = trigger.dataset.a.split(':');
    if (a in names) {
      dialog.close();
      go(a);
      return;
    }
    switch (a) {
      case 'menu':
        if (narrow.matches) {
          document.body.classList.toggle('drawer');
          if (document.body.classList.contains('drawer')) $('nav button').focus();
        } else {
          compact = !compact;
          shell();
        }
        break;
      case 'theme':
        document.documentElement.classList.toggle('dark');
        break;
      case 'focus':
        focus = !focus;
        if (focus && page === 'library' && $('.article') && $('.items .on')) {
          reading = true;
          $('.split').classList.add('reading');
        }
        shell();
        trigger.title = focus ? '退出专注' : '专注查看';
        trigger.setAttribute('aria-label', trigger.title);
        break;
      case 'find':
        document.body.classList.remove('drawer');
        find();
        break;
      case 'return':
        go(page === 'packs' && (!(prior in packs) || enabled.has(prior)) ? prior : 'library');
        break;
      case 'toggle':
        enabled.has(k) ? enabled.delete(k) : enabled.add(k);
        shell();
        trigger.setAttribute('aria-checked', enabled.has(k));
        break;
      case 'defaults':
        enabled = new Set(defaults);
        render();
        break;
      case 'clear':
        $('#filter').value = '';
        $('#filter').oninput();
        break;
      case 'doc':
        openDoc(+k);
        break;
      case 'back':
        reading = false;
        $('.split').classList.remove('reading');
        main.scrollTop = mainTop;
        break;
      case 'resolve':
        resolved = k;
        library();
        break;
      case 'conflict':
        tab = '冲突处置';
        go('library');
        break;
      case 'append':
        modal(
          '追加笔记',
          '<p class="muted">仅保留在本次演示中，刷新后清除。</p><input id="title" autofocus placeholder="标题" maxlength="60"><textarea id="text" placeholder="笔记内容"></textarea>' +
            btn('save', '添加到记忆库', '', 'primary'),
        );
        break;
      case 'save': {
        const t = $('#title').value.trim(),
          s = $('#text').value.trim();
        if (!t || !s) {
          (!t ? $('#title') : $('#text')).focus();
          return;
        }
        docs.push([t, '项目笔记', '刚刚', 'note', '演示草稿', ['笔记内容', s]]);
        dialog.close();
        tab = '浏览';
        filter = '';
        openDoc(docs.length - 1);
        $('.items').scrollTop = $('.items').scrollHeight;
        break;
      }
      case 'close':
        dialog.close();
        break;
      case 'preview':
        modal(
          '交接材料预览',
          `<div class="prose"><h3>项目进展</h3>阅读布局已完成，待验证窄屏返回。<h3>下一步</h3>${docs[0].at(-1)[1]}<h3>引用文件</h3>${docs
            .slice(0, 3)
            .map((d) => d[4])
            .join(' · ')}</div>` + btn('resume', '模拟接续', '', 'primary'),
        );
        break;
      case 'resume':
        dialog.close();
        toast('已模拟接续，未发送到会话');
        break;
      case 'node':
        graphNode = +k;
        graph();
        break;
      case 'fit':
      case 'plus':
      case 'minus':
        zoom = a === 'fit' ? 1 : Math.min(2, Math.max(0.75, zoom + (a === 'plus' ? 0.25 : -0.25)));
        graph();
        break;
    }
  });
  document.addEventListener('keydown', (e) => {
    if (dialog.open) return;
    if (e.key === 'Escape') {
      if (document.body.classList.contains('drawer')) document.body.classList.remove('drawer');
      else if (focus) $('[data-a=focus]').click();
      else if (page === 'graph' || page === 'packs') $('[data-a=return]').click();
    }
    if (e.key === '/' && !e.target.matches('input,textarea,select')) {
      e.preventDefault();
      find();
    }
  });
  narrow.onchange = shell;
  document.documentElement.classList.toggle('dark', matchMedia('(prefers-color-scheme:dark)').matches);
  render();
})();
