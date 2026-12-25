const fs=require('fs'),path=require('path')
const dir=process.env.DEMO_DIR
const items=[
 ['overview','记忆总览','先看到最近做了什么','用户打开记忆页，先看到最近一次整理的对象、时间和变化。点待核对数量可以看具体事项。成功整理只说明这次任务完成，不能证明所有记忆都准确。','点「继续阅读」打开上次的笔记。回到总览，再点「查看关系图」。'],
 ['before','调整前','矮窗口里的侧栏','搜索框和两种页面模式占据列表上方，页面和操作混排。','对比同尺寸下侧栏滚动条和下方功能入口。'],
 ['after','紧凑导航','页面直达，底部统一找功能','固定栏和临时栏共用底部的「全部功能」与「编辑」。十个页面可直接进入，关系统计缩成一行，完整图谱留在关系页。','点击全部功能搜索设置，或按 /。'],
 ['mode-standard','标准导航','让新用户先看到每页能做什么','图标、名称、用途说明同时显示。','从记忆右上角的更多菜单打开外观设置，选择侧栏显示方式。'],
 ['mode-compact','紧凑导航','保留名称，减少行高','相同的页面顺序，隐藏用途说明。','观察正文的可用宽度。'],
 ['mode-icons','图标导航','把更多空间留给当前工具','固定后仅占 58 像素。侧栏密度与首页显示范围相互独立。','返回工作总览，在更多菜单中精简显示，再恢复完整显示。'],
 ['path-calendar','页面路径','从日程管理直接返回工作总览','路径占用现有标题行，窄窗无需常驻侧栏。','从首页进入日程管理，再点工作总览。'],
 ['detail','子项路径','回到日程或直接回首页','添加日程时可以通过弹窗标题选择上一级或首页。','在未提交的示例表单中测试两种返回方式。'],
 ['prior-1280-activeSkills','技能 · 调整前','停用按钮能说明当前状态吗？','只读列表时，需要根据操作按钮反推当前状态。','尝试只扫一遍右侧，判断哪些技能已启用。'],
 ['panel-1280-activeSkills','技能 · 调整后','状态明确，操作独立','状态点配合文字，浅蓝表示筛选条件。停用后列表立即更新。','在已启用中停用一项，再点撤销。'],
 ['panel-1280-stats','备份维护','同一行比较三项指标','上方选择任务，下方选择统计周期。窄窗将指标改为逐行排列。','切换到 30 天，核对数值和周期。'],
 ['panel-1280-recall','唤回记录','先看内容，再读投递原因','标题、判断、引用、来源依次排列。颜色仅辅助区分状态。','筛选预取，反馈后确认筛选条件保留。'],
 ['delivery','记忆偏好','从唤回记录直接调整投递时机','投递时机与目录中的记忆偏好共用一份演示配置。保存宿主设置不会改写该选项。','在唤回记录中选择仅观察，再保存 DSH 设置并重新打开记忆偏好。'],
 ['dev-group','开发者分组','按调整目的直接定位','唤回判定、注入预算、保留上限、技能验证和交接检查共用原设置字段。其他参数仍能通过搜索和记忆偏好找到。','从目录底部点击注入预算，查看每轮提供多少记忆。'],
 ['dev-before','原参数区','双列下的高级参数','原布局将高级参数放在右半栏，左侧展开内容较少时留白明显。','比较参数说明、控件和底部保存区。'],
 ['appearance','外观设置','直接比较三种侧栏和工作台布局','在记忆页点右上角更多，或从全部功能搜索「外观设置」。侧栏密度和工作台预设独立生效。关闭开发者功能包后只显示侧栏选项。','选择仅图标，再选择性能监控，点查看工作台。'],
 ['choose-home','首页选择','是否需要在首页看运行详情','启用开发者工具后可以继续使用日常首页，也可直接替换。只有一个首页，随时可在外观设置改回。','选「换成开发者工作台」并保存。'],
 ['home-dev','L3 运行详情','命中了，为什么没交给 AI？','本轮检索到 12 条候选，命中 3 条，其中 1 条与上轮重复，另外 2 条相关性不足。诊断与参数编辑分开。','展开判定依据，从全部功能中搜索「冷却」再调整。'],
 ['home-alert','质量变化','先看依据，再决定要不要处理','当前样本与上期并排说明风险来源。未处理条目数和历史纠错数分别统计。','在顶部切换常态与纠错增多，观察工作台变化。'],
 ['pref-index','记忆偏好','先选择要做的事','旧表单按四类任务归纳，普通用户可以按用途选择，也能搜索具体字段。','进入「何时想起旧记忆」，再回到偏好目录。'],
 ['form-first','投递偏好','解释每个选择的影响','沿用原有字段和生效时机，减少寻找配置的步骤。','用演示数据试选投递方式。'],
 ['desk-usage','性能监控','先看用量和预算','上下文用量来自固定样例，不代表实测的性能。深度调试预设额外展示召回路径样例。','比较各环节耗时，再切到深度调试看判定依据。'],
 ['desk-edit','编辑布局','自选工作台内容','在 DSH 设置启用自定义布局并保存，回到记忆页的外观设置，点击编辑布局。拖动标题或用上下移动按钮排序，切换半宽和整行。','移除一张卡片再保存。通过搜索定位隐藏的字段，确认仍可编辑。'],
 ['assistant','记忆助手','从上次的工作继续','左下角的记忆助手显示正在处理的事件与今日日程。继续上次工作会在模拟对话中预填内容，由用户决定是否发送。','打开今日日程，勾选一项后再次查看助手。'],
 ['normal','白板 · 常态','一条分歧不需要接管整个白板','事件卡展示目标、进展、阻塞与下一步。单条分歧保留轻量入口，用户可以直接看工作进展。展开检查点即可追溯日期、原话与文件。','展开「阅读布局优化」的检查点，对照用户关于手动收起侧栏的原话。'],
 ['gantt','白板 · 多视图','从时间范围回到同一个事件','沿用 A 线的主线、泳道甘特和时间流思路。概览用来读进展，甘特看并行范围，时间流看具体检查点。四种视图共享事件数据。','点一条色带看详情，再点「返回泳道甘特」。在甘特视图切换场景，观察界面是否仍可继续阅读。'],
 ['decline','白板 · 优先核对','让判断和原话放在一起','切到「纠错增多」，回到事件概览。模拟信号关联三条候选。点击「为什么？」可以看样本局限。红、黄、绿只用于图标，三种选择的面积和文字权重相同。','试着否定「自动收起侧栏」，加一条条件再撤销。选「待定」后可从顶部找回。点「稍后再看」可收起本轮提示。'],
 ['inbox','记忆信箱','提醒和待处理分别计数','左下角的记忆助手汇总接续、日程和信箱。已读消除未读角标，忽略移出提醒列表。两者都保留待处理事项。点一条提醒，白板会定位到具体判断和依据。','试试「全部已读」后再看待处理数量。打开任一事项后点「返回助手」。'],
 ['directory','功能目录','按任务找入口，读正文时收起导航','记忆页按 / 或点击宿主标题右侧的列表图标。可用入口按任务分组，窄窗可切回文字。搜索同时匹配页面、动作和设置字段。','搜索「昨天的日志」「恢复归档」或「冷却」。比较从目录直接进入和从侧栏寻找的步骤。'],
 ['network','记忆关系 · 神经网络','选中的节点成为中心','选择「阅读布局」后显示它的直接关系。点击线上文字查看关联依据，打开笔记后可以返回原图。蓝色表示来源，绿色表示跨区共享，紫色虚线表示相似候选。','选中「窄屏导航」这条关系，再切换布局。'],
 ['growth','记忆关系 · 语义生长','同一份证据，换一个方向阅读','焦点移到左侧，关联向右展开。切换布局不改变工作区或证据。相似关系来自样例，正式接入缺少依据时应隐藏相似候选。','关闭「相似主题」，再试「上一步」和「回到项目」。'],
 ['packs','DSH 设置','功能包决定能用什么，导航决定看见什么','DSH 设置管理功能包、模拟模型状态和写入权限。记忆页的「全部功能」集中提供记忆偏好与开发者工具。唤回记录可直接调整投递时机。','在宿主启用再关闭开发者工具，回到记忆页检查导航和搜索结果。'],
 ['legacy','新旧对照','用同一个任务比较路径','用右上角切换旧版和新版，对比左下浮窗、记忆页和白板。旧版是离线复现，包含示例内容。评审时记录找到目标的点击次数、走错页面次数和是否能返回原处。','建议让首次体验者独立完成查日志、核对一条理解、找到技能审批三件事。']
]
const view=i=>String(i+1).padStart(2,'0')
const image=k=>'data:image/png;base64,'+fs.readFileSync(path.join(dir,k+'.png')).toString('base64')
const page=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Auto Memory · F 线设计走查</title>
<style>
*{box-sizing:border-box}html{scroll-padding-top:16px}body{margin:0;background:#f3f6fb;color:#152943;font:16px/1.75 "Segoe UI","Microsoft YaHei",sans-serif}main{max-width:1120px;margin:auto;padding:0 24px 50px}header{padding:62px 0 35px}h1,h2,h3,p{margin:0 0 14px}h1{font-size:clamp(30px,4vw,48px);line-height:1.3}h2{font-size:clamp(22px,3vw,32px);line-height:1.4}b,a{color:#1d54c2}a{text-decoration:none}nav{display:flex;gap:8px 20px;flex-wrap:wrap;font-size:14px}a:hover{text-decoration:underline}section{background:white;border:1px solid #dce6f3;border-radius:20px;margin:20px auto;padding:clamp(16px,3vw,34px)}small{display:block;font-size:14px;letter-spacing:1px;color:#2a59b7;font-weight:600;margin-bottom:8px}p{color:#455a76;max-width:56em}figure{margin:20px 0 0}img{display:block;width:100%;border:1px solid #dce6f3;border-radius:10px;cursor:zoom-in}figcaption{margin-top:12px;color:#2c4a75;font-size:15px}dialog{padding:6px;border:none;border-radius:10px;max-width:98vw;max-height:98vh}dialog::backdrop{background:#10213bba}dialog img{width:auto;max-width:96vw;max-height:94vh;cursor:zoom-out}article{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(215px,1fr));margin:20px 0}article div{background:#f2f6ff;padding:18px;border-radius:12px}article p{font-size:15px;margin:6px 0 0}footer{color:#596c8a;font-size:14px}
@page{size:A4;margin:14mm}@media print{body{background:white;font-size:12pt}main,section{padding:0}section{border:none;break-before:page;break-inside:avoid}dialog,nav{display:none}header{padding-top:40mm}img{max-height:162mm;object-fit:contain}article{display:block}article div{padding:8px}}
</style><main id="top"><header><small>AUTO MEMORY　 /　F 线　 /　交互评审</small><h1>日常看进展，必要时核对记忆</h1>
<p>这份走查从 DSH 桌面端的三个入口出发。记忆页展示最近变化，记忆助手提供会话接续、日程和待办提醒，白板让人对照原话做判断。以下均为离线原型实拍，数据为虚构样例。点击截图可以放大。</p>
<nav>${items.map(([k,l],i)=>'<a href="#'+k+'">'+view(i)+' '+l+'</a>').join('')}</nav></header>
${items.map(([k,l,h,p,action],i)=>'<section id="'+k+'"><small>'+view(i)+'　/　'+l+'</small><h2>'+h+'</h2><p>'+p+'</p><figure><img tabindex="0" role="button" alt="放大查看'+l+'" src="'+image(k)+'"><figcaption><b>试一试　</b>'+action+'</figcaption></figure></section>').join('')}
<section id="scope"><small>${view(items.length)}　/　开发分工</small><h2>用现有技能库做第一次外部对接</h2><p>先把「审批一项刚发现的流程」和「管理已安装的技能」分开。已授权的技能库可以接收定位请求，AM 只传工作区和技能标识。没有可用的管理器，依然可以在 AM 完成自有技能的审批与停用。</p>
<article><div><b>AM 内核</b><p>负责事件、来源、记忆投递、审批记录和导出归属。原型构建时复用了 AM 的事件转换函数。</p></div><div><b>适配层</b><p>处理版本差异、权限与取消。目录不完整时不判定技能被删除。缺失实际调用记录时不显示次数。</p></div><div><b>外部插件</b><p>负责全库浏览、编辑和删除。跨插件打开动作待协商。自定义布局是可选包，按需开启。</p></div></article>
<h3>评审前要知道的限制</h3><p>场景按预设数据切换，未接真实检测、训练或写回。反馈暂存在当前页面，刷新清空。原型不会读取本机记忆。待定、撤销、数据版本与权限需要后端确认。</p>
<h3>怎样判断正式版本够轻</h3><p>在同一台机器比较稳定版、F 线默认配置与可选包。建议总览可操作时间 P95 增幅不超过 10%，未打开编辑器不加载拖拽依赖，空闲十分钟不新增轮询或模型调用。真机性能仍待验证。</p></section>
<footer>Auto Memory · F 线　/　2026-12-23　 ·　<a href="#top">返回目录</a></footer></main>
<dialog aria-label="查看原图"><img alt="原型放大图"></dialog><script>const dlg=document.querySelector('dialog');document.querySelectorAll('figure img').forEach(el=>{el.onclick=()=>{dlg.firstChild.src=el.src;dlg.showModal()};el.onkeydown=e=>{if(['Enter',' '].includes(e.key)){e.preventDefault();el.click()}}});dlg.onclick=()=>dlg.close()</script></html>`
fs.writeFileSync(path.join(dir,'F-Design.html'),page)
