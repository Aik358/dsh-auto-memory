// 回归：fv2 发射 reason 里的 dense 必须是**真实稠密分**，不是缺失后的 0.00。
// 背景：python/worker_semantic_v1.py::_build_fv2_activation 从 out['features'] 快照读 denseTop，
//   而 m7_activation_features_v2.finish() 的快照只装 intentProb/…/margin，**没有 denseTop**
//   ⇒ dense=% .2f 恒为 0.00（同一 observation 的 v1 shadow 行 denseTop=0.68x）。
//   用户可见后果：注入侧 [Retrieved memory reference] 的 Reason 行写 dense=0.00，
//   把「语义确实参与」读成「语义臂没工作、落到词法」——诊断与真实行为脱钩。
// 判据：真执行 worker 的构造器 + 真策略工件；快照必须带 denseTop，reason 数值与实际稠密分一致。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repo = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))))
const pyDir = path.join(repo, 'python')
const py = process.env.DAM_PYTHON || 'python'

const probe = String.raw`
import json, os, sys
sys.path.insert(0, os.environ['DAM_PY_DIR'])
import worker_semantic_v1 as w
import m7_activation_features_v2 as featv2
pd = os.path.join(os.environ['DAM_PY_DIR'], 'policies')
loaded = featv2.load_and_verify_policy(os.path.join(pd, 'recall_intent_lr_v1.json'), os.path.join(pd, 'activation_policy_v2.json'))
head, pol = loaded['head'], loaded['policy']

TRUE_DENSE = 0.6839
TRUE_MARGIN = 0.0461
features = {'id': 'obs', 'text': '之前为什么选 BGE-M3？',
            'denseTop': TRUE_DENSE, 'margin': TRUE_MARGIN, 'containment': 0.2,
            'mark': 1, 'nCand': 8, 'candidateHit': True, 'hardGates': {},
            'requiresRelayFlag': False, 'piiClass': 'unknown'}
out = featv2.decide_activation_v2(features, head, pol)

class Stub(w.SemanticWorker):
    def __init__(self):
        self.activation_policy = {'levelBands': [[0.9, 'hint'], [0.5, 'excerpt']],
                                  'maxCandidates': 3, 'tOn': 0.62, 'tOff': 0.52,
                                  'cooldownObs': 3, 'ttlSteps': 3}
        self._fv2 = {'policy': pol}

engine = object.__new__(Stub)
Stub.__init__(engine)
cands = [{'memoryId': 'mem_a', 'anchorId': 'memory:mem_a', 'scope': 'Workspace',
          'sourceRef': 'workspace:MEMORY.md', 'sourceEpoch': 'e1', 'sourceVersion': 1,
          'fileDigest': 'd'*64, 'recordDigest': 'r'*64, 'score': TRUE_DENSE,
          'excerpt': 'BGE-M3 的选型理由'}]
req = {'sentAt': 1, 'workerEpoch': 'wk_pre_fixture'}
p = {'observationId': 'obs_pre_fixture', 'session': {'sessionId': 's', 'agentId': 'a', 'workspaceKey': 'D:/tmp/ws', 'scope': 'Workspace'},
     'cursor': {'contextVersion': 1}, 'index': {'memoryIndexVersion': 'idx_pre_x'}}
act = engine._build_fv2_activation(req, p, cands, out)
print(json.dumps({'decision': out.get('decision'), 'lane': (out.get('features') or {}).get('lane'),
                  'snapshotKeys': sorted((out.get('features') or {}).keys()),
                  'reason': (act or {}).get('threshold', {}).get('reason', '')}, ensure_ascii=False))
`

const runPy = () => JSON.parse(execFileSync(py, ['-c', probe], {
  env: { ...process.env, DAM_PY_DIR: pyDir, PYTHONIOENCODING: 'utf-8' }, encoding: 'utf8', timeout: 120000,
}).trim().split('\n').pop())

const r = runPy()
assert.ok(r.decision, 'real fv2 decision produced (not a stub)')
assert.ok(r.snapshotKeys.includes('denseTop'), '★ fv2 features snapshot carries denseTop (was omitted): ' + r.snapshotKeys.join(','))
assert.equal(r.snapshotKeys.includes('margin'), true, 'margin stays in snapshot')
assert.match(r.reason, /dense=0\.68/, '★ reason reports the real dense score, not 0.00: ' + r.reason)
const m = r.reason.match(/margin=([0-9.]+)/)
assert.ok(m, 'margin present in reason')
assert.equal(Number(m[1]).toFixed(2), '0.05', 'margin keeps its true value: ' + r.reason)
// Same contract on the JS decision core: the snapshot it returns must expose the dense
// raw value, so a reader of a JS-decided row sees the same numbers as the Python path.
{
  const mod = await import(pathToFileURL(path.join(repo, 'lib/semantic-decide.js')).href)
  const pol = mod.loadAndVerifyPolicy(
    path.join(repo, 'lib/policies/recall_intent_lr_v1.json'),
    path.join(repo, 'lib/policies/activation_policy_v2.json'))
  const out = mod.decideActivationV2({
    text: '之前为什么选 BGE-M3？', denseTop: 0.6839, margin: 0.0461,
    containment: 0.2, mark: 1, nCand: 8, candidateHit: true,
  }, pol.head, pol.policy)
  assert.ok(out && out.features, 'real JS decision produced')
  assert.equal(out.features.denseTop, 0.6839, '★ JS fv2 snapshot carries denseTop')
  assert.equal(out.features.containment, 0.2, 'JS fv2 snapshot carries containment')
  assert.equal(typeof out.features.margin, 'number', 'margin still reported')
}
console.log('PASS fv2 emit reason keeps the real dense score (' + r.reason.trim() + ')')