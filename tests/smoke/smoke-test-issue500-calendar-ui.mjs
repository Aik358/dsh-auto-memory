import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const modernSource = fs.readFileSync(path.join(ROOT, 'skins/iter5/views.js'), 'utf8')
const legacySource = fs.readFileSync(path.join(ROOT, 'skins/legacy/iter5-325.js.frozen'), 'utf8')
const text = (node) => { if (node == null || typeof node === 'boolean') return ''; if (typeof node === 'string' || typeof node === 'number') return String(node); if (Array.isArray(node)) return node.map(text).join(''); return text(node.children) }
const walk = (node, visit) => { if (node == null) return; if (Array.isArray(node)) { for (const child of node) walk(child, visit); return } if (typeof node !== 'object') return; visit(node); walk(node.children, visit) }
function extract(source, name, nextName) {
  const start = source.indexOf('function ' + name + '(')
  const end = source.indexOf('function ' + nextName + '(', start + 1)
  assert.ok(start >= 0 && end > start, name + ' function seam exists')
  return source.slice(start, end).trim()
}
function mountCalendar(source, locale = 'zh') {
  const modern = source.includes("function Iter5Calendar(props)") && source.indexOf("function Iter5Calendar(props)") < source.indexOf("function Iter5Recall(props)")
  const calendarName = 'Iter5Calendar'
  const nextName = 'Iter5Recall'
  const statSource = extract(source, 'Iter5Stat', 'Iter5Empty')
  const calendarSource = extract(source, calendarName, nextName)
  let hooks = [], cursor = 0, serverEntries = []
  let confirmResult = true, confirms = 0, writes = []
  const h = (type, props, ...children) => ({ type, props: props || {}, children })
  const Iter5Stat = vm.runInNewContext('(' + statSource + ')', { h, Iter5Icon: function Iter5Icon() {} })
  const useState = (initial) => { const i = cursor++; if (!(i in hooks)) hooks[i] = typeof initial === 'function' ? initial() : initial; return [hooks[i], (next) => { hooks[i] = typeof next === 'function' ? next(hooks[i]) : next }] }
  const useRef = (initial) => { const i = cursor++; if (!(i in hooks)) hooks[i] = { current: initial }; return hooks[i] }
  const today = new Date(), day = (n) => new Date(today.getFullYear(), today.getMonth(), n)
  const dateText = (d) => d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0')
  const monthBefore = dateText(new Date(today.getFullYear(), today.getMonth()-1, 8))
  const monthSibling = dateText(day(today.getDate() === 1 ? 2 : 1))
  const original = [
    { id:'cal_00000000000000000000000000000001', date:dateText(today), time:'09:00', quadrant:'重要紧急', title:'today pending', note:'keep | exact\nsecond line', done:false },
    { id:'cal_00000000000000000000000000000002', date:monthBefore, time:'13:30', quadrant:'重要不紧急', title:'old completed', note:'completed note', done:true },
    { id:'cal_00000000000000000000000000000003', date:monthSibling, time:'16:10', quadrant:'不重要紧急', title:'month pending', note:'month note', done:false },
  ]
  serverEntries = structuredClone(original)
  const API = { calendar:'/calendar' }
  const calendarDrafts = {}, calendarWrites = {}
  const names = { '重要紧急':'Q1', '重要不紧急':'Q2', '紧急不重要':'Q3', '不重要紧急':'Q4', '未分类':'Unclassified' }
  const env = {
    h, Iter5Stat, Iter5Icon:function Iter5Icon() {}, Iter5Screws:function Iter5Screws() {}, Iter5Card:function Iter5Card() {}, Iter5Error:function Iter5Error() {}, Iter5Empty:function Iter5Empty() {}, Iter5Dialog:function Iter5Dialog() {}, Loading:function Loading() {},
    useState, useRef, useEffect:function(){}, useMemoryOperation:function(){}, useIter5Data:function(){ return { data:{ entries:structuredClone(serverEntries) }, loading:false, error:null, retry:function(){} } },
    memoryDraftIdentity:function(){return 'fixture-session|fixture-workspace'}, iter5Identity:function(){return 'fixture-session|fixture-workspace'}, iter5Date:dateText,
    calendarDrafts, calendarWrites, memoryCalendarDirty:function(){return false}, newCalendarDraft:function(date,time){return {date,time:time||'09:00',quadrant:'重要不紧急',title:'',note:''}},
    API, locale, QUADRANT_I18N:names, QUADRANT_STYLE:{'未分类':{color:'#888'}},
    L:function(a,b){return locale==='zh'?a:(b===undefined?a:b)}, L3:function(a,b,ja){return locale==='ja'?(ja||a):(locale==='zh'?a:(b||a))}, t:function(k){return k==='done'?'完成':k},
    window:{confirm:function(){confirms++;return confirmResult}},
    apiGet:function(){return Promise.resolve({entries:structuredClone(serverEntries)})},
    apiPost:function(_path,body){ writes.push(structuredClone(body)); const byId=i=>serverEntries.find(e=>e.id===i); if(body.action==='done'||body.action==='undone'){const e=byId(body.id);if(!e)return Promise.resolve({error:'missing'});e.done=body.action==='done';return Promise.resolve({result:'done changed'})} if(body.action==='remove'){const i=serverEntries.findIndex(e=>e.id===body.id);if(i<0)return Promise.resolve({error:'missing'});serverEntries.splice(i,1);return Promise.resolve({result:'removed'})} if(body.action==='restore'){if(byId(body.item.id))return Promise.resolve({error:'conflict'});serverEntries.push(structuredClone(body.item));return Promise.resolve({result:'restored'})} return Promise.resolve({})},
    submitMemoryOperation:function(){throw new Error('draft save is outside this interaction test')},
  }
  vm.runInNewContext(statSource + '\n' + calendarSource, env)
  const Calendar = env.Iter5Calendar
  assert.equal(typeof Calendar, 'function')
  const render = () => { cursor=0; return Calendar({nonce:1}) }
  const root = () => render()
  const stat = (tree,label) => { let result; walk(tree,n=>{if(n.type===env.Iter5Stat&&n.props.label===label)result=n}); assert.ok(result,'stat card exists: '+label); return result }
  const cards = (tree) => { const found=[]; walk(tree,n=>{if(n.type==='article'&&String(n.props.className||'').includes('i5-event-card'))found.push(n)}); return found }
  const clickEventButton = (tree,title,phrase) => { let target; walk(tree,n=>{if(n.type==='button'&&String(n.props['aria-label']||'').includes(title)&&String(n.props['aria-label']||'').includes(phrase))target=n}); assert.ok(target,'button '+phrase+' for '+title); target.props.onClick() }
  const wait = async () => { await Promise.resolve(); await new Promise(resolve=>setImmediate(resolve)); await Promise.resolve() }
  const run = async () => {
    let tree=root()
    assert.deepEqual(cards(tree).map(x=>text(x).includes('today pending')), [true], 'default date scope shows only selected day')
    stat(tree,'待办事项').props.onClick(); tree=root()
    const pendingCards=cards(tree); assert.equal(pendingCards.length,2,'pending stat filters the visible event list'); assert.ok(pendingCards.some(x=>text(x).includes('month pending'))); assert.ok(pendingCards.some(x=>text(x).includes('today pending')))
    stat(tree,'待办事项').props.onClick(); tree=root()
    assert.equal(cards(tree).length,1,'repeating the active stat restores the selected-day view'); assert.match(text(cards(tree)[0]),/today pending/); assert.doesNotMatch(text(cards(tree)[0]),/month pending|old completed/)
    stat(tree,'已完成').props.onClick(); tree=root()
    assert.equal(cards(tree).length,1); assert.match(text(cards(tree)[0]),/old completed/,'completed stat filters completed rows')
    clickEventButton(tree,'old completed','撤销完成'); await wait(); tree=root()
    assert.equal(serverEntries.find(e=>e.id===original[1].id).done,false,'undo completion sends the stable id and clears done')
    stat(tree,'待办事项').props.onClick(); tree=root()
    assert.ok(cards(tree).some(x=>text(x).includes('old completed')),'undone event reappears in pending scope')
    clickEventButton(tree,'month pending','删除'); await wait(); tree=root()
    assert.equal(serverEntries.some(e=>e.id===original[2].id),false,'confirmed delete removes the selected stable id')
    let undo; walk(tree,n=>{if(n.type==='button'&&text(n)==='撤销')undo=n}); assert.ok(undo,'delete shows one undo action'); undo.props.onClick(); await wait(); tree=root()
    assert.deepEqual(serverEntries.find(e=>e.id===original[2].id),original[2],'undo delete restores original id/date/time/quadrant/title/note/done')
    confirmResult=false; const writesBefore=writes.length; tree=root(); clickEventButton(tree,'month pending','删除'); await wait()
    assert.equal(confirms>0,true,'delete asks for confirmation'); assert.equal(writes.length,writesBefore,'declining confirmation sends no delete request'); assert.ok(serverEntries.some(e=>e.id===original[2].id),'declined delete leaves the event intact')
  }
  return { run, statSource, calendarSource, Iter5Stat, env, original, get writes(){return writes}, get confirms(){return confirms}, get entries(){return serverEntries}, set confirmResult(v){confirmResult=v}, get modern(){return modern} }
}
async function behavior(source,name){ const fixture=mountCalendar(source); await fixture.run(); console.log('PASS '+name+' calendar mouse filters, toggle-done undo, delete confirmation and identity restore') }
await behavior(modernSource,'modern Iter5')
await behavior(legacySource,'frozen legacy Iter5')

