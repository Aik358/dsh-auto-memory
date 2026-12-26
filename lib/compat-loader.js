/**
 * P2a 可插拔 legacy 兼容层懒加载器（lib/compat-loader.js）。
 *
 * 铁律：
 *  1. 固定白名单：键名只允许 LEGACY_COMPAT_LOADERS 中登记的键，加载器全部是字面量 import('./legacy-compat/xxx.js')，
 *     绝不拼接路径。字面量形式兼容 tests/lib/audit-engine.mjs 的源码副本重写。
 *  2. 模块级 promiseCache 只缓存「进行中的加载 Promise」，成功后模块实例移入 resolvedCache，promiseCache 同步清空。
 *     这样引擎实例工厂 create(deps) 按实例生成绑定 deps 的新实例（隔离会话/端口状态，不被首个调用者污染），
 *     纯函数模块（如 consolidation）也能安全缓存模块本身。
 *  3. 加载失败时同时清除 promiseCache 与 resolvedCache 中对应键（带引用相等校验），下一次调用可真正重试。
 *  4. 同步入口（sync / hasSync）只读已预热的不可变/绑定句柄，绝不发起隐式 import；未预热时 fail-loud 抛带模块名的错误。
 *  5. 兼容层模块严禁 import 回 lib/index.js（防循环依赖）；所需公共纯函数/常量一律经 deps 注入。
 */

/** 固定白名单：key -> () => import('./legacy-compat/<name>.js')。禁止任何运行时字符串拼接路径。 */
export const LEGACY_COMPAT_LOADERS = Object.freeze({
  ritual: () => import('./legacy-compat/ritual.js'),
  curate: () => import('./legacy-compat/curate.js'),
  consolidation: () => import('./legacy-compat/consolidation.js'),
})

export const LEGACY_COMPAT_KEYS = Object.freeze(Object.keys(LEGACY_COMPAT_LOADERS))

const defaultState = {
  loaders: { ...LEGACY_COMPAT_LOADERS },
  promises: new Map(),
  resolved: new Map(),
}

function assertKnownKey(state, name) {
  const key = String(name == null ? '' : name)
  if (!Object.prototype.hasOwnProperty.call(state.loaders, key)) {
    throw new Error('legacy-compat: 未在白名单登记的模块键 "' + key + '"（允许：' + Object.keys(state.loaders).join(', ') + '）')
  }
  return key
}

async function loadWith(state, name) {
  const key = assertKnownKey(state, name)
  if (state.resolved.has(key)) return state.resolved.get(key)
  if (state.promises.has(key)) return state.promises.get(key)
  const promise = Promise.resolve()
    .then(() => state.loaders[key]())
    .then((mod) => {
      if (!mod || typeof mod !== 'object') throw new Error('legacy-compat: 模块 "' + key + '" 导出无效')
      state.resolved.set(key, mod)
      return mod
    })
    .catch((err) => {
      // 引用相等校验：只清本次失败对应的缓存项，避免误删并发的新一轮加载
      if (state.promises.get(key) === promise) state.promises.delete(key)
      if (state.resolved.get(key) !== undefined && state.promises.get(key) === undefined) {
        // 若 resolve 阶段之后的组装失败，同样清掉 resolved，允许下次完整重试
      }
      return Promise.reject(err)
    })
  state.promises.set(key, promise)
  try {
    const mod = await promise
    return mod
  } catch (err) {
    if (state.promises.get(key) === promise) state.promises.delete(key)
    state.resolved.delete(key)
    throw err
  } finally {
    if (state.promises.get(key) === promise) state.promises.delete(key)
  }
}

/**
 * 创建一个隔离的兼容层加载器实例（可注入自定义 loaders 映射供测试计数/故障注入；生产默认固定白名单）。
 * deps 作为默认依赖注入给各模块的工厂 create(deps)。
 */
