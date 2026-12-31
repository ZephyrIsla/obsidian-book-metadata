# Book Metadata

一个 Obsidian 桌面端插件：把本地电子书库变成书籍明细页（Detail 页）。通过 [Calibre](https://calibre-ebook.com/) 读元数据和封面，检查 / 补全 ISBN，联网补全资料，并输出带时间戳、可追溯的记录。

> 当前进度：**M1 本地元数据解析与生成（不联网）已完成**；M0 工程化、双语界面、Calibre 运行时、Python 内核嵌入均已完成。ISBN 流程（M2）、联网补全（M3）等见开发笔记里的里程碑排期。
> 英文版 README 之后再补。

## 现在能做什么

- **源码构建**：TypeScript + esbuild → `main.js`（`npm run build`），`npm run dev` 监听改动。
- **中英双语**：简体中文 / English（「自动」跟随 Obsidian 界面语言）。命令、设置、通知、弹窗文案都走词条表。
- **Calibre 运行时**：自动探测 `calibre-debug`（Windows / macOS / Linux 与 `PATH`），最低版本 `6.0.0`，可手动填路径；找不到时设置页给出下载卡片（安装包大小、可选保存文件夹的下载弹窗、官网链接、安装步骤），只保存安装包，**绝不自动安装或运行**。
- **Python 内核内嵌**：`python/*.py` 在构建时嵌进 `main.js`，运行时按内容 hash 释放到 `<插件目录>/scripts/<hash>/`，旧 hash 目录自动清理。
- **调用封装**：`execFile('calibre-debug', ['-e', 内核, '--', ...])`，不走 shell；UTF-8、超时、非零退出、stderr 统一成错误；Python 用 JSON 行回传日志 / 进度 / 结果；支持中途停止。
- **插件文件夹**：首次加载在库根目录创建 `<vault>/Book Metadata/`（`template.md`、`state.json`、`isbn_map.json`、`reports/`、`lists/`、`tables/`）；模板随插件释放且**永不覆盖**；设置里可整体移动该文件夹，模板与数据一起走。
- **M1 本地生成（不联网）**：
  - 扫描书库：多个总书库目录、支持库外绝对路径、递归开关、排除目录；支持 `.epub` / `.pdf` / `.azw3` / `.mobi`。
  - 取字段：用 Calibre 读 title / authors / publisher / pubdate / languages / isbn / tags / series / comments 与封面（`cover_data`，Pillow 缩到宽 ≤1200、JPEG 质量 82）；PDF 用 `pdfinfo` 取页数、`pdftotext` 扫前几页抓 ISBN；Calibre 漏读的 EPUB ISBN / 日期用标准库读 OPF 兜底。
  - 清洗管道（从脚本版迁移）：站点后缀、Calibre `--` 段、长括号 / 营销括号、作者括号、空括号 / 重复括号 / 尾部句点、冒号丢失补救；标题不可信 → 用文件名；作者缺失或「未知」→ 从文件名括号取；文件名里 `中文 = English` 的双语书名可在设置里选择保留或只留中文。
  - 封面：写到封面目录（默认 `<插件文件夹>/book_covers`），正文 `![[路径|宽x高]]` 按最长边 480 等比，frontmatter `cover: "[[路径]]"` 只放路径、不带尺寸。
  - 模板：`{{y.x}}` 前言占位符 + `{{x}}` 正文占位符（`book_links`、`cover_embed`、`author_bio`、`description` 等）；重写时 `preserve_fields`（默认 `collections / status / book_begin / book_end`）原样保留、空字段回填旧值、正文里手写内容保留且不重复追加；旧名与新名不同则自动改名。
  - 写卡策略：`只补封面` / `按模板重写` / `跳过已有卡片`；重写前可备份（`xxx.md.bak-时间`）；每次运行统计新建 / 重写 / 改名 / 补封面 / 跳过 / 失败 / 孤立卡片。
  - 报告：每次生成一个 `reports/书卡报告-年月日-时分秒.md`，含汇总、ISBN 来源统计（`isbn_map.json` / 元数据 / 卡片手填 / 没有）、被换掉的 ISBN 对比、新建 / 重写 / 跳过 / 失败 / 没有 ISBN 清单。
- **界面**：设置页（语言、Calibre、插件文件夹、书库目录、输出目录、模板、封面目录、已有卡片策略、文件名模板、双语书名、备份、保留字段、递归、排除目录、环境自检）；「生成本地明细页」弹窗（选项、进度条、实时日志、停止按钮、打开报告文件夹）；命令面板命令。

## 工程结构

```
obsidian-plugin/                 # 本仓库根目录（插件根）
├── main.js                      # 构建产物（.gitignore）
├── manifest.json
├── styles.css
├── esbuild.config.mjs           # 把 python/*.py 与 templates/*.md 通过 virtual: 模块嵌进 main.js
├── src/
│   ├── main.ts                  # 插件生命周期、命令、本地生成入口、环境自检
│   ├── settings-data.ts         # 设置结构、默认值、路径与字段列表归一化
│   ├── settings-tab.ts          # 设置页
│   ├── generate-modal.ts        # 本地生成弹窗（进度 / 日志 / 停止）
│   ├── i18n/                    # en.ts（键的来源）+ zh-cn.ts + index.ts
│   ├── python.ts                # 按内容 hash 释放内嵌 Python 到 scripts/<hash>/
│   ├── bridge.ts                # Calibre 探测 + execFile 封装 + JSON 行协议 + 取消
│   ├── workspace.ts             # 插件文件夹：模板释放、数据骨架、整体移动
│   ├── calibre-download.ts      # 探测安装包大小 + 下载（不安装）
│   └── download-modal.ts        # 下载弹窗
├── python/
│   ├── bookmeta.py              # 内核入口（--version / --hello / --generate）
│   ├── bm_proto.py              # stdout JSON 行协议（log / progress / result）
│   ├── bm_clean.py              # 清洗、命名、YAML、模板渲染（纯标准库）
│   └── bm_engine.py             # Calibre 元数据/封面解析、扫描、写卡、报告（本地不联网）
├── templates/
│   └── template.md              # 示例明细页模板
└── test/
    └── smoke-test.mjs           # 无界面冒烟测试（替换 obsidian 模块，加载 main.js）
```

## 开发与构建

环境要求：Node.js 18+（推荐 LTS），本机装有 Calibre 6.0+ 用于运行时测试。

```bash
npm install
npm run build      # 类型检查 + 生产构建 → main.js
npm run dev        # 监听改动重构建
npm run smoke      # 用构建出的 main.js 跑冒烟测试
```

在库里试用：把 `main.js`、`manifest.json`、`styles.css` 复制到 `<vault>/.obsidian/plugins/book-metadata/`，在 Obsidian 的第三方插件设置里启用 **Book Metadata**。

## 插件文件夹

```
<vault>/Book Metadata/
├── template.md      # 默认模板（设置里可另指路径）
├── state.json       # 运行状态（封面归属、上次生成记录）
├── isbn_map.json    # 文件名 → ISBN（M2 使用；现在只读，不写）
├── reports/         # 每次运行新生成一个 `书卡报告-时间.md`
├── lists/           # 待查清单（M2）
└── tables/          # 对照表（M2）
```

设计约定（各里程碑保持一致）：

- 报告 / 清单 / 对照表**每次都是带时间戳的新文件**，只含本次批次，不覆盖不追加。
- `template.md` 随插件释放但**永不覆盖**；可用自定义模板路径。
- 外部依赖只有 Calibre；插件不会自动安装任何软件。
- 插件**绝不改名、移动或修改原始电子书文件**；输出全部可追溯。
- ISBN 优先级：`isbn_map.json`（豆瓣核对过）> 电子书元数据 > 卡片手填；手改过（`isbn ≠ fetched_isbn`）永远优先；三处都没有 ISBN 时本地模式不联网。

## M1 已知差异（相对原脚本版）

- 封面的输出扩展名统一为 `.jpeg`（原脚本沿用源文件后缀，会出现 `.jpg`）。
- PDF 的出版年只取 Calibre 的 `pubdate`；很多 PDF 没有出版日期，本地生成的 `year` 为空（原脚本取的是文件创建日期，本来也不准；计划在 M3 用豆瓣补全）。EPUB 的年份与旧脚本一致。
- Calibre 能多读出一些原脚本读不到的字段（如部分书的出版社、丛书、作者人数），会正常写入。
- 读写状态文件、报告格式改为插件文件夹内的 `state.json` / `reports/`。

## 许可

MIT © 2026 ZephyrIsla
