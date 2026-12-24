// Fixtures follow AM's event-store shape. Only the display projection ships to the browser.
const {adaptStoreToPrototypePayload}=require('../../../../lib/ev4-adapter.js')
const at=(day,hour,minute=0)=>new Date(2026,11,day,hour,minute).getTime()
function event(id,name,status,sections,history){
 const checkpoints=history.map(([at,sourceRef,state,text])=>({at,sourceRef,state,text}))
 return {id,name,kind:'project',status,sections,summary:sections.doing,checkpoints,
  members:checkpoints.map(c=>c.sourceRef),startMs:checkpoints[0].at,endMs:checkpoints.at(-1).at}
}
const events=[
 event('read','阅读布局优化','active',{
   goal:'为长文留出更多阅读空间。',doing:'侧栏已支持手动收起，退出专注阅读时恢复之前的布局。',
   deadend:'窄窗口下的入口位置仍需确认。',next:'在 600 像素宽的窗口中测试返回位置。'
 },[
 [at(18,10,5),'项目约定.md','保留上次阅读位置','下次打开笔记时，我想从昨天停下的段落继续看。'],
 [at(20,16,20),'窄屏走查.md','窄窗先展示列表','选中笔记后再进入正文，返回时保留原来的筛选。'],
 [at(23,10,32),'阅读访谈.md','允许手动收起侧栏','读长文时我想自己决定什么时候收起侧栏，看完再展开。']]),
 event('source','核对笔记来源','active',{
   goal:'每段引用都可以追溯。',doing:'已补齐项目笔记和日志的来源。',deadend:'',next:'检查缺失来源的显示。'
 },[
 [at(19,9),'来源清单.md','标明引用对象','摘要与原文分别标注。'],
 [at(23,9,46),'来源约定.md','缺少来源时保留摘要','原文找不到时请保留摘要，但要明确告诉我来源缺失。']]),
 event('write','整理写作偏好','active',{
   goal:'统一评审稿的表达方式。',doing:'已整理标题和正文的偏好。',deadend:'',next:'核对中英文混排的示例。'
 },[
 [at(21,14),'写作手册.md','先交代结论','简短说明先写结论。'],
 [at(22,16,20),'写作访谈.md','保留必要的比较表','比较多个方案时用表格，只有一个方案就用短段落。']]),
 event('archive','归档首页评审','done',{
   goal:'保留两版评审的依据。',doing:'两版记录已按来源归档。',deadend:'',next:''
 },[[at(17,11),'首页评审.md','核对旧版记录','收集两次评审的原始意见。'],[at(19,15),'归档清单.md','完成归档','保留来源与历史决定。']])
]
const payload=adaptStoreToPrototypePayload({events})
module.exports=payload.events