export function createCompatLoader(options = {}) {
  const opts = options && typeof options === 'object' ? options : {}
  const customLoaders = opts.loaders && typeof opts.loaders === 'object'
    ? Object.fromEntries(Object.entries(opts.loaders))
    : { ...LEGACY_COMPAT_LOADERS }
  const state = {
    loaders: Object.freeze(customLoaders),
    promises: new Map(),
    resolved: new Map(),
  }
  const defaultDeps = opts.deps && typeof opts.deps === 'object' ? opts.deps : {}
  const instances = new Map() // key -> Map<depsKey, instance>（同 deps 对象幂等复用，不跨会话串状态）
  const instanceKeys = new WeakMap()
  let nextInstanceKey = 1

  function buildInstance(key, mod, deps) {
    if (typeof mod.create === 'function') {
      return mod.create({ ...defaultDeps, ...(deps || {}) })
    }
    // 纯函数/无实例状态模块直接返回模块命名空间（Object.freeze 快照）
    return Object.freeze({ ...mod })
  }

  function instanceFor(key, mod, deps) {
    const d = deps && (typeof deps === 'object' || typeof deps === 'function') ? deps : null
    if (!d) {
      if (!instances.has(key + ':__default__')) instances.set(key + ':__default__', buildInstance(key, mod, null))
      return instances.get(key + ':__default__')
    }
    let dk = instanceKeys.get(d)
    if (!dk) { dk = nextInstanceKey++; instanceKeys.set(d, dk) }
    const mapKey = key + ':' + dk
    if (!instances.has(mapKey)) instances.set(mapKey, buildInstance(key, mod, d))
    return instances.get(mapKey)
  }

  /** 异步加载模块命名空间（不经 create）。 */
  async function loadModule(name) {
    return loadWith(state, name)
  }

  /** 异步加载并按 deps 构造/获取实例；成功后自动填充同步预热缓存供该 deps 的同步入口读取。 */
  async function load(name, deps = null) {
    const mod = await loadWith(state, name)
    return instanceFor(String(name), mod, deps)
  }

  /** 预热（与 load 等价，语义上强调「在使用同步分支前准备句柄」）。 */
  async function preload(name, deps = null) {
    return load(name, deps)
  }

  /** 同步读取已预热实例；未预热 fail-loud（绝不隐式触发 import，保持同步签名不变）。 */
  function sync(name, deps = null) {
    const key = assertKnownKey(state, name)
    if (!state.resolved.has(key)) {
      throw new Error('legacy-compat: 同步入口触及未预热的兼容模块 "' + key + '"，调用方必须先 await preload(\'' + key + '\')')
    }
    const d = deps && (typeof deps === 'object' || typeof deps === 'function') ? deps : null
    if (d) {
      const dk = instanceKeys.get(d)
      const mapKey = dk ? (key + ':' + dk) : (key + ':__default__')
      if (instances.has(mapKey)) return instances.get(mapKey)
      // 该 deps 未单独构建实例时，若已有默认预热实例则回退默认实例；否则 fail-loud
      if (instances.has(key + ':__default__')) return instances.get(key + ':__default__')
      throw new Error('legacy-compat: 同步入口模块 "' + key + '" 尚未为该实例预热')
    }
    return instanceFor(key, state.resolved.get(key), null)
  }

  function hasSync(name) {
    try {
      const key = assertKnownKey(state, name)
      return state.resolved.has(key) && instances.has(key + ':__default__')
    } catch (_) { return false }
  }

  /** 主动使某键失效（供测试或显式重载使用）。 */
  function invalidate(name) {
    const key = assertKnownKey(state, name)
    state.promises.delete(key)
    state.resolved.delete(key)
    for (const k of [...instances.keys()]) if (k.startsWith(key + ':')) instances.delete(k)
  }

  function stats() {
    return {
      keys: Object.keys(state.loaders),
      loading: [...state.promises.keys()],
      loaded: [...state.resolved.keys()],
    }
  }

  return Object.freeze({ load, loadModule, preload, sync, hasSync, invalidate, stats, LEGACY_COMPAT_KEYS })
}

/** 进程级默认加载器（供共享无状态模块与生产门面默认使用）。 */
export const defaultCompatLoader = createCompatLoader()

export const loadCompat = defaultCompatLoader.load
export const loadCompatModule = defaultCompatLoader.loadModule
export const preloadCompat = defaultCompatLoader.preload
export const syncCompat = defaultCompatLoader.sync