// CR-10: 进展与记忆原生时间线组件测试（真实宿主 React 19 + CDP 精确视口 Edge 渲染与几何断言）
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const OUT_DIR = process.env.TLUI_OUT_DIR || 'D:/mv2-research-output/tlui-delivery'
const SHOTS_DIR = path.join(OUT_DIR, 'shots')
const TMP_ROOT = process.env.TLUI_TMP_DIR || 'D:/mv2-research-output/tmp/tlui-work'
const MODULE_PATH = process.env.TLUI_MODULE_PATH || path.join(ROOT, 'lib/client/timeline-view.js')
fs.mkdirSync(TMP_ROOT, { recursive: true })
fs.mkdirSync(SHOTS_DIR, { recursive: true })
process.env.TEMP = TMP_ROOT
process.env.TMP = TMP_ROOT
process.env.DSH_HOME = path.join(TMP_ROOT, 'dsh-home')
fs.mkdirSync(process.env.DSH_HOME, { recursive: true })

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(p => fs.existsSync(p))
if (!EDGE) throw new Error('Edge not found')

// Extract complete, brace-balanced CSS template literals from host theme bundle (never truncated mid-rule)
// Pure-Node ASAR reader (works under plain node.exe where Electron fs patches are absent)
const ASAR_PATH = process.env.DSH_ASAR_PATH || 'G:/dsh_desktop/resources/app.asar'
const asarFd = fs.openSync(ASAR_PATH, 'r')
const asarHead = Buffer.alloc(16)
fs.readSync(asarFd, asarHead, 0, 16, 0)
const asarBase = asarHead.readUInt32LE(4) + 8
const asarIndexLen = asarHead.readUInt32LE(12)
const asarIndexBuf = Buffer.alloc(asarIndexLen)
fs.readSync(asarFd, asarIndexBuf, 0, asarIndexLen, 16)
const asarIdx = JSON.parse(asarIndexBuf.toString('utf8'))
function asarGet(relPath) {
  const node = String(relPath).split('/').filter(Boolean).reduce((cur, seg) => (cur && cur.files ? cur.files[seg] : undefined), asarIdx)
  if (!node || node.unpacked || node.offset === undefined) throw new Error('ASAR file not readable: ' + relPath)
  const b = Buffer.alloc(node.size)
  fs.readSync(asarFd, b, 0, node.size, asarBase + Number(node.offset))
  return b.toString('utf8')
}

