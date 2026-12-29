if(window.name==='controls'&&control?.type==='input'&&['range','number'].includes(control.props.type)){
          var args=control.props
          if(args.min!=null&&args.max!=null&&Number(args.max)>Number(args.min)){
            var extra=args.type==='range'?'number':'range'
            var peer=h('input',{type:extra,min:args.min,max:args.max,step:args.step||1,
              value:args.value??'',disabled:args.disabled,onChange:args.onChange,
              'aria-label':shownLabel+(extra==='range'?'滑杆':'精确值')})
            control=h('div',{className:'valuePair'},args.type==='range'?control:peer,args.type==='range'?peer:control)
          }
        }
