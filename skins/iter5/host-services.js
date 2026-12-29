    // Composition root. Replace this provider at assembly time, never via a UI setting.
    var iter5Services = createIter5Services(iter5HostReads())
    var iter5Reads = iter5Services.reads
    var iter5Ops = iter5Services.operations
    function useIter5SurfaceLifecycle(root,identityState) {
      // The host conversation surface scrolls above a floating composer. Use its
      // measured padding so our own scroller and save bar remain above that composer.
      useEffect(function () {
        var el = root.current, area = el && el.closest('[data-conversation-scroll]')
        if (!el || !area) return
        function fit() {
          var style = getComputedStyle(area)
          var height = area.clientHeight - (parseFloat(style.paddingBottom) || 0) - (parseFloat(style.paddingTop) || 0)
          var composer = document.querySelector('[data-composer-card]')
          if (composer) {
            var boundary = composer.getBoundingClientRect().top - area.getBoundingClientRect().top
            if (boundary > 0) height = Math.min(height, boundary)
          }
          el.style.height = Math.max(240, height) + 'px'
          el.style.maxHeight = Math.max(240, height) + 'px'
        }
        fit()
        var ro = typeof ResizeObserver === 'function' ? new ResizeObserver(fit) : null
        var mo = typeof MutationObserver === 'function' ? new MutationObserver(fit) : null
        if (ro) ro.observe(area)
        var composer = document.querySelector('[data-composer-card]')
        if (ro && composer) ro.observe(composer)
        if (mo) mo.observe(area, { attributes: true, attributeFilter: ['style', 'class'] })
        window.addEventListener('resize', fit)
        return function () { if (ro) ro.disconnect(); if (mo) mo.disconnect(); window.removeEventListener('resize', fit) }
      }, [])
      // ★#532：只传 setter —— 身份值由函数式更新里的 prev 提供（旧第二实参 identityState[0] 是字符串，被当函数调用 ⇒ 静默 0 次）。
      useEffect(function () { var timer = setInterval(function () { iter5SyncIdentityIfChanged(identityState[1]) }, 500); return function () { clearInterval(timer) } }, [])
    }
