    // One record per destination. Host tab aliases are independent of visual order.
    function createIter5Routes(entries) {
      var byId = Object.create(null), byTab = Object.create(null), groups = new Map()
      entries.forEach(function (entry) {
        if (byId[entry.id] || typeof entry.component !== 'function') throw Error('Invalid memory page: ' + entry.id)
        byId[entry.id] = entry
        ;[entry.tab].concat(entry.aliases || []).forEach(function (tab) {
          if (byTab[tab]) throw Error('Duplicate memory tab: ' + tab)
          byTab[tab] = entry
        })
        if (!groups.has(entry.group)) groups.set(entry.group, [])
        groups.get(entry.group).push(entry)
      })
      return {
        entries: entries, byId: byId, groups: Array.from(groups.values()),
        fromTab: function (tab) { return (byTab[tab] || byId.home).id }
      }
    }
    var iter5Routes = createIter5Routes([
      { id: 'home', tab: 'overview', group: 'work', required: true, component: Iter5Home,
        zh: '工作总览', hint: '继续阅读 · 待处理', hintEn: 'Recent · Tasks', en: 'Workbench', hue: 'blue', description: '查看最近记录、今日日程与当前会话，继续手头的工作。' },
      { id: 'library', requires: 'catalog', tab: 'logs', aliases: ['notes', 'reflections', 'search'], group: 'work', required: true, component: Iter5Memory,
        zh: '记忆库', hint: '笔记 · 日志 · 反思', hintEn: 'Notes · Logs', en: 'Memory', hue: 'indigo', description: '集中查看用户偏好、项目笔记、每日日志与反思记录。' },
      { id: 'handoff', requires: 'handoff', tab: 'plan', aliases: ['connect'], group: 'work', required: true, component: Iter5Continue,
        zh: '会话接续', hint: '计划 · 交接来源', hintEn: 'Plans · Sources', en: 'Continue', hue: 'cyan', description: '让当前的目标、进度与经验，在下一段会话中继续。' },
      { id: 'recall', requires: 'recall', tab: 'refine', group: 'more', component: Iter5Recall,
        zh: '唤回记录', hint: '投递原因 · 反馈', hintEn: 'Reasons · Feedback', en: 'Recall review', hue: 'purple', description: '回顾每一次记忆唤起，查看判定依据并留下反馈。' },
      { id: 'skills', requires: 'skills', tab: 'hub', group: 'more', component: Iter5Skills,
        zh: '技能管理', hint: '审批 · 已启用', hintEn: 'Review · Enabled', en: 'Skills', hue: 'green', description: '让反复验证的经验，沉淀为可复用的工作方法。' },
      { id: 'storage', requires: 'storage', tab: 'storage', group: 'more', required: true, component: Iter5Storage,
        zh: '备份维护', hint: '导出 · 导入 · 索引', hintEn: 'Export · Index', en: 'Storage', hue: 'slate', description: '查看记忆语料、维护索引，以及迁移你的积累。' },
      { id: 'mindmap', requires: 'relationships', tab: 'workspaces', group: 'more', component: Iter5Workspaces,
        zh: '记忆关系', hint: '主题 · 工作区', hintEn: 'Topics · Spaces', en: 'Workspaces', hue: 'pink', description: '从工作区与记忆之间，发现持续连接的脉络。' },
      { id: 'calendar', requires: 'calendar', tab: 'calendar', group: 'work', component: Iter5Calendar,
        zh: '日程管理', hint: '日期 · 待办', hintEn: 'Dates · Tasks', en: 'Calendar', hue: 'orange', description: '把待办与重要时刻放在一起，让每一天更从容。' },
      { id: 'team', requires: 'view:team', tab: 'team', group: 'tools', component: Iter5Team, zh: '团队协作', hint: '成员 · 分组', hintEn: 'Members · Groups', en: 'Teamwork' },
      { id: 'stats', requires: 'statistics', tab: 'stats', group: 'tools', unlisted: true, component: Iter5Stats, zh: '用量统计', hint: '记录 · 用量', hintEn: 'Records · Usage', en: 'Statistics' },
      { id: 'tuning', requires: 'readPreferences', tab: 'tuning', local: true, group: 'tools', unlisted: true, component: Iter5Preferences,
        zh: '开发者参数', hint: '判定 · 预算 · 后台任务', hintEn: 'Recall · Budget · Jobs', en: 'Developer parameters', hue: 'purple' },
      { id: 'settings', requires: 'readPreferences', tab: 'settings', local: true, group: 'tools', unlisted: true, component: Iter5Preferences,
        zh: '记忆设置', hint: '记录 · 唤回 · 接续', hintEn: 'Memory · Recall', en: 'Settings', hue: 'slate', description: '决定记忆如何记录、唤回与接续，让它更适合你。' }
    ])

    function iter5Available(route) {
      if (typeof route === 'string') route = iter5Routes.byId[route]
      if (!route || (route.id === 'tuning' && !iter5Services.preferenceAccess.developer)) return false
      var capability = route.requires
      if (!capability) return true
      if (capability.indexOf('view:') === 0) return !!iter5Services.view(capability.slice(5))
      return iter5Ops.supports(capability)
    }
