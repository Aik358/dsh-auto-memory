/**
 * upgrade-source-coverage.js —— 升级迁移「来源覆盖」纯只读预检与来源指引构造。
 *
 * 生产布局（记忆库工作区目录 projectDir）：
 *   - handoff/PLAN.md               白板
 *   - <root>/YYYY-MM-DD.md          日期日志（projectDir 第一层普通文件，不递归、不在 handoff/ 下）
 *   - <root>/MEMORY.md              项目笔记
 *   - handoff/handoff-*.md          旧交接账本（handoff/ 第一层普通文件，不含 .bak，不递归 archive/）
 *
 * 铁律：仅依赖 node:fs / node:path；同步、只读、绝不写盘；任何异常安全降级为零值，永不抛出。
 */
import fs from 'node:fs'
import path from 'node:path'

const LEDGER_MAX_BYTES = 512 * 1024 // 每篇旧账本最多读取前 512 KiB
const LOG_NAME_RE = /^\d{4}-\d{2}-\d{2}\.md$/
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g

function safeProjectDir(input) {
  try {
    if (typeof input === 'string' && input.trim().length > 0) return path.resolve(input)
  } catch (_) {}
  return ''
}

function readRegularFileUtf8(filePath) {
  try {
    const st = fs.lstatSync(filePath)
    if (!st || !st.isFile() || st.isSymbolicLink()) return null
    return fs.readFileSync(filePath, 'utf8')
  } catch (_) {
    return null
  }
}

function isRegularDirectory(dirPath) {
  try {
    const st = fs.lstatSync(dirPath)
    return Boolean(st && st.isDirectory() && !st.isSymbolicLink())
  } catch (_) {
    return false
  }
}

function listMatchingFiles(dirPath, predicate) {
  const names = []
  if (!isRegularDirectory(dirPath)) return names
  let entries = []
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true })
  } catch (_) {
    return names
  }
  if (!Array.isArray(entries)) return names
  for (const ent of entries) {
    try {
      if (!ent || typeof ent.name !== 'string') continue
      if (!ent.isFile()) continue // 只看第一层普通文件，跳过目录/符号链接/子目录
      if (predicate(ent.name)) names.push(ent.name)
    } catch (_) {}
  }
  names.sort()
  return names
}

function readLedgerHeadChars(filePath) {
  let fd = null
  try {
    const st = fs.statSync(filePath)
    if (!st || !st.isFile()) return 0
    fd = fs.openSync(filePath, 'r')
    const size = st.size
    const want = Number.isFinite(size) && size >= 0 ? Math.min(size, LEDGER_MAX_BYTES) : LEDGER_MAX_BYTES
    if (want <= 0) return 0
    const buf = Buffer.alloc(want)
    const n = fs.readSync(fd, buf, 0, want, 0)
    return n > 0 ? buf.toString('utf8', 0, n).length : 0
  } catch (_) {
    return 0
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd) } catch (_) {}
    }
  }
}

/**
 * 只读统计一个工作区记忆目录的可迁移来源。
 * @param {string} projectDir 记忆库工作区目录（含 MEMORY.md、日期日志与 handoff/ 的那一层）
 * @returns {{projectDir:string,hasPlan:boolean,planChars:number,logCount:number,logChars:number,memoryNotesChars:number,hasMemoryNotes:boolean,ledgerCount:number,ledgerChars:number,hasAnyMigratableContent:boolean,summaryLine:string}}
 */
export function inspectWorkspaceSourcesPre(projectDir) {
  const dir = safeProjectDir(projectDir)
  const result = {
    projectDir: dir,
    hasPlan: false,
    planChars: 0,
    logCount: 0,
    logChars: 0,
    memoryNotesChars: 0,
    hasMemoryNotes: false,
    ledgerCount: 0,
    ledgerChars: 0,
    hasAnyMigratableContent: false,
    summaryLine: '',
  }
  try {
    if (!dir) {
      result.summaryLine = '白板0字 · 日志0篇 · MEMORY.md 0字 · 旧账本0篇'
      return result
    }
    if (!isRegularDirectory(dir)) {
      result.summaryLine = '白板0字 · 日志0篇 · MEMORY.md 0字 · 旧账本0篇'
      return result
    }
    const handoffDir = path.join(dir, 'handoff')
    const handoffDirIsRegular = isRegularDirectory(handoffDir)

    // 1) 白板：handoff/PLAN.md（原文字符数；hasPlan 看 trim 后是否非空）
    const planText = handoffDirIsRegular ? readRegularFileUtf8(path.join(handoffDir, 'PLAN.md')) : null
    if (typeof planText === 'string') {
      result.planChars = planText.length
      result.hasPlan = planText.trim().length > 0
    }

    // 2) 日期日志：root projectDir 第一层普通文件 YYYY-MM-DD.md，不递归
    const logFiles = listMatchingFiles(dir, (name) => LOG_NAME_RE.test(name))
    result.logCount = logFiles.length
    for (const name of logFiles) {
      const text = readRegularFileUtf8(path.join(dir, name))
      if (typeof text === 'string') result.logChars += text.length
    }

    // 3) MEMORY.md：去掉全体 HTML 注释后 trim 计长；>10 字视为有实质笔记
    const notesText = readRegularFileUtf8(path.join(dir, 'MEMORY.md'))
    if (typeof notesText === 'string') {
      const cleaned = notesText.replace(HTML_COMMENT_RE, '').trim()
      result.memoryNotesChars = cleaned.length
      result.hasMemoryNotes = cleaned.length > 10
    }

    // 4) 旧账本：handoff/ 第一层普通文件，handoff- 开头、.md 结尾、不含 .bak；每篇最多读前 512 KiB
    const ledgerFiles = handoffDirIsRegular ? listMatchingFiles(handoffDir, (name) => (
      name.startsWith('handoff-') && name.endsWith('.md') && !name.includes('.bak')
    )) : []
    result.ledgerCount = ledgerFiles.length
    for (const name of ledgerFiles) {
      result.ledgerChars += readLedgerHeadChars(path.join(handoffDir, name))
    }

    result.hasAnyMigratableContent = Boolean(
      result.hasPlan || result.logCount > 0 || result.hasMemoryNotes || result.ledgerCount > 0,
    )
    result.summaryLine = `白板${result.planChars}字 · 日志${result.logCount}篇 · MEMORY.md ${result.memoryNotesChars}字 · 旧账本${result.ledgerCount}篇`
  } catch (_) {
    result.hasAnyMigratableContent = Boolean(
      result.hasPlan || result.logCount > 0 || result.hasMemoryNotes || result.ledgerCount > 0,
    )
    result.summaryLine = `白板${result.planChars}字 · 日志${result.logCount}篇 · MEMORY.md ${result.memoryNotesChars}字 · 旧账本${result.ledgerCount}篇`
  }
  return result
}

