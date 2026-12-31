# Book Metadata

一个 Obsidian 桌面端插件：把本地电子书库变成书籍明细页（Detail 页）。通过 [Calibre](https://calibre-ebook.com/) 读元数据和封面，检查 / 补全 ISBN，联网补全资料，并输出带时间戳、可追溯的记录。

> 当前进度：**M1 本地生成（离线）已完成**；**M2 ISBN 流程已完成**（M2a 体检与映射表 · 离线；M2b 豆瓣补搜 · 联网）；**M3 联网补全（按 ISBN 查豆瓣）已完成**；**M4 批量工作流与任务面板已完成**（流程三选一、目录映射四选一、定时自动导入、任务面板）。M0 工程化、双语界面、Calibre 运行时、Python 内核嵌入均已完成。后续里程碑见开发笔记。
> 英文版 README 之后再补。

## 现在能做什么

- **源码构建**：TypeScript + esbuild → `main.js`（`npm run build`），`npm run dev` 监听改动。
- **中英双语**：简体中文 / English（「自动」跟随 Obsidian 界面语言）。命令、设置、通知、弹窗文案都走词条表。
- **Calibre 运行时**：自动探测 `calibre-debug`（Windows / macOS / Linux 与 `PATH`），最低版本 `6.0.0`，可手动填路径，路径旁边有「下载 Calibre」按钮；找不到时设置页给出下载卡片（安装包大小、可选保存文件夹的下载弹窗、官网链接、安装步骤），只保存安装包，**绝不自动安装或运行**。
- **Python 内核内嵌**：`python/*.py` 在构建时嵌进 `main.js`，运行时按内容 hash 释放到 `<插件目录>/scripts/<hash>/`，旧 hash 目录自动清理。
- **调用封装**：`execFile('calibre-debug', ['-e', 内核, '--', ...])`，不走 shell；UTF-8、超时、非零退出、stderr 统一成错误；Python 用 JSON 行回传日志 / 进度 / 结果；支持中途停止。
- **插件文件夹**：首次加载在库根目录创建 `<vault>/Book Metadata/`（`template.md`、`state.json`、`isbn_map.json`、`reports/`、`lists/`、`tables/`）；模板随插件释放且**永不覆盖**；设置里可整体移动该文件夹，模板与数据一起走。
- **M1 本地生成（不联网）**：
  - 扫描书库：多个总书库目录、支持库外绝对路径、递归开关、排除目录；支持 `.epub` / `.pdf` / `.azw3` / `.mobi`。
  - 取字段：用 Calibre 读 title / authors / publisher / pubdate / languages / isbn / tags / series / comments 与封面（`cover_data`，Pillow 缩到宽 ≤1200、JPEG 质量 82）；PDF 用 `pdfinfo` 取页数、`pdftotext` 扫前几页抓 ISBN；Calibre 漏读的 EPUB ISBN / 日期用标准库读 OPF 兜底。
  - 清洗管道（从脚本版迁移）：站点后缀、Calibre `--` 段、长括号 / 营销括号、作者括号、空括号 / 重复括号 / 尾部句点、冒号丢失补救；标题不可信 → 用文件名；作者缺失或「未知」→ 从文件名括号取；文件名里 `中文 = English` 的双语书名可在设置里选择保留或只留中文。
  - 封面：写到封面目录（默认 `<插件文件夹>/book_covers`），正文 `![[路径|宽x高]]` 按最长边 480 等比，frontmatter `cover: "[[路径]]"` 只放路径、不带尺寸。
  - 模板：完全跟随用户模板，不写死字段（`{{y.x}}` 前言占位符 + `{{x}}` 正文占位符，支持 `{{y.x}}` / `{ y.x }` 写法与嵌套映射自动摊平）；重写时 `preserve_fields`（默认 `book_begin / book_end`）原样保留、空字段回填旧值、正文里手写内容保留且不重复追加；旧名与新名不同则自动改名。字段说明见下文「模板字段」。
  - Koodo Reader 联动（只读，设置里填数据目录后生效）：`bookshelves`（书架）、`status`（`unread` / `reading` / `finished`）、`reading_progress`（0–100）、`koodo`（`koodo-reader://open-book?bookKey=…`）。不填目录或没匹配上时这几个占位符输出为空；**不会静默扫描**，只在点「自动检测」时检查常见位置。
  - 写卡策略：`只补封面` / `按模板重写` / `跳过已有卡片`；重写前可备份（`xxx.md.bak-时间`）；每次运行统计新建 / 重写 / 改名 / 补封面 / 跳过 / 失败 / 孤立卡片。
  - 报告：每次生成一个 `reports/书卡报告-年月日-时分秒.md`，含汇总、ISBN 来源统计（`isbn_map.json` / 没有）、被换掉的 ISBN 对比、新建 / 重写 / 跳过 / 失败 / 没有 ISBN 清单。
- **M2a ISBN 体检（离线，不联网）**：
  - 只扫「元数据里已经有 ISBN」的书：校验通过（校验位正确、中文书的书号区对中国区）就**写入 `isbn_map.json`**（`conf: 元数据`、`source: 元数据`）；校验位/长度不对、中文书用了外国书号 → 进待查清单；套装单独分组不进清单；`isbn_map` 里已有不同号 → 以 map 为准并列出；map 里被停用（`use:false` 且没手改）的条目不动。
  - 产物写到 `lists/`：`待查ISBN-年月日-时分秒.md`（给人看，带豆瓣搜索链接）、同名 `.txt`（一行一个文件名，给 M2b 补搜用）、`_latest.txt`（指针，指向最新 txt）。每次都是新文件，不覆盖不追加。
  - **生成卡片时 ISBN 只认 `isbn_map.json`**（体检通过的元数据号、豆瓣核对过的号、手改的号都在这里）；元数据里没经过体检的号、旧卡片里的号都不再采用，避免把错号写进卡片。
  - 入口：命令面板「体检元数据 ISBN（离线）」；设置页「ISBN 体检与映射表」区的按钮；完成后通知摘要并自动打开清单 md。
- **M2b ISBN 补搜（联网）**：
  - 侧边栏面板（不做 ob 内浮层）：右栏独立视图，可切走再切回来，任务在后台继续。命令面板「打开 ISBN 补搜面板」或左侧栏放大镜图标。
  - 面板里两步都能单独跑：**体检（离线）** / **开始补搜（联网）** / **停止**；进度条 + 当前任务 + 实时日志（同时落 `logs/补搜日志-时间.log`）。
  - 范围：全部书库 / 指定文件夹 / 最近 N 天 / 指定书名或文件名（一行一个，可只写关键字）/ 按清单文件（默认 `lists/_latest.txt`，复核完接着搜）；语言：中文 / 英文 / 全部（默认只查中文）。
  - **只搜范围内还不在 `isbn_map` 里的书**（体检可疑的、元数据没 ISBN 的）；勾「重查」时连 `未找到` / `低置信` 的也重搜（`高` / `中` / `元数据` / 手改过的仍跳过）。
  - 检索：默认走豆瓣联想接口（`j/subject_suggest`，快、基本不限流）；联想没候选或候选作者全对不上时，自动补一轮主站书籍搜索（`www.douban.com/search?cat=1001`，候选更多；不再用极易限流的 `book.douban.com/subject_search`）。
  - 置信度：书名匹配（完全一致 / 前缀 / 包含）+ 作者比对（元数据作者脏时回退文件名作者；剥国籍与著译）+ 版本判据（版次 / 出版社 / 册数 / 年份差）；`高`/`中` 采用（`use: true`），`低` 与 `未找到` 不采用（`use:false`，`未找到` 建空壳便于手工填 ISBN）。
  - `isbn_map` 合并规则：手改 / 手填的条目永远不动；你手动停用的条目重搜到同一个号不翻回 `true`；`每 10 条`存一次盘（停止 / 限流也不丢已完成的部分）。
  - 限流：403 / 418 / 429 或验证码页 → 等 60 秒重试一次，仍被拒就停止本轮；已完成的 map / 缓存已保存。请求间隔默认联想 2 秒、主站搜索 5 秒；结果缓存 30 天（`cache/douban.json`）。
  - 对照表：每次补搜生成一个 `tables/对照表-年月日-时分秒.md`，**只含本次批次**；高 / 中 / 低 / 未找到分组 + 「版本存疑」一节。
  - 选项：联想失败回退主站搜索、包含已判过的（重查）、信任元数据 ISBN（跳过搜索与置信度，直接按号查 `/isbn/{isbn}/`）。
- **M3 联网补全（生成卡片时按 ISBN 查豆瓣）**：
  - 只对 `isbn_map` 里有有效 ISBN 的书联网，**按 ISBN 查**（`/isbn/{isbn}/` 302 到条目）；map 里没有就不查，**不按书名+作者搜**（「无 ISBN 强开」开关已去掉）。
  - 每项单独开关（设置 → 联网补全）：作者 / 译者 / 出版社 / 出版年 / 原作名 / 丛书 / 作者简介 / **内容简介（默认关：优先用书自带）** / 评分（默认补，模板默认不显示，占位符 `{{y.rating}}`）/ 封面（仅本地没封面时用豆瓣的）。
  - 覆盖策略：`只补空字段，不覆盖本地已有值`（默认开）+ `强制覆盖的字段`（默认 authors, translators, publisher, year, original_title, series, author_bio）。内容简介想覆盖：把 description 加进强制覆盖（或关掉「只补空」）。
  - 链接：豆瓣条目地址、作者 / 译者 / 丛书 / 出版社链接（作者/译者优先 `/author/` 人物页）随详情写入正文「书籍信息」。
  - 缓存与限速：缓存 90 天（`cache/douban.json`）；请求间隔 1.5 秒；单次上限 1200 次；被豆瓣拒绝（403/418/429/验证码）等 60 秒重试一次，仍被拒就熔断本次运行并在日志/报告/面板里明确提示；连续网络失败 3 次也熔断。
  - 报告多一节「联网补全」：请求次数、缓存命中、补到几本、熔断状态、没补到的原因（可展开看逐本清单）。
- **M4 批量工作流与任务面板**：
  - **流程三选一**（任务面板顶部）：
    - `全套流程`：体检（离线）→ 补搜（联网，写 map + 对照表）→ **暂停等你复核对照表** → 点「继续生成」写卡片；
    - `仅本地元数据`：不体检、不补搜、不联网补全，只用本地元数据生成；
    - `信任元数据`：元数据里的 ISBN **不校验、直接写入 `isbn_map`**（`conf: 元数据`，手改/停用规则照旧），没有 ISBN 的书按「书名 + 作者」补搜（高/中置信直接采用，低置信不采用、只用已有部分），然后直接生成。
  - **目录映射四选一**：`平铺`（输出目录根下）/ `移植书库目录结构`（在输出目录下重建书库里的子文件夹结构，多书库根时取最具体的那个）/ `跟随 Koodo 书架`（按书目第一个 Koodo 书架名建一级文件夹，没匹配到的放根下）/ `每次选择`（面板里每次点「开始」弹窗问你用哪种）。面板和设置里选的映射会记住（写回设置）。
  - **定时自动导入**：开启后按 `每天 / 每 3 天 / 每 7 天 / 每 30 天 / 自定义天数` 在后台跑「信任元数据」流程（只对这个流程生效）；每次运行都会更新「上次自动导入」时间；设置页有「立即运行一次」，命令面板有「运行信任元数据流程」。
  - **任务面板（侧边栏）**：流程 / 目录映射 / 范围（5 种）/ 语言 / 选项（回退主站搜索、重查、信任元数据 ISBN）选好后点「开始」一条龙；进度条（整体百分比按阶段分段：体检 0–25%、补搜 25–65%、生成 65–100%）+ 当前任务 + 任务日志（同时落 `logs/任务日志-时间.log`，每次新文件）；`继续生成`（复核暂停时可用）/ `停止`；`只体检（离线）` / `只补搜（联网）` 两个单独步骤按钮保留；`打开任务日志` / `打开对照表` / `打开报告`。
  - **可最小化**：点「最小化」把面板收成一条状态 + 小进度条，再点展开；运行状态在插件里，面板收起 / 切到别的笔记 / 关掉侧边栏再打开都不影响任务，回来继续看。
- **界面**：设置页（语言、Calibre、Koodo Reader 数据目录、插件文件夹、书库目录、输出目录、模板、封面目录、已有卡片策略、文件名模板、双语书名、备份、保留字段、递归、排除目录、ISBN 体检、联网补全、批量工作流、定时自动导入、环境自检）；「生成本地明细页」弹窗（选项、进度条、实时日志、停止按钮、打开报告文件夹）；任务面板（流程 / 范围 / 目录映射 / 进度 / 日志 / 最小化）；命令面板命令。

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
│   ├── download-modal.ts        # 下载弹窗
│   ├── koodo.ts                 # Koodo 数据目录校验与（手动触发的）检测
│   ├── search-view.ts           # 侧边栏任务面板（流程 / 范围 / 目录映射 / 进度 / 日志 / 最小化）
│   ├── task-runner.ts           # 任务编排：体检 → 补搜 →（复核暂停）→ 生成；状态与订阅；任务日志
│   └── dirmap-modal.ts          # 「每次选择」目录映射弹窗
├── python/
│   ├── bookmeta.py              # 内核入口（--version / --hello / --generate / --audit-isbn / --search）
│   ├── bm_proto.py              # stdout JSON 行协议（log / progress / result）
│   ├── bm_clean.py              # 清洗、命名、YAML、模板渲染（纯标准库）
│   ├── bm_engine.py             # Calibre 元数据/封面解析、扫描、目录映射、写卡、报告（不联网）
│   ├── bm_koodo.py              # Koodo Reader 只读索引（books.db + 配置，匹配 md5/路径/书名）
│   ├── bm_isbn.py               # ISBN 校验、isbn_map 读写规则、离线体检（含信任元数据模式）
│   ├── bm_douban.py             # 豆瓣客户端（联想 / 主站搜索 / ISBN / 条目详情 / 403 熔断 / 缓存）
│   ├── bm_search.py             # 置信度判定、补搜、map 合并、对照表
│   └── bm_enrich.py             # 联网补全（按 ISBN 抓豆瓣详情，每项字段开关 + 覆盖策略）
├── templates/
│   └── template.md              # 示例明细页模板
└── test/
    ├── smoke-test.mjs           # 无界面冒烟测试（替换 obsidian 模块，加载 main.js）
    └── m4-python-test.py        # 内核侧内部测试（目录映射 / 信任元数据体检；calibre-debug -e 运行）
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

## 模板字段

命名规则：**标量（单个值）用单数，列表（多个值）用复数**；`series` 英文单复同形，保持原样。

| 字段 | 类型 | 占位符 | 说明 |
| --- | --- | --- | --- |
| `book` | 链接 / 路径 | `{{y.book}}` | 原书文件：书在库内给 `[[相对路径]]` 双链（可直接点开），库外给绝对路径（`F:/…/xxx.epub`） |
| `koodo` | 文本 | `{{y.koodo}}` | Koodo 跳转链接 `koodo-reader://open-book?bookKey=…` |
| `title` | 文本 | `{{y.title}}` | 书名（清洗后；默认取文件名派生的标题） |
| `original_title` | 文本 | `{{y.original_title}}` | 原作名 |
| `authors` | 列表 | `{{y.authors}}` | 作者 |
| `translators` | 列表 | `{{y.translators}}` | 译者 |
| `bookshelves` | 列表 | `{{y.bookshelves}}` | Koodo 书架 |
| `status` | 文本 | `{{y.status}}` | 阅读状态（Koodo：`unread` / `reading` / `finished`） |
| `reading_progress` | 数字 | `{{y.reading_progress}}` | 阅读进度（0–100，未读为 `0`） |
| `book_begin` / `book_end` | 文本 | — | 手写预留，默认在 `preserve_fields` 里，重写不清 |
| `series` | 列表 | `{{y.series}}` | 丛书 |
| `description` | 文本块 | `{{y.description}}` | 内容简介（正文占位符 `{{description}}` 同值） |
| `book_tags` | 列表 | `{{y.book_tags}}` | 标签（Calibre tags / 后续联网补全） |
| `rating` | 文本 | `{{y.rating}}` | 豆瓣评分（联网补全；**默认模板不显示这一行**，想用就自己加 `rating: {{y.rating}}`） |
| `publisher` | 文本 | `{{y.publisher}}` | 出版社 |
| `year` | 数字 | `{{y.year}}` | 出版年 |
| `language` | 文本 | `{{y.language}}` | 语言 |
| `format` | 文本 | `{{y.format}}` | 文件格式（`epub` / `pdf` / …） |
| `isbn` | 文本 | `{{y.isbn}}` | ISBN |
| `cover` | 链接 | `{{y.cover}}` | 封面路径（只放 `[[路径]]`，不带尺寸） |

正文占位符：`{{book_links}}`（链接块）、`{{cover_embed}}`（封面嵌入，按最长边 480 等比）、`{{author_bio}}`、`{{description}}`、`{{authors}}` / `{{translators}}` / `{{bookshelves}}` / `{{book_tags}}` / `{{status}}` / `{{reading_progress}}` / `{{koodo}}` 等。

旧占位符名 `{{y.translator}}`、`{{y.bookshelfs}}`、`{{y.subjects}}` 仍作为别名兼容（新模板请用新名字）。默认模板里**没有**写 `{{cover_embed}}`（跟随用户模板），要让正文显示封面就在 `## Links` 下面加一行 `{{cover_embed}}`。

## 插件文件夹

```
<vault>/Book Metadata/
├── template.md      # 默认模板（设置里可另指路径）
├── state.json       # 运行状态（封面归属、上次生成记录）
├── isbn_map.json    # 文件名 → ISBN（体检 / 补搜写，生成时只读；手改条目永远优先）
├── reports/         # 每次运行新生成一个 `书卡报告-时间.md`
├── lists/           # 体检待查清单：待查ISBN-时间.md / .txt + _latest.txt
├── tables/          # 补搜对照表：对照表-时间.md（只含本次批次）
├── logs/            # 补搜日志 / 任务日志：补搜日志-时间.log、任务日志-时间.log
└── cache/           # 豆瓣请求缓存（90 天）
```

设计约定（各里程碑保持一致）：

- 报告 / 清单 / 对照表**每次都是带时间戳的新文件**，只含本次批次，不覆盖不追加。
- `template.md` 随插件释放但**永不覆盖**；可用自定义模板路径。
- 外部依赖只有 Calibre；插件不会自动安装任何软件。
- 插件**绝不改名、移动或修改原始电子书文件**；输出全部可追溯。
- `isbn_map.json` 覆盖全部书：体检时校验通过的写 `元数据`，其余写 `待补` 占位；补搜写 `高/中/低/未找到`；
- ISBN 只认 `isbn_map.json`：体检通过的元数据号、豆瓣核对过的号（M2b 写入）、手改的号都在这里；手改过（`isbn ≠ fetched_isbn` 或 `manual: true`）永远优先，无视 `use:false`；`isbn_map` 里没有有效条目时卡片 `isbn` 为空，不联网，也不再直接采用元数据或旧卡片里的号。

## M1 已知差异（相对原脚本版）

- 封面的输出扩展名统一为 `.jpeg`（原脚本沿用源文件后缀，会出现 `.jpg`）。
- PDF 的出版年只取 Calibre 的 `pubdate`；很多 PDF 没有出版日期，本地生成的 `year` 为空（原脚本取的是文件创建日期，本来也不准；计划在 M3 用豆瓣补全）。EPUB 的年份与旧脚本一致。
- Calibre 能多读出一些原脚本读不到的字段（如部分书的出版社、丛书、作者人数），会正常写入。
- 读写状态文件、报告格式改为插件文件夹内的 `state.json` / `reports/`。

## 许可

MIT © 2026 ZephyrIsla
