# F 前端本地测试环境

浏览器检查依赖放在仓库外的隔离目录，不加入插件运行时依赖或发布包。固定使用 React 18.3.1、React DOM 18.3.1 和 Playwright Core 1.58.2。测试直接启动本机 Chromium 内核浏览器。

在 Windows PowerShell 7 中，从仓库根目录运行：

```powershell
$FTestDeps = Join-Path $env:USERPROFILE 'Documents\Codex\.f-frontend-test-deps'
npm install --prefix $FTestDeps --no-save --no-package-lock --ignore-scripts react@18.3.1 react-dom@18.3.1 playwright-core@1.58.2
$env:NODE_PATH = Join-Path $FTestDeps 'node_modules'
$env:DSH_BROWSER = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
node tools/check-iter5-layout.cjs
```

如果 Edge 安装在其他位置，只需把 `DSH_BROWSER` 改为实际可执行文件路径。布局检查会先报告缺少的依赖、非 React 18 版本或无效浏览器路径，再启动浏览器。

设置安全测试保留真实硬链接发布语义。默认把夹具建在 Node 的系统临时目录。若运行环境限制硬链接，可指定一个允许硬链接的本地目录：

```powershell
$env:DSH_SETTINGS_TEST_TEMP_ROOT = Join-Path $env:TEMP 'dsh-settings-safe-fixtures'
node tests/smoke/smoke-test-settings-safety.mjs
```

测试会在该目录内创建独立夹具，并在退出时清理夹具和自身创建的目录联接。若硬链接预检失败，脚本会明确报告环境前置条件未满足，不会把它记作功能断言失败。Windows 未启用文件符号链接权限时，相关测试会保留现有的显式 `SKIP` 行为。

沙箱可能禁止启动 Edge 或创建硬链接。此时应在允许启动浏览器、且目标临时目录支持硬链接的本机进程中运行上述命令。不要通过替换硬链接为复制来绕过安全检查。
