(function app() {
  'use strict';
  const $ = (s) => document.querySelector(s),
    root = $('.body'),
    dialog = $('dialog'),
    main = $('main'),
    narrow = matchMedia('(max-width:980px)'),
    phone = matchMedia('(max-width:760px)');
  const paths = {
    unpin: 'M3 3l18 18M10 3h5l-1 6 4 4M9 9l-3 4v2h9M12 15v6',
    pin: 'M9 3h6l-1 6 4 4v2H6v-2l4-4zM12 15v6',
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
    inbox: 'M4 5h16v14H4zM4 8h16M8 5v3m8-3v3M8 12h8m-8 4h5',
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
    home: '工作总览', library: '记忆管理', handoff: '会话接续', calendar: '日程管理',
    skills: '技能管理', recall: '记忆回顾', team: '团队协作', storage: '存储维护', graph: '工作区关系',
  };
  const aliases = {
    home: '工作台 首页 概览', library: '记忆库 笔记 正文 全文 记忆浏览', inbox: '记忆收件箱 变化通知 新记忆 待处理',
    handoff: '交接 计划快照 继续会话', calendar: '日历 待办 任务',
    skills: '技能包', recall: '唤起回顾 召回 反馈', team: '成员 权限',
    storage: '统计与维护 统计维护 备份 清理 缓存', graph: '关系图 记忆之间的联系 图谱',
  };
  const packs = {
    graph: '在记忆管理中查看跨工作区的主题联系',
    calendar: '查看日程，勾选已完成的任务',
    skills: '选择当前工作区使用的技能',
    recall: '核对被唤起的内容是否有帮助',
    team: '查看协作成员与各自权限',
  };
  const memoryInbox = [
    { id: 'in-1', kind: 'new', title: '新增一条项目笔记', detail: '从「星河笔记」中提取了 2 条可复用约定。', time: '刚刚', target: 'library', tone: 'blue' },
    { id: 'in-2', kind: 'review', title: '有 1 条偏好冲突待处理', detail: '「窄屏下是否收起导航」存在两种相反记录。', time: '12 分钟前', target: 'library', tone: 'amber' },
    { id: 'in-3', kind: 'recall', title: '一次唤回反馈已完成', detail: '模型使用了「项目约定」作为参考，等待你的评价。', time: '今天 10:42', target: 'recall', tone: 'green' },
    { id: 'in-4', kind: 'archive', title: '一条旧日志已归档', detail: '原文仍保留，可从存储与维护中恢复。', time: '昨天', target: 'storage', tone: 'gray' },
  ];
  let inboxRead = new Set();
  const defaults = ['graph', 'calendar', 'skills', 'recall'];
  const defaultNav = ['home','library','handoff','recall','skills','storage','graph','calendar','team'];
  const defaultVisible = ['recall','skills'];
  let navVisible = new Set(defaultVisible);
  const available = k => !(k in packs) || enabled.has(k);
  let navOrder = [...defaultNav], packOrder = Object.keys(packs);
  let enabled = new Set(defaults);
  const hidden = new Set(),
    policy = { confirm: true, delivery: '明确要求时' };
  const shown = (k) => !hidden.has(k) && (!(k in packs) || enabled.has(k));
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
  const savedFilters = new Map();
  let page = 'home',
    selected = 0,
    tab = '全部',
    filter = '',
    pinned = false,
    focus = false,
    reading = false,
    listTop = 0,
    articleTop = 0,
    zoom = 1,
    all = true,
    graphNode = 0,
    graphOrigin = 'library',
    resolved = '',
    timer,
    mainTop = 0;
  const art = `<svg class="art" aria-hidden="true" viewBox="0 0 520 180" preserveAspectRatio="xMaxYMax slice"><defs><linearGradient id="ridge" x2="0" y2="1"><stop stop-color="#8ab9fc"/><stop offset="1" stop-color="#e0eeff"/></linearGradient></defs><circle cx="386" cy="65" r="35" fill="#fff" opacity=".94"/><path fill="#d8e8ff" d="M0 160L110 80 160 99 218 54 234 62 259 49 358 112 455 49 520 82V180H0Z"/><path fill="url(#ridge)" d="M0 150L118 91 186 134 306 58 318 70 328 69 398 121 520 69V180H0Z"/><path fill="#fff" opacity=".8" d="M263 86L306 58 318 70 328 69 355 89 330 78 322 82 302 68 292 79 290 74Z"/><path fill="#75a8f4" opacity=".63" d="M0 162Q126 92 265 145T520 82V180H0Z"/><path fill="#508bea" opacity=".55" d="M142 180Q247 132 325 153T520 113V180Z"/><path fill="#eff7ff" d="M0 172L225 158 360 165 281 170 421 180H0Z"/><path d="M322 31l6 3 6-5m-27 15 4 2 5-4m42-22 4 2 5-4" fill="none" stroke="#668ac8" stroke-width="1.5"/></svg>`;
  function clearNotice() {
    dialog.onclose = null;
    clearTimeout(timer);
    $('.msg').replaceChildren();
  }
  function toast(text, undo, openKey) {
    clearNotice();
    const notice = $('.msg');
    notice.append(document.createTextNode(text));
    function action(label, run) {
      const b = document.createElement('button');
      b.textContent = label;
      b.onclick = () => { b.remove(); run(); };
      notice.append(b);
    }
    if (openKey) action('打开' + names[openKey], () => {
      go(openKey);
      schedule();
    });
    if (undo) action('撤销', () => { undo(); toast('已撤销本次更改'); });
    const expire = () => {
      if (notice.matches(':hover, :focus-within')) timer = setTimeout(expire, 1000);
      else clearNotice();
    };
    function schedule() {
      clearTimeout(timer);
      timer = setTimeout(expire, undo ? 9000 : 2600);
    }
    schedule();
    dialog.onclose = () => {
      if (!dialog.open && notice.hasChildNodes()) schedule();
    };
  }
  function shell() {
    const pop = !narrow.matches;
    const overlay = narrow.matches || !pinned;
    document.body.classList.toggle('floating', pop);
    document.body.classList.toggle('overlay', overlay);
    document.body.classList.toggle('focus', focus);
    document.body.dataset.page = page;
    if (!overlay || focus) document.body.classList.remove('drawer');
    const pinLabel = pinned ? '取消固定' : '固定侧栏';
    const pinButton = narrow.matches ? '' : btn(
      'pin', '', pinned ? 'unpin' : 'pin', 'bare pinToggle',
      'title="' + pinLabel + '" aria-label="' + pinLabel + '" aria-pressed="' + pinned + '"',
    );
    $('#top').innerHTML =
      `<button class="brand bare" data-a="home" title="返回工作总览"><span class="logo">${icon('packs')}</span>Auto Memory</button>` +
      btn('menu', '', 'menu', 'bare navToggle', 'aria-controls="navigation" aria-label="展开导航"') +
      pinButton + '<span class="tag">离线演示</span><div class="grow"></div>' +
      tool('inbox', '记忆收件箱', 'inbox') +
      tool('find', '查找功能', 'search') +
      tool('theme', '切换明暗', 'theme') +
      btn('packs', 'DSH 设置', 'advanced', 'bare hostBtn', 'aria-label="DSH 设置 · 自动记忆"');
    const nav = (keys) =>
      keys
        .map((k) =>
          btn(
            k,
            `<span>${names[k]}</span>`,
            k,
            k === page || (page === 'graph' && !entries.includes('graph') && k === 'library') ? 'on' : '',
            `title="${names[k]}" aria-label="${names[k]}"`,
          ),
        )
        .join('');
    const entries = navOrder.filter(k => available(k) && (!(k in packs) || navVisible.has(k)));
    $('aside').innerHTML =
      (narrow.matches ? tool('menu', '收起导航', 'close') : '') +
      '<nav id="navigation">' + nav(entries) + '</nav><div class="navPrefs">' +
      btn('orderNav', '编辑导航', 'advanced', 'bare') + '</div>';
    syncMenu();
  }
  function syncMenu() {
    const open = !document.body.classList.contains('overlay') || document.body.classList.contains('drawer');
    const menu = $('#top [data-a=menu]');
    menu.setAttribute('aria-expanded', String(open));
    menu.setAttribute('aria-label', open ? '收起导航' : '展开导航');
    menu.title = open ? '收起导航' : '展开导航';
  }
  function remember() {
    if ($('.items')) listTop = $('.items').scrollTop;
    if ($('.article') && (!phone.matches || reading)) articleTop = $('.article').scrollTop;
  }
  function render() {
    shell();
    const lib = page === 'library';
    $('header').innerHTML =
      (page === 'graph' || page === 'calendar' || page === 'team'
        ? tool('return', '返回', 'back')
        : '') +
      (lib ? btn('back', '列表', 'back', 'back bare') : '') +
      `<h1 class="grow">${names[page]}</h1>` +
      (page === 'home' ? btn('customize', '自定义显示', 'advanced', 'bare') : '') +
      (lib ? btn('conflict', resolved ? '已处理' : '冲突 1', '', 'issue') : '') +
      (lib && enabled.has('graph') ? btn('graph', names.graph, 'graph') : '') +
      (lib ? btn('append', '追加笔记', 'add', 'primary') : '') +
      (lib || page === 'graph' ? tool('focus', focus ? '退出专注' : '专注查看', 'focus') : '');
    root.innerHTML = '';
    if (lib) library();
    else if (page === 'graph') graph();
    else if (page === 'home' || page === 'handoff') overview();
    else if (page === 'storage') {
      root.innerHTML =
        '<div class="management"><section><h2>统计</h2><div id="stats"></div></section><section><h2>存储与维护</h2><div id="storage"></div></section></div>';
      window.extras('stats', $('#stats'));
      window.extras('storage', $('#storage'));
    } else window.extras(page, root);
  }
  function inbox() {
    const unread = memoryInbox.filter(x => !inboxRead.has(x.id)).length;
    const rows = memoryInbox.map(x => {
      const seen = inboxRead.has(x.id);
      return `<button class="inboxItem ${seen ? 'seen' : ''}" data-a="inboxOpen:${x.id}">
        <span class="inboxDot ${x.tone}" aria-hidden="true"></span><span class="grow"><strong>${esc(x.title)}</strong><small>${esc(x.detail)}</small></span><time>${esc(x.time)}</time>
      </button>`;
    }).join('');
    modal('记忆收件箱', `<div class="inboxIntro"><strong>${unread ? unread + ' 条变化等待处理' : '没有新的变化'}</strong><span class="muted">这里展示记忆系统产生的变化，不承载完整管理功能。</span></div>
      <div class="inboxList">${rows}</div><div class="inboxFoot"><span class="muted">需要深入查看时，会跳转到记忆页的对应入口。</span>${btn('inboxReadAll', '全部标为已读')}</div>`);
  }
  function go(k) {
    remember();
    if (k in packs && !enabled.has(k)) return;
    if (k === 'graph' && page !== 'graph') graphOrigin = page === 'home' ? 'home' : 'library';

    if (page === 'library' && k !== 'library') mainTop = main.scrollTop;
    page = k;
    if (k !== 'graph' && k !== 'library') focus = false;
    document.body.classList.remove('drawer');
    render();
    main.scrollTop = k === 'library' ? mainTop : 0;
  }
  function library() {
    const filters = ['全部', '日志', '反思']
      .map((t) => btn('type:' + t, t, '', '', `aria-pressed="${tab === t}"`))
      .join('');
    root.innerHTML = `<div class="split ${reading ? 'reading' : ''}"><div class="panel list">
 <label class="filter">${icon('search')}<input type="search" id="filter" aria-label="搜索标题、正文或路径" placeholder="搜索标题、正文或路径"></label>
 <div class="types" role="group" aria-label="按内容筛选">${filters}</div>
 <div class="items"></div></div><section class="panel article"></section></div>`;
    const q = $('#filter');
    q.value = filter;
    q.oninput = () => {
      filter = q.value;
      listTop = articleTop = 0;
      items();
    };
    items();
  }
  function items() {
    const q = filter.trim().toLowerCase();
    const ids = docs
      .map((_, i) => i)
      .filter((i) => {
        const d = docs[i];
        return (
          (tab === '全部' || d[1] === (tab === '日志' ? '每日日志' : tab)) &&
          [d[0], d[4], ...d.slice(5).flat()].some((t) => t.toLowerCase().includes(q))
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
    const mark = (t) => {
      const i = t.toLowerCase().indexOf(q);
      return !q || i < 0
        ? esc(t)
        : esc(t.slice(0, i)) +
            '<mark>' +
            esc(t.slice(i, i + q.length)) +
            '</mark>' +
            esc(t.slice(i + q.length));
    };
    $('.items').innerHTML =
      ids
        .map((i) => {
          const [title, type, date, sym, path, ...blocks] = docs[i];
          const match =
            q &&
            !title.toLowerCase().includes(q) &&
            [path, ...blocks.flat()].find((t) => t.toLowerCase().includes(q));
          let desc = type + ' · ' + date;
          if (match) {
            const start = Math.max(0, match.toLowerCase().indexOf(q) - 5);
            desc =
              (start ? '…' : '') +
              mark(match.slice(start, start + q.length + 10)) +
              (match.length > start + q.length + 10 ? '…' : '');
          }
          return btn(
            'doc:' + i,
            `<span class="symbol">${icon(sym)}</span><span class="grow"><b>${mark(title)}</b><em>${desc}</em></span>`,
            '',
            i === selected ? 'on' : '',
            `aria-pressed="${i === selected}"`,
          );
        })
        .join('') || '<p class="pad muted">没有匹配的笔记</p>' + btn('clear', '清空搜索和筛选', 'close');
    $('.items').scrollTop = listTop;
    $('header [data-a=focus]').disabled = !ids.length;
    if (!ids.length) {
      $('.article').innerHTML = '<p class="pad muted">试试其他关键词，或选择全部。</p>';
      return;
    }
    const [title, type, date, , path, ...blocks] = docs[selected];
    $('.article').innerHTML =
      `<div class="hero">${art}<span class="tag">${type}</span><h2>${mark(title)}</h2><div class="muted">${date} 更新</div></div><div class="prose">${blocks.map(([h, t]) => `<h3>${mark(h)}</h3><p>${mark(t)}</p>`).join('')}<div class="source muted">文件来源　${mark(path)}</div></div>`;
    $('.article').scrollTop = articleTop;
  }
  function conflict() {
    modal(
      '偏好冲突',
      `<p class="space">窗口变窄时，如何显示导航？</p><p class="muted">两条示例偏好不一致。选择只影响本次演示记录。</p>` +
        `<div class="choices">${['自动收起', '始终展开'].map((v, i) => btn('resolve:' + v, `<span><strong>${v}</strong><small>${i ? '用户偏好 · MEMORY.md' : '项目约定 · PROJECT.md'}</small></span>`, '', resolved === v ? 'chosen' : '', `aria-pressed="${v === resolved}"`)).join('')}</div>` +
        (resolved ? btn('resolve:', '撤销选择', 'back') : ''),
    );
  }
  function settings(target) {
    const rows = packOrder
      .map((k) =>
        line(
          names[k],
          packs[k],
          moves(k) + btn(
            'toggle:' + k,
            '',
            '',
            'switch',
            `role="switch" aria-label="${names[k]}" aria-checked="${enabled.has(k)}"`,
          ),
        ),
      )
      .join('');
    modal(
      'DSH 设置',
      `<div class="host"><div class="hostRail"><small>插件设置</small><strong>${icon('advanced')} 自动记忆</strong></div><div class="hostContent"><h2>自动记忆</h2><p class="muted">模拟宿主设置 · 仅在本次演示生效</p>
 ${panel(line('基础功能', '记忆管理、会话接续、存储维护', '<span class="tag">内置</span>') + line('本地模型', '在线不代表已启用功能包', '<span class="tag">在线 · 示例</span>'))}
 <h3>功能包</h3><p class="muted">箭头调整清单与功能查找顺序。开关决定功能是否可用，启用后可在「编辑导航」选择显示。</p>${panel(rows)}
 <h3>记录与投递</h3>${panel(line('写入前确认', '正式写入前提示核对', btn('policy', '', '', 'switch', `role="switch" aria-label="写入前确认" aria-checked="${policy.confirm}"`)) + line('投递时机', '何时向模型提供记忆', `<select id="delivery" aria-label="投递时机">${['仅观察', '明确要求时', '主动提供'].map((t) => `<option ${t === policy.delivery ? 'selected' : ''}>${t}</option>`).join('')}</select>`))}
 </div></div><footer class="hostActions">${btn('close', '取消')}${btn('apply', '保存设置', '', 'primary')}</footer>`,
    );
    $('#delivery').value = policy.delivery;
    updateMoves();
    if (target) {
      const toggle = $('[data-a="toggle:' + target + '"]');
      toggle.closest('.line').classList.add('located');
      toggle.focus({preventScroll:true});
      toggle.scrollIntoView({block:'center'});
    }
  }
  function moves(k) {
    return '<div class="moves">' + ['up','down'].map((dir,i) =>
      btn(dir, i ? '↓' : '↑', '', 'bare', 'aria-label="' + (i ? '下移' : '上移') + names[k] + '"')).join('') + '</div>';
  }
  function updateMoves() {
    const rows = [...dialog.querySelectorAll('.moves')];
    rows.forEach((row,i) => {
      row.firstElementChild.disabled = i === 0;
      row.lastElementChild.disabled = i === rows.length - 1;
    });
  }
  function orderNav() {
    modal('编辑导航', '<p class="muted">上下移动调整顺序。勾选要显示的功能包，隐藏后仍可搜索。</p>' +
      panel(navOrder.filter(available).map(k => line(names[k], '',
        '<span data-key="' + k + '"></span>' + moves(k) +
        (k in packs ? btn('navShow', '', '', 'switch', 'role="switch" aria-label="在导航显示' + names[k] + '" aria-checked="' + navVisible.has(k) + '"') : '<small class="baseLabel">内置</small>'))).join('')) +
      '<div class="hostActions">' + btn('resetNav','恢复默认') + btn('close','取消') + btn('saveNav','保存导航','','primary') + '</div>');
    updateMoves();
  }
  let previousView;
  function finishView() {
    if (!previousView) return;
    const {hiddenBefore, cyber} = previousView;
    previousView = null;
    const theme = document.documentElement.classList;
    if (cyber === theme.contains('cyber') && hiddenBefore.size === hidden.size &&
        [...hidden].every(key => hiddenBefore.has(key))) return;
    toast('已更新工作总览显示', () => {
      hidden.clear();
      hiddenBefore.forEach(key => hidden.add(key));
      theme.toggle('cyber', cyber);
      if (page === 'home') overview();
    });
  }
  dialog.addEventListener('cancel', finishView);
  function customize() {
    previousView = {hiddenBefore: new Set(hidden), cyber: document.documentElement.classList.contains('cyber')};
    const options = ['graph', 'calendar', 'recall', 'skills', 'team', 'storage'].filter(
      (k) => !(k in packs) || enabled.has(k),
    );
    modal(
      '自定义显示',
      line('赛博朋克', '可选皮肤，关闭后恢复原主题', btn('skin','','','switch',`role="switch" aria-label="赛博朋克" aria-checked="${document.documentElement.classList.contains('cyber')}"`)) +
      `<p class="muted space">仅调整工作总览。隐藏的功能仍可用「查找功能」打开。</p><div class="space">${options.map((k) => line(names[k], '', btn('show:' + k, '', '', 'switch', `role="switch" aria-label="${names[k]}" aria-checked="${!hidden.has(k)}"`))).join('')}</div>
 <div class="row space">${btn('resetView', '恢复默认显示')}${btn('close', '完成', '', 'primary')}</div>`,
    );
  }
  function overview() {
    if (page === 'handoff') {
      root.innerHTML =
        panel(
          `<div class="hero">${art}<span class="tag">星河笔记</span><h2>交接材料</h2><p>当前上下文已使用 62% · 仅演示，不发送到会话</p></div>` +
            line('项目进展', '已完成阅读布局，待验证窄屏返回。') +
            line('下一步', docs[0].at(-1)[1], btn('resume', '模拟接续', 'handoff', 'primary')),
        ) +
        `<h2 class="space">交接来源</h2>` +
        panel(
          docs
            .slice(0, 3)
            .map((d, i) => line(esc(d[0]), d[4], btn('doc:' + i, '打开', 'right')))
            .join(''),
        );
      return;
    }
    const summary = window.workSummary();
    const title = (t, k) =>
      `<div class="dashTitle"><h2>${t}</h2>${k ? btn(k, names[k], 'right', 'bare') : ''}</div>`;
    const shortcuts = [
      ['recall', summary.recall],
      ['skills', summary.skills],
      ['team', summary.team],
      ['storage', summary.storage],
    ]
      .filter(([k]) => shown(k))
      .map(([k, t]) =>
        btn(
          k,
          `<span class="grow">${names[k]}</span><small>${t}</small>${icon('right')}`,
          k,
          'shortcut',
        ),
      )
      .join('');
    root.innerHTML = `<div class="dash"><div>
 ${panel(`<div class="hero">${art}<span class="tag">上次阅读</span><h2>${esc(docs[selected][0])}</h2><div class="row space">${btn('continue', '继续阅读', 'library', 'primary')}${btn('library', names.library)}${btn('append', '追加笔记', 'add')}</div></div>` + line('会话接续', '上下文已使用 62% · 有交接材料', btn('handoff', '查看接续', 'handoff')))}
 ${
   shown('graph')
     ? title('记忆之间的联系', 'graph') + '<div id="overviewGraph"></div>'
     : title('最近笔记', 'library') +
       panel(
         docs
           .slice(0, 3)
           .map((d, i) => line(esc(d[0]), d[1], btn('doc:' + i, '打开')))
           .join(''),
       )
 }
 </div><div>${title('待处理')}${panel(line(resolved ? '偏好冲突已处理' : '1 条偏好冲突', resolved || '窄屏下是否收起导航', btn('conflict', resolved ? '更改' : '处理')))}
 ${shown('calendar') ? title('今日日程') + '<div id="agenda"></div>' : ''}
 ${shortcuts ? title('工作区概况') + panel(shortcuts) : ''}
 </div></div>`;
    if ($('#agenda')) window.extras('calendar', $('#agenda'));
    if ($('#overviewGraph')) graph();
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
    ($('#overviewGraph') || root).innerHTML = panel(
      `<div class="bar graphTools"><select aria-label="查看范围" id="scope"><option value="all">全部工作区</option><option value="local">仅星河笔记</option></select><small class="wide">${all ? '3 个工作区' : '1 个工作区'} · 5 个主题</small><span class="grow"></span>${btn('minus', '−')}${btn('fit', Math.round(zoom * 100) + '% · 适应')}${btn('plus', '＋')}</div>
 <div class="graph"><div class="canvas" style="width:${zoom * 100}%;height:${zoom * 100}%">${art}<svg viewBox="0 0 100 100" preserveAspectRatio="none">${lines}</svg>${buttons}</div></div>` +
        line(
          name + '　<small>' + sub + '</small>',
          intro,
          id == null ? '' : btn('doc:' + id, '查看笔记', 'right', 'primary'),
        ),
    );
    const area = $('.graph');
    if ($('#overviewGraph')) area.parentNode.insertBefore(area.nextElementSibling, area);
    area.scrollLeft = left ?? (area.scrollWidth - area.clientWidth) / 2;
    area.scrollTop = top ?? 0;
    $('#scope').value = all ? 'all' : 'local';
    $('#scope').onchange = (e) => {
      all = e.target.value === 'all';
      graph();
    };
  }
  function modal(t, html) {
    clearTimeout(timer);
    dialog.scrollTop = 0;
    dialog.innerHTML =
      `<div class="row"><h2 class="grow" id="heading">${t}</h2>${tool('close', '关闭', 'close')}</div>` +
      html;
    dialog.showModal();
  }
  function find() {
    modal(
      '查找功能',
      '<input autofocus type="search" id="find" aria-label="搜索功能或操作" placeholder="搜索功能或操作，如记忆库、备份、编辑导航"><div class="results"></div>',
    );
    const commands = [
      ['orderNav','编辑导航','导航排序 侧栏 入口','menu'],
      ['customize','自定义显示','首页显示 皮肤 主题 赛博朋克','advanced'],
      ['packs','DSH 设置','自动记忆 功能包 模型 投递 写入','packs'],
      ['append','追加笔记','新建笔记 添加笔记','add'],
      ['jump:日志','日志','每日日志','library'],
      ['jump:反思','反思','反思记录','library'],
      ['jump:冲突处置','偏好冲突','冲突处置 纠偏','library'],
    ];
    const q = $('#find');
    q.oninput = () => {
      const query = q.value.trim().toLowerCase();
      const matches = (...terms) => terms.some(term => term.toLowerCase().includes(query));
      const pages = ['home','library','handoff', ...packOrder,'storage']
        .filter(k => matches(names[k], aliases[k]));
      const hint = t => t ? '<span class="muted">' + t + '</span>' : '';
      const buttons = pages.filter(available).map(k => {
        const status = [];
        if (hidden.has(k)) status.push('首页已隐藏');
        if (k in packs && !navVisible.has(k)) status.push('未加入导航');
        return btn(k, names[k] + hint(status.join(' · ')), k, 'bare');
      });
      for (const [key,label,terms,glyph] of commands) {
        if (query && matches(label,terms)) buttons.push(btn(key, label, glyph, 'bare'));
      }
      if (query) for (const k of pages.filter(k => !available(k))) {
        buttons.push(btn('locate:' + k, names[k] + hint('未启用 · 前往设置'), k, 'bare'));
      }
      $('.results').innerHTML = buttons.join('') ||
        '<p class="muted">未找到功能。试试「备份」或「导航」。查笔记正文请打开记忆管理。</p>' +
        btn('library', names.library, 'library', 'bare');
      $('.results').scrollTop = 0;
    };
    q.oninput();
    q.focus();
    q.onkeydown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        dialog.close();
      }
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        if (!$('.results p')) $('.results button')?.click();
      }
    };
  }
  function openDoc(i) {
    if (page !== 'library') {
      tab = '全部';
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
    if (trigger.closest('.results')) dialog.close();
    if (a in names) {
      if (a === 'library') reading = false;
      dialog.close();
      go(a);
      return;
    }
    switch (a) {
      case 'up':
      case 'down': {
        const row = trigger.closest('.line');
        if (a === 'up') row.previousElementSibling.before(row);
        else row.nextElementSibling.after(row);
        updateMoves();
        (trigger.disabled ? row.querySelector('.moves button:enabled') : trigger)?.focus();
        break;
      }
      case 'orderNav':
        orderNav();
        break;
      case 'resetNav':
      case 'saveNav': {
        const beforeOrder = navOrder;
        const beforeVisible = new Set(navVisible);
        const keys = [...dialog.querySelectorAll('[data-key]')].map(el => el.dataset.key);
        if (a === 'resetNav') navVisible = new Set(defaultVisible);
        else for (const key of dialog.querySelectorAll('[data-key]')) {
          const toggle = key.parentElement.querySelector('[data-a=navShow]');
          if (toggle) navVisible[toggle.getAttribute('aria-checked') === 'true' ? 'add' : 'delete'](key.dataset.key);
        }
        navOrder = a === 'resetNav' ? [...defaultNav] : navOrder.map(k => available(k) ? keys.shift() : k);
        dialog.close();
        shell();
        toast(a === 'resetNav' ? '已恢复默认导航' : '已保存导航', () => {
          navOrder = beforeOrder;
          navVisible = beforeVisible;
          shell();
        });
        break;
      }
      case 'jump':
        dialog.close();
        if (k === '冲突处置') {
          conflict();
          break;
        }
        tab = k;
        filter = '';
        reading = false;
        listTop = articleTop = 0;
        go('library');
        break;
      case 'menu':
        if (document.body.classList.contains('overlay')) {
          document.body.classList.toggle('drawer');
          syncMenu();
          if (document.body.classList.contains('drawer')) $('nav button').focus({preventScroll:true});
        } else {
          pinned = false;
          shell();
        }
        break;
      case 'pin':
        pinned = !pinned;
        shell();
        ($('#top [data-a=pin]') || $('#top [data-a=menu]')).focus({ preventScroll: true });
        break;
      case 'skin':
        document.documentElement.classList.toggle('cyber');
        trigger.setAttribute('aria-checked', document.documentElement.classList.contains('cyber'));
        break;
      case 'theme':
        document.documentElement.classList.remove('cyber');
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
        syncMenu();
        find();
        break;
      case 'inbox':
        inbox();
        break;
      case 'inboxOpen': {
        const item = memoryInbox.find(x => x.id === k);
        if (!item) break;
        inboxRead.add(item.id);
        dialog.close();
        go(item.target);
        toast('已打开：' + item.title);
        break;
      }
      case 'inboxReadAll':
        memoryInbox.forEach(x => inboxRead.add(x.id));
        inbox();
        break;
      case 'return':
        go(page === 'graph' ? graphOrigin : 'home');
        break;
      case 'locate':
        settings(k);
        break;
      case 'packs':
        settings();
        break;
      case 'customize':
        if (page !== 'home') go('home');
        customize();
        break;
      case 'show':
        if (hidden.has(k)) hidden.delete(k);
        else hidden.add(k);
        trigger.setAttribute('aria-checked', !hidden.has(k));
        trigger.closest('.line').querySelector('.muted').textContent = hidden.has(k) ? '已从首页隐藏，仍可搜索' : '已在首页显示';
        overview();
        break;
      case 'resetView':
        hidden.clear();
        document.documentElement.classList.remove('cyber');
        overview();
        dialog.close();
        finishView();
        break;
      case 'navShow':
      case 'toggle':
      case 'policy':
        trigger.setAttribute('aria-checked', trigger.getAttribute('aria-checked') !== 'true');
        if (a === 'toggle') {
          const on = trigger.getAttribute('aria-checked') === 'true';
          trigger.closest('.line').querySelector('.muted').textContent = on === enabled.has(k)
            ? packs[k] : (on ? '保存后启用' : '保存后停用') + ' · ' + packs[k];
        }
        break;
      case 'apply': {
        const previous = {enabled, packOrder, policy: {...policy}};
        const next = new Set(
          [...dialog.querySelectorAll('[data-a^="toggle:"][aria-checked=true]')].map(
            (b) => b.dataset.a.split(':')[1],
          ),
        );
        // Changing availability must not rewrite the user's dashboard selection.
        packOrder = [...dialog.querySelectorAll('[data-a^="toggle:"]')].map(b => b.dataset.a.split(':')[1]);
        const added = [...next].filter(key => !enabled.has(key));
        const removed = [...enabled].filter(key => !next.has(key));
        enabled = next;
        policy.confirm = $('[data-a=policy]').getAttribute('aria-checked') === 'true';
        policy.delivery = $('#delivery').value;
        dialog.close();
        if (page in packs && !enabled.has(page)) go('home');
        else {
          remember();
          render();
        }
        const changes = [];
        if (added.length) changes.push('已启用' + added.map(key => names[key]).join('、'));
        if (removed.length) changes.push('已停用' + removed.map(key => names[key]).join('、'));
        toast(changes.join('，') || '已保存本次演示设置', () => {
          enabled = previous.enabled;
          packOrder = previous.packOrder;
          Object.assign(policy, previous.policy);
          if (!available(page)) go('home');
          else { remember(); render(); }
        }, added[0]);
        break;
      }
      case 'clear':
      case 'type':
        if (a === 'clear') savedFilters.clear();
        else savedFilters.set(tab, filter);
        tab = k || '全部';
        filter = savedFilters.get(tab) || '';
        reading = false;
        listTop = articleTop = 0;
        library();
        break;
      case 'continue':
        reading = true;
        go('library');
        break;
      case 'doc':
        openDoc(+k);
        break;
      case 'back':
        if (focus) {
          focus = false;
          shell();
          $('header [data-a=focus]').title = '专注查看';
          $('header [data-a=focus]').setAttribute('aria-label', '专注查看');
        }
        reading = false;
        $('.split').classList.remove('reading');
        main.scrollTop = mainTop;
        break;
      case 'resolve':
        resolved = k;
        dialog.close();
        document
          .querySelectorAll('[data-a=conflict]')
          .forEach((b) => (b.textContent = resolved ? '已处理' : '冲突 1'));
        if (page === 'home') overview();
        toast(resolved ? '已选择' + resolved : '已撤销');
        break;
      case 'conflict':
        conflict();
        break;
      case 'append':
        modal(
          '追加笔记',
          '<p class="muted">仅保留在本次演示中，刷新后清除。</p><input id="title" autofocus placeholder="标题" maxlength="60"><textarea id="text" placeholder="笔记内容"></textarea>' +
            '<div role="alert" id="noteError"></div>' + btn('save', '保存笔记', '', 'primary'),
        );
        break;
      case 'save': {
        const t = $('#title').value.trim(),
          s = $('#text').value.trim();
        if (!t || !s) {
          $('#noteError').textContent = !t ? '请填写笔记标题' : '请填写笔记内容';
          (!t ? $('#title') : $('#text')).focus();
          return;
        }
        docs.push([t, '项目笔记', '刚刚', 'note', '演示草稿', ['笔记内容', s]]);
        dialog.close();
        tab = '全部';
        filter = '';
        openDoc(docs.length - 1);
        $('.items').scrollTop = $('.items').scrollHeight;
        toast('笔记已保存到本次演示，刷新后清除');
        break;
      }
      case 'close':
        dialog.close();
        finishView();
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
      if (document.body.classList.contains('drawer')) {
        document.body.classList.remove('drawer');
        syncMenu();
        $('#top [data-a=menu]').focus();
      }
      else if (focus) $('[data-a=focus]').click();
      else if (phone.matches && page === 'library' && reading) $('[data-a=back]').click();
      else if (page === 'graph' || page === 'team' || page === 'calendar') $('[data-a=return]').click();
    }
    if (e.key === '/' && !e.target.matches('input,textarea,select')) {
      e.preventDefault();
      document.body.classList.remove('drawer');
      syncMenu();
      find();
    }
  });
  document.addEventListener('click', e => {
    if (document.body.matches('.floating.drawer') && !e.target.closest('aside,dialog,[data-a=menu]')) {
      document.body.classList.remove('drawer');
      syncMenu();
    }
  }, true);
  narrow.onchange = shell;
  document.documentElement.classList.toggle('dark', matchMedia('(prefers-color-scheme:dark)').matches);
  render();
})();
