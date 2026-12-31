# Dual Title v0.1.9 发布前验收

## 更换图标后的补充验证

当前 XPI 的 SHA-256 为 `4240797009b87462e8d93c6eb4c738624c6b6e0723023c93b6b934d0036b173f`。重新执行了 npm test、npm run build 和 TypeScript 检查，均通过。在隔离的 Zotero 11 设置页实测浅色和深色主题，图标分别显示黑红和白红。图标验证记录及截图保存在本地验收包中。

以下 88 项为换图标前的构建记录，保留原始哈希和测试结果。

2026-12-31 · Windows x64 · Zotero 11.0 · Build 20261221185920

本轮检查项已通过。测试对象是正式构建的 XPI，SHA-256 为 `634594d0fd3d602a2174099e654d9c1d823db73188db78f5b191c34c6ef70b3e`。每轮单独解压程序、指定配置与数据目录，关闭同步，运行时核对版本和实际路径。模拟故障只施加在测试副本。没有启动安装版 Zotero 10，没有用个人数据库测试。

## 怎么读证据

每个 ☑ 都对应下面的实测或单元断言。原始日志和截图保存在本地验收包中。主窗口和设置页的操作分别看 「UI 日志」 和 「按钮日志」。「集成日志」 包含 live、subscriptions、realPDFTranslate、coldStart、english 和 stress。「扩展记录」 的 acceptance 按测试名保存两次启动的结果、条目编号和重试顺序，plugins 保存插件版本、加载顺序和请求日志。checks 是源码测试输出，beforeFix 保存修复前的关键失败数据。单独的截图和分项 JSON 收在交付目录 evidence 中。原始截图取自 Zotero 窗口。

**边界**　只验收插件自身控制的行为。公开期刊订阅使用在线抓取的真实内容，在本机重放以固定条目及故障顺序。另有直接联网的 arXiv 测试。大批量任务使用模拟返回，服务桥接测试装有真实 PDF Translate。未对每个商业引擎、操作系统或第三方插件的内部功能作保证。颜色值按代表色、非法值和恢复默认测试，没有把所有可能的 RGB 颜色逐个穷举。

## 行为及修复

原先自动任务只在内存中，关闭 Zotero 后会丢失。现在向当前配置目录下的 `dualtitle-pending-v1.json` 记录数字 ID、文库 ID、条目键、适用开关、失败轮数和最早重试时间。新增通知等待写入临时文件再替换正式记录，不等网络。正在翻译的条目也在记录里。每完成 32 条或队列清空更新记录，重试、重试耗尽、关闭开关时也更新。重启时先核对文库与键，等条目数据载入，跳过已有有效译名、删除、只读或不再适用的记录。没有定时扫描旧文库。关闭对应自动开关会取消该范围。手动一键补译按需重新点击。

从 Zotero 提交新增条目到插件收到通知并完成首次写盘仍有很短的间隔。该间隔内掉电、磁盘故障或队列文件损坏无法保证恢复。服务端已受理、译名尚未保存时退出，重启可能再次请求这一条。已保存的译名通过 Extra 去重。

单次 PDF Translate API 调用由插件最多等待 **60 秒**。明确的 HTTP 408、超时异常或看门狗到期后，本轮结束。自动任务排到队尾，至少等 4 秒、20 秒分别重试一次，最多 3 轮。一键补译在本批末尾额外试 1 轮。429、部分 5xx、网络错误和无效的模型返回另有每轮最多 2 次调用的限制及退避，不能把重试轮数当成所有错误的总请求数。超时不会把提示或错误写入 Extra。没有可用译名时仍显示原标题，手动批次结束显示成功和失败数量。

服务已返回超时错误时，其他标题可继续。超过 60 秒而原调用仍不返回时，插件不能撤销 PDF Translate 已接收的调用，暂不派发下一条，避免叠加。自动队列每 5 秒检查，手动批次在下一项前额外等约 10 秒，仍被占用时提示稍后重开。离线、缺少翻译插件时队列等待。永久悬挂可重启后恢复自动队列。已发出的上游请求可能计费，插件无法控制其他插件独立发出的任务。

行高原来只在双行模式使用倍率，导致单标题的主条目和下属条目都回到单倍。现在四种模式统一按原生行高乘倍率取整，双行额外保留两行文字的最低空间。「中文原标题行高」按去掉格式标签和首尾空白后的标题判断，汉字占比超过 30% 适用，独立于语言字段。保持不变时不跟随倍率，单行使用当前原生高度，有副标题时按内容保留最小高度。下属条目选「跟随」时跟随主条目的统一倍率，独立于中文标题例外。


## 退出、异常和队列

