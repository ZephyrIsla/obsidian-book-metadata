import { Notice, Plugin } from 'obsidian';
import * as fs from 'fs';
import * as path from 'path';
import { BookMetaBridge, BridgeError, MIN_CALIBRE_VERSION, versionAtLeast } from './bridge';
import { resolveLocale, translate, type Locale, type MessageKey } from './i18n';
import {
	BookMetaSettings,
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

export default class BookMetadataPlugin extends Plugin {
	settings!: BookMetaSettings;
	bridge!: BookMetaBridge;
	locale: Locale = 'en';
	private vaultPath = '';
	private commandRefs: Array<{ cmd: any; key: MessageKey }> = [];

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

	/** 在系统文件管理器里打开插件文件夹 */
	async openWorkspaceFolder(): Promise<void> {
		const paths = this.ensureWorkspace();
		try {
			fs.mkdirSync(paths.root, { recursive: true });
			const electron = require('electron');
			if (electron && electron.shell && typeof electron.shell.openPath === 'function') {
				const err = await electron.shell.openPath(paths.root);
				if (!err) return;
			}
		} catch (e) {
			console.error('[book-metadata] open workspace failed:', e);
		}
		new Notice(this.t('notice.workspace.openedFailed', { path: paths.root }), 8000);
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
