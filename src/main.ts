import { Notice, Plugin } from 'obsidian';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
	BookMetaBridge,
	BridgeError,
	KernelLogLine,
	KernelProgressLine,
	MIN_CALIBRE_VERSION,
	versionAtLeast,
} from './bridge';
import { GenerateModal } from './generate-modal';
import { normalizeKoodoDir } from './koodo';
import { SearchPanelView, VIEW_TYPE_BM_SEARCH } from './search-view';
import { TaskRunner } from './task-runner';
import { resolveLocale, translate, type Locale, type MessageKey } from './i18n';
import {
	BookMetaSettings,
	DEFAULT_FILENAME_TEMPLATE,
	DirMapping,
	ExistingStrategy,
	normalizeSettings,
	normalizeVaultRelative,
	resolveVaultPath,
} from './settings-data';
import { BookMetadataSettingTab } from './settings-tab';
import {
	WorkspaceError,
	WorkspacePaths,
	ensureWorkspace,
	moveWorkspaceFolder,
	resolveWorkspacePaths,
} from './workspace';

export interface LibraryStatus {
	total: number;
	valid: number;
	missing: string[];
}

export interface SelfCheckResult {
	ok: boolean;
	text: string;
}

export interface GenerateSummary {
	total: number;
	new: number;
	rewrite: number;
	cover_added: number;
	skipped: number;
	failed: number;
	renamed: number;
	no_isbn: number;
	orphans: number;
	koodo_available?: boolean;
	koodo_matched?: number;
	enrich_enabled?: boolean;
	enrich_requests?: number;
	enrich_filled?: number;
	enrich_disabled?: boolean;
	enrich_reason?: string;
	report?: string;
	failed_items?: string[];
}

export interface GenerateResult {
	ok: boolean;
	summary: GenerateSummary;
	report: string;
}

export interface GenerateOptions {
	/** 不传则用设置里的默认策略 */
	strategy?: ExistingStrategy;
	/** 0 / 不传 = 全部 */
	limit?: number;
	/** M4：本次运行的目录映射（不传用设置；ask 视为 flat） */
	dirMapping?: DirMapping;
	/** M4：本次是否联网补全（不传用设置；仅本地流程传 false） */
	enrichEnabled?: boolean;
	/** M4：范围（体检 / 生成用；不传 = 全部） */
	scope?: string;
	scopeValue?: string;
	signal?: AbortSignal;
	onLog?: (line: KernelLogLine) => void;
	onProgress?: (line: KernelProgressLine) => void;
}

export interface AuditSummary {
	files: number;
	with_isbn: number;
	no_isbn: number;
	failed: number;
	written: number;
	in_map: number;
	map_fix: number;
	suspect: number;
	bad_fmt: number;
	bad_group: number;
	sets: number;
	disabled: number;
	placeholders?: number;
}

export interface AuditResult {
	ok: boolean;
	summary: AuditSummary;
	list_md: string;
	list_txt: string;
	latest: string;
	failed_items?: string[];
}

export interface AuditOptions {
	/** M4：信任元数据模式（元数据有 ISBN 就写入 map，不做校验位/书号区检查） */
	trustMeta?: boolean;
	/** M4：范围（体检也按面板选的范围扫；不传 = 全部） */
	scope?: string;
	scopeValue?: string;
	signal?: AbortSignal;
	onLog?: (line: KernelLogLine) => void;
	onProgress?: (line: KernelProgressLine) => void;
}

export interface SearchSummary {
	total: number;
	todo: number;
	done: number;
	high: number;
	mid: number;
	low: number;
	none: number;
	skipped_map: number;
	skipped_lang: number;
	skipped_rejudged: number;
	failed_parse: number;
	blocked: boolean;
	message: string;
}

export interface SearchResult {
	ok: boolean;
	summary: SearchSummary;
	table: string;
	log: string;
	items?: Array<Record<string, string>>;
}

export interface SearchOptions {
	signal?: AbortSignal;
	onLog?: (line: KernelLogLine) => void;
	onProgress?: (line: KernelProgressLine) => void;
}

