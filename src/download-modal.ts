import { App, ButtonComponent, Modal, Setting, TextComponent } from 'obsidian';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type BookMetadataPlugin from './main';
import { downloadInstaller, installerStartUrl, probeInstaller, type InstallerInfo } from './calibre-download';

function mb(bytes: number, digits = 0): string {
	if (!Number.isFinite(bytes) || bytes <= 0) return '0';
	return (bytes / 1024 / 1024).toFixed(digits);
}

/**
 * 下载 Calibre 安装包的弹窗：显示文件大小、可选保存文件夹、下载进度；
 * 只负责把安装包存下来，绝不自动运行/安装。
 */
export class CalibreDownloadModal extends Modal {
	plugin: BookMetadataPlugin;
	private folderInput: TextComponent | null = null;
	private folderPath = '';
	private info: InstallerInfo | null = null;
	private probing = false;
	private downloading = false;
	private infoEl: HTMLElement | null = null;
	private statusEl: HTMLElement | null = null;
	private progressWrap: HTMLElement | null = null;
	private progressBar: HTMLElement | null = null;
	private downloadBtn: ButtonComponent | null = null;

	constructor(app: App, plugin: BookMetadataPlugin) {
		super(app);
		this.plugin = plugin;
	}

	private t(key: Parameters<BookMetadataPlugin['t']>[0], params?: Record<string, string | number>): string {
		return this.plugin.t(key, params);
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('bm-download-modal');
		this.titleEl.setText(this.t('download.title'));
		this.folderPath = path.join(os.homedir(), 'Downloads');

		contentEl.createEl('p', { text: this.t('download.desc'), cls: 'bm-muted' });

		const supported = !!installerStartUrl();
		if (!supported) {
			contentEl.createEl('p', { text: this.t('download.linuxOnly'), cls: 'bm-card-desc' });
			const row = contentEl.createDiv({ cls: 'bm-modal-actions' });
			new ButtonComponent(row)
				.setButtonText(this.t('download.openSite'))
				.setCta()
				.onClick(() => this.openSite());
			new ButtonComponent(row)
				.setButtonText(this.t('download.close'))
				.onClick(() => this.close());
			return;
		}

		const inputSetting = new Setting(contentEl).setName(this.t('download.folder')).addText((text) => {
			this.folderInput = text;
			text.inputEl.addClass('bm-modal-folder-input');
			text.setValue(this.folderPath).onChange((v) => {
				this.folderPath = v.trim();
			});
		});
		inputSetting.settingEl.addClass('bm-download-folder');
		contentEl.createDiv({
			cls: 'bm-hint',
			text: this.t('download.defaultHint', { path: path.join(os.homedir(), 'Downloads') }),
		});

		this.infoEl = contentEl.createDiv({ cls: 'bm-status' });
		this.infoEl.setText(this.t('download.probing'));

		this.progressWrap = contentEl.createDiv({ cls: 'bm-download-progress' });
		this.progressBar = this.progressWrap.createDiv({ cls: 'bm-download-bar' });
		this.progressWrap.toggle(false);

		this.statusEl = contentEl.createDiv({ cls: 'bm-status bm-pre' });

		const row = contentEl.createDiv({ cls: 'bm-modal-actions' });
		this.downloadBtn = new ButtonComponent(row)
			.setButtonText(this.t('download.download'))
			.setCta()
			.onClick(() => void this.startDownload());
		this.downloadBtn.setDisabled(true);
		new ButtonComponent(row)
			.setButtonText(this.t('download.openSite'))
			.onClick(() => this.openSite());
		new ButtonComponent(row)
			.setButtonText(this.t('download.close'))
			.onClick(() => {
				if (!this.downloading) this.close();
			});

		void this.probe();
	}

	private openSite(): void {
		// 官网下载页；Windows / macOS / Linux 都从这里进
		window.open('https://calibre-ebook.com/download', '_blank');
	}

	private async probe(): Promise<void> {
		this.probing = true;
		try {
			this.info = await probeInstaller();
			if (this.infoEl) {
				this.infoEl.setText(
					this.info.size
						? this.t('download.info', { name: this.info.filename, size: mb(this.info.size) })
						: this.info.filename
				);
				this.infoEl.removeClass('bm-err');
			}
			this.downloadBtn?.setDisabled(false);
		} catch (e: any) {
			const msg = (e && e.message) || String(e);
			if (this.infoEl) {
				this.infoEl.setText(this.t('download.probeFailed', { msg }));
				this.infoEl.addClass('bm-err');
			}
			this.downloadBtn?.setDisabled(true);
		} finally {
			this.probing = false;
		}
	}

	private setStatus(text: string, error = false): void {
		if (!this.statusEl) return;
		this.statusEl.setText(text);
		this.statusEl.toggleClass('bm-err', error);
		this.statusEl.toggleClass('bm-ok', !error && !!text);
	}

	private async startDownload(): Promise<void> {
		if (this.downloading) return;
		const info = this.info;
		const folder = (this.folderPath || '').trim();
		if (!info) return;
		let ok = false;
		if (folder) {
			try {
				ok = fs.statSync(folder).isDirectory();
				if (ok) fs.accessSync(folder, fs.constants.W_OK);
			} catch (e) {
				ok = false;
			}
		}
		if (!ok) {
			this.setStatus(this.t('download.badFolder', { path: folder }), true);
			return;
		}
		this.downloading = true;
		this.downloadBtn?.setDisabled(true);
		if (this.progressWrap) this.progressWrap.toggle(true);
		if (this.progressBar) this.progressBar.style.setProperty('--bm-progress', '0%');
		this.setStatus(this.t('download.starting'));
		try {
			const saved = await downloadInstaller(info, folder, (p) => {
				const total = p.total || info.size || 0;
				const pct = total > 0 ? Math.min(100, Math.round((p.received / total) * 100)) : 0;
				if (this.progressBar) this.progressBar.style.setProperty('--bm-progress', `${pct}%`);
				if (p.total > 0) {
					this.setStatus(
						this.t('download.progress', {
							name: info.filename,
							percent: pct,
							done: mb(p.received, 1),
							total: mb(p.total, 1),
						})
					);
				}
			});
			if (this.progressBar) this.progressBar.style.setProperty('--bm-progress', '100%');
			this.setStatus(this.t('download.done', { path: saved }));
		} catch (e: any) {
			this.setStatus(this.t('download.failed', { msg: (e && e.message) || String(e) }), true);
		} finally {
			this.downloading = false;
			this.downloadBtn?.setDisabled(false);
		}
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
