// Compose the existing comparison shell, memory workspace and current event prototype.
const events=require('./events.cjs')
const json=data=>JSON.stringify(data).replace(/</g,'\\u003c')
module.exports=function assemble({src,read,bridge,html}){
 const file=k=>read('studio/'+k)
 src.board=file('board.html').replace('/*BOARD_STYLE*/',()=>file('board.css')+file('panels.css')).replace('/*BOARD_SCRIPT*/',()=>file('board.js'))
 const licenses=html.slice(html.lastIndexOf('<template>'),html.lastIndexOf('</template>')+11)
 const desktop=read('desktop.html')
  .replace('</style>',()=>file('host.css')+'</style>')
  .replace('<span>离线体验</span>', '<div class="scenario" id="scenario" role="group" aria-label="模拟场景"><button value="normal" aria-pressed="true">常态</button><button value="decline" aria-pressed="false">纠错增多</button><button value="reset" title="重置当前场景" aria-label="重置当前场景">↺</button></div>')
  .replaceAll('记忆收件箱','记忆助手')
  .replace(/<dialog>.*?<\/dialog>/s,'<dialog><h2>离线体验</h2><p>用顶部的模拟场景切换白板状态。左右两种场景分别保存反馈，刷新清空，均不连接账号、模型或本机记忆。</p><p>从记忆页按 / 打开全部功能。左下角记忆助手可直达候选，侧栏收起时点左上角展开。</p><button onclick="this.parentElement.close()">知道了</button></dialog>')
 const withMode=desktop.replace('<button onclick="this.parentElement.close()">知道了</button>','<label class="userMode"><input type="checkbox" id="userView"> 用户视图 · 隐藏未接入模块</label><button onclick="this.parentElement.close()">知道了</button>')
 const schedule=read('workbench/extras.js').match(/const calendarItems = (\[[\s\S]*?\]);/)[1]
 const host=read('suite.html')
  .replace(/const notices=.*?const paths=/s,()=> 'const todaySeed='+schedule+';const projected='+json(events)+'\n'+file('model.js')+'\n'+file('host.js')+'\nconst paths=')
  .replace(/ \$\('inboxBadge'\).hidden=.*?\n.*?\n/,' updateHost()\n')
  .replace("const panel=$(old?'quick':'inboxPanel')","if(!old)return $('inboxPanel').hidden?openInbox():closePop();const panel=$('quick')")
  .replace("notices.forEach((_,i)=>seen.add(i));renderInbox()","review.pending().forEach(c=>demo.state().seen.add(c.id));updateHost()")
  .replace("$('white').onclick=$('eventsLink').onclick=()=>{chatOpen=false;board=true;backDemo()}","$('white').onclick=$('eventsLink').onclick=()=>{if(!old)return window.showBoard();chatOpen=false;board=true;backDemo()}")
  .replace("$('review').onclick=()=>route('conflict')","$('review').onclick=()=>openBoard('read-v1')")
  .replace('renderInbox();show()', 'board=true;show()')
  .replace("document.onkeydown=e=>{if(e.key==='Escape')","document.onkeydown=e=>{if(e.key==='/'&&!old&&!board&&!chatOpen&&!document.querySelector('dialog').open&&!e.target.matches('input,textarea,select')){e.preventDefault();route('find')}if(e.key==='Escape')")
  .replace('/*SOURCES*/',()=>bridge+'const source='+json(src)+';\n')
  .replace('</body>',()=>licenses+'</body>')
 return withMode+host
}
