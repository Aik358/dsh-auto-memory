// Offline provider. No network, timers, account storage or mutation of the AM projection.
function createDemo(events) {
 const tracks={read:'阅读体验',source:'资料整理',archive:'资料整理',write:'阅读体验'}
 const candidates=[
  ['read','阅读长文时，自动收起侧栏。','阅读布局优化'],
  ['source','找不到原文时，隐藏整段摘要。','核对笔记来源'],
  ['write','比较多个方案时，优先使用表格。','整理写作偏好']
 ].map(([eventId,statement,title])=>{
   const cp=events.find(e=>e.id===eventId).checkpoints.at(-1)
   return {eventId,statement,title,id:eventId+'-v1',version:1,checkpoint:cp}
 })
 function newRound(){return {records:new Map(),stack:[],seen:new Set(),ignored:new Set(),drafts:new Map(),later:false}}
 const rounds={normal:newRound(),decline:newRound()}
 let scene='normal'
 const state=()=>rounds[scene]
 const feedback=c=>state().records.get(c.id)
 const list=()=>scene==='decline'?candidates:[candidates[0]]
 const pending=()=>list().filter(c=>!feedback(c))
 const unread=()=>pending().filter(c=>!state().seen.has(c.id))
 const quality=()=>scene==='decline'?{
   episodeId:'reading-07', category:'阅读与写作', reason:'近期纠错增多',
   baseline:{reviewed:40,corrected:3},current:{reviewed:42,corrected:9},
   ids:candidates.map(c=>c.id)
 }:null
 const priority=()=>state().later?[]:pending().filter(c=>quality()?.ids.includes(c.id))
 function submit(c,choice,note){
   if(!list().includes(c)||!['确认','否定','待定'].includes(choice))return
   const s=state()
   s.stack.push({c,previous:feedback(c)})
   s.records.set(c.id,{choice,note});s.drafts.delete(c.id);s.seen.add(c.id)
 }
 function undo(){
   const s=state(),last=s.stack.pop()
   if(!last)return
   const {c,previous}=last
   s.drafts.set(c.id,feedback(c).note)
   if(previous)s.records.set(c.id,previous)
   else s.records.delete(c.id)
   return c
 }
 return {
  handoff:{draft:'继续阅读布局优化，检查窄屏下的返回位置、长笔记换行和来源显示。'},
  events:{list:()=>events,track:e=>tracks[e.id],detail:id=>events.find(e=>e.id===id)},
  reviews:{list,feedback,pending,unread,submit,undo,priority},quality:{read:quality},
  state,scene:()=>scene,select:k=>{if(Object.hasOwn(rounds,k))scene=k},reset:()=>{rounds[scene]=newRound()}
 }
}