| 通过 | 检查项 | 操作 | 预期 | 实际 | 证据 |
|---|---|---|---|---|---|
| ☑ | 正常退出 | 新增 3 条个人文库和 15 条期刊记录，保存 1 条且第 2 条在途时请求正常退出，重启同一配置 | 已保存的条目不重发，其余 17 条续传 | 退出码 0，18/18 完成，23 次请求含 6 次重试，剩余 0 | normal → first / restart |
| ☑ | 强制退出 | 新增 3 条个人文库和 15 条期刊记录，保存 1 条且第 2 条在途时路径核对后终止测试进程，重启同一配置 | 已保存的条目不重发，其余 17 条续传 | 退出码 99，18/18 完成，23 次请求含 6 次重试，剩余 0 | force → first / restart |
| ☑ | 进程崩溃 | 新增 3 条个人文库和 15 条期刊记录，保存 1 条且第 2 条在途时隔离进程主动触发原生 ABORT，重启同一配置 | 已保存的条目不重发，其余 17 条续传 | 退出码 2147483651，18/18 完成，23 次请求含 6 次重试，剩余 0 | crash → first / restart |
| ☑ | 过期与损坏记录 | 混入旧键、被删条目、已有译名、次数耗尽、非法行，关闭开关再读 | 只提交有效任务 | 仅 ID 70 请求，关开关后不再提交 | checks · queue.cjs |
| ☑ | 无服务及离线 | 延迟挂载 PDF Translate，切换 Zotero 离线模式后加入 5 条 | 不提前消耗重试 | 离线请求 0，记录 5 条，恢复网络后开始 | timeout.offline、queue.cjs |
| ☑ | 真实计时的慢返回 | 让首个模拟调用在 61.5 秒才成功 | 60 秒后丢弃迟到结果，释放后续跑 | 首发 6.497 秒，下一条 71.913 秒，原条目 77.427 秒再发，最终有效 | timeout.received / final |
| ☑ | 持续超时 | 同一条连续返回 HTTP 408 | 自动任务总共 3 轮，失败后不写入 | 3 次，其他 4 条成功，Extra 留空，队列清空 | timeout → Never |
| ☑ | 手动超时 | 同时补译 Alpha、Beta，Alpha 总是超时 | 先完成 Beta 再重试 Alpha 一次 | Alpha → Beta → Alpha，已补译 1 条 · 失败 1 条 | extras.seq / summary |
| ☑ | 服务异常 | 分别模拟 HTTP 503、网络中断、429 | 退避后重试，避免并发 | 503 和网络中断各 2 次成功，429 连续失败间隔 1、2、4 秒 | timeout、failures.cjs |
| ☑ | 底层挂起 | 保持 Promise 未返回直至超时，再请求第二条并释放 | 不抢占物理槽，丢弃迟到结果 | 悬挂期间只有 1 次派发，释放后下一条成功 | failures.cjs |
| ☑ | 并发与去重 | 新增、选中、文库及订阅补译并行，1400+600 条，注入 20 次限流 | 不超发或双写 | 2020 次本机 HTTP，2000 条保存，峰值 1，重复保存和遗漏均 0 | stress，计时加速 |
| ☑ | 重复大批通知 | 把同一组 10000 个 ID 发送两次，关闭开关 | 仅一枚定时器，取消后无调用 | 断言通过 | queue.cjs |
| ☑ | 关停与挂起后返回 | 翻译中关开关、停用或关闭插件，再返回旧结果 | 不写迟到结果且释放定时器 | 无残余计时、无迟到写入 | queue.cjs、UI、coldStart |
| ☑ | 冷启动遗留开关 | 将旧启动补译开关设真并等候，导入千条后关开关，再次启用和滚动 | 不扫描历史条目，不一次提交整批 | 观察 68.2 秒，旧扫描 0，2.5 秒派发 5 条，取消后滚到第 950 行未加单 | coldStart |

## 订阅及翻译服务

