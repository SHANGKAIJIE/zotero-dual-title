# Dual Title

![Zotero 11](https://img.shields.io/badge/Zotero-11-green)
![License](https://img.shields.io/badge/License-AGPL--3.0-blue)
![Version](https://img.shields.io/badge/Version-0.1.9-blue)
[![Using Zotero Plugin Template](https://img.shields.io/badge/Using-Zotero%20Plugin%20Template-blue?style=flat-square&logo=github)](https://github.com/windingwind/zotero-plugin-template)

在 Zotero 条目列表中将翻译标题显示为第二行，无需额外列。

---

<img width="1491" height="593" alt="示意图" src="https://github.com/user-attachments/assets/554c38d2-68f2-4e5d-88b1-a9109b67554b" />

---

## 功能

- **双行标题显示**：在条目列表的标题列下方自动显示翻译标题，无需额外列
- **PDF Translate 集成**：通过 [Zotero PDF Translate](https://github.com/windingwind/zotero-pdf-translate) 自动翻译条目标题
- **标题内容**：支持四种显示模式：
  - 原标题 ＋ 翻译标题（默认）
  - 原标题 ＋ 简记
  - 仅原标题
  - 仅翻译标题
- **条目行高调整**：所有标题模式均可调节行高倍率（支持小数）
- **亮暗标题颜色**：亮/暗主题分别设置副标题文字颜色，跟随 Zotero 亮暗主题自动切换，支持 Hex 输入与恢复默认
- **zotero-style 兼容**：保留 [zotero-style](https://github.com/MuiseDestiny/zotero-style) 原生图标和标签节点
- **自动翻译「我的文库」中的新增条目标题** 仅处理新加入个人文库的条目。可用同行的「一键补译」补齐此前的缺译
- **自动翻译「订阅」中的新增条目标题** 处理首次订阅和刷新时新增的条目，也会处理同一条目的标题修订。标题不变时保留原译名和简记
- **批量补译**：两行各有「一键补译」，可单独查看进度和停止

## 安装

### 从本地安装

在 Zotero 11 中打开「工具 → 插件」，点击齿轮菜单，选择从文件安装 .xpi。如需保留旧版和已有资料，请使用独立配置和数据目录。如已安装版本号更高的本地试用版（如 0.1.16-rc.6），请手动选择 v0.1.9 的安装包，安装后核对版本。

### 从 Release 安装

1. 从 Releases 的 Assets 下载 `.xpi` 安装包
2. 打开 Zotero → 工具 → 附加组件
3. 将 xpi 文件拖拽到附加组件窗口
4. 重启 Zotero

### 从源码构建

```bash
git clone https://github.com/SHANGKAIJIE/zotero-dual-title.git
cd zotero-dual-title
npm install
npm run build
```

构建产物位于 `.scaffold/build/dual-title.xpi`。

### 依赖

- **Zotero 11**（本次适配与真实运行验收版本；旧版保留单文库回退路径，但尚未完成真实回归）
- **[Zotero PDF Translate](https://github.com/windingwind/zotero-pdf-translate) 2.x+**（推荐，用于自动翻译标题）

## 配置

打开「编辑 → 设置 → Dual Title」。在双行模式下，主条目默认统一占用双行高度，避免加载译文时列表跳动。没有副标题时只显示原标题。仅原标题、仅翻译标题也使用主条目行高倍率。缺少译名时回退到原标题。

### 本地构建与验证

安装 Node.js、npm 和 Python 3 后，在项目根目录执行以下命令。构建产物保存在 `.local-build/`。

```bash
npm ci
npm test
npx tsc --noEmit
```

可选的 Windows 实机验证需要可信的 Zotero 11.0 x64 原版 ZIP。测试会解压一份新程序，在 `.local-build/qa-*/` 内创建独立配置和数据库，默认用模拟服务和合成订阅测试安装包。用 --startup 检查冷启动与千条导入，用 --batch-ui 检查两行补译控件、停止、恢复和窄窗口布局。真实 PDF Translate 联测参数见 QA.md。完成后在该目录查看 `qa.json`，退出测试实例后可移除整份临时目录。详细结果见 [QA.md](QA.md)。

```powershell
python tests/zotero11/run.py "路径\Zotero-11.0_win-x64.zip"
```

### 通用

| 选项 | 默认值 | 说明 |
|------|--------|------|
| 启用双行标题显示 | 启用 | 控制条目列表显示 |
| 标题内容 | 原标题 ＋ 翻译标题 | 四种显示模式：仅原标题 / 仅翻译标题 / 原标题 ＋ 翻译标题 / 原标题 ＋ 简记 |
| 标题顺序 | 原标题在上，副标题在下 | 双行模式下的行序（副标题在上，原标题在下） |
| 标题间距 | 2px | 原标题行与副标题行之间的间距（0–40px） |
| 自动翻译「我的文库」中的新增条目标题 | 启用 | 仅处理新增的个人文库非中文标题 |
| 自动翻译「订阅」中的新增条目标题 | 关闭 | 处理新订阅、更新新增和标题修订 |

### 副标题

| 选项 | 默认值 | 说明 |
|------|--------|------|
| 副标题字号 | 12px | 副标题（翻译或简记）的字体大小（6–32px） |
| 副标题字重 | 常规 | 副标题字重（常规 / 加粗） |
| 副标题颜色（亮） | `#6b6b6b` | 亮色主题下副标题的文字颜色（拾色器 + Hex 输入框，可恢复默认） |
| 副标题颜色（暗） | `#b9b9b9` | 暗色主题下副标题的文字颜色（拾色器 + Hex 输入框，可恢复默认） |

> **亮暗颜色说明：** 亮/暗标题颜色跟随 Zotero 的亮暗主题自动切换（Zotero 设置 → 通用 → 主题）。亮色主题下使用「副标题颜色（亮）」，暗色主题下使用「副标题颜色（暗）」。

### 条目行高

| 选项 | 默认值 | 说明 |
|------|--------|------|
| 主条目行高 | 2 倍 | 四种显示模式的主条目行高倍率（1–5 倍，支持小数） |
| 下属条目行高 | 保持不变 | 附件、笔记等下属条目的行高策略（跟随主条目改变 / 保持不变） |
| 中文原标题行高 | 跟随主条目改变 | 也可选「保持不变」 |

中文原标题按去掉格式标签并去掉首尾空格后的文字判断。汉字占比超过 30% 时，包括中英混排，适用此设置。选「保持不变」时，单行按原生高度显示，有两行内容时保留容纳两行的最小高度，均不跟随倍率。界面字体大小和密度仍然生效。

> **下属条目行高说明：**
> - **跟随主条目改变**：下属条目与主条目使用相同的行高倍率
> - **保持不变**：下属条目保持 1 倍原始行高，不受主条目行高影响

## 技术架构

### 核心机制

每个文库标签独立管理自己的虚拟表格。包装原生 `_renderItem`，保留缩进、图标、标签和原标题节点，将标题与副标题置于同一文本区域。上下标等富文本由 Zotero 的标题渲染器处理。自动翻译由新增通知与订阅改题事件触发，翻译请求在渲染之外处理。

原生 `updateFontSize` 会重设行高与虚拟列表选项。插件在同一次更新中重新读取原生高度、计算双行高度、恢复附件的自定义高度，并保持滚动位置。关闭标签或停用插件时清除对应的包装、定时器和监听器。

### 翻译与简记存储

翻译结果和简记保存在条目的 **extra 字段**中：

```
extra:
  titleTranslation: 翻译后的标题
  remark: 用户添加的简记内容
```

同时兼容 PDF Translate 的 `titleTranslation` 格式，读取时 `titleTranslation` 优先于 `dualRowTranslation`。

### 依赖关系

- **PDF Translate API**：通过 `Zotero.PDFTranslate.api.translate(text, { pluginID, itemID, service })` 调用翻译
- **Zotero Prefs**：通过 `extensions.zotero.dualtitle.*` 偏好键存储设置
- **zotero-style**：已验证带颜色和 emoji 标签的条目在多插件组合下显示译名。插件及版本见 [验收清单](QA.md)

## 开发

### 项目结构

```
src/
├── index.ts                    # 入口
├── hooks.ts                    # 生命周期钩子（startup/shutdown/notify）
├── modules/
│   ├── itemTreePatch.ts        # 核心：VirtualizedTable._renderItem 包装 + 翻译注入
│   ├── provider.ts             # PDF Translate 共享请求、超时与退避
│   ├── titleFields.ts          # 译名校验、Extra 解析与保存
│   ├── feedRefresh.ts          # 刷新订阅时保留本地译名和简记
│   ├── automatic.ts            # 文库和订阅的新增条目队列
│   ├── batch.ts                # 文库与订阅的独立补译任务
│   ├── menu.ts                 # 右键菜单（未启用）
│   └── translate.ts            # 翻译管理（PDF Translate API 调用）
└── utils/
    ├── locale.ts               # 本地化
    └── prefs.ts                # 偏好读写
addon/
├── bootstrap.js                # Zotero 引导脚本
├── manifest.json               # 插件清单
├── prefs.js                    # 默认偏好值
├── content/
│   ├── preferences.xhtml       # 偏好面板 UI
│   └── zoteroPane.css          # 条目列样式
├── locale/                     # 本地化文件（zh-CN / en-US）
└── icons/                      # 插件图标
```

### 构建

使用 `zotero-plugin-scaffold` 构建：

```bash
npm run build    # 生产构建
npm run start    # 开发模式（自动重载）
```

## 许可

AGPL-3.0-or-later
