    function Iter5Team(props) {
      return h('div', { className: 'i5-native-team i5-instrument' },
        h('header', { className: 'i5-team-heading' },
          h('div', null,
            h('h1', null, L('团队协作', 'Teamwork')),
            h('p', null, L('成员、归属、冲突与同步状态集中查看。', 'Review members, attribution, conflicts and sync status together.'))),
          h('button', { className: 'i5-primary-soft', disabled:!iter5Available('settings'), onClick: function () { props.onNav('settings', { group: 'behavior' }) } }, L('团队设置', 'Team settings'), ' →')),
        iter5Services.view('team') && h(iter5Services.view('team'), props))
    }