/** 目录映射解析：ask（每次选择）不能直接交给引擎，退回 flat（平铺） */
export function resolveDirMapping(m: DirMapping | string | undefined): 'flat' | 'mirror' | 'koodo_shelf' {
	return m === 'mirror' || m === 'koodo_shelf' ? m : 'flat';
}

export default class BookMetadataPlugin extends Plugin {
	settings!: BookMetaSettings;
	bridge!: BookMetaBridge;
	taskRunner!: TaskRunner;
	locale: Locale = 'en';
	private vaultPath = '';
	private commandRefs: Array<{ cmd: any; key: MessageKey }> = [];
	private generating = false;
	private autoTimer: any = null;

	async onload(): Promise<void> {
		await this.loadSettings();
		this.locale = resolveLocale(this.settings.language);

		const adapter: any = (this.app.vault as any).adapter;
		this.vaultPath = typeof adapter?.getBasePath === 'function' ? adapter.getBasePath() : '';
		this.bridge = new BookMetaBridge(
			{ pluginDir: this.getPluginDir(this.vaultPath), vaultPath: this.vaultPath },
			() => this.settings.calibrePath
		);
		this.taskRunner = new TaskRunner(this);

		this.addSettingTab(new BookMetadataSettingTab(this.app, this));

		// 释放插件文件夹骨架（template.md / state.json / isbn_map.json / 三个产物目录）
		try {
			this.ensureWorkspace();
		} catch (e) {
			console.error('[book-metadata] ensure workspace failed:', e);
		}

		this.registerView(VIEW_TYPE_BM_SEARCH, (leaf) => new SearchPanelView(leaf, this));

		this.addRibbonIcon('book-marked', this.t('ribbon.openSettings'), () => {
			this.openSettingsTab();
		});
		this.addRibbonIcon('search', this.t('cmd.openSearchPanel'), () => {
			void this.openSearchPanel();
		});

		this.registerCommand('self-check', 'cmd.selfCheck', () => {
			void this.runSelfCheckCommand();
		});
		this.registerCommand('open-workspace', 'cmd.openWorkspace', () => {
			void this.openWorkspaceFolder();
		});
		this.registerCommand('generate-local', 'cmd.generateLocal', () => {
			void this.runGenerateLocalCommand();
		});
		this.registerCommand('open-generate', 'cmd.openGenerate', () => {
			new GenerateModal(this.app, this).open();
		});
		this.registerCommand('audit-isbn', 'cmd.auditIsbn', () => {
			void this.runAuditIsbn();
		});
		this.registerCommand('open-search-panel', 'cmd.openSearchPanel', () => {
			void this.openSearchPanel();
		});
		this.registerCommand('run-trust-flow', 'cmd.runTrustFlow', () => {
			void this.runTrustFlowCommand();
		});
		this.setupAutoImport();
	}

	onunload(): void {
		if (this.autoTimer) {
			try {
				clearInterval(this.autoTimer);
			} catch (e) {
				// ignore
			}
			this.autoTimer = null;
		}
	}

	private registerCommand(id: string, key: MessageKey, callback: () => void): void {
		const cmd = this.addCommand({ id, name: this.t(key), callback });
		this.commandRefs.push({ cmd, key });
	}

	/** 插件安装目录（vault/.obsidian/plugins/<id>） */
	getPluginDir(vaultPath: string): string {
		const cfgDir = (this.app.vault as any).configDir || '';
		const rel = (this.manifest as any).dir || path.join(cfgDir, 'plugins', this.manifest.id);
		return path.join(vaultPath, ...String(rel).split('/'));
	}

	t(key: MessageKey, params?: Record<string, string | number>): string {
		return translate(this.locale, key, params);
	}

	/** 语言设置变了以后调用：刷新 locale 与命令名（命令面板可能要重载插件才刷新） */
	refreshLocale(): void {
		this.locale = resolveLocale(this.settings.language);
		for (const { cmd, key } of this.commandRefs) {
			cmd.name = this.t(key);
		}
	}

