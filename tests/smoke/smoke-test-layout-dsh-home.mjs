import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createHarness } from './_harness.mjs'

const T = createHarness('layout-dsh-home')
const profile = T.isolatedHome()
profile.applyEnv()
T.onCleanup(profile.restoreEnv)
const a = T.tmpdir()
const b = T.tmpdir()
process.env.DSH_HOME = a

const { layoutRoots, projectDir, resolveLayout, userDir, workspacesRoot } = await import('../../lib/datadir.js')
const { MemoryEngine } = await import('../lib/audit-engine.mjs')
const engine = new MemoryEngine()
const { memoryRoot, userMemoryDir, projectMemoryDir } = engine.config
const ws = 'sample project'
const opts = { ws, memoryRoot, userMemoryDir, projectMemoryDir }
const projectAt = root => path.join(root, 'memory', 'workspaces', '--sample project--')

// 直接使用出厂配置，避免先转换成绝对路径而绕过波浪号展开。
function checkDefaults(root, label) {
  const result = layoutRoots(opts)
  T.eq(result.userDir, path.join(root, 'memory'), label + ' 用户目录')
  T.eq(result.projectDir, projectAt(root), label + ' 工作区目录')
  T.eq(result.userDir, engine.userDirOf(), label + ' 与引擎用户目录一致')
  T.eq(result.projectDir, engine.projectDirOf(ws), label + ' 与引擎项目目录一致')
}
checkDefaults(a, '自定义根 A')
T.eq(resolveLayout('user', { ...opts, dshHome: b }), path.join(b, 'memory'), '显式根优先于环境')
T.eq(resolveLayout('project', { ...opts, dshHome: b }), projectAt(b), '项目解析传递显式根')
T.eq(projectDir({ ws, dshHome: b }).dir, projectAt(b), '无 memoryRoot 时也传递显式根')
T.eq(userDir({ userMemoryDir: '~/.dsh' }), a, '仅根目录')
T.eq(userDir({ userMemoryDir: '~\\.dsh\\memory' }), path.join(a, 'memory'), '反斜杠分隔符')
T.eq(userDir({ userMemoryDir: '~/.dsh-other' }), path.join(profile.home, '.dsh-other'), '近似前缀不重定向')
T.eq(userDir({ userMemoryDir: '~/custom' }), path.join(profile.home, 'custom'), '普通用户相对路径不变')
T.eq(userDir({ userMemoryDir, home: b }), path.join(b, '.dsh', 'memory'), '保留显式 home 展开')
T.eq(workspacesRoot({ memoryRoot, home: b, dshHome: a }), path.join(b, '.dsh', 'memory', 'workspaces'), '显式 home 优先于 dshHome')
T.eq(userDir({ userMemoryDir: b }), b, '绝对用户目录优先')
T.eq(workspacesRoot({ memoryRoot: b }), b, '绝对工作区根优先')
T.eq(projectDir({ ...opts, projectMemoryDir: b }).dir, b, '绝对项目目录优先')

process.env.DSH_HOME = b
checkDefaults(b, '切换到 B')
delete process.env.DSH_HOME
checkDefaults(path.join(profile.home, '.dsh'), '默认根')

// 有配置只计算路径。缺省时仍由 memoryDir 补齐旧目录。
const legacy = T.tmpdir()
const old = path.join(legacy, 'memory', 'workspaces-pre')
mkdirSync(old, { recursive: true })
writeFileSync(path.join(old, 'example'), 'sample')
const root = workspacesRoot({ memoryRoot, dshHome: legacy })
T.eq(root, path.join(legacy, 'memory', 'workspaces'), '配置中的默认路径使用指定根')
T.ok(!existsSync(root), '显式路径不触发迁移')
projectDir({ ws, dshHome: legacy })
T.ok(existsSync(path.join(root, 'example')), '缺省路径仍触发旧目录补齐')
T.done()