| 通过 | 检查项 | 操作 | 预期 | 实际 | 证据 |
|---|---|---|---|---|---|
| ☑ | [Nature](https://www.nature.com/nature.rss) | 用原始 RSS/Atom 前 3 条在本机重放，Zotero 新建订阅并抓取，三种退出各重启一次，源内首条报 408 | 每轮导入 3 条，超时项进入队尾，后台补齐 | 三轮均 3/3，三次超时 ID 为 [4, 4, 4] | normal、force、crash → counts、sourceSHA256、calls |
| ☑ | [Nature Communications](https://www.nature.com/ncomms.rss) | 用原始 RSS/Atom 前 3 条在本机重放，Zotero 新建订阅并抓取，三种退出各重启一次，源内首条报 408 | 每轮导入 3 条，超时项进入队尾，后台补齐 | 三轮均 3/3，三次超时 ID 为 [7, 7, 7] | normal、force、crash → counts、sourceSHA256、calls |
| ☑ | [Scientific Reports](https://www.nature.com/srep.rss) | 用原始 RSS/Atom 前 3 条在本机重放，Zotero 新建订阅并抓取，三种退出各重启一次，源内首条报 408 | 每轮导入 3 条，超时项进入队尾，后台补齐 | 三轮均 3/3，三次超时 ID 为 [10, 10, 10] | normal、force、crash → counts、sourceSHA256、calls |
| ☑ | [Remote Sensing](https://www.mdpi.com/rss/journal/remotesensing) | 用原始 RSS/Atom 前 3 条在本机重放，Zotero 新建订阅并抓取，三种退出各重启一次，源内首条报 408 | 每轮导入 3 条，超时项进入队尾，后台补齐 | 三轮均 3/3，三次超时 ID 为 [13, 13, 13] | normal、force、crash → counts、sourceSHA256、calls |
| ☑ | [PLOS ONE](https://journals.plos.org/plosone/feed/atom) | 用原始 RSS/Atom 前 3 条在本机重放，Zotero 新建订阅并抓取，三种退出各重启一次，源内首条报 408 | 每轮导入 3 条，超时项进入队尾，后台补齐 | 三轮均 3/3，三次超时 ID 为 [16, 16, 16] | normal、force、crash → counts、sourceSHA256、calls |
| ☑ | 在线订阅 | Zotero 直接访问 [arXiv cs.CV](https://rss.arxiv.org/rss/cs.CV)，停留在个人文库，仅原标题 | 后台覆盖所有新增项 | 导入、派发、保存均 277，峰值 1，最短间隔 382 ms | live |
| ☑ | 订阅增量 | 重放 718 条及 277 条快照的子集，加入新条目并修订同 GUID 标题 | 仅翻新增与修订 | 6 条首订，新增 4、改题 1，保留原译名 5、简记 6 | subscriptions |
| ☑ | 阅读和重复刷新 | 对相同记录更新、切换已读、打开单独或聚合订阅 | 不清空或重译 | 10/10 未变，两种订阅视图均显示正确 | subscriptions、UI |
| ☑ | 在途改题 | 旧请求未返回时通知同一订阅改题 | 只保存新版结果 | 旧结果被丢弃，新标题保存 1 次 | queue.cjs |
| ☑ | 服务切换 | 真实 PDF Translate 2.5.0-beta.3 接本地服务，首条发给 A 后切换到 B | 旧结果作废，旧物理调用先结束 | 首条路由 A，其后为 B，6/6 只保存 B，另测 A→B→A | subscriptions.provider、failures.cjs |
| ☑ | 错误输出与右栏 | 注入思考标签、提示回显、空回复和 429，检查列表、右栏、Extra，重启 | 不展示无效值，三处一致 | 16/16 成功，20 次请求含 14 次流式，空用户消息 0，重启保留 16 条和 1 条简记 | realPDFTranslate |
| ☑ | 新条目及范围隔离 | 分别开关两个自动选项，加入中文、外文、附件、群组及只读条目 | 只处理启用范围的有效新增项 | 无跨范围调用，不扫描旧标题，关闭后可手动补译 | UI、batch.cjs、queue.cjs |
| ☑ | 译名及脏数据 | 读取 titleTranslation、旧别名、全角分隔符、明确失败、正常含失败字样的论文标题 | 有效值保留，污染只在获得可用值后修复 | 保留有效别名和任意备注，清理已识别的污染，空标题不发请求 | auto.cjs、failures.cjs |
| ☑ | 手改和保存失败 | 请求中改题、改译、删除、改权限，模拟 saveTx 失败 | 不覆盖新内容，失败回滚 | 无陈旧写入，失败后仍可补译 | auto.cjs、failures.cjs |
| ☑ | Style 元数据 | 同时放置插件自己的 Addon Item 和同名普通论文 | 跳过插件专用键，普通论文保留资格 | 存储项无译文，普通同名论文和异库同键样本仍翻译 | plugins.stack.storage、queue.cjs |

## 行高、显示和界面

| 通过 | 检查项 | 操作 | 预期 | 实际 | 证据 |
|---|---|---|---|---|---|
| ☑ | 仅原标题，下属不变，中文不变 | 主倍率 1、2.5、5 × 界面字号 92%、100%、108%，含两种密度，每组 6 行 | 按倍率、例外和两行下限计算，无重叠或裁切 | 54/54 行匹配。100% 下 2.5 倍实测 [70, 28, 28, 28, 70, 28] px | matrix.rows · original / keep / keep |
| ☑ | 仅原标题，下属不变，中文跟随 | 主倍率 1、2.5、5 × 界面字号 92%、100%、108%，含两种密度，每组 6 行 | 按倍率、例外和两行下限计算，无重叠或裁切 | 54/54 行匹配。100% 下 2.5 倍实测 [70, 28, 70, 70, 70, 70] px | matrix.rows · original / keep / follow |
| ☑ | 仅原标题，下属跟随，中文不变 | 主倍率 1、2.5、5 × 界面字号 92%、100%、108%，含两种密度，每组 6 行 | 按倍率、例外和两行下限计算，无重叠或裁切 | 54/54 行匹配。100% 下 2.5 倍实测 [70, 70, 28, 28, 70, 28] px | matrix.rows · original / follow / keep |
| ☑ | 仅原标题，下属跟随，中文跟随 | 主倍率 1、2.5、5 × 界面字号 92%、100%、108%，含两种密度，每组 6 行 | 按倍率、例外和两行下限计算，无重叠或裁切 | 54/54 行匹配。100% 下 2.5 倍实测 [70, 70, 70, 70, 70, 70] px | matrix.rows · original / follow / follow |
| ☑ | 仅翻译标题，下属不变，中文不变 | 主倍率 1、2.5、5 × 界面字号 92%、100%、108%，含两种密度，每组 6 行 | 按倍率、例外和两行下限计算，无重叠或裁切 | 54/54 行匹配。100% 下 2.5 倍实测 [70, 28, 28, 28, 70, 28] px | matrix.rows · translated / keep / keep |
| ☑ | 仅翻译标题，下属不变，中文跟随 | 主倍率 1、2.5、5 × 界面字号 92%、100%、108%，含两种密度，每组 6 行 | 按倍率、例外和两行下限计算，无重叠或裁切 | 54/54 行匹配。100% 下 2.5 倍实测 [70, 28, 70, 70, 70, 70] px | matrix.rows · translated / keep / follow |
| ☑ | 仅翻译标题，下属跟随，中文不变 | 主倍率 1、2.5、5 × 界面字号 92%、100%、108%，含两种密度，每组 6 行 | 按倍率、例外和两行下限计算，无重叠或裁切 | 54/54 行匹配。100% 下 2.5 倍实测 [70, 70, 28, 28, 70, 28] px | matrix.rows · translated / follow / keep |
| ☑ | 仅翻译标题，下属跟随，中文跟随 | 主倍率 1、2.5、5 × 界面字号 92%、100%、108%，含两种密度，每组 6 行 | 按倍率、例外和两行下限计算，无重叠或裁切 | 54/54 行匹配。100% 下 2.5 倍实测 [70, 70, 70, 70, 70, 70] px | matrix.rows · translated / follow / follow |
| ☑ | 原标题和译名，下属不变，中文不变 | 主倍率 1、2.5、5 × 界面字号 92%、100%、108%，含两种密度，每组 6 行 | 按倍率、例外和两行下限计算，无重叠或裁切 | 54/54 行匹配。100% 下 2.5 倍实测 [70, 28, 28, 28, 70, 40] px | matrix.rows · original-translated / keep / keep |
| ☑ | 原标题和译名，下属不变，中文跟随 | 主倍率 1、2.5、5 × 界面字号 92%、100%、108%，含两种密度，每组 6 行 | 按倍率、例外和两行下限计算，无重叠或裁切 | 54/54 行匹配。100% 下 2.5 倍实测 [70, 28, 70, 70, 70, 70] px | matrix.rows · original-translated / keep / follow |
| ☑ | 原标题和译名，下属跟随，中文不变 | 主倍率 1、2.5、5 × 界面字号 92%、100%、108%，含两种密度，每组 6 行 | 按倍率、例外和两行下限计算，无重叠或裁切 | 54/54 行匹配。100% 下 2.5 倍实测 [70, 70, 28, 28, 70, 40] px | matrix.rows · original-translated / follow / keep |
| ☑ | 原标题和译名，下属跟随，中文跟随 | 主倍率 1、2.5、5 × 界面字号 92%、100%、108%，含两种密度，每组 6 行 | 按倍率、例外和两行下限计算，无重叠或裁切 | 54/54 行匹配。100% 下 2.5 倍实测 [70, 70, 70, 70, 70, 70] px | matrix.rows · original-translated / follow / follow |
| ☑ | 原标题和简记，下属不变，中文不变 | 主倍率 1、2.5、5 × 界面字号 92%、100%、108%，含两种密度，每组 6 行 | 按倍率、例外和两行下限计算，无重叠或裁切 | 54/54 行匹配。100% 下 2.5 倍实测 [70, 28, 28, 28, 70, 40] px | matrix.rows · original-remark / keep / keep |
| ☑ | 原标题和简记，下属不变，中文跟随 | 主倍率 1、2.5、5 × 界面字号 92%、100%、108%，含两种密度，每组 6 行 | 按倍率、例外和两行下限计算，无重叠或裁切 | 54/54 行匹配。100% 下 2.5 倍实测 [70, 28, 70, 70, 70, 70] px | matrix.rows · original-remark / keep / follow |
| ☑ | 原标题和简记，下属跟随，中文不变 | 主倍率 1、2.5、5 × 界面字号 92%、100%、108%，含两种密度，每组 6 行 | 按倍率、例外和两行下限计算，无重叠或裁切 | 54/54 行匹配。100% 下 2.5 倍实测 [70, 70, 28, 28, 70, 40] px | matrix.rows · original-remark / follow / keep |
| ☑ | 原标题和简记，下属跟随，中文跟随 | 主倍率 1、2.5、5 × 界面字号 92%、100%、108%，含两种密度，每组 6 行 | 按倍率、例外和两行下限计算，无重叠或裁切 | 54/54 行匹配。100% 下 2.5 倍实测 [70, 70, 70, 70, 70, 70] px | matrix.rows · original-remark / follow / follow |

上表六个数依次为英文、PDF、中文、中文为主混排、英文为主混排、带译名和简记的中文。英文条目的语言字段设为 zh-CN，中文条目设为 en，验证这里按原标题判断。第 1 和第 6 条还核对了实际文字。下表的设备像素根据 DOM 实测 CSS 高度和当时读取的 devicePixelRatio 换算。

## 缩放、主题和渲染

| 通过 | 检查项 | 操作 | 预期 | 实际 | 证据 |
|---|---|---|---|---|---|
| ☑ | 界面 100% | 隔离配置调整 Gecko 像素比，4 种模式 × 明暗两种主题，附属笔记随测试切换 | 主行 70、中文 28 CSS px，笔记 28 或 70 | 8/8 组，主行和中文分别约 [70, 28] 设备像素，文字未裁切 | dpi.samples |
| ☑ | 界面 125% | 隔离配置调整 Gecko 像素比，4 种模式 × 明暗两种主题，附属笔记随测试切换 | 主行 70、中文 28 CSS px，笔记 28 或 70 | 8/8 组，主行和中文分别约 [87.5, 35] 设备像素，文字未裁切 | dpi.samples |
| ☑ | 界面 150% | 隔离配置调整 Gecko 像素比，4 种模式 × 明暗两种主题，附属笔记随测试切换 | 主行 70、中文 28 CSS px，笔记 28 或 70 | 8/8 组，主行和中文分别约 [105, 42] 设备像素，文字未裁切 | dpi.samples |
| ☑ | 界面 200% | 隔离配置调整 Gecko 像素比，4 种模式 × 明暗两种主题，附属笔记随测试切换 | 主行 70、中文 28 CSS px，笔记 28 或 70 | 8/8 组，主行和中文分别约 [140, 56] 设备像素，文字未裁切 | dpi.samples |
| ☑ | 字体菜单与密度 | 紧凑、舒适分别执行 6 次更大、9 次更小、重置 | 字号、间距、虚拟列表和行高同步 | 32 次通过，94 条滚动锚点保持第 42 号索引 | UI.zoom / scroll |
| ☑ | 所有数值步长 | 6–32 px 字号 × 0–40 px 间距 × 1–5 倍每 0.1 档 × 3 缩放 × 单双行 | 每一组计算值匹配，单行不受副标题字号影响 | 272322 组计算通过，另测 1968 组虚拟表、9840 行 | checks、feed.cjs，非逐组截图 |
| ☑ | 上下标、顺序、缺译 | 四种标题内容，原标题在上或下，切换简记和缺译条目 | 主副文字不重复，缺译回退原标题 | 仅译文 56 px，上下标正确，副标题优先时反向排列，简记独立 | UI、matrix |
| ☑ | 首帧与快速展开 | 新标签立即展开 PDF，再按四种模式各开合 6 次，两轮独立运行 | 首帧为原生 28 px | 两轮立即展开通过，48 次额外开合均 28 px | UI.firstPaint、repeated.ui |
| ☑ | 多窗口和标签 | 打开第二个文库标签，缩放、关闭、切换后台，另开一个主窗口 | 各表独立更新，不重复翻译 | 两表原生 30、应用 60 px，两窗口同一项只请求 1 次 | UI.tabsZoom / multiWindow |
| ☑ | 中文改成英文 | 保持不变时修改原标题，重绘后读取高度 | 解除中文例外 | 回到 3 倍主行高度 | matrix → edit and roundtrip |
| ☑ | 标签和选中行 | 同启 Style、彩色标签、emoji，检查单源及聚合列表与右栏 | 标题与副标题左侧对齐，无重复 | 8 次缩放每行只出现一份译文，偏差小于 1.5 px，右栏一致 | plugins.forward / reverse / stack |

## 设置项、菜单与按钮

| 通过 | 检查项 | 操作 | 预期 | 实际 | 证据 |
|---|---|---|---|---|---|
| ☑ | 启用双行标题显示 | 开关并禁用，卸载后检查原生表 | 默认 `true`，更改即时生效 | 默认值一致，关闭回到原生 28 px | matrix.prefs、UI.preferences、dpi、checks |
| ☑ | 标题内容 | 依次设置四种模式 | 默认 `original-translated`，更改即时生效 | 默认值一致，四种均正确 | matrix.prefs、UI.preferences、dpi、checks |
| ☑ | 标题顺序 | 切换主标题或副标题在上 | 默认 `original-first`，更改即时生效 | 默认值一致，两种顺序正确 | matrix.prefs、UI.preferences、dpi、checks |
| ☑ | 标题间距 | 输入 0 至 40 和 -1 | 默认 `2`，更改即时生效 | 默认值一致，越界回退 2 | matrix.prefs、UI.preferences、dpi、checks |
| ☑ | 副标题字号 | 输入 6 至 32 和 33 | 默认 `12`，更改即时生效 | 默认值一致，越界回退 12 | matrix.prefs、UI.preferences、dpi、checks |
| ☑ | 副标题字重 | 切换 normal / bold | 默认 `normal`，更改即时生效 | 默认值一致，加粗和常规均生效 | matrix.prefs、UI.preferences、dpi、checks |
| ☑ | 副标题颜色（亮） | 拾色、Hex、非法值、恢复默认、浅色主题 | 默认 `#6b6b6b`，更改即时生效 | 默认值一致，默认 rgb(107,107,107)，拾色及重置成功 | matrix.prefs、UI.preferences、dpi、checks |
| ☑ | 副标题颜色（暗） | 拾色、Hex、非法值、恢复默认、深色主题 | 默认 `#b9b9b9`，更改即时生效 | 默认值一致，默认 rgb(185,185,185)，拾色及重置成功 | matrix.prefs、UI.preferences、dpi、checks |
| ☑ | 文库自动翻译 | 关闭、开启、关闭，加入个人条目 | 默认 `true`，更改即时生效 | 默认值一致，新增文库与订阅互不干扰 | matrix.prefs、UI.preferences、dpi、checks |
| ☑ | 订阅自动翻译 | 开启、关闭、再启用并更新订阅 | 默认 `false`，更改即时生效 | 默认值一致，新装关闭，升级保留 | matrix.prefs、UI.preferences、dpi、checks |
| ☑ | 主条目行高 | 检查 41 个档位及越界 7.2 | 默认 `2`，更改即时生效 | 默认值一致，小数 2.5 保留，越界回退 2 | matrix.prefs、UI.preferences、dpi、checks |
| ☑ | 下属条目行高 | 切换跟随与不变，比较附件与笔记 | 默认 `keep`，更改即时生效 | 默认值一致，附件与笔记均通过 | matrix.prefs、UI.preferences、dpi、checks |
| ☑ | 中文原标题行高 | 检查位置、两项文案和命令同步 | 默认 `follow`，更改即时生效 | 默认值一致，位于下属条目行高下面，两个选项可切换 | matrix.prefs、UI.preferences、dpi、checks |
| ☑ | 中英文和控件 | 检查设置页 ID、两份 FTL、动态切换按钮和中英文面板 | 控件唯一、键对应、无旧注释或分组 | 27 个 ID 唯一，每种语言 35 个键，按钮文案正确 | locales、UI、english |
| ☑ | 文库补译 | 点击一键补译、停止、重新打开设置、继续补译、再次点击 | 同一按钮切换，成功数正确 | 停止保留已保存内容，完成后提示无需补译 | 按钮日志 states |
| ☑ | 订阅补译 | 关闭自动翻译后对两个订阅源补译，同时启动文库批次再停止订阅 | 互不取消，不写迟到结果 | 文库 1 条，重新补译订阅 3 条，共 12/12，重复运行无新请求 | subscriptions、repeated.batch |
| ☑ | 状态进度布局 | 运行中、窄栏 350 px、重开设置及空闲检查控件边界 | 进度条排在补译中 1/3 后 | 三种运行布局均无水平溢出，空闲及停止隐藏进度条 | 按钮日志，translating.png、narrow.png |
| ☑ | 缺少服务 | 未装 PDF Translate 时分别使用中英文设置 | 手动提示安装，自动暂存 | 提示正确，服务可用后可再试 | english、按钮日志、queue.cjs |
| ☑ | 菜单模块 | 在隔离模拟菜单管理器注册、重复注册、显示及命令、卸载 | 只对常规条目显示，不重复注册 | 源码单元通过。正式插件原本未注册自有右键菜单，没有虚构实机点击 | modules.cjs、hooks.ts |
| ☑ | 快捷命令 | 在 Zotero 选中条目，依次调用 unknown 和 translate | 未知命令忽略，选中命令只处理选中项 | 实机回调写入「选中翻译」。没有默认按键映射 | matrix.shortcut |
| ☑ | 辅助模块 | 分别载入 locale、prefs、window、preferenceScript、ztoolkit | 本地化回退、窗口存活判断、空脚本及两种构建环境可用 | 断言通过，并修复备用图标路径。未启用的模块只做源码测试 | modules.cjs |

## 安装、迁移、存储与卸载

| 通过 | 检查项 | 操作 | 预期 | 实际 | 证据 |
|---|---|---|---|---|---|
| ☑ | 全新安装 | 空配置首次载入，测冷启动和运行中安装 | 订阅关闭，文库开启，中文高度跟随 | 13 项初始值逐一匹配 | matrix.prefs、UI |
| ☑ | 升级前订阅开启 | 旧测试包设为开启，保存偏好并换包启动，然后停用再启用 | 两次均保持开启 | 已保持开启，主行高转换为字符串 3，旧模式迁移为 original-remark | upgrade-on-fixture、upgrade-on |
| ☑ | 升级前订阅关闭 | 旧测试包设为关闭，保存偏好并换包启动，然后停用再启用 | 两次均保持关闭 | 已保持关闭，主行高转换为字符串 3，旧模式迁移为 original-translated | upgrade-off-fixture、upgrade-off |
| ☑ | 旧偏好和空颜色 | 迁移旧版两种副标题优先模式、整数行高和空颜色 | 保持顺序和数值，空颜色回默认 | subtitle-first，行高字符串 3，颜色 #6b6b6b | upgrade-on/off-fixture、modules.cjs |
| ☑ | JSON 导入导出 | Zotero Item.toJSON，序列化，fromJSON 后新建保存 | 译名、简记不变 | 两行完全一致 | matrix.roundtrip |
| ☑ | RDF 导入导出 | 用 Zotero RDF 导出，RDF 导入同一隔离文库 | 译名与简记往返保留 | 导出串长度 618，导入保留两行。插件无独立文件导入导出命令 | extras.roundtrip |
| ☑ | 卸载 | 留一项待译后卸载，检查配置、Extra、列表、CSS 及订阅方法 | 移除挂钩与队列，保留已存译名 | 待译记录 1→0，Extra 未变，行高还原 28 px，原生 fromJSON 还原 | extras、UI.detached、subscriptions.unhooked |
| ☑ | 构建与包完整性 | 运行 npm test、npm run build、tsc --noEmit，复核包内 JS、清单、图标、更新路径 | 完整且无测试插件和本地路径 | 15 个文件，10 个版本更新记录，XPI 与测试哈希一致 | checks、SHA256SUMS.txt |

升级测试使用两套互补样本。保留原始 0.1.16-rc.6 配置进行换包测试，按版本号比较这属于降版。另在隔离目录内只把该测试包的清单版本标为 0.1.8.99，模拟向上升级到 0.1.9，并注入旧整数偏好。两套均覆盖开和关。没有把模拟包称为已发行的 0.1.8，也没有在真实更新通道发布。

## 多插件同时启用

| 通过 | 检查项 | 操作 | 预期 | 实际 | 证据 |
|---|---|---|---|---|---|
| ☑ | Dual Title 先载入 | 按下表启用，首次欢迎弹窗等待约 1.4 秒再取消。新增、刷新、缩放，最后同一条目触发自动和手动补译 | 插件激活，弹窗关闭后继续，同项只提交一次 | 13 个同时激活，1 个 MCP 欢迎窗，5 次 HTTP，峰值 1，重复触发项目 1 次，三条订阅列表及右栏一致 | plugins.forward |
| ☑ | Dual Title 最后载入 | 按下表启用，首次欢迎弹窗等待约 1.4 秒再取消。新增、刷新、缩放，最后同一条目触发自动和手动补译 | 插件激活，弹窗关闭后继续，同项只提交一次 | 13 个同时激活，1 个 MCP 欢迎窗，5 次 HTTP，峰值 1，重复触发项目 1 次，三条订阅列表及右栏一致 | plugins.reverse |
| ☑ | 全部冷启动 | 按下表启用，首次欢迎弹窗等待约 1.4 秒再取消。新增、刷新、缩放，最后同一条目触发自动和手动补译 | 插件激活，弹窗关闭后继续，同项只提交一次 | 18 个同时激活，1 个 MCP 欢迎窗，5 次 HTTP，峰值 1，重复触发项目 1 次，三条订阅列表及右栏一致 | plugins.stack |

下表编号为依次调用 Zotero 插件管理器并确认激活的实际顺序。冷启动时所有插件预装，记录激活结果，不把枚举顺序冒充启动顺序。兼容性以本次实际安装包的清单、AddonManager 返回的 isCompatible、isActive 和主流程结果为准。项目链接便于复核来源，包的指纹在 plugins.stack.sources。测试不包含其他插件自己发起翻译、全局拦截网络或所有排列组合。

| 插件 | 版本 | 正序 | 逆序 | 一起冷启动 |
|---|---|---|---|---|
| [Dual Title](https://github.com/SHANGKAIJIE/zotero-dual-title/releases) | 0.1.9 | 1 | 13 | ☑ 已启用 |
| [PDF Translate](https://github.com/windingwind/zotero-pdf-translate/releases) | 2.5.0-beta.3 | 2 | 12 | ☑ 已启用 |
| [Ethereal Style](https://github.com/muisedestiny/zotero-style/releases) | 6.1.16 | 3 | 11 | ☑ 已启用 |
| [Ethereal Reference](https://github.com/MuiseDestiny/zotero-reference/releases) | 1.8.36 | 4 | 10 | ☑ 已启用 |
| [Easier Citation](https://github.com/muisedestiny/zotero-citation/releases) | 0.5.11 | 5 | 9 | ☑ 已启用 |
| [PDF Figure](https://github.com/MuiseDestiny/zotero-figure/releases) | 1.0.9 | 6 | 8 | ☑ 已启用 |
| [Actions and Tags for Zotero](https://github.com/windingwind/zotero-actions-tags/releases) | 2.7.1 | 7 | 7 | ☑ 已启用 |
| [Tara](https://github.com/l0o0/tara/releases) | 1.0.13 | 8 | 6 | ☑ 已启用 |
| [Split-View Reader](https://github.com/zerolfl/zotero-split-view-reader/releases) | 1.7.0 | 9 | 5 | ☑ 已启用 |
| [Zotero MCP Plugin](https://github.com/cookjohn/zotero-mcp/releases) | 1.10.0 | 10 | 4 | ☑ 已启用 |
| [Zotero PDF2zh](https://github.com/guaguastandup/zotero-pdf2zh/releases) | 4.4.2 | 11 | 3 | ☑ 已启用 |
| [Jasminum](https://github.com/l0o0/jasminum/releases) | 1.1.49 | 12 | 2 | ☑ 已启用 |
| [Better Notes for Zotero](https://github.com/windingwind/zotero-better-notes/releases) | 3.4.1 | 13 | 1 | ☑ 已启用 |
| 扇贝翻译 | 0.1.14 | — | — | ☑ 已启用 |
| [Bilingual Reader](https://github.com/quillamio/bilingual-reader/releases) | 0.7.0 | — | — | ☑ 已启用 |
| [Hover Translate Eudic](https://github.com/SHANGKAIJIE/zotero-hover-translate-eudic/releases) | 0.3.9 | — | — | ☑ 已启用 |
| [llm-for-zotero](https://github.com/yilewang/llm-for-zotero/releases) | 3.9.25 | — | — | ☑ 已启用 |
| [Zotero Add-ons](https://github.com/syt2/zotero-addons/releases) | 11.1.2 | — | — | ☑ 已启用 |

## 修复前后与测试限制

- [PR #4](https://github.com/SHANGKAIJIE/zotero-dual-title/pull/4) 的列表生命周期、附件开合、首屏处理、标题缓存、批量操作分别对应多标签及双窗口、首帧、滚动、修订和手动测试。已在本地吸收改动，没有代为合并远端 PR。[参考分支](https://github.com/xhy200606/zotero-dual-title-fixed) 仅作实现对照。
- 冷启动的订阅数据曾出现 UnloadedDataException。现在自动续传和批量补译先等待所属文库加载。三种退出都重跑了五个期刊，未切进订阅标签也能完成。
- 之前单标题只返回原生高度，原测试也误把单倍当作正确结果。新矩阵同时核对 DOM 高度和相邻行位置。曾在新标签立即展开附件时看到 56 px，修复后两次新开标签以及 48 次额外展开都是 28 px。
- 一次联测在 Extra 已改、事务尚未结束时读取到“补译中 0/1”。测试现同时等待保存和最终状态，两次独立复测均为“已补译 1 条”。设置复选框按 XUL 的 checked 和 command 链路验证，未把程序化 click 当作真实勾选。
- 使用本机旧版中相关的界面与翻译选项副本，未复制账号或文库。前一候选包曾通过本机已选服务 bailian-free-rr 抽查 3 个公开标题和 1 个合成标题，均得到可读的中文译名。缓冲转发器发生一次连接中断，4 条共向上游发了 5 次，转发器峰值 2。该试验没有证明上游永不重复或所有付费模型质量合格。最终包在本机模拟服务上做故障和并发回归，未再次消耗外部模型额度。见 earlierModelTrial，哈希与最终包分列。

## 复测入口

在项目根目录运行 `npm test` 和 `npm run build`。`tests/zotero11/run.py` 覆盖主窗口、--batch-ui、--english、--live-rss、--startup 及 --pdf-translate。`tests/zotero11/acceptance.py` 的 matrix、dpi、extras、timeout 使用独立配置，normal、force、crash 还需要 --feeds 指向五份源快照目录，文件名依次为 nature.raw、comms.raw、reports.raw、rs.raw、plos.raw。upgrade-on 和 upgrade-off 接受 --old 和可选 --fixture 参数。`tests/zotero11/stack.py` 接受压缩包、顺序、可信 XPI 集和 cs.CV 快照。不要将个人目录用作测试配置。签名验证、跨平台测试、真实线上更新和支付服务计费不属于本机结果。