const themeJs = asarGet('dsh/node_modules/@deepseek-ai/dsh-client-ui-theme/lib/client.js')
const lits = []
const re = /`((?:[^`\\]|\\.)*)`/g
let m
while ((m = re.exec(themeJs)) !== null) {
  const s = m[1]
  if (s.includes('--dsw-') && s.includes('}') && s.length > 200) lits.push(s)
}
const HOST_THEME_CSS = lits.join('\n')
for (const s of lits) {
  const ob = (s.match(/\{/g) || []).length, cb = (s.match(/\}/g) || []).length
  if (ob !== cb) throw new Error('unbalanced host theme CSS: ' + ob + ' vs ' + cb)
}

const REACT_PREFIX = 'dsh/node_modules/@deepseek-ai/dsh-client-ui-react/lib/'
const bundleTags = ['client.rolldown-runtime.js', 'client.react.js', 'client.react-dom.js', 'client.react-dom-client.js']
  .map(b => '<script>' + asarGet(REACT_PREFIX + b).replace(/<\/script/gi, '<\\/script') + '</scr' + 'ipt>').join('\n')
const PRE_LOADER_JS = 'window.__ModuleLoader__={load:function(e){(window.__MODS__=window.__MODS__||{})[e.chunk||e.id]=e.factory;}};'
function scriptTag(code) { return '<script>' + code.replace(/<\/script/gi, '<\\/script') + '</scr' + 'ipt>' }

const modSrc = fs.readFileSync(MODULE_PATH, 'utf8')
const BROWSER_INIT = [
  'var modules=(window.__MODS__||{}),cache={};',
  'window.loadModule=function(k){if(k==="react"||k==="react-dom")k="client."+k+".js";if(k.indexOf("./")===0)k=k.slice(2);return cache[k]||(cache[k]=modules[k](window.loadModule));};',
  'var factory=new Function("module","exports",' + JSON.stringify(modSrc) + ');',
  'var modObj={exports:{}};factory(modObj,modObj.exports);',
  'window.__TL_MOD__=modObj.exports;'
].join('\n')

// CR-10 in-page test body written as a function serialized via toString (zero string-escaping pitfalls)
const inPageTest = String.raw`window.__smoke = { checks: [], failures: [] };
function report() { document.getElementById('smoke').textContent = JSON.stringify(window.__smoke); }
window.addEventListener('error', function (e) { window.__smoke.failures.push('onerror:' + String(e.message)); report(); });
function ok(name, cond, detail) {
  if (cond) window.__smoke.checks.push(name);
  else window.__smoke.failures.push(name + (detail ? ' :: ' + String(detail).slice(0, 280) : ''));
  report();
}
function assertNoHorizOverflow(name) {
  var rootEl = document.querySelector('.dam-tl-root');
  if (!rootEl) { ok(name, false, 'no .dam-tl-root'); return; }
  var rootR = rootEl.getBoundingClientRect();
  var bad = [];
  var els = rootEl.querySelectorAll('*');
  for (var i = 0; i < els.length; i++) {
    var el = els[i]; if (el.tagName === 'STYLE') continue;
    var cs = getComputedStyle(el); if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) continue;
    if (cs.clip === 'rect(0px, 0px, 0px, 0px)' || cs.position === 'absolute' && r0(el)) continue;
    var r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    if (r.right > rootR.right + 1 || r.left < rootR.left - 1) bad.push(el.tagName + '.' + String(el.className).slice(0, 20) + '[L' + Math.round(r.left - rootR.left) + ',R' + Math.round(r.right - rootR.left) + ' vs W' + Math.round(rootR.width) + ']');
  }
  ok(name, bad.length === 0 && rootEl.scrollWidth <= rootEl.clientWidth + 1, bad.slice(0, 4).join(' | ') + ' scrollW=' + rootEl.scrollWidth + ' clientW=' + rootEl.clientWidth);
}
function r0(el) { return el.getBoundingClientRect().width <= 2 && el.getAttribute('aria-hidden') === 'true'; }
(async function () {
  try {
    var R = window.loadModule('react');
    var DOM = window.loadModule('react-dom');
    var DC = window.loadModule('client.react-dom-client.js');
    window.__smoke.reactVersion = R.version;
    var comps = window.__TL_MOD__.createTimelineComponents({ h: R.createElement, React: R, useState: R.useState, useEffect: R.useEffect, useMemo: R.useMemo, useRef: R.useRef });
    var Body = comps.TimelineBody;
    var now0 = Date.now(); var pad = function (n) { return n < 10 ? '0' + n : '' + n; };
    var memoryNow = new Date(now0 - 450 * 60000);
    var today = new Date(memoryNow.getFullYear(), memoryNow.getMonth(), memoryNow.getDate(), 12, 0, 0, 0);
    var y = new Date(memoryNow.getFullYear(), memoryNow.getMonth(), memoryNow.getDate() - 1, 12, 0, 0, 0);
    var dstr = today.getFullYear() + '-' + pad(today.getMonth() + 1) + '-' + pad(today.getDate());
    var ystr = y.getFullYear() + '-' + pad(y.getMonth() + 1) + '-' + pad(y.getDate());
    var baseGroups = [
      { key: 'g1', day: dstr, eventId: 'e1', eventName: 'Memory V2 主线', eventStatus: 'active', latestAt: today.getTime(), count: 6, summary: '确定每组的采样次数', representativeKey: 'cp-a' },
      { key: 'g2', day: dstr, eventId: 'e5', eventName: '白板整理', eventStatus: 'closed', latestAt: today.getTime() - 3600000, count: 3, summary: '记录白板待办', representativeKey: 'cp-b' },
      { key: 'gy1', day: ystr, eventId: 'e9', eventName: '搜索服务联调', eventStatus: 'active', latestAt: y.getTime(), count: 4, summary: '讨论控制返回会话数', representativeKey: 'cp-c' }
    ];
    var snap = { schema: 'dam.timeline.v1', timeBasis: { dayBoundaryMinutes: 450, timeZone: 'host-local' }, focus: [{ eventId: 'e1', name: 'Memory V2 主线', doing: '核对跨会话搜索的返回结构。', next: '用小 limit 复测四组关键词', reason: 'session', checkpointCount: 6, progress: 75 }], upcomingActions: [{ eventId: 'u1', label: '复查未排期任务' }, { eventId: 'u2', label: '补齐来源说明' }, { eventId: 'u3', label: '整理对比表' }], history: { mode: 'groups', items: baseGroups }, nextCursor: null, capabilities: { verifyOrigin: true } };
    var planView = { activeTreeId: 'tree1', trees: [{ id: 'tree1', title: '实施计划', tasks: [{ id: 't1', title: '接入官方右栏槽位', status: 'active', priority: 'P0' }, { id: 't2', title: '补充回归测试', status: 'pending', priority: 'P1' }, { id: 't3', title: '已完成任务不显示', status: 'done' }] }] };
    var evidenceByKey = {
      'cp-a': { grade: 'A', complete: true, kindLabel: 'origin-verified', label: '已核验出处', source: { sessionId: 'src-1', seqs: [86] }, messages: [{ seq: 84, role: 'user', at: now0 - 180000, text: '先把两个小 limit 分开测。', target: false }, { seq: 86, role: 'user', at: now0 - 160000, text: '先看真实耗时，每个词各测五次，取中位数。', target: true }, { seq: 87, role: 'assistant', at: now0 - 150000, text: '我会同时记下每轮返回的数量。', target: false }] },
      'cp-b': { grade: 'B', kindLabel: 'inbox-source', label: '查看原始随记', inboxRecordId: 'rec_1', inboxText: '这是一条写入前的原始随记内容（用于测试 B 级标签与随记展示）。', source: { sessionId: 'src-1', seqs: [31] } },
      'cp-c': { grade: 'C', label: '查找可能相关的对话', source: { sessionId: 'src-2', seqs: [52] }, messages: [{ seq: 52, role: 'user', at: now0 - 7200000, text: '候选检索命中的附近对话片段（未核验）', target: true }] },
      'rep-d': { grade: 'D', source: { sessionId: 'should-not-show', seqs: [1] }, messages: [{ seq: 1, role: 'user', text: '伪造原话绝不应该出现', target: true }], summary: '已整理测试版发布前的检查项。' }
    };
    var calls = { openSession: [] };
    var api = {
      fetchSnapshot: function (q) { return Promise.resolve(snap); },
      fetchDetail: function (q) { return Promise.resolve({ checkpoints: [{ key: q.day + '-1', eventId: q.eventId, at: now0 - 1200000, summary: '确定每组的采样次数' }, { key: q.day + '-2', eventId: q.eventId, at: now0 - 2400000, summary: '核对搜索服务的返回结构' }] }); },
      fetchEvidence: function (q) { return Promise.resolve(evidenceByKey[q.cpKey] || evidenceByKey['rep-d']); },
      openSession: function (sid) { calls.openSession.push(sid); }
    };
    var host = document.getElementById('host');
    var root = DC.createRoot(host);
    var render = function (props) { DOM.flushSync(function () { root.render(R.createElement(Body, Object.assign({ api: api }, props))); }); };
    var tick = function () { return new Promise(function (r) { setTimeout(r, 40); }); };
    var clickBtn = function (text, scopeEl) { var btns = Array.prototype.slice.call((scopeEl || host).querySelectorAll('button')); var b = btns.find(function (x) { return x.textContent.indexOf(text) !== -1 && !x.classList.contains('dam-tl-overlay') || (x === btns.find(function (y) { return y.textContent.indexOf(text) !== -1; })); }); var allB = Array.prototype.slice.call((scopeEl || host).querySelectorAll('button')); var exact = allB.find(function (x) { return x.textContent.trim() === text; }); var target = exact || allB.find(function (x) { return x.textContent.indexOf(text) !== -1; }); if (target) DOM.flushSync(function () { target.click(); }); return !!target; };

    render({ sessionId: null, snapshot: snap });
    ok('no sessionId empty state', host.textContent.indexOf('当前未绑定会话') !== -1);
    render({ sessionId: 'sess-a', snapshot: snap, planView: planView });
    await tick();
    var txt = host.textContent;
    ok('renders three sections', txt.indexOf('未来') !== -1 && txt.indexOf('现在') !== -1 && txt.indexOf('过去') !== -1);
    ok('brand header & controls present', txt.indexOf('进展与记忆') !== -1 && txt.indexOf('来源') !== -1 && txt.indexOf('流水') !== -1);
    ok('focus card with progress 75%', txt.indexOf('75%') !== -1 && txt.indexOf('Memory V2 主线') !== -1);
    ok('completed plan task hidden', txt.indexOf('已完成任务不显示') === -1);
    ok('memory-day today & yesterday labels', txt.indexOf('今天') !== -1 && txt.indexOf('昨天') !== -1);
    ok('future pending collapsed preview & count', txt.indexOf('接下来未排期') !== -1);
    clickBtn('接下来未排期');
    ok('future pending expands list items', host.querySelectorAll('.dam-tl-pending li').length >= 3);
    assertNoHorizOverflow('zero horizontal overflow initial at 280px');

    var cardG1 = host.querySelector('[data-group-key="g1"] .dam-tl-event-details');
    DOM.flushSync(function () { cardG1.click(); });
    await new Promise(function (r) { setTimeout(r, 80); });
    ok('lazy fetchDetail expands checkpoints', host.textContent.indexOf('核对搜索服务的返回结构') !== -1);
    assertNoHorizOverflow('zero horizontal overflow after expanding group');

    render({ sessionId: 'sess-b', snapshot: snap, planView: planView });
    await tick();
    ok('switch sessionId resets expanded via key', host.textContent.indexOf('核对搜索服务的返回结构') === -1);
    render({ sessionId: 'sess-a', snapshot: snap, planView: planView });
    await tick();
    clickBtn('流水');
    ok('switch to checkpoint stream renders flow rows', host.querySelectorAll('.dam-tl-past [data-flow-row]').length >= 3);
    clickBtn('聚合');

    var clickCardQuote = function (gkey) { var cards = Array.prototype.slice.call(host.querySelectorAll('[data-group-key]')); var card = cards.find(function (c) { return c.getAttribute('data-group-key') === gkey; }); if (!card) return false; var b = Array.prototype.slice.call(card.querySelectorAll('button')).find(function (x) { return x.textContent === '查看原话'; }); if (b) DOM.flushSync(function () { b.click(); }); return !!b; };
    render({ sessionId: 'sess-a', snapshot: snap, planTasks: [], evidenceMap: { 'cp-a': evidenceByKey['cp-a'] } });
    await tick();
    clickCardQuote('g1');
    await tick();
    var drawer1 = host.querySelector('.dam-tl-drawer');
    ok('drawer grade A label exact', drawer1 && drawer1.getAttribute('data-grade') === 'A' && drawer1.textContent.indexOf('已核验原话') !== -1, drawer1 ? drawer1.textContent.slice(0,80) : 'no drawer');
    ok('drawer A target highlight present', !!host.querySelector('.dam-tl-msg-target'));
    ok('drawer renders in bottom overlay sheet', !!(drawer1 && drawer1.closest('.dam-tl-overlay')));
    var bodyBg = getComputedStyle(host.querySelector('.dam-tl-root')).backgroundColor;
    var drawerBg = drawer1 ? getComputedStyle(drawer1).backgroundColor : '';
    ok('drawer background equals root --dsw-alias-bg-base background', drawerBg === bodyBg, 'drawer=' + drawerBg + ' root=' + bodyBg);
    var openBtn = Array.prototype.slice.call(host.querySelectorAll('.dam-tl-intent')).find(function (b) { return b.textContent.indexOf('打开来源会话') !== -1; });
    DOM.flushSync(function () { openBtn.click(); });
    ok('openSession api invoked on click only', calls.openSession.length === 1 && calls.openSession[0] === 'src-1');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await tick();
    ok('Escape closes drawer', !host.querySelector('.dam-tl-drawer'));

    var grades = ['B', 'C', 'D'];
    for (var gi = 0; gi < grades.length; gi++) {
      var g = grades[gi];
      var keyMap = g === 'B' ? 'cp-b' : g === 'C' ? 'cp-c' : 'rep-d';
      var snapTest = JSON.parse(JSON.stringify(snap));
      snapTest.history.items = [{ key: 'gd', day: dstr, eventId: 'ed', eventName: '发布清单', latestAt: now0 - 999000, count: 1, summary: '整理发布前检查项', representativeKey: keyMap }];
      render({ sessionId: 'sess-a', snapshot: snapTest, planTasks: [], evidenceMap: Object.fromEntries([[keyMap, evidenceByKey[keyMap]]]) });
      await tick();
      clickCardQuote('gd');
      await tick();
      var drawerEl = host.querySelector('.dam-tl-drawer');
      var drawerText = drawerEl ? drawerEl.textContent : '';
      var expLabel = g === 'B' ? 'B原随记 / 写入上下文（未核验）' : g === 'C' ? 'C可能相关的对话（未核验）' : 'D未定位出处';
      ok('drawer grade ' + g + ' label exact', drawerText.indexOf(expLabel) !== -1, drawerText.slice(0, 80));
      if (g === 'D') {
        ok('grade D never renders forged message text', drawerText.indexOf('伪造原话绝不应该出现') === -1 && drawerText.indexOf('should-not-show') === -1);
        var disBtns = Array.prototype.slice.call(drawerEl.querySelectorAll('.dam-tl-intent')).every(function (b) { return b.disabled; });
        ok('grade D disables openSession and copy buttons', disBtns);
      }
      if (g === 'B') ok('grade B shows inbox record and button', drawerText.indexOf('这是一条写入前的原始随记内容') !== -1 && drawerText.indexOf('查看原始随记') !== -1);
      var dClose = drawerEl.querySelector('[aria-label="关闭预览"]');
      DOM.flushSync(function () { dClose.click(); });
      ok('close button dismisses drawer grade ' + g, !host.querySelector('.dam-tl-drawer'));
    }

    var ssrHost = document.createElement('div'); document.body.appendChild(ssrHost); DC.createRoot(ssrHost).render(R.createElement(Body, { sessionId: 's-ssr', snapshot: snap, planTasks: ['任务甲'] })); await new Promise(function (r) { setTimeout(r, 30); });
    ok('SSR render works without Hook errors', ssrHost.innerHTML.indexOf('dam-tl-root') !== -1 && ssrHost.textContent.indexOf('任务甲') !== -1);
    ok('CSS box-sizing scoped to .dam-tl-root', comps.TIMELINE_CSS_TEXT.indexOf('.dam-tl-root *') !== -1 && comps.TIMELINE_CSS_TEXT.indexOf('}*') === -1);
    root.unmount();
    window.__smoke.done = true; report();
  } catch (err) {
    window.__smoke.failures.push('EXCEPTION: ' + String((err && err.stack) || err));
    window.__smoke.done = true; report();
  }
})();`

function baseHtml(extraCss, bodyAttr) {
  return '<!doctype html><html><head><meta charset="utf-8"><style>' + HOST_THEME_CSS + '\n' + extraCss + '</style></head><body' + (bodyAttr || '') + '>'
}

const smokeHtml = baseHtml('body{margin:0;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-family:var(--dsw-font-family,"Segoe UI","Microsoft YaHei",sans-serif);--dsh-content-font-size:13px}.frame{width:280px;height:100vh;overflow:hidden;position:relative}#smoke{display:none}')
  + '<div class="frame" id="host"></div><pre id="smoke"></pre>'
  + scriptTag(PRE_LOADER_JS) + bundleTags + scriptTag(BROWSER_INIT + '\n' + inPageTest) + '</body></html>'
const smokeHtmlPath = path.join(TMP_ROOT, 'timeline-native-smoke.html')
fs.writeFileSync(smokeHtmlPath, smokeHtml, 'utf8')

function sleep(ms) { return new Promise(r => setTimeout(r, ms)) }

async function withEdgeCdp(viewportW, viewportH, fn) {
  const profile = path.join(TMP_ROOT, 'cdp-prof-' + viewportW + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6))
  fs.mkdirSync(profile, { recursive: true })
  const child = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--remote-debugging-port=0',
    '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-component-update', '--disable-sync',
    '--disable-extensions', '--disable-breakpad', '--disable-crash-reporter',
    '--hide-scrollbars', '--force-device-scale-factor=1', 'about:blank'
  ], { env: { ...process.env, APPDATA: profile, LOCALAPPDATA: profile, TEMP: profile, TMP: profile }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  const wsUrl = await new Promise((resolve, reject) => {
    let buf = ''
    const timer = setTimeout(() => reject(new Error('CDP startup timeout: ' + buf)), 15000)
    child.stderr.on('data', chunk => {
      buf += String(chunk)
      const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/)
      if (m) { clearTimeout(timer); resolve(m[1]) }
    })
    child.on('exit', code => { clearTimeout(timer); reject(new Error('Edge exited early ' + code)) })
  })
  const browserWs = new WebSocket(wsUrl)
  await new Promise((res, rej) => { browserWs.onopen = res; browserWs.onerror = rej })
  let msgId = 1
  function sendOn(ws, method, params, sessionId) {
    return new Promise((resolve, reject) => {
      const id = msgId++
      const onMsg = ev => {
        const d = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'))
        if (d.id === id) { ws.removeEventListener('message', onMsg); d.error ? reject(new Error(JSON.stringify(d.error))) : resolve(d.result) }
      }
      ws.addEventListener('message', onMsg)
      ws.send(JSON.stringify({ id, method, params: params || {}, ...(sessionId ? { sessionId } : {}) }))
    })
  }
  try {
    const { targetId } = await sendOn(browserWs, 'Target.createTarget', { url: 'about:blank' })
    const { sessionId } = await sendOn(browserWs, 'Target.attachToTarget', { targetId, flatten: true })
    await sendOn(browserWs, 'Page.enable', {}, sessionId)
    await sendOn(browserWs, 'Runtime.enable', {}, sessionId)
    await sendOn(browserWs, 'Emulation.setDeviceMetricsOverride', { width: viewportW, height: viewportH, deviceScaleFactor: 1, mobile: false }, sessionId)
    return await fn(async (method, params) => sendOn(browserWs, method, params, sessionId))
  } finally {
    try { browserWs.close() } catch (_) {}
    child.kill('SIGKILL')
  }
}

async function evalJs(send, expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (r.exceptionDetails) throw new Error('eval exception: ' + JSON.stringify(r.exceptionDetails).slice(0, 400))
  return r.result.value
}

const smokeResult = await withEdgeCdp(280, 1400, async (send) => {
  await send('Page.navigate', { url: pathToFileURL(smokeHtmlPath).href })
  for (let i = 0; i < 100; i++) {
    await sleep(100)
    if (await evalJs(send, 'window.__smoke && window.__smoke.done === true')) break
  }
  return await evalJs(send, 'window.__smoke')
})

const darkCheckHtmlPath = path.join(TMP_ROOT, 'dark-theme-check.html')
fs.writeFileSync(darkCheckHtmlPath, baseHtml('body{margin:0;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}', ' data-ds-dark-theme') + '<div>x</div></body></html>', 'utf8')
const darkBg = await withEdgeCdp(280, 800, async (send) => {
  await send('Page.navigate', { url: pathToFileURL(darkCheckHtmlPath).href })
  for (let i = 0; i < 40; i++) { await sleep(100); const ready = await evalJs(send, '!!document.body && document.readyState === "complete"'); if (ready) break }
  return await evalJs(send, 'getComputedStyle(document.body).backgroundColor')
})

function buildShotPage({ dark, mode, width, height }) {
  const sampleSnap = {
    schema: 'dam.timeline.v1',
    timeBasis: { dayBoundaryMinutes: 450, timeZone: 'host-local' },
    focus: [{ eventId: 'e1', name: 'Memory V2 主线', doing: '核对跨会话搜索的返回结构。', next: '用小 limit 复测四组关键词', reason: 'session', checkpointCount: 6, progress: 75 }],
    upcomingActions: [
      { eventId: 'u1', label: '复查未排期任务' },
      { eventId: 'u2', label: '补齐来源说明' },
      { eventId: 'u3', label: '整理对比表' }
    ],
    history: { mode: 'groups', items: [
      { key: 'g1', day: 'TODAY', eventId: 'e1', eventName: 'Memory V2 主线', eventStatus: 'active', latestAt: 0, count: 6, summary: '确定每组的采样次数', representativeKey: 'cp-a' },
      { key: 'g2', day: 'TODAY', eventId: 'e2', eventName: '白板整理', eventStatus: 'closed', latestAt: 0, count: 2, summary: '记录白板待办', representativeKey: 'cp-b' },
      { key: 'gy1', day: 'YDAY', eventId: 'e3', eventName: '搜索服务联调', eventStatus: 'active', latestAt: 0, count: 3, summary: '讨论控制返回会话数', representativeKey: 'cp-a' }
    ] },
    nextCursor: null, capabilities: { verifyOrigin: true }
  }
  const drawerEv = { grade: 'A', complete: true, label: '已核验出处', source: { sessionId: 'demo-memory-27', seqs: [86] }, messages: [
    { seq: 84, role: 'user', at: Date.now() - 200000, text: '先把两个小 limit 分开测。', target: false },
    { seq: 86, role: 'user', at: Date.now() - 160000, text: '先看真实耗时，每个词各测五次，取中位数。', target: true },
    { seq: 87, role: 'assistant', at: Date.now() - 140000, text: '我会同时记下每轮返回的数量。', target: false }
  ] }
  const setupObj = JSON.stringify({ sampleSnap, drawerEv })
  const pageScript = [
    'var cfg=' + setupObj + ', snap=cfg.sampleSnap, ev=cfg.drawerEv;',
    'var now=new Date(), pad=function(n){return n<10?"0"+n:""+n;}, memoryNow=new Date(now.getTime()-450*60000);',
    'var today=new Date(memoryNow.getFullYear(),memoryNow.getMonth(),memoryNow.getDate(),12,0,0,0), y=new Date(memoryNow.getFullYear(),memoryNow.getMonth(),memoryNow.getDate()-1,12,0,0,0);',
    'var dstr=today.getFullYear()+"-"+pad(today.getMonth()+1)+"-"+pad(today.getDate()), ystr=y.getFullYear()+"-"+pad(y.getMonth()+1)+"-"+pad(y.getDate());',
    'snap.history.items[0].day=dstr; snap.history.items[1].day=dstr; snap.history.items[2].day=ystr;',
    'snap.history.items[0].latestAt=today.getTime(); snap.history.items[1].latestAt=today.getTime()-3600000; snap.history.items[2].latestAt=y.getTime();',
    'var plan={activeTreeId:"t1",trees:[{id:"t1",tasks:[{id:"p1",title:"复查未排期任务",status:"active"},{id:"p2",title:"补齐来源说明",status:"pending"}]}]};',
    'var props={sessionId:"shot-sess",snapshot:snap,planTasks:[],useProjection:function(){return plan;},evidenceMap:{"cp-a":ev},api:{openSession:function(){}}}',
  ].join('')
  const mountCall = 'var R=window.loadModule("react"),DC=window.loadModule("client.react-dom-client.js");var c=window.__TL_MOD__.createTimelineComponents({h:R.createElement,React:R,useState:R.useState,useEffect:R.useEffect,useMemo:R.useMemo,useRef:R.useRef});DC.createRoot(document.getElementById("host")).render(R.createElement(c.TimelineBody,props));'
  const clickJs = mode === 'drawer' ? 'setTimeout(function(){var card=document.querySelector("[data-group-key=\u0027g1\u0027]");var btn=card&&Array.prototype.slice.call(card.querySelectorAll("button")).find(function(b){return b.textContent==="查看原话";});if(btn)btn.click();},250);' : ''
  return [
    baseHtml('html,body{margin:0;padding:0;width:' + width + 'px;height:100%;overflow:hidden;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-family:var(--dsw-font-family,"Segoe UI","Microsoft YaHei",sans-serif);--dsh-content-font-size:13px}#host{width:' + width + 'px;height:' + height + 'px;overflow:hidden;position:relative}', dark ? ' data-ds-dark-theme' : ''),
    '<div id="host"></div>',
    scriptTag(PRE_LOADER_JS), bundleTags,
    scriptTag(BROWSER_INIT + '\n' + pageScript + '\n' + mountCall + '\n' + clickJs),
    '</body></html>'
  ].join('')
}
async function captureShot(name, width, height, html) {
  const htmlPath = path.join(TMP_ROOT, name + '.html')
  fs.writeFileSync(htmlPath, html, 'utf8')
  const outPng = path.join(SHOTS_DIR, name + '.png')
  if (fs.existsSync(outPng)) fs.unlinkSync(outPng)
  return await withEdgeCdp(width, height, async (send) => {
    await send('Page.navigate', { url: pathToFileURL(htmlPath).href })
    for (let i = 0; i < 40; i++) { await sleep(80); const okM = await evalJs(send, '!!document.querySelector(".dam-tl-root")'); if (okM) break }
    await sleep(900)
    const metrics = await evalJs(send, '(() => { const r = document.querySelector(".dam-tl-root"); if (!r) return { missing: true }; const rr = r.getBoundingClientRect(); let over = 0; for (const el of r.querySelectorAll("*")) { if (el.tagName === "STYLE") continue; const b = el.getBoundingClientRect(); if (b.width && (b.right > rr.right + 1 || b.left < rr.left - 1)) over++; } return { innerW: window.innerWidth, bg: getComputedStyle(document.body).backgroundColor, rootBg: getComputedStyle(r).backgroundColor, rootW: rr.width, scrollW: r.scrollWidth, clientW: r.clientWidth, overflowingEls: over, hasDrawer: !!document.querySelector(".dam-tl-drawer") }; })()')
    const shot = await send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(outPng, Buffer.from(shot.data, 'base64'))
    return { path: outPng, bytes: fs.statSync(outPng).size, metrics }
  })
}

const shot1 = await captureShot('native-day-280', 320, 920, buildShotPage({ width: 320, height: 920, dark: false, mode: 'main' }))
const shot2 = await captureShot('native-day-drawer', 340, 860, buildShotPage({ width: 340, height: 860, dark: false, mode: 'drawer' }))
const shot3 = await captureShot('native-night-280', 320, 920, buildShotPage({ width: 320, height: 920, dark: true, mode: 'main' }))
const shot4 = await captureShot('native-night-drawer', 340, 860, buildShotPage({ width: 340, height: 860, dark: true, mode: 'drawer' }))

if (shot1.metrics.overflowingEls > 0 || shot1.metrics.innerW !== 320) smokeResult.failures.push('day-320 shot overflow: ' + JSON.stringify(shot1.metrics))
if (shot3.metrics.overflowingEls > 0 || shot3.metrics.bg === shot1.metrics.bg) smokeResult.failures.push('night-280 shot background not dark or overflow: ' + JSON.stringify(shot3.metrics))
if (!shot2.metrics.hasDrawer) smokeResult.failures.push('day-drawer shot did not render inline drawer')
if (!shot4.metrics.hasDrawer) smokeResult.failures.push('night-drawer shot did not render inline drawer')

fs.writeFileSync(path.join(OUT_DIR, 'cr10-result.json'), JSON.stringify({
  reactVersion: smokeResult.reactVersion, checks: smokeResult.checks, failures: smokeResult.failures,
  darkThemeBodyBg: darkBg, shots: [shot1, shot2, shot3, shot4]
}, null, 2), 'utf8')

if (smokeResult.failures.length || !smokeResult.done) {
  console.error('CR-10 FAILED', JSON.stringify(smokeResult.failures, null, 2))
  process.exit(1)
}
console.log('CR-10 PASS (' + smokeResult.checks.length + ' assertions), darkBg=' + darkBg)
console.log('shots:', JSON.stringify([shot1, shot2, shot3, shot4].map(s => ({ path: s.path, bytes: s.bytes, innerW: s.metrics.innerW, overflowingEls: s.metrics.overflowingEls, bg: s.metrics.bg, hasDrawer: s.metrics.hasDrawer }))))