	async loadSettings(): Promise<void> {
		this.settings = normalizeSettings(await this.loadData());
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	workspacePaths(): WorkspacePaths {
		return resolveWorkspacePaths(this.vaultPath, this.settings);
	}

	ensureWorkspace(): WorkspacePaths {
		return ensureWorkspace(this.vaultPath, this.settings);
	}

	/** 统计书库目录里有几个存在 */
	libraryStatus(): LibraryStatus {
		const dirs = this.settings.libraryDirs || [];
		const missing: string[] = [];
		let valid = 0;
		for (const d of dirs) {
			const abs = resolveVaultPath(this.vaultPath, d);
			let ok = false;
			try {
				ok = !!abs && fs.statSync(abs).isDirectory();
			} catch (e) {
				ok = false;
			}
			if (ok) valid++;
			else missing.push(d);
		}
		return { total: dirs.length, valid, missing };
	}

	/** 移动插件文件夹（模板和全部数据一起走），成功后更新设置并重建骨架 */
	async moveWorkspaceTo(target: string): Promise<{ moved: boolean; paths: WorkspacePaths }> {
		const targetRel = normalizeVaultRelative(target);
		if (!targetRel) throw new WorkspaceError('invalid');
		const res = moveWorkspaceFolder(this.vaultPath, this.settings.workspaceDir, targetRel);
		this.settings.workspaceDir = targetRel;
		await this.saveSettings();
		const paths = this.ensureWorkspace();
		return { moved: res.moved, paths };
	}

	openSettingsTab(): void {
		const setting: any = (this.app as any).setting;
		try {
			if (setting && typeof setting.open === 'function' && typeof setting.openTabById === 'function') {
				setting.open();
				setting.openTabById(this.manifest.id);
			}
		} catch (e) {
			console.error('[book-metadata] open settings failed:', e);
		}
	}

	/** 用系统文件管理器打开任意文件夹 */
	async openFolder(target: string): Promise<boolean> {
		try {
			fs.mkdirSync(target, { recursive: true });
			const electron = require('electron');
			if (electron && electron.shell && typeof electron.shell.openPath === 'function') {
				const err = await electron.shell.openPath(target);
				if (!err) return true;
			}
		} catch (e) {
			console.error('[book-metadata] open folder failed:', e);
		}
		return false;
	}

	/** 在系统文件管理器里打开插件文件夹 */
	async openWorkspaceFolder(): Promise<void> {
		const paths = this.ensureWorkspace();
		if (!(await this.openFolder(paths.root))) {
			new Notice(this.t('notice.workspace.openedFailed', { path: paths.root }), 8000);
		}
	}

	async openReportsFolder(): Promise<void> {
		const paths = this.ensureWorkspace();
		await this.openFolder(paths.reportsDir);
	}

	async openListsFolder(): Promise<void> {
		const paths = this.ensureWorkspace();
		await this.openFolder(paths.listsDir);
	}

	// ------------------------------------------------------------ 本地生成（M1）

	isGenerating(): boolean {
		return this.generating;
	}

	/** 给 Python 内核的本地生成配置（路径全部是绝对路径） */
	buildEngineConfig(
		strategy: ExistingStrategy,
		limit: number,
		extra?: {
		dirMapping?: DirMapping;
		enrichEnabled?: boolean;
		scope?: string;
		scopeValue?: string;
	}
	): Record<string, unknown> {
		const paths = this.workspacePaths();
		const tpl = paths.templateExists ? paths.templateFile : paths.defaultTemplate;
		const dm = resolveDirMapping(extra?.dirMapping ?? this.settings.dirMapping);
		const enrichOn = extra?.enrichEnabled !== undefined ? extra.enrichEnabled : this.settings.enrichEnabled;
		return {
			vault: this.vaultPath,
			workspace: paths.root,
			library_dirs: this.settings.libraryDirs.map((d) => resolveVaultPath(this.vaultPath, d)),
			out_dir: paths.outDir,
			covers_dir: paths.coversDir,
			template: tpl,
			isbn_map: paths.isbnMapFile,
			state: paths.stateFile,
			reports_dir: paths.reportsDir,
			lists_dir: paths.listsDir,
			tables_dir: paths.tablesDir,
			logs_dir: paths.logsDir,
			cache_dir: paths.cacheFile,
			koodo_dir: normalizeKoodoDir(this.settings.koodoDir),
			strategy,
			dir_mapping: dm,
			scope: extra?.scope || 'all',
			scope_value: extra?.scopeValue || '',
			backup_before_overwrite: this.settings.backupBeforeOverwrite,
			recursive: this.settings.recursive,
			include_ext: ['.epub', '.pdf', '.azw3', '.mobi', '.azw', '.cbz', '.cbr'],
			exclude_dirs: this.settings.excludeDirs,
			filename_template: this.settings.filenameTemplate || DEFAULT_FILENAME_TEMPLATE,
			keep_bilingual_title: this.settings.keepBilingualTitle,
			preserve_fields: this.settings.preserveFields,
			overwrite_keep_old_when_empty: true,
			overwrite_preserve_body: true,
			cover: { width: 1200, quality: 82, format: 'jpeg', embed_size: '480' },
			pdf: { isbn_scan_pages: 3 },
			enrich: {
				enabled: enrichOn,
				fields: { ...this.settings.enrichFields },
				fill_only_empty: this.settings.enrichFillOnlyEmpty,
				overwrite_fields: [...this.settings.enrichOverwriteFields],
				interval: 1.5,
				timeout: 15,
				max_per_run: 1200,
				cache_ttl_days: 90,
				block_wait: 60,
				fail_streak_limit: 3,
			},
			limit: Math.max(0, Math.floor(limit || 0)),
		};
	}

	/** 跑一次本地生成（不联网）。并发调用会被拒绝。 */
	async generateLocal(opts: GenerateOptions = {}): Promise<GenerateResult> {
		if (this.generating) throw new BridgeError('bridge', this.t('generate.busy'));
		this.generating = true;
		const strategy = opts.strategy || this.settings.existingStrategy;
		const cfg = this.buildEngineConfig(strategy, opts.limit ?? 0, {
			dirMapping: opts.dirMapping,
			enrichEnabled: opts.enrichEnabled,
			scope: opts.scope,
			scopeValue: opts.scopeValue,
		});
		const cfgPath = path.join(
			os.tmpdir(),
			`book-meta-run-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.json`
		);
		try {
			fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 1), 'utf8');
			const res = await this.bridge.call<GenerateResult>(['--generate', '--config', cfgPath], {
				timeoutMs: 60 * 60 * 1000,
				onLog: opts.onLog,
				onProgress: opts.onProgress,
				signal: opts.signal,
			});
			return res;
		} finally {
			this.generating = false;
			try {
				fs.unlinkSync(cfgPath);
			} catch (e) {
				// ignore
			}
		}
	}

	/** 命令面板：按当前设置直接生成（更新 Notice 进度） */
	private async runGenerateLocalCommand(): Promise<void> {
		if (this.generating) {
			new Notice(this.t('notice.generate.busy'), 5000);
			return;
		}
		const notice = new Notice(this.t('notice.generate.running'), 0);
		let lastPct = -1;
		try {
			const res = await this.generateLocal({
				onProgress: (p) => {
					const pct = p.total ? Math.floor((p.current / p.total) * 100) : 0;
					if (pct !== lastPct) {
						lastPct = pct;
						notice.setMessage(`${this.t('notice.generate.running')} ${pct}%`);
					}
				},
				onLog: (l) => {
					if (l.level === 'error') console.error('[book-metadata]', l.message);
				},
			});
			notice.hide();
			const s = res.summary;
			if (!s || !s.total) {
				new Notice(this.t('notice.generate.noFiles'), 9000);
				return;
			}
			new Notice(
				this.t('notice.generate.done', {
					new: s.new,
					rewrite: s.rewrite,
					cover: s.cover_added,
					skipped: s.skipped,
					failed: s.failed,
					report: s.report || '—',
				}),
				15000
			);
		} catch (e) {
			notice.hide();
			if (e instanceof BridgeError && e.code === 'cancelled') {
				new Notice(this.t('notice.generate.cancelled'), 8000);
			} else {
				new Notice(this.describeError(e), 15000);
			}
		}
	}

	// ------------------------------------------------------------ ISBN 体检（M2a，离线）

	/** 离线体检元数据里的 ISBN：校验通过的写入 isbn_map，可疑的出清单。 */
	async auditIsbn(opts: AuditOptions = {}): Promise<AuditResult> {
		if (this.generating) throw new BridgeError('bridge', this.t('notice.audit.busy'));
		this.generating = true;
		const cfg = this.buildEngineConfig(this.settings.existingStrategy, 0, {
			scope: opts.scope,
			scopeValue: opts.scopeValue,
		});
		if (opts.trustMeta) cfg.audit = { trust_meta: true };
		const cfgPath = path.join(
			os.tmpdir(),
			`book-meta-audit-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.json`
		);
		try {
			fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 1), 'utf8');
			const res = await this.bridge.call<AuditResult>(['--audit-isbn', '--config', cfgPath], {
				timeoutMs: 60 * 60 * 1000,
				onLog: opts.onLog,
				onProgress: opts.onProgress,
				signal: opts.signal,
			});
			return res;
		} finally {
			this.generating = false;
			try {
				fs.unlinkSync(cfgPath);
			} catch (e) {
				// ignore
			}
		}
	}

	/** 命令面板 / 设置页 / 面板：体检元数据 ISBN（离线）。返回结果（失败/忙时 null）。 */
	async runAuditIsbn(): Promise<AuditResult | null> {
		if (this.generating) {
			new Notice(this.t('notice.audit.busy'), 5000);
			return null;
		}
		const notice = new Notice(this.t('notice.audit.running'), 0);
		let lastPct = -1;
		try {
			const res = await this.auditIsbn({
				onProgress: (p) => {
					const pct = p.total ? Math.floor((p.current / p.total) * 100) : 0;
					if (pct !== lastPct) {
						lastPct = pct;
						notice.setMessage(`${this.t('notice.audit.running')} ${pct}%`);
					}
				},
				onLog: (l) => {
					if (l.level === 'error') console.error('[book-metadata]', l.message);
				},
			});
			notice.hide();
			const s = res.summary;
			if (!s || !s.files) {
				new Notice(this.t('notice.audit.noFiles'), 9000);
				return res;
			}
			new Notice(
				this.t('notice.audit.done', {
					files: s.files,
					withIsbn: s.with_isbn,
					written: s.written,
					inMap: s.in_map,
					mapFix: s.map_fix,
					suspect: s.suspect,
					sets: s.sets,
					disabled: s.disabled,
				}),
				15000
			);
			// 打开给人看的清单（库内相对路径）
			const rel = this.vaultRelPath(res.list_md);
			const ws: any = this.app.workspace as any;
			if (rel && ws && typeof ws.openLinkText === 'function') {
				void ws.openLinkText(rel, '', true);
			}
			return res;
		} catch (e) {
			notice.hide();
			if (e instanceof BridgeError && e.code === 'cancelled') {
				new Notice(this.t('notice.generate.cancelled'), 8000);
			} else {
				new Notice(this.describeError(e), 15000);
			}
			return null;
		}
	}

	// ------------------------------------------------------------ ISBN 补搜（M2b，联网）

	/** 联网补搜：范围内且不在 isbn_map 里的书 → 搜豆瓣 → 写 map + 对照表。 */
	async searchIsbn(searchCfg: Record<string, unknown>, opts: SearchOptions = {}): Promise<SearchResult> {
		if (this.generating) throw new BridgeError('bridge', this.t('notice.search.busy'));
		this.generating = true;
		const cfg = this.buildEngineConfig(this.settings.existingStrategy, 0);
		cfg.search = searchCfg || {};
		const cfgPath = path.join(
			os.tmpdir(),
			`book-meta-search-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.json`
		);
		try {
			fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 1), 'utf8');
			return await this.bridge.call<SearchResult>(['--search', '--config', cfgPath], {
				timeoutMs: 8 * 60 * 60 * 1000,
				onLog: opts.onLog,
				onProgress: opts.onProgress,
				signal: opts.signal,
			});
		} finally {
			this.generating = false;
			try {
				fs.unlinkSync(cfgPath);
			} catch (e) {
				// ignore
			}
		}
	}

	/** 打开侧边栏「ISBN 补搜」面板 */
	async openSearchPanel(): Promise<void> {
		const ws: any = this.app.workspace as any;
		try {
			const leaves = typeof ws.getLeavesOfType === 'function' ? ws.getLeavesOfType(VIEW_TYPE_BM_SEARCH) : [];
			if (leaves && leaves.length) {
				if (typeof ws.revealLeaf === 'function') ws.revealLeaf(leaves[0]);
				return;
			}
			const leaf = typeof ws.getRightLeaf === 'function' ? ws.getRightLeaf(false) : null;
			if (!leaf || typeof leaf.setViewState !== 'function') {
				new Notice(this.t('search.noLeaf'), 8000);
				return;
			}
			await leaf.setViewState({ type: VIEW_TYPE_BM_SEARCH, active: true });
			if (typeof ws.revealLeaf === 'function') ws.revealLeaf(leaf);
		} catch (e) {
			console.error('[book-metadata] open search panel failed:', e);
			new Notice(this.t('search.noLeaf'), 8000);
		}
	}

	/** 绝对路径 → 库内相对路径（不在库内返回 ""） */
	vaultRelPath(abs: string): string {
		try {
			if (!abs || !this.vaultPath) return '';
			const rel = path.relative(this.vaultPath, abs);
			if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
				return rel.split(path.sep).join('/');
			}
		} catch (e) {
			// ignore
		}
		return '';
	}

	/** 打开一个结果文件：.md 在库内用 Obsidian 打开；日志 / 表格等交给系统默认程序；都不行就弹路径 */
	async openAbsPath(abs: string): Promise<void> {
		if (!abs) return;
		const ext = path.extname(abs).toLowerCase();
		const rel = this.vaultRelPath(abs);
		const ws: any = this.app.workspace as any;
		if (ext === '.md' && rel && ws && typeof ws.openLinkText === 'function') {
			try {
				await ws.openLinkText(rel, '', true);
				return;
			} catch (e) {
				// fall through
			}
		}
		try {
			const electron = require('electron');
			if (electron && electron.shell && typeof electron.shell.openPath === 'function') {
				const err = await electron.shell.openPath(abs);
				if (!err) return;
			}
		} catch (e) {
			// ignore
		}
		new Notice(abs, 10000);
	}

	// ------------------------------------------------------------ 定时自动导入（M4）

	/** 定时检查：只跑「信任元数据 + 无 ISBN 按书名搜」流程（trust） */
	setupAutoImport(): void {
		if (typeof window === 'undefined' || typeof (window as any).setInterval !== 'function') return;
		if (this.autoTimer) {
			try {
				clearInterval(this.autoTimer);
			} catch (e) {
				// ignore
			}
		}
		this.autoTimer = (window as any).setInterval(() => void this.checkAutoImport(), 5 * 60 * 1000);
		(window as any).setTimeout(() => void this.checkAutoImport(), 20 * 1000);
	}

	/** 是否到了该自动导入的时间（开关开着、没有任务在跑、距上次 >= 间隔天数） */
	autoImportDue(now: number = Date.now()): boolean {
		if (!this.settings.autoImportEnabled) return false;
		if (this.taskRunner && this.taskRunner.state.running) return false;
		const last = Date.parse(this.settings.lastAutoRun || '');
		const days = Math.max(1, Math.floor(this.settings.autoImportDays || 7));
		if (!Number.isFinite(last)) return true;
		return now - last >= days * 86400 * 1000;
	}

	async checkAutoImport(): Promise<void> {
		if (!this.autoImportDue()) return;
		await this.runAutoImport(true);
	}

	/**
	 * 跑一次自动导入（信任模式流程：体检信任元数据 → 无 ISBN 按书名+作者搜 → 生成）。
	 * 定时器触发时传 fromTimer=true（不弹「运行中」卡片）；结束后更新 lastAutoRun。
	 */
	async runAutoImport(fromTimer = false): Promise<void> {
		if (this.taskRunner.state.running || this.generating) {
			if (!fromTimer) new Notice(this.t('notice.search.busy'), 5000);
			return;
		}
		const notice = fromTimer ? null : new Notice(this.t('notice.auto.running'), 0);
		try {
			await this.taskRunner.start({
				flow: 'trust',
				dirMapping: resolveDirMapping(this.settings.dirMapping),
				scope: 'all',
				scopeValue: '',
				lang: 'zh',
				redo: false,
				fallback: true,
				trustMeta: false,
				auto: true,
			});
			const st = this.taskRunner.state;
			if (st.phase === 'done') {
				const s = st.summary;
				const msg = s
					? this.t('notice.auto.done', {
							new: s.new,
							rewrite: s.rewrite,
							cover: s.cover_added,
							skipped: s.skipped,
							failed: s.failed,
							report: s.report || '—',
						})
					: this.t('notice.auto.donePlain');
				new Notice(msg, 15000);
			} else if (st.phase === 'error') {
				new Notice(this.t('notice.auto.failed', { msg: st.error || '' }), 15000);
			}
		} catch (e) {
			new Notice(this.describeError(e), 15000);
		} finally {
			notice?.hide();
			this.settings.lastAutoRun = new Date().toISOString();
			try {
				await this.saveSettings();
			} catch (e) {
				// ignore
			}
		}
	}

	private async runTrustFlowCommand(): Promise<void> {
		await this.runAutoImport(false);
	}

	/** 环境自检：Calibre → 释放 Python 内核 → hello 命令 → 插件文件夹 */
	async selfCheck(): Promise<SelfCheckResult> {
		try {
			const calibre = await this.bridge.findCalibre(true);
			if (!calibre) {
				return { ok: false, text: this.t('err.calibreNotFound', { min: MIN_CALIBRE_VERSION }) };
			}
			if (!versionAtLeast(calibre.version, MIN_CALIBRE_VERSION)) {
				return {
					ok: false,
					text: this.t('err.calibreTooOld', {
						version: calibre.version,
						min: MIN_CALIBRE_VERSION,
					}),
				};
			}
			const hello = await this.bridge.hello(this.locale);
			const paths = this.workspacePaths();
			return {
				ok: true,
				text: this.t('notice.selfCheck.ok', {
					calibre: calibre.version,
					python: hello.python ?? '?',
					version: hello.version ?? '?',
					message: hello.message ?? '',
					workspace: paths.workspaceRel,
				}),
			};
		} catch (e) {
			return { ok: false, text: this.describeError(e) };
		}
	}

	describeError(e: unknown): string {
		if (e instanceof BridgeError) {
			if (e.code === 'calibre') {
				return this.t('err.calibreNotFound', { min: MIN_CALIBRE_VERSION });
			}
			if (e.code === 'calibre-too-old') {
				const d = e.data || {};
				return this.t('err.calibreTooOld', {
					version: d.version ?? '?',
					min: d.min ?? MIN_CALIBRE_VERSION,
				});
			}
			if (e.code === 'timeout') return this.t('err.timeout');
			if (e.code === 'cancelled') return this.t('err.cancelled');
			return this.t('err.bridge', { msg: e.message });
		}
		if (e instanceof WorkspaceError) {
			if (e.code === 'invalid') return this.t('notice.workspace.invalid');
			if (e.code === 'exists') return this.t('notice.workspace.exists', { path: e.message });
			return this.t('notice.workspace.moveFailed', { msg: e.message });
		}
		return this.t('err.unknown', { msg: String((e as any)?.message ?? e) });
	}

	private async runSelfCheckCommand(): Promise<void> {
		const notice = new Notice(this.t('notice.selfCheck.running'), 0);
		const r = await this.selfCheck();
		notice.hide();
		new Notice(r.text, r.ok ? 9000 : 14000);
	}
}
