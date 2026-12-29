    function Iter5Notice(props) {
      return h('aside', { className: 'i5-native-notice', 'data-native-dialog': props.kind, 'data-urgent': props.urgent ? 'true' : undefined, role: props.urgent ? 'alert' : 'region', 'aria-label': props.title },
        h('header', null, props.urgent ? h('i', { className: 'i5-notice-led', 'data-lit': 'true', 'aria-hidden': 'true' }) : h(Iter5Icon, { name: props.kind === 'welcomeBack' ? 'timeline' : 'note' }), h('h2', null, props.title)),
        h('p', { className: 'i5-notice-copy' }, props.message),
        h('footer', null, props.actions))
    }
    function Iter5Summary(props) {
      var sum = props.summary || {}
      return h(Iter5Dialog, { title: t('sumTitle'), onClose: props.onClose },
        h('div', { className: 'i5-native-summary-dialog' },
          sum.time ? h('p', { className: 'i5-muted' }, sum.time) : null,
          h(Iter5Document, { text: sum.summary || '' }),
          (sum.works || []).length ? h('div', { className: 'i5-summary-works' }, sum.works.map(function (work, i) {
            return h('section', { key: i }, h('h3', null, work.title || ''), (work.points || []).length ? h('ul', null, work.points.map(function (point, n) { return h('li', { key: n }, String(point)) })) : null)
          })) : null,
          h('div', { className: 'i5-dialog-footer' }, h('button', { className: 'i5-primary', onClick: props.onClose }, t('gotIt')))))
    }
    function Iter5Update(props) {
      var versions = props.versions || []
      return h(Iter5Dialog, { title: L('版本与更新说明', 'Version and release notes'), onClose: props.onClose },
        h('div', { className: 'i5-native-update' },
          h('header', null, h(Iter5Icon, { name: 'note' }), h('div', null, h('h3', null, 'dsh-auto-memory'), props.version ? h('p', null, L('当前版本 ', 'Current version ') + props.version) : null)),
          h('p', { className: 'i5-muted' }, t('updateSub')),
          versions.map(function (version, i) { return h('details', { key: version.version || i, open: i === 0 },
            h('summary', null, 'v' + version.version), h('ul', null, ((version.items && (version.items[locale] || version.items.zh)) || []).map(function (item, n) { return h('li', { key: n }, item) }))) }),
          h('div', { className: 'i5-dialog-footer' },
            h(UpgradeDetectEntryPre, { key: 'i5-upd-detect', style: { marginRight: 'auto', padding: '7px 12px', borderRadius: '9px', border: '1px solid var(--i5-line, rgba(128,128,128,.35))', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: '12.5px' } }),
            h('button', { className: 'i5-primary', onClick: props.onClose }, t('gotIt')))))
    }
    function fitAutoContinueCard(card, composerParts, welcome) {
      var viewportHeight = card.ownerDocument.documentElement.clientHeight
      var bottom = viewportHeight - 16
      for (var i = 0; i < composerParts.length; i++) {
        var rect = composerParts[i].getBoundingClientRect()
        if (rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < viewportHeight) bottom = Math.min(bottom, rect.top - 12)
      }
      if (welcome) {
        // Keep the welcome card above the composer and leave space for the continuation controls.
        var welcomeHeight = Math.floor((bottom - 20) / 2)
        welcome.style.bottom = Math.max(20, viewportHeight - bottom) + 'px'
        welcome.style.maxHeight = 'min(calc(224px * var(--dam-scale,1)), ' + Math.max(0, welcomeHeight) + 'px)'
        welcome.style.overflow = 'auto'
        welcome.style.visibility = welcomeHeight < 56 ? 'hidden' : ''
        if (welcomeHeight >= 56) bottom = Math.min(bottom, welcome.getBoundingClientRect().top - 12)
      }
      // On a short viewport, use the top gutter before taking space from the composer.
      var top = Math.min(72, Math.max(8, bottom - 56))
      var available = Math.max(0, Math.floor(bottom - top))
      card.style.maxHeight = available + 'px'
      // A bordered card cannot fit into a box smaller than its padding and border.
      card.style.visibility = available < 42 ? 'hidden' : ''
      if (card.getAttribute('data-native-continuation') === 'confirm' && damSkinCssFlavor() === 'iter5') {
        card.style.removeProperty('top')
        var half = card.getBoundingClientRect().height / 2
        var center = Math.max(top + half, Math.min(viewportHeight / 2, bottom - half))
        card.style.setProperty('bottom', (viewportHeight - center) + 'px', 'important')
      } else {
        card.style.top = top + 'px'
        card.style.setProperty('bottom', 'auto')
      }
    }
    function watchAutoContinueCard(card) {
      var doc = card.ownerDocument
      var view = doc.defaultView
      var obstacles = [], frame = null, welcome = null, welcomeStyle = []
      var resize = typeof view.ResizeObserver === 'function' ? new view.ResizeObserver(schedule) : null
      var mount = typeof view.MutationObserver === 'function' ? new view.MutationObserver(schedule) : null
      function restoreWelcome() {
        welcomeStyle.forEach(function (entry) { welcome.style.setProperty(entry[0], entry[1], entry[2]) })
      }
      function fit() {
        frame = null
        var composer = Array.from(doc.querySelectorAll('[data-composer-seat],[data-composer-card]'))
        var nextWelcome = doc.querySelector('aside.i5-native-notice[data-native-dialog=welcomeBack]')
        if (nextWelcome !== welcome) {
          restoreWelcome()
          welcome = nextWelcome
          welcomeStyle = welcome ? ['bottom', 'max-height', 'overflow', 'visibility'].map(function (name) {
            return [name, welcome.style.getPropertyValue(name), welcome.style.getPropertyPriority(name)]
          }) : []
        }
        var next = welcome ? composer.concat(welcome) : composer
        if (resize) {
          obstacles.forEach(function (node) { if (!next.includes(node)) resize.unobserve(node) })
          next.forEach(function (node) { if (!obstacles.includes(node)) resize.observe(node) })
        }
        obstacles = next
        fitAutoContinueCard(card, composer, welcome)
      }
      function schedule() { if (frame === null) frame = view.requestAnimationFrame(fit) }
      if (resize) resize.observe(card)
      if (mount) mount.observe(doc.body, { childList: true, subtree: true })
      view.addEventListener('resize', schedule)
      view.addEventListener('dam-skin-changed', schedule)
      fit()
      return function () {
        if (resize) resize.disconnect()
        if (mount) mount.disconnect()
        if (frame !== null) view.cancelAnimationFrame(frame)
        view.removeEventListener('resize', schedule)
        view.removeEventListener('dam-skin-changed', schedule)
        restoreWelcome()
      }
    }
    function Iter5AutoContinue(props) {
      var confirmation = props.confirmation
      var continuationCard = useRef(null)
      var isConfirming = !!confirmation
      var useCardLayout = React.useLayoutEffect || useEffect
      useCardLayout(function () {
        var card = continuationCard.current
        if (card && card.ownerDocument.defaultView) return watchAutoContinueCard(card)
      }, [isConfirming])
      return h('section', { ref: continuationCard, 'data-dam-autocont': '', 'data-native-continuation': confirmation ? 'confirm' : props.executing ? 'progress' : 'notice', role: 'region', 'aria-label': L('会话接续', 'Session continuation') },
        h('header', { className: 'i5-continuation-heading' }, h(Iter5Icon, { name: 'handoff' }), h('h2', null, confirmation ? L('准备接续当前会话', 'Ready to continue this session') : props.executing ? L('正在接续', 'Continuing session') : L('接续状态', 'Continuation status')),
          h('button', { 'data-dam-autocont-close': '', 'aria-label': L('关闭交接提示', 'Dismiss handoff notice'), onClick: props.onDismiss }, h('svg', { width: 12, height: 12, viewBox: '0 0 12 12', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', 'aria-hidden': true }, h('path', { d: 'M3 3l6 6M9 3l-6 6' })))),
        confirmation ? h('div', { 'data-dam-autocont-confirm': '' },
          h('p', { className: 'i5-continuation-warning' }, t('autoContConfirm').replace('{p}', String(Math.round((confirmation.ratio || 0) * 100)))),
          h('dl', { className: 'i5-continuation-facts' },
            h('dt', null, L('当前工作区', 'Current workspace')), h('dd', null, iter5Services.scope().ws || L('尚未定位', 'Not available')),
            h('dt', null, L('上下文用量', 'Context use')), h('dd', null, (confirmation.tokens || 0).toLocaleString() + ' / ' + (confirmation.window || 0).toLocaleString() + ' token'),
            confirmation.wall > 0 ? [h('dt', { key: 'wall-label' }, L('距硬上限', 'To hard limit')), h('dd', { key: 'wall' }, Math.max(0, confirmation.wall - confirmation.tokens).toLocaleString() + ' token')] : null,
            confirmation.ring > 0 ? [h('dt', { key: 'ring-label' }, L('官方小圈读数', 'Host ring reading')), h('dd', { key: 'ring' }, Math.round(confirmation.ring * 100) + '%')] : null),
          h('p', { className: 'i5-continuation-info' }, L('接续由宿主执行：默认按配置提取事件或接续材料，创建新会话并预载切换（仅显式 legacy_ritual 刷新旧账本）。', 'The host prepares the configured continuation materials, creates a new session and switches to it (old ledger refresh only for explicit legacy_ritual).')),
          h('footer', null, props.countdown > 0 ? h('span', { role: 'timer' }, t('autoContTimeout').replace('{s}', String(props.countdown))) : null,
            h('button', { 'data-dam-btn': '', onClick: props.onReject }, t('autoContReject')),
            // ★#522 用户裁定（2026-11-07）：「终止进程」——**整个接续终止**，不是「跳过重试」。
            //   与左侧「拒绝」的区别（用户特意区分过，别混）：拒绝 = 只否掉这一次边界，水位再超标会重新 arm；
            //   终止 = 停掉整条接续（后端 action:'cancel'：清 armed + 中止正在跑的仪式 + 记 lastCancel）。
            //   文案用「终止进程」四个字，不写「跳过」——避免用户以为是「再试一次」的同义词。
            h('button', { 'data-dam-btn': '', 'data-dam-autocont-cancel': '', onClick: props.onCancel }, t('autoContCancel')),
            h('button', { 'data-dam-btn': '', 'data-primary': 'true', disabled: props.deciding, onClick: props.onAgree }, t('autoContAgree')))) : null,
        // ★#522：倒计时态也要能终止（用户裁定「终止进程」= 整个接续终止）。
        //   注意与拒绝按钮并存：拒绝=只否这一次边界；终止=停掉整条接续。
        !confirmation && props.countdown > 0 ? h('p', null, t('autoContCountdown').replace('{s}', String(props.countdown)), ' ', h('button', { 'data-dam-btn': '', onClick: props.onReject }, t('autoContReject')), ' ', h('button', { 'data-dam-btn': '', 'data-dam-autocont-cancel': '', onClick: props.onCancel }, t('autoContCancel'))) : null,
        props.executing ? h('div', { className: 'i5-continuation-progress', role: 'progressbar', 'aria-label': L('接续正在执行', 'Continuation in progress'), 'aria-busy': true },
          // ★#522 第三子项（2026-11-07）：显示「正在尝试 N/M」，而不是只有一个无信息的进度条。
          //   ★只信任后端给的数字：n 必须是 >=1 的整数才渲染；m 缺失或 <=0 时**不显示分母**，
          //     退化成不带总数的文案 —— 绝不编造「/2」或显示「正在尝试 0/2」。
          (function () {
            var n0 = Number(props.ritualTry)
            if (!(isFinite(n0) && n0 >= 1)) return null   // 没有可信的次数 ⇒ 只留空进度条
            var nn = Math.floor(n0)
            var m0 = Number(props.ritualMax)
            var hasMax = isFinite(m0) && m0 >= 1 && m0 >= nn
            return h('span', {
              'data-dam-autocont-try': '',
              'data-dam-autocont-try-n': String(nn),
              'data-dam-autocont-try-m': hasMax ? String(Math.floor(m0)) : '',
            }, hasMax
              ? t('autoContRitualTry').replace('{n}', String(nn)).replace('{m}', String(Math.floor(m0)))
              : t('autoContRitualTryNoMax').replace('{n}', String(nn)))
          })()) : null,
        !confirmation && props.canCancel ? h('button', { 'data-dam-btn': '', 'data-dam-autocont-cancel': '', onClick: props.onCancel }, t('autoContCancel')) : null,
        props.status ? h('p', { className: 'i5-continuation-status', role: 'status' }, props.status) : null)
    }
