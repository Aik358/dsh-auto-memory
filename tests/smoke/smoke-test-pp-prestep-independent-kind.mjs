import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createHarness } from './_harness.mjs';

const T = createHarness('pp-prestep');
const path = await import('node:path');
const os = await import('node:os');
const OUT = process.env.PP_PRESTEP_ASAR_OUT || path.join(process.env.TEMP || os.tmpdir(), 'dam-pp-prestep-asar-' + process.pid);
function findSessionStore(dir) {
  const cands = [
    path.join(dir, 'node_modules', '@deepseek-ai', 'dsh-session-store', 'lib', 'index.js'),
    path.join(dir, '@deepseek-ai', 'dsh-session-store', 'lib', 'index.js'),
  ];
  for (const c of cands) if (fs.existsSync(c)) return c;
  return null;
}
// Run extraction into a node_modules-backed layout so Node ESM bare specifiers (e.g. @deepseek-ai/cordis) resolve normally
const NM_DIR = path.join(OUT, 'node_modules');
fs.mkdirSync(NM_DIR, { recursive: true });
let sessionStorePath = findSessionStore(NM_DIR);
if (!sessionStorePath) {
  const rawOut = path.join(OUT, '_raw');
  const extraction = spawnSync(process.execPath, ['tools/extract-asar-libs.mjs', rawOut], { cwd: process.cwd(), encoding: 'utf8', timeout: 180000 });
  if (extraction.status !== 0) { console.error(extraction.stdout); console.error(extraction.stderr); throw new Error('failed to extract compiled host libs'); }
  // Link top-level package scopes/dirs into NM_DIR (junctions so cross-package imports resolve from one node_modules)
  for (const entry of fs.readdirSync(rawOut, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith('@')) {
      const scopeDir = path.join(NM_DIR, entry.name);
      fs.mkdirSync(scopeDir, { recursive: true });
      for (const pkg of fs.readdirSync(path.join(rawOut, entry.name))) {
        const dst = path.join(scopeDir, pkg);
        if (!fs.existsSync(dst)) fs.symlinkSync(path.join(rawOut, entry.name, pkg), dst, 'junction');
      }
    } else {
      const dst = path.join(NM_DIR, entry.name);
      if (!fs.existsSync(dst)) fs.symlinkSync(path.join(rawOut, entry.name), dst, 'junction');
    }
  }
  sessionStorePath = findSessionStore(NM_DIR);
}
if (!sessionStorePath) throw new Error('failed to locate extracted dsh-session-store');
const ssUrl = pathToFileURL(sessionStorePath).href;
const SS = await import(ssUrl);
const KIND = 'pp-prestep-probe';
function makeSession(id) {
  const events = [];
  const data = { events, header: { id, isSeeded: false }, inheritedEventCount: 0, isEmpty: true, snapshotEvents: () => events.slice(), readEvents: () => events.slice(), append: batch => { for (const event of batch) events.push(event); } };
  return new SS.Session(data, 'create', []);
}
const message = (id, version) => ({ role:'user', id, source:{kind:KIND,form:'snapshot',sections:[{name:KIND,text:'recall payload '+version}]}, content:[{type:'text',text:'recall payload '+version}] });

// 1. Real Session.append -> real Session.deriveMessages with a custom source kind.
const s1 = makeSession('pp-prestep-flow');
const decision = { kind:'enter', messages:[message('custom-kind-message', 1)] };
const firstEvent = s1.append('user/message', decision.messages[0], { surfaceOp:'append' });
T.ok(s1.deriveMessages().some(m => m.id === 'custom-kind-message' && m.source.kind === KIND), 'A1 自定义 kind 消息进入 deriveMessages');
T.ok(s1.deriveMessages()[0].source.kind === KIND, 'A1b source.kind 保留为 ' + KIND);
const negativeSession = makeSession('pp-prestep-omitted');
T.ok(!negativeSession.deriveMessages().some(m => m.id === 'custom-kind-message'), 'negative path: omitted message is absent from deriveMessages');

// 2. Throttle decisions count calls to the real append method.
let version=1, lastVersion=0, savedSeq, appendCalls=0;
const preStep = () => { if (version===lastVersion && s1.surface.nodes.includes(savedSeq)) return; const e=s1.append('user/message',message('throttled-'+version,version),{surfaceOp:'append'}); appendCalls++; savedSeq=e.seq; lastVersion=version; };
preStep(); const callsAfterFirst=appendCalls; preStep(); const callsAfterSecond=appendCalls;
T.eq(callsAfterSecond-callsAfterFirst,0,'same version second pre-step calls real append zero times');
version=2; preStep(); T.eq(appendCalls-callsAfterSecond,1,'negative path: changed version calls real append once');

// 3. Sequence returned by real append is present in the real surface.
const seqEvent=s1.append('user/message',message('seq-check',3),{surfaceOp:'append'});
T.ok(s1.surface.nodes.includes(seqEvent.seq),'real append seq is included in real surface.nodes');
T.ok(!s1.surface.nodes.includes(seqEvent.seq+10000),'negative path: unknown seq is not included');

// 4. Real replacement submission removes the old event seq from the real surface.
const s4=makeSession('pp-prestep-replace');
const old=s4.append('user/message',message('before-replace',1),{surfaceOp:'append'});
T.ok(s4.surface.nodes.includes(old.seq),'negative path baseline: old seq is visible before replace');
s4.append('user/message',message('after-replace',2),{surfaceOp:{op:'replace',startSeq:old.seq,endSeq:old.seq},sourceEventSeqs:[old.seq]});
T.ok(!s4.surface.nodes.includes(old.seq),'real replace removes old seq from real surface.nodes');
T.done();