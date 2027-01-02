import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { createHarness } from './_harness.mjs'

const T = createHarness('issue622-tier0-home')
const profile = T.isolatedHome()
profile.applyEnv()
T.onCleanup(profile.restoreEnv)
// 即使旧版绕过 DSH_HOME，也只能写入临时用户目录。
if (resolve(homedir()) !== resolve(profile.home)) throw new Error('未隔离用户主目录')

const fallback = join(profile.home, '.dsh')
const a = T.tmpdir()
const b = T.tmpdir()
// #622 只验证台账随 DSH_HOME 隔离。这里的 userDir() 不读取自定义 userMemoryDir 配置。
const file = root => join(root, 'memory', 'tier0-usage.json')
const item = { id: 'mem_' + 'a'.repeat(32), title: 'sample' }
const entry = root => existsSync(file(root))
  ? JSON.parse(readFileSync(file(root), 'utf8'))['id:' + item.id] : undefined

process.env.DSH_HOME = a
const { tier0MarkSeenPre, tier0MarkUsedPre, tier0RotationLinesPre } =
  await import('../../lib/tier0-usage.js')
tier0MarkSeenPre([item])
tier0MarkUsedPre({ expand: item.id })
T.eq(entry(a)?.seen, 1, '曝光写入 A')
T.eq(entry(a)?.used, 1, '召回更新 A 的同一条记录')
T.ok(!existsSync(file(fallback)), '自定义根不创建默认台账')

process.env.DSH_HOME = b
const rotate = () => tier0RotationLinesPre({ candidatesAll: [item] }, 1)
T.eq(rotate().length, 1, '轮换返回一项')
T.eq(entry(b)?.seen, 1, '切换后轮换只计入 B')
T.eq(entry(b)?.used, 0, 'B 不继承 A 的召回')
T.eq(entry(a)?.seen, 1, 'A 的曝光不变')

delete process.env.DSH_HOME
tier0MarkSeenPre([item])
T.eq(entry(fallback)?.seen, 1, '未设置 DSH_HOME 时回到默认目录')

// 用普通文件占住 memory 路径，跨平台模拟无法建目录。
process.env.DSH_HOME = T.tmpdir()
writeFileSync(join(process.env.DSH_HOME, 'memory'), '')
T.eq(rotate().length, 1, '统计写入失败不影响轮换')
T.eq(entry(fallback)?.seen, 1, '写入失败不串到默认台账')
T.done()
