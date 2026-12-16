import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'

// Contract-only check against the installed RC1 package. Functional receipt
// behavior is exercised by smoke-test-issue604-rc1-receipts.mjs.
const exe = process.env.DSH_NODE_EXECUTABLE
const install = process.env.DSH_INSTALL_DIR
if (!exe || !install) {
  console.log('SKIP RC1 native contract: DSH_NODE_EXECUTABLE/DSH_INSTALL_DIR unavailable')
  process.exit(0)
}
const packageDir = path.join(install, '..', 'dsh-subagent')
const script = String.raw`
const fs=require('node:fs');
const pkg=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));
const src=fs.readFileSync(process.argv[2],'utf8');
const cleanup=src.indexOf('this.resident.delete(childId)');
const resolve=src.indexOf('activation.result.resolve(result)');
console.log(JSON.stringify({
  version:pkg.version,
  flatParent:src.includes('this.ctx.get("agents")?.get(spec.parent.id)'),
  resultShape:/const result = diagnostic === void 0[\s\S]*output,[\s\S]*stopReason[\s\S]*\} : \{[\s\S]*output,[\s\S]*stopReason,[\s\S]*diagnostic/.test(src),
  diagnosticField:src.includes('activation.failureAt === void 0 ? endingDiagnostic'),
  cleanupBeforeResolve:cleanup >= 0 && resolve > cleanup,
  getProvider:src.includes('getProvider(name)'),
}));
`
const run = spawnSync(exe, ['-e', script, '--', path.join(packageDir, 'package.json'), path.join(packageDir, 'lib', 'index.js')], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  encoding: 'utf8',
  windowsHide: true,
  timeout: 30000,
})
assert.equal(run.status, 0, run.stderr || String(run.error || 'native contract probe failed'))
const observed = JSON.parse(run.stdout.trim().split(/\r?\n/).at(-1))
// The five source-contract probes below were re-verified on 0.3.0-rc.2
// (2026-12-15 host upgrade): flatParent=true resultShape=true diagnosticField=true
// cleanupBeforeResolve=true getProvider=true. Accept both known hosts so this
// stays a contract check rather than a stale pin on the patch version.
assert.ok(observed.version === '0.3.0-rc.1' || observed.version === '0.3.0-rc.2', 'unexpected host version ' + observed.version)
for (const key of ['flatParent', 'resultShape', 'diagnosticField', 'cleanupBeforeResolve', 'getProvider']) {
  assert.equal(observed[key], true, key)
}
console.log('RC1 native contract PASS: version=' + observed.version + ' flatParent=true resultShape=true diagnostic=true cleanupBeforeResolve=true getProvider=true')