function toCount(v) {
  const n = Number(v)
  if (!Number.isFinite(n) || n <= 0) return 0
  return Math.floor(n)
}

/**
 * 根据来源预检行生成 <=900 字符的中文迁移来源指引（供 manifest / 清单拼接）。
 * @param {object} rowInfo inspectWorkspaceSourcesPre 的返回对象或部分字段（可空/缺字段）
 * @returns {string}
 */
export function buildMigrationSourceGuidePre(rowInfo) {
  try {
    const r = rowInfo && typeof rowInfo === 'object' ? rowInfo : {}
    const ledgerCount = toCount(r.ledgerCount)
    const logCount = toCount(r.logCount)
    const hasMemoryNotes = r.hasMemoryNotes === true || r.hasMemoryNotes === 1 || r.hasMemoryNotes === 'true'
    const parts = []

    if (hasMemoryNotes) {
      const noteLen = toCount(r.memoryNotesChars)
      parts.push(
        `【MEMORY.md 项目笔记】本区 MEMORY.md 有实质笔记${noteLen > 0 ? `（去注释后约 ${noteLen} 字）` : ''}。` +
        "用当前工作区的 memory_read(kind='notes') 或分段有界 read（每次 limit<=100 行）读取 MEMORY.md，跨区来源按 manifest 提供的只读源文件工具读取，勿整文件硬吞超大文件。" +
        "把其中长期稳定的项目约定、架构事实、复用规则用 memory_note(kind='note',action='append',workspace=本区目录名) 原样或精炼保留到项目笔记层，" +
        '勿只塞进会 close 的任务事件里；原 MEMORY.md 不清空、不覆盖、不删除。',
      )
    }

    if (ledgerCount > 0) {
      parts.push(
        `【旧交接账本】存在 handoff/handoff-*.md 共 ${ledgerCount} 篇（当前日期日志 ${logCount} 篇）。` +
        '若日期日志为 0 或很少、且事件库尚未覆盖这些账本内容，允许用一次有界的 bash/node 只读脚本分批或抽样抽取：' +
        '每篇只取前约 80 行或前 2500 字符中的 ## 目标、## 任务状态、## 进度与下一步 小节；禁止一次性 cat 几百篇全文刷屏或触发大输出 spill。' +
        '将抽取的任务目标、关键决策和未完成下一步去重归并到 memory_event(action=\'create\') 建事件或 memory_event(action=\'append\',eventId=...) 挂检查点（带 workspace 参数），' +
        '并用 members 或 quoteRef 指向相对原账本路径（如 handoff/handoff-xxx.md）作为出处。',
      )
    }

    if (!parts.length) {
      parts.push('【来源读取】按默认范围读取本区 handoff/PLAN.md、根目录第一层日期日志 YYYY-MM-DD.md 与 MEMORY.md（存在时）。')
    }

    parts.push(
      '【原件纪律】旧账本（handoff/handoff-*.md）、PLAN.md 与 MEMORY.md 原件一律不删、不移、不改写；' +
      "迁移是提取事实进事件库并用 memory_note(kind='plan',fromEvents=true,workspace=本区目录名) 重绘白板，不是删除或移动旧文件。",
    )

    let text = parts.join('\n')
    if (text.length > 900) text = text.slice(0, 899) + '…'
    return text
  } catch (_) {
    return '【原件纪律】旧账本（handoff/handoff-*.md）、PLAN.md 与 MEMORY.md 原件一律不删、不移、不改；迁移是提取事实进事件库并用 fromEvents=true 重绘白板。'
  }
}
