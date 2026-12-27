import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { computeCheckpointTextFingerprintPre, getOriginLinkPre, upsertOriginLinkPre } from '../../lib/recall/origin-link-store.js'
let pass = 0, fail = 0
async function test(name, fn) { try { await fn(); pass++; console.log('  PASS - ' + name) } catch (error) { fail++; console.log('  FAIL - ' + name + '\n' + (error && error.stack ? error.stack : error)) } }
const tempRoot = process.env.ORIGINMOD_TMP_DIR || 'D:/mv2-research-output/tmp/originmod-work'
await fs.mkdir(tempRoot, { recursive: true })
const runRoot = await fs.mkdtemp(path.join(tempRoot, 'origin-link-store-'))
const storePath = path.join(runRoot, 'origin-links.json')
await test('fingerprint normalizes whitespace and NFKC forms', () => { assert.equal(computeCheckpointTextFingerprintPre('  origin\r\n link  '), computeCheckpointTextFingerprintPre('origin link')); assert.equal(computeCheckpointTextFingerprintPre('Ａ'), computeCheckpointTextFingerprintPre('A')) })
await test('20 concurrent distinct upserts persist every key', async () => { await Promise.all(Array.from({ length: 20 }, (_, index) => upsertOriginLinkPre(storePath, { eventId: 'evt_' + String(index).padStart(8, '0'), cpKey: 'cp-' + index, text: 'checkpoint body ' + index, level: 'C', kindLabel: 'candidate-search', candidates: [{ sessionId: 's-' + index, seq: index + 1 }] }, { nowMs: 1700000000000 + index }))); const parsed = JSON.parse(await fs.readFile(storePath, 'utf8')); assert.equal(Object.keys(parsed.links).length, 20); for (let index = 0; index < 20; index++) { const found = await getOriginLinkPre(storePath, 'evt_' + String(index).padStart(8, '0'), 'cp-' + index, 'checkpoint body ' + index); assert.equal(found.found, true); assert.equal(found.link.algorithmVersion, '1') } })
await test('changed checkpoint body invalidates derived sidecar', async () => { assert.deepEqual(await getOriginLinkPre(storePath, 'evt_00000003', 'cp-3', 'edited checkpoint body'), { found: false, stale: true }) })
await test('matching checkpoint body returns link', async () => { const result = await getOriginLinkPre(storePath, 'evt_00000003', 'cp-3', 'checkpoint body 3'); assert.equal(result.found, true); assert.equal(result.link.eventId, 'evt_00000003') })
await test('corrupt JSON returns diagnostic and next upsert resets safely', async () => { const corruptPath = path.join(runRoot, 'corrupt.json'); await fs.writeFile(corruptPath, '{broken', 'utf8'); assert.deepEqual(await getOriginLinkPre(corruptPath, 'evt_bad0000', 'cp', 'text'), { found: false, error: 'link-store-corrupt' }); await upsertOriginLinkPre(corruptPath, { eventId: 'evt_bad0000', cpKey: 'cp', text: 'recovered', level: 'D', kindLabel: 'unresolved' }); const recovered = await getOriginLinkPre(corruptPath, 'evt_bad0000', 'cp', 'recovered'); assert.equal(recovered.found, true); assert.equal(recovered.link.level, 'D') })
await test('store contains no checkpoint plaintext', async () => { const body = await fs.readFile(storePath, 'utf8'); assert.equal(body.includes('checkpoint body 3'), false) })
console.log('\n[origin-link-store] ' + pass + ' passed, ' + fail + ' failed')
process.exitCode = fail === 0 ? 0 : 1
