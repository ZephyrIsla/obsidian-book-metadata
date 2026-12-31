import type { MessageKey } from './en';

/** 简体中文文案。键必须与 en.ts 完全一致（缺一个编译不过）。 */
export const zhCn: Record<MessageKey, string> = {
	// ------------------------------------------------------------ 命令 / 图标
	'cmd.selfCheck': '运行环境自检',
	'cmd.openWorkspace': '打开插件文件夹',
	'ribbon.openSettings': 'Book Metadata 设置',

	// ------------------------------------------------------------ 通知
	'notice.selfCheck.running': '正在自检环境…',
	'notice.selfCheck.ok':
		'Calibre {calibre} · Python {python} · 内核 v{version}\nHello：{message}\n插件文件夹：{workspace}',
	'notice.selfCheck.failed': '环境自检失败：{msg}',
	'notice.workspace.moved': '插件文件夹已移动到 {path}',
	'notice.workspace.moveFailed': '移动插件文件夹失败：{msg}',
	'notice.workspace.openedFailed': '打不开文件夹：{path}',
	'notice.workspace.invalid': '请填写库内相对路径（不要以 / 开头，不要包含 ..）。',
	'notice.workspace.exists': '目标文件夹已存在且不是空的：{path}。换个名字，或先清掉它。',

	// ------------------------------------------------------------ 错误
	'err.calibreNotFound': '没找到 Calibre（需要 {min} 或更新版本）。请安装 Calibre，或在设置里填写路径。',
	'err.calibreTooOld': 'Calibre {version} 低于最低要求版本 {min}，请更新 Calibre。',
	'err.timeout': 'Python 内核执行超时。',
	'err.bridge': 'Python 内核出错：{msg}',
	'err.unknown': '未知错误：{msg}',

	// ------------------------------------------------------------ 设置：语言
	'settings.language.heading': '语言',
	'settings.language.name': '界面语言',
	'settings.language.desc': '自动：跟随 Obsidian 的界面语言。命令面板里的命令名在重载插件后刷新。',
	'settings.language.auto': '自动（跟随 Obsidian）',
	'settings.language.zh': '简体中文',
	'settings.language.en': 'English',

	// ------------------------------------------------------------ 设置：Calibre
	'settings.calibre.heading': 'Calibre 运行环境',
	'settings.calibre.name': 'Calibre 路径',
	'settings.calibre.desc':
		'Book Metadata 用 Calibre 内置的 Python 运行内核，并用 Calibre 的工具读电子书元数据与封面。留空自动检测。',
	'settings.calibre.placeholder': '留空自动检测（如 C:\\Program Files\\Calibre2\\calibre-debug.exe）',
	'settings.detect': '自动检测',
	'settings.calibre.checking': '检测中…',
	'settings.calibre.detected': '已找到：{path}（calibre {version}）',
	'settings.calibre.notFound': '没找到。请安装 Calibre，或在上方填写路径。',
	'settings.calibre.tooOld': '找到 {version}（{path}），但需要 {min} 或更新版本。',
	'settings.calibre.downloadTitle': '需要安装 Calibre',
	'settings.calibre.downloadDesc':
		'Calibre 是免费开源软件，安装包约 {size} MB。请自行运行安装程序（插件不会自动安装），装好后点「自动检测」。',
	'settings.calibre.download': '下载安装包…',
	'settings.calibre.downloadSite': '下载 Calibre',
	'settings.calibre.openSite': '打开官网下载页',
	'settings.calibre.sizeUnknown': '未知',
	'settings.calibre.installSteps':
		'1. 运行安装包，保持默认选项；\n2. 回到这里点「自动检测」；\n3. 如果装在别的位置，把路径填到上面。',

	// ------------------------------------------------------------ 设置：插件文件夹
	'settings.koodo.heading': 'Koodo Reader',
	'settings.koodo.dir.name': 'Koodo 数据目录',
	'settings.koodo.dir.desc':
		'里面包含 config/、book/、cover/ 的那一层（不是 config 这一层）。只读打开，Koodo 开着也能读。留空 = 不读取 Koodo，bookshelves / status / reading_progress / koodo 占位符输出为空。',
	'settings.koodo.dir.placeholder': '例如 F:////MINE////Koodo Reader',
	'settings.koodo.found': '数据正常：{path}',
	'settings.koodo.notFound': '这个目录下没找到 config/books.db。',
	'settings.koodo.notSet': '未设置：bookshelves / status / reading_progress / koodo 占位符会输出为空。',

	'settings.workspace.heading': '插件文件夹与数据',
	'settings.workspace.name': '插件文件夹（库内）',
	'settings.workspace.desc':
		'所有插件数据都放这里：template.md、state.json、isbn_map.json，以及 reports / lists / tables 文件夹。改这里会把整个文件夹移过去，模板和数据一起跟着走。',
	'settings.workspace.placeholder': 'Book Metadata',
	'settings.workspace.move': '移动文件夹',
	'settings.workspace.current': '当前路径：{path}',
	'settings.workspace.open': '打开文件夹',
	'settings.workspace.content':
		'包含：template.md · state.json · isbn_map.json · reports/ · lists/ · tables/',
	'settings.workspace.invalid': '请填写库内相对路径（不要以 / 开头，不要包含 ..）。',
	'settings.workspace.exists': '目标文件夹已存在且不是空的：{path}。换个名字，或先清掉它。',

	// ------------------------------------------------------------ 设置：路径
	'settings.paths.heading': '书库与输出',
	'settings.library.name': '总书库目录',
	'settings.library.desc':
		'每行一个目录。可以写绝对路径（库外也行）或库内相对路径；会递归扫描子文件夹，以 . 开头的隐藏目录（配置目录、回收站）自动跳过。',
	'settings.library.placeholder': 'F:\\书\n或 Books/收件箱',
	'settings.library.status': '{total} 个目录中 {valid} 个存在',
	'settings.library.statusNone': '还没有设置书库目录。加一个，插件才知道去哪里找电子书。',
	'settings.library.missing': '不存在：{list}',
	'settings.outDir.name': '明细页输出目录',
	'settings.outDir.desc': '生成的书籍明细页放在这个库内目录。留空则用「Book Details」。',
	'settings.outDir.placeholder': 'Book Details',
	'settings.template.name': '模板文件',
	'settings.template.desc':
		'可填库内相对路径或绝对路径。留空则用插件文件夹里的默认模板 template.md（随插件自动释放，不会覆盖你改过的内容）。',
	'settings.template.statusOk': '正在使用：{path}',
	'settings.template.statusMissing': '找不到模板：{path}（会退回默认模板）',
	'settings.template.defaultHint': '默认：{path}',
	'settings.covers.name': '封面文件夹',
	'settings.covers.desc':
		'生成的封面图存这里。可填库内相对路径或绝对路径；留空则用插件文件夹里的 book_covers。',
	'settings.covers.defaultHint': '默认：{path}',

	// ------------------------------------------------------------ 设置：自检
	'settings.selfcheck.heading': '环境自检',
	'settings.selfcheck.desc': '检测 Calibre、释放 Python 内核、跑一次 hello 命令，并检查插件文件夹。',
	'settings.selfcheck.button': '运行自检',
	'settings.selfcheck.running': '运行中…',
	'settings.selfcheck.fail': '失败：{msg}',

	// ------------------------------------------------------------ 设置：关于
	'settings.about.heading': '关于',
	'settings.about.text':
		'Book Metadata {version}（M0）。通过 Calibre 读电子书元数据、生成明细页；所有输出都带时间戳，可追溯。外部依赖只有 Calibre。',

	// ------------------------------------------------------------ 下载弹窗
	'download.title': '下载 Calibre 安装包',
	'download.desc': '安装包会保存到下面的文件夹。不会自动安装，也不会自动运行。',
	'download.folder': '保存到文件夹',
	'download.defaultHint': '默认下载目录：{path}',
	'download.probing': '正在查询最新安装包…',
	'download.info': '文件：{name} · {size} MB',
	'download.probeFailed': '连不上下载服务器（{msg}）。可以改用浏览器打开官网下载页。',
	'download.download': '开始下载',
	'download.cancel': '取消',
	'download.starting': '开始下载…',
	'download.progress': '正在下载 {name}：{percent}%（{done} / {total} MB）',
	'download.done': '已保存到 {path}。请自行运行安装包，插件不会替你运行。',
	'download.failed': '下载失败：{msg}',
	'download.openSite': '打开官网下载页',
	'download.close': '关闭',
	'download.linuxOnly': '自动下载只支持 Windows 和 macOS，请到官网下载页下载。',
	'download.badFolder': '文件夹不存在或无法写入：{path}',

	// ------------------------------------------------------------ M1: 本地生成
	'cmd.generateLocal': '生成本地明细页（按当前设置）',
	'cmd.openGenerate': '生成明细页…（选择选项）',
	'notice.generate.running': '正在生成本地明细页…',
	'notice.generate.busy': '已有生成任务正在运行。',
	'notice.generate.done':
		'生成完成：新建 {new}，重写 {rewrite}，补封面 {cover}，跳过 {skipped}，失败 {failed}。报告：{report}',
	'notice.generate.noFiles': '没有找到可处理的电子书。检查书库目录设置。',
	'notice.generate.cancelled': '已停止生成（已写入的卡片保留）。',
	'err.cancelled': '已取消。',

	// ------------------------------------------------------------ M2a: ISBN 体检（离线）
	'cmd.auditIsbn': '体检元数据 ISBN（离线）',
	'notice.audit.running': '正在体检元数据里的 ISBN…',
	'notice.audit.busy': '已有任务正在运行。',
	'notice.audit.noFiles': '没有找到可体检的电子书。检查书库目录设置。',
	'notice.audit.done':
		'体检完成：{files} 个文件、{withIsbn} 本带 ISBN。写入 isbn_map {written}、已在 map {inMap}、按 map 修正 {mapFix}；可疑待补搜 {suspect}、套装 {sets}、停用未动 {disabled}。清单已打开。',
	// ------------------------------------------------------------ M2b: 补搜面板（联网）
	'cmd.openSearchPanel': '打开 ISBN 补搜面板',
	'search.title': 'ISBN 补搜',
	'search.desc':
		'体检（离线）把校验通过的元数据 ISBN 写入 isbn_map；补搜（联网）只搜范围内「还不在 isbn_map 里」的书，写回 map 并出对照表。',
	'search.scope.name': '范围',
	'search.scope.all': '全部书库',
	'search.scope.folder': '指定文件夹',
	'search.scope.recent': '最近 N 天',
	'search.scope.files': '指定书名 / 文件名',
	'search.scope.list': '按清单文件',
	'search.scope.folder.ph': '文件夹路径（绝对或库内相对）',
	'search.scope.recent.ph': '天数，例如 7',
	'search.scope.files.ph': '一行一个文件名或关键字',
	'search.scope.list.ph': '留空 = lists/_latest.txt',
	'search.lang.name': '语言',
	'search.lang.zh': '只查中文书',
	'search.lang.en': '只查英文书',
	'search.lang.all': '全部',
	'search.opt.fallback': '联想搜不到时用主站书籍搜索补一轮',
	'search.opt.redo': '包含已判过的（重查未找到 / 低置信）',
	'search.opt.trustMeta': '信任元数据 ISBN（跳过搜索与置信度，直接按号查）',
	'search.btn.audit': '体检（离线）',
	'search.btn.run': '开始补搜（联网）',
	'search.btn.stop': '停止',
	'search.btn.openTable': '打开对照表',
	'search.btn.openLists': '打开清单文件夹',
	'search.status.idle': '空闲',
	'search.status.auditing': '正在体检…',
	'search.status.searching': '正在补搜…',
	'search.status.stopping': '正在停止…',
	'search.status.done': '完成：本批 {done} 本（高 {high}、中 {mid}、低 {low}、未找到 {none}）',
	'search.status.blocked': '豆瓣拒绝请求（限流/验证码），本轮已停止；已完成的结果已保存。',
	'search.status.noTodo': '范围内没有需要补搜的书。',
	'search.summary.line': '扫描 {total} 本 → 待搜 {todo} 本（已在 map {skipped}、语言不符 {lang}）',
	'search.log.title': '日志',
	'search.log.empty': '（还没有运行）',
	'search.noLeaf': '打不开侧边栏面板（没有可用的右侧栏）。',
	'notice.search.busy': '已有任务正在运行。',

	// ------------------------------------------------------------ M3: 联网补全
	'settings.enrich.heading': '联网补全（生成卡片时按 ISBN 查豆瓣）',
	'settings.enrich.desc':
		'生成卡片时，对 isbn_map 里有有效 ISBN 的书按 ISBN 查豆瓣条目并补字段；map 里没有就不查（不按书名搜）。',
	'settings.enrich.enabled.name': '开启联网补全',
	'settings.enrich.enabled.desc': '关掉 = 只用本地元数据，不联网。',
	'settings.enrich.fields.name': '用豆瓣补哪些字段（每项单独开关）',
	'settings.enrich.field.authors': '作者',
	'settings.enrich.field.translators': '译者',
	'settings.enrich.field.publisher': '出版社',
	'settings.enrich.field.year': '出版年',
	'settings.enrich.field.original_title': '原作名',
	'settings.enrich.field.series': '丛书',
	'settings.enrich.field.author_bio': '作者简介',
	'settings.enrich.field.description': '内容简介（默认关：优先用书自带）',
	'settings.enrich.field.rating': '评分（模板默认不显示，占位符 {{y.rating}}）',
	'settings.enrich.field.cover': '封面（仅本地没封面时用豆瓣的）',
	'settings.enrich.fillOnly.name': '只补空字段，不覆盖本地已有值',
	'settings.enrich.fillOnly.desc':
		'开：本地已有值就不动（下面「强制覆盖」列出的字段除外）；关：豆瓣有的就直接覆盖。',
	'settings.enrich.overwrite.name': '强制覆盖的字段',
	'settings.enrich.overwrite.desc':
		'逗号分隔；这些字段即使本地有值也用豆瓣的覆盖。默认 authors, translators, publisher, year, original_title, series, author_bio。想让内容简介覆盖就把 description 加进来。',

	'settings.isbn.heading': 'ISBN 体检与映射表',
	'settings.isbn.desc':
		'离线检查元数据里的 ISBN：校验通过（校验位、中文书书号区）的写入 isbn_map；校验位错、中文书用了外国书号、套装单独列出来。生成卡片时 ISBN 只认 isbn_map。',
	'settings.isbn.run': '体检元数据 ISBN（离线）',
	'settings.isbn.openLists': '打开清单文件夹',

	'settings.generate.heading': '本地生成（不联网）',
	'settings.generate.desc':
		'扫描书库，用 Calibre 读元数据和封面，按模板写出明细页。这个模式不会联网补全。',
	'settings.generate.run': '生成本地明细页…',

	'settings.strategy.name': '已有卡片怎么处理',
	'settings.strategy.desc': '遇到已存在的明细页时：',
	'settings.strategy.cover_only': '只补封面（推荐首次）',
	'settings.strategy.cover_only.hint': '有卡片但没封面 → 补 cover 字段；已有封面 → 跳过。',
	'settings.strategy.overwrite': '按模板重写',
	'settings.strategy.overwrite.hint':
		'按模板重写已有卡片；保留下面列出的字段和旧正文里手写的内容；可先备份。',
	'settings.strategy.skip': '跳过已有卡片',
	'settings.strategy.skip.hint': '已有卡片一律不动，只给新书建卡。',

	'settings.filename.name': '文件名模板',
	'settings.filename.desc':
		'可用占位符：{title} {author} {year} {format}；自动加 .md，非法字符会清理。默认 {title}({author})。',
	'settings.filename.placeholder': '{title}({author})',
	'settings.bilingual.name': '书名保留双语（原书名）',
	'settings.bilingual.desc': '开：`中文 = English` 整段保留；关：只留中文那半。',
	'settings.backup.name': '重写前备份旧卡片',
	'settings.backup.desc': '重写时把旧卡另存为 `xxx.md.bak-时间`。',
	'settings.preserve.name': '重写时原样保留的字段',
	'settings.preserve.desc':
		'逗号分隔，例如 book_begin, book_end。这些字段有值时直接搬旧卡原文；由模板或 Koodo 自动填充的字段不建议放这里。',
	'settings.recursive.name': '递归扫描子文件夹',
	'settings.recursive.desc': '关闭后只看书库目录第一层。',
	'settings.exclude.name': '排除目录',
	'settings.exclude.desc': '每行一个目录名（不是路径）；这些名字的文件夹在扫描时跳过。',
	'settings.exclude.placeholder': '@eaDir\ntemp',

	'generate.title': '生成本地明细页（不联网）',
	'generate.info.library': '书库目录：{total} 个，{valid} 个存在',
	'generate.info.none': '还没有可用的书库目录。请先去设置里添加。',
	'generate.info.out': '输出目录：{path}',
	'generate.info.template': '模板：{path}',
	'generate.info.templateMissing': '找不到模板：{path}',
	'generate.info.covers': '封面目录：{path}',
	'generate.strategy': '已有卡片怎么处理',
	'generate.limit': '最多处理（0 = 全部）',
	'generate.limit.placeholder': '0',
	'generate.start': '开始生成',
	'generate.stop': '停止',
	'generate.close': '关闭',
	'generate.openSettings': '打开设置',
	'generate.openReports': '打开报告文件夹',
	'generate.running': '正在生成…',
	'generate.progress': '{current} / {total} · {name}',
	'generate.started': '已开始：共 {total} 本',
	'generate.stopping': '正在停止…',
	'generate.stopped': '已停止（已写入的卡片保留，报告可能没写全）。',
	'generate.finished':
		'完成：新建 {new}，重写 {rewrite}，补封面 {cover}，跳过 {skipped}，失败 {failed}，无 ISBN {noIsbn}',
	'generate.report': '报告：{path}',
	'generate.noFiles': '没有找到可处理的电子书。',
	'generate.logEmpty': '（日志会显示在这里）',
	'generate.failed': '生成失败：{msg}',
	'generate.busy': '已有生成任务正在运行。',
};
