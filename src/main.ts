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
import { LocalGenerateModal } from './generate-modal';
import { normalizeKoodoDir } from './koodo';
import { resolveLocale, translate, type Locale, type MessageKey } from './i18n';
import {
	BookMetaSettings,
	DEFAULT_FILENAME_TEMPLATE,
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
	signal?: AbortSignal;
	onLog?: (line: KernelLogLine) => void;
	onProgress?: (line: KernelProgressLine) => void;
}

export default class BookMetadataPlugin extends Plugin {
	settings!: BookMetaSettings;
	bridge!: BookMetaBridge;
	locale: Locale = 'en';
	private vaultPath = '';
	private commandRefs: Array<{ cmd: any; key: MessageKey }> = [];
	private generating = false;

	async onload(): Promise<void> {
		await this.loadSettings();
		this.locale = resolveLocale(this.settings.language);

		const adapter: any = (this.app.vault as any).adapter;
		this.vaultPath = typeof adapter?.getBasePath === 'function' ? adapter.getBasePath() : '';
		this.bridge = new BookMetaBridge(
			{ pluginDir: this.getPluginDir(this.vaultPath), vaultPath: this.vaultPath },
			() => this.settings.calibrePath
		);

		this.addSettingTab(new BookMetadataSettingTab(this.app, this));

		// 释放插件文件夹骨架（template.md / state.json / isbn_map.json / 三个产物目录）
		try {
			this.ensureWorkspace();
		} catch (e) {
			console.error('[book-metadata] ensure workspace failed:', e);
		}

		this.addRibbonIcon('book-marked', this.t('ribbon.openSettings'), () => {
			this.openSettingsTab();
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
			new LocalGenerateModal(this.app, this).open();
		});
		this.registerCommand('audit-isbn', 'cmd.auditIsbn', () => {
			void this.runAuditIsbn();
		});
	}

	onunload(): void {}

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
	buildEngineConfig(strategy: ExistingStrategy, limit: number): Record<string, unknown> {
		const paths = this.workspacePaths();
		const tpl = paths.templateExists ? paths.templateFile : paths.defaultTemplate;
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
			koodo_dir: normalizeKoodoDir(this.settings.koodoDir),
			strategy,
			backup_before_overwrite: this.settings.backupBeforeOverwrite,
			recursive: this.settings.recursive,
			include_ext: ['.epub', '.pdf', '.azw3', '.mobi'],
			exclude_dirs: this.settings.excludeDirs,
			filename_template: this.settings.filenameTemplate || DEFAULT_FILENAME_TEMPLATE,
			keep_bilingual_title: this.settings.keepBilingualTitle,
			preserve_fields: this.settings.preserveFields,
			overwrite_keep_old_when_empty: true,
			overwrite_preserve_body: true,
			cover: { width: 1200, quality: 82, format: 'jpeg', embed_size: '480' },
			pdf: { isbn_scan_pages: 3 },
			limit: Math.max(0, Math.floor(limit || 0)),
		};
	}

	/** 跑一次本地生成（不联网）。并发调用会被拒绝。 */
	async generateLocal(opts: GenerateOptions = {}): Promise<GenerateResult> {
		if (this.generating) throw new BridgeError('bridge', this.t('generate.busy'));
		this.generating = true;
		const strategy = opts.strategy || this.settings.existingStrategy;
		const cfg = this.buildEngineConfig(strategy, opts.limit ?? 0);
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
		const cfg = this.buildEngineConfig(this.settings.existingStrategy, 0);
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

	/** 命令面板 / 设置页：体检元数据 ISBN（离线） */
	async runAuditIsbn(): Promise<void> {
		if (this.generating) {
			new Notice(this.t('notice.audit.busy'), 5000);
			return;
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
				return;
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
		} catch (e) {
			notice.hide();
			if (e instanceof BridgeError && e.code === 'cancelled') {
				new Notice(this.t('notice.generate.cancelled'), 8000);
			} else {
				new Notice(this.describeError(e), 15000);
			}
		}
	}

	/** 绝对路径 → 库内相对路径（不在库内返回 ""） */
	private vaultRelPath(abs: string): string {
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
