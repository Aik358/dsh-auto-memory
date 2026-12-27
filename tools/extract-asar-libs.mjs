/**
 * asar 解包器 —— 把 asar 里 @deepseek-ai 相关包的 lib/*.js + package.json 解到临时目录，
 * 使普通 Node 进程能够 import 它们（普通 Node 不支持 asar 虚拟路径）。
 *
 * 用法：
 *   node tools/extract-asar-libs.mjs            # 解到默认临时目录
 *   node tools/extract-asar-libs.mjs <outDir>   # 指定输出目录
 *
 * 纪律：只读 asar，只写输出目录；不碰仓库内任何文件。
 */
import fs from 'node:fs';
import path from 'node:path';

const ASAR = 'G:/dsh_desktop/resources/app.asar';
const DEFAULT_OUT = 'C:/Users/JH Z/AppData/Local/Temp/dam-asar-extract';

const outDir = process.argv[2] || DEFAULT_OUT;

const fd = fs.openSync(ASAR, 'r');
const h = Buffer.alloc(20);
fs.readSync(fd, h, 0, 20, 0);
const ps = h.readUInt32LE(4), jl = h.readUInt32LE(8);
const jb = Buffer.alloc(jl);
fs.readSync(fd, jb, 0, jl, 16);
let s = jb.toString('utf8');
s = s.slice(0, s.lastIndexOf('}') + 1);
const hdr = JSON.parse(s);
const ds = (8 + ps) + ((4 - ((8 + ps) % 4)) % 4);

function readNode(node) {
  const b = Buffer.alloc(Number(node.size));
  fs.readSync(fd, b, 0, Number(node.size), ds + Number(node.offset));
  return b;
}

let written = 0, bytes = 0;

/**
 * @param node       asar 节点
 * @param asarPath   asar 内路径（如 'dsh/node_modules' 或 'node_modules'）
 * @param relBase    写到 outDir 时的相对前缀（通常是 '' 或 'dsh/'）
 */
function walk(node, asarPath, relBase) {
  for (const [name, child] of Object.entries(node.files || {})) {
    const cp = asarPath + '/' + name;
    if (child.files) { walk(child, cp, relBase); continue; }
    const isLibJs = cp.includes('/lib/') && (name.endsWith('.js') || name.endsWith('.mjs')); // 2026-12-28: include .mjs (e.g. @deepseek-ai/schemastery/lib/index.mjs)
    const isPkg = name === 'package.json';
    if (!isLibJs && !isPkg) continue;
    if (!child.offset) continue;
    // 从 asarPath 里剥掉 '<base>/node_modules/' 前缀，只保留包路径
    const rel = cp.replace(/^(.+?\/)?node_modules\//, '');
    const dest = path.join(outDir, relBase, rel);
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const b = readNode(child);
      fs.writeFileSync(dest, b);
      written++; bytes += b.length;
    } catch { /* 单文件失败继续 */ }
  }
}

// 顶层 node_modules 与 dsh/node_modules 都要走（依赖分散在两处）
if (hdr.files.node_modules && hdr.files.node_modules.files) {
  walk(hdr.files.node_modules, 'node_modules', '');
}
if (hdr.files.dsh && hdr.files.dsh.files && hdr.files.dsh.files.node_modules) {
  walk(hdr.files.dsh.files.node_modules, 'dsh/node_modules', '');
}

fs.closeSync(fd);

console.log('[extract-asar-libs] out  = ' + outDir);
console.log('[extract-asar-libs] files = ' + written);
console.log('[extract-asar-libs] bytes = ' + bytes + ' (' + (bytes / 1024 / 1024).toFixed(1) + ' MB)');