for (const [source,name] of [[modernSource,'modern'],[legacySource,'legacy']]) {
  const f=mountCalendar(source), hit=[]
  const stat=vm.runInNewContext('('+f.statSource+')',{h:(type,props,...children)=>({type,props:props||{},children}),Iter5Icon:function(){}})
  const node=stat({label:'fixture',value:1,hint:'hint',active:true,onClick:()=>hit.push('click')})
  assert.equal(node.props.role,'button',name+' stat exposes keyboard-operable button role'); assert.equal(node.props.tabIndex,0); assert.equal(node.props['aria-pressed'],true)
  let prevented=0; node.props.onKeyDown({key:' ',preventDefault(){prevented++}}); assert.deepEqual(hit,['click']); assert.equal(prevented,1,'Space activates a focused stat card')
  const passive=stat({label:'passive'}); assert.equal(passive.props.role,undefined,'non-interactive cards do not claim button semantics')
}

const mutated=modernSource.replace("scope[0] === 'pending' ? entries.filter(function (e) { return !e.done })","scope[0] === 'pending' ? entries")
assert.notEqual(mutated,modernSource,'filter mutation anchor hit')
await assert.rejects(behavior(mutated,'mutant'),/pending stat filters the visible event list/,'removing the production scope filter makes the behavior test fail')
console.log('PASS #500 UI mutation: removing the scope filter is detected')
const clientSource=fs.readFileSync(path.join(ROOT,'lib/client.js'),'utf8')
function mountClassic() {
  const start=clientSource.indexOf('function CalendarTab() {'), end=clientSource.indexOf('var TOOL_LABEL =',start)
  assert.ok(start>=0&&end>start,'classic CalendarTab source seam exists')
  const source=clientSource.slice(start,end)
  let hooks=[],cursor=0,server=structuredClone([
    {id:'cal_00000000000000000000000000000011',date:new Date().getFullYear()+'-'+String(new Date().getMonth()+1).padStart(2,'0')+'-'+String(new Date().getDate()).padStart(2,'0'),time:'08:15',quadrant:'重要紧急',title:'classic today',note:'classic note',done:false},
    {id:'cal_00000000000000000000000000000012',date:new Date(new Date().getFullYear(),new Date().getMonth()-1,9).getFullYear()+'-'+String(new Date(new Date().getFullYear(),new Date().getMonth()-1,9).getMonth()+1).padStart(2,'0')+'-09',time:'17:00',quadrant:'重要不紧急',title:'classic completed',note:'completed note',done:true}
  ]),confirmResult=true,writes=[]
  const h=(type,props,...children)=>({type,props:props||{},children})
  const useState=(initial)=>{const i=cursor++;if(!(i in hooks))hooks[i]=typeof initial==='function'?initial():initial;return [hooks[i],next=>{hooks[i]=typeof next==='function'?next(hooks[i]):next}]}
  const useRef=(initial)=>{const i=cursor++;if(!(i in hooks))hooks[i]={current:initial};return hooks[i]}
  const API={calendar:'/calendar'},calendarDrafts={},calendarWrites={}
  const env={h,locale:'zh',useState,useRef,useEffect:function(fn){fn()},useMemoryOperation:function(){},calendarDrafts,calendarWrites,API,
    memoryDraftIdentity:function(){return 'classic-session|classic-workspace'},memoryCalendarDirty:function(){return false},
    newCalendarDraft:function(date,time){return {date,time:time||'09:00',quadrant:'重要不紧急',title:'',note:''}},
    QUADRANT_STYLE:{'重要紧急':{color:'#d44'},'重要不紧急':{color:'#d80'},'紧急不重要':{color:'#48a'},'不重要紧急':{color:'#888'},'未分类':{color:'#888'}},QUADRANT_I18N:{'重要紧急':'Q1','重要不紧急':'Q2','紧急不重要':'Q3','不重要紧急':'Q4','未分类':'Unclassified'},
    L:function(a,b){return a},L3:function(a,b,ja){return a},t:function(k){return ({addItem:'添加事项',done:'完成',save:'保存',cancel:'取消',needTitle:'需要标题',failed:'失败：'})[k]||k},Loading:function Loading(){},Iter5Stat:function(){},
    window:{confirm:function(){return confirmResult},addEventListener:function(){},removeEventListener:function(){}},
    apiGet:function(){return Promise.resolve({entries:structuredClone(server)})},
    apiPost:function(_path,body){writes.push(structuredClone(body));const i=server.findIndex(e=>e.id===body.id);if(body.action==='done'||body.action==='undone'){if(i<0)return Promise.resolve({error:'missing'});server[i].done=body.action==='done';return Promise.resolve({result:'done'})}if(body.action==='remove'){if(i<0)return Promise.resolve({error:'missing'});server.splice(i,1);return Promise.resolve({result:'removed'})}if(body.action==='restore'){if(server.some(e=>e.id===body.item.id))return Promise.resolve({error:'conflict'});server.push(structuredClone(body.item));return Promise.resolve({result:'restored'})}return Promise.resolve({})},
    submitMemoryOperation:function(){throw new Error('draft save is outside test')}
  }
  vm.runInNewContext(source,env)
  const Calendar=env.CalendarTab
  const render=()=>{cursor=0;return Calendar()}
  const wait=async()=>{await Promise.resolve();await new Promise(resolve=>setImmediate(resolve));await Promise.resolve()}
  const textNode=n=>{if(n==null||typeof n==='boolean')return '';if(typeof n==='string'||typeof n==='number')return String(n);if(Array.isArray(n))return n.map(textNode).join('');return textNode(n.children)}
  const walk=(n,fn)=>{if(n==null)return;if(Array.isArray(n)){n.forEach(x=>walk(x,fn));return}if(typeof n!=='object')return;fn(n);walk(n.children,fn)}
  const findButton=(tree,label)=>{let node;walk(tree,n=>{if(n.type==='button'&&textNode(n).includes(label))node=n});assert.ok(node,'classic button: '+label);return node}
  const eventCards=tree=>{const found=[];walk(tree,n=>{if(n.props&&n.props['data-dam-calendar-event']!==undefined&&n.props.role==='group')found.push(n)});return found}
  const eventButton=(tree,title,label)=>{const row=eventCards(tree).find(n=>text(n).includes(title));assert.ok(row,'classic event row '+title);let hit;walk(row,n=>{if(n.type==='button'&&text(n).includes(label))hit=n});assert.ok(hit,'classic event action '+label+' '+title);return hit}
  return {render,wait,findButton,eventCards,eventButton,get scope(){return hooks[2]},get entries(){return server},get writes(){return writes},set confirm(v){confirmResult=v}}
}
{
  const f=mountClassic(); let tree=f.render(); await f.wait(); tree=f.render()
  f.findButton(tree,'待办事项').props.onClick(); tree=f.render()
  assert.equal(f.eventCards(tree).length,1,'classic pending card scopes the visible list (scope='+f.scope+')'); assert.match(f.eventCards(tree)[0].children[0].children[0],/classic today/)
  const done=f.findButton(tree,'完成'); done.props.onClick(); await f.wait()
  assert.equal(f.entries.find(e=>e.id==='cal_00000000000000000000000000000011').done,true,'classic completion writes done=true')
  tree=f.render(); f.findButton(tree,'已完成').props.onClick(); tree=f.render(); f.eventButton(tree,'classic today','撤销完成').props.onClick(); await f.wait()
  assert.equal(f.entries.find(e=>e.id==='cal_00000000000000000000000000000011').done,false,'classic undo completion writes done=false')
  tree=f.render(); f.findButton(tree,'待办事项').props.onClick(); tree=f.render(); const before=f.writes.length; f.confirm=false; f.eventButton(tree,'classic today','删除').props.onClick(); await f.wait()
  assert.equal(f.writes.length,before,'classic declined deletion sends no request'); f.confirm=true; tree=f.render(); f.eventButton(tree,'classic today','删除').props.onClick(); await f.wait()
  assert.equal(f.entries.some(e=>e.title==='classic today'),false,'classic confirmed delete removes event'); tree=f.render(); f.findButton(tree,'撤销').props.onClick(); await f.wait()
  assert.equal(f.entries.find(e=>e.id==='cal_00000000000000000000000000000011').title,'classic today','classic undo restores original identity')
  console.log('PASS classic CalendarTab filters, completion undo, declined delete and identity restore')
}
