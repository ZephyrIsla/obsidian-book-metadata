import { App, ButtonComponent, Modal, Setting, TextComponent, DropdownComponent } from 'obsidian';
import type BookMetadataPlugin from './main';
import { BridgeError } from './bridge';
import type { MessageKey } from './i18n';
import type { ExistingStrategy } from './settings-data';

const STRATEGIES: ExistingStrategy[] = ['cover_only', 'overwrite', 'skip'];

/**
 * 本地生成弹窗（M1）：选择已有卡片策略和数量上限，显示进度与日志；可中途停止。
 */
export class LocalGenerateModal extends Modal {
	plugin: BookMetadataPlugin;
	private strategy: ExistingStrategy;
	private limit = 0;
	private running = false;
	private controller: AbortController | null = null;
	private strategyHintEl: HTMLElement | null = null;
	private limitInput: TextComponent | null = null;
	private strategyDropdown: DropdownComponent | null = null;
	private statusEl: HTMLElement | null = null;
	private progressWrap: HTMLElement | null = null;
	private progressBar: HTMLElement | null = null;
	private logEl: HTMLElement | null = null;
	private summaryEl: HTMLElement | null = null;
	private startBtn: ButtonComponent | null = null;
	private stopBtn: ButtonComponent | null = null;
	private closeBtn: ButtonComponent | null = null;
	private reportBtn: ButtonComponent | null = null;
	private logs: string[] = [];

	constructor(app: App, plugin: BookMetadataPlugin) {
		super(app);
		this.plugin = plugin;
		this.strategy = plugin.settings.existingStrategy;
	}

	private t(key: MessageKey, params?: Record<string, string | number>): string {
		return this.plugin.t(key, params);
	}

	private strategyLabel(s: ExistingStrategy): string {
		return this.t(('settings.strategy.' + s) as MessageKey);
	}

	private strategyHint(s: ExistingStrategy): string {
		return this.t(('settings.strategy.' + s + '.hint') as MessageKey);
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('bm-run-content');
		this.modalEl.addClass('bm-run-modal');
		this.titleEl.setText(this.t('generate.title'));

		const paths = this.plugin.workspacePaths();
		const lib = this.plugin.libraryStatus();
		const info = contentEl.createDiv({ cls: 'bm-card bm-run-info' });
		const addInfo = (text: string, cls = 'bm-muted') => info.createDiv({ cls, text });
		if (lib.total === 0 || lib.valid === 0) {
			addInfo(this.t('generate.info.none'), 'bm-status bm-err');
		} else {
			addInfo(this.t('generate.info.library', { valid: lib.valid, total: lib.total }), 'bm-muted');
		}
		addInfo(this.t('generate.info.out', { path: paths.outDir }));
		addInfo(
			paths.templateExists
				? this.t('generate.info.template', { path: paths.templateFile })
				: this.t('generate.info.templateMissing', { path: paths.templateFile }),
			paths.templateExists ? 'bm-muted' : 'bm-status bm-err'
		);
		addInfo(this.t('generate.info.covers', { path: paths.coversDir }));

		const strategySetting = new Setting(contentEl)
			.setName(this.t('generate.strategy'))
			.setDesc(this.strategyHint(this.strategy))
			.addDropdown((dd) => {
				this.strategyDropdown = dd;
				for (const s of STRATEGIES) dd.addOption(s, this.strategyLabel(s));
				dd.setValue(this.strategy);
				dd.onChange((v) => {
					this.strategy = v as ExistingStrategy;
					this.strategyHintEl?.setText(this.strategyHint(this.strategy));
				});
			});
		strategySetting.settingEl.addClass('bm-run-option');
		this.strategyHintEl = strategySetting.descEl;

		const limitSetting = new Setting(contentEl)
			.setName(this.t('generate.limit'))
			.addText((text) => {
				this.limitInput = text;
				text.inputEl.type = 'number';
				text.inputEl.min = '0';
				text.inputEl.addClass('bm-run-limit');
				text.setPlaceholder(this.t('generate.limit.placeholder')).setValue('0');
				text.onChange((v) => {
					const n = parseInt(v, 10);
					this.limit = Number.isFinite(n) && n > 0 ? n : 0;
				});
			});
		limitSetting.settingEl.addClass('bm-run-option');

		this.statusEl = contentEl.createDiv({ cls: 'bm-status' });
		this.progressWrap = contentEl.createDiv({ cls: 'bm-download-progress' });
		this.progressBar = this.progressWrap.createDiv({ cls: 'bm-download-bar' });
		this.progressWrap.toggle(false);

		this.logEl = contentEl.createDiv({ cls: 'bm-pre bm-run-log' });
		this.logEl.setText(this.t('generate.logEmpty'));
		this.logEl.toggle(false);

		this.summaryEl = contentEl.createDiv({ cls: 'bm-status bm-run-summary' });

		const row = contentEl.createDiv({ cls: 'bm-modal-actions' });
		this.startBtn = new ButtonComponent(row)
			.setButtonText(this.t('generate.start'))
			.setCta()
			.onClick(() => void this.start());
		this.startBtn.setDisabled(lib.total === 0 || lib.valid === 0 || !paths.templateExists);
		this.stopBtn = new ButtonComponent(row)
			.setButtonText(this.t('generate.stop'))
			.setDisabled(true)
			.onClick(() => this.stop());
		this.reportBtn = new ButtonComponent(row)
			.setButtonText(this.t('generate.openReports'))
			.setDisabled(true)
			.onClick(() => void this.plugin.openReportsFolder());
		this.reportBtn.buttonEl.toggle(false);
		new ButtonComponent(row)
			.setButtonText(this.t('generate.openSettings'))
			.onClick(() => {
				this.close();
				this.plugin.openSettingsTab();
			});
		this.closeBtn = new ButtonComponent(row)
			.setButtonText(this.t('generate.close'))
			.onClick(() => this.close());
	}

	private setRunning(on: boolean): void {
		this.running = on;
		this.startBtn?.setDisabled(on);
		this.stopBtn?.setDisabled(!on);
		this.strategyDropdown?.setDisabled(on);
		this.limitInput?.setDisabled(on);
		this.closeBtn?.setDisabled(on);
	}

	private appendLog(line: string): void {
		this.logs.push(line);
		if (this.logEl) {
			this.logEl.toggle(true);
			this.logEl.setText(this.logs.slice(-300).join('\n'));
			this.logEl.scrollTop = this.logEl.scrollHeight;
		}
	}

	private setStatus(text: string, cls: '' | 'bm-ok' | 'bm-err' = ''): void {
		if (!this.statusEl) return;
		this.statusEl.removeClass('bm-ok', 'bm-err');
		this.statusEl.setText(text);
		if (cls) this.statusEl.addClass(cls);
	}

	private async start(): Promise<void> {
		if (this.running) return;
		this.logs = [];
		this.summaryEl?.setText('');
		this.reportBtn?.buttonEl.toggle(false);
		this.reportBtn?.setDisabled(true);
		if (this.logEl) {
			this.logEl.setText(this.t('generate.logEmpty'));
			this.logEl.toggle(false);
		}
		this.progressWrap?.toggle(true);
		if (this.progressBar) this.progressBar.style.setProperty('--bm-progress', '0%');
		this.setStatus(this.t('generate.running'));
		this.setRunning(true);
		const controller = new AbortController();
		this.controller = controller;
		try {
			const res = await this.plugin.generateLocal({
				strategy: this.strategy,
				limit: this.limit,
				signal: controller.signal,
				onLog: (l) => {
					if (l.message) this.appendLog(l.message);
				},
				onProgress: (p) => {
					const pct = p.total ? Math.min(100, Math.round((p.current / p.total) * 100)) : 0;
					if (this.progressBar) this.progressBar.style.setProperty('--bm-progress', `${pct}%`);
					this.setStatus(
						this.t('generate.progress', {
							current: p.current,
							total: p.total,
							name: p.message || '',
						})
					);
				},
			});
			const s = res.summary;
			this.setRunning(false);
			if (!s || !s.total) {
				this.setStatus(this.t('generate.noFiles'), 'bm-err');
				if (this.progressWrap) this.progressWrap.toggle(false);
				return;
			}
			if (this.progressBar) this.progressBar.style.setProperty('--bm-progress', '100%');
			this.setStatus(
				this.t('generate.finished', {
					new: s.new,
					rewrite: s.rewrite,
					cover: s.cover_added,
					skipped: s.skipped,
					failed: s.failed,
					noIsbn: s.no_isbn,
				}),
				'bm-ok'
			);
			if (s.report) {
				this.summaryEl?.setText(this.t('generate.report', { path: s.report }));
				this.reportBtn?.buttonEl.toggle(true);
				this.reportBtn?.setDisabled(false);
			}
			if (s.failed_items && s.failed_items.length) {
				this.appendLog('--- failed ---');
				for (const item of s.failed_items) this.appendLog(item);
			}
		} catch (e) {
			this.setRunning(false);
			if (e instanceof BridgeError && e.code === 'cancelled') {
				this.setStatus(this.t('generate.stopped'), 'bm-err');
			} else {
				const msg = this.plugin.describeError(e);
				this.setStatus(this.t('generate.failed', { msg }), 'bm-err');
				this.appendLog(msg);
			}
		} finally {
			this.controller = null;
		}
	}

	private stop(): void {
		if (!this.running) return;
		this.setStatus(this.t('generate.stopping'));
		try {
			this.controller?.abort();
		} catch (e) {
			// ignore
		}
	}

	onClose(): void {
		if (this.running) {
			try {
				this.controller?.abort();
			} catch (e) {
				// ignore
			}
		}
		this.contentEl.empty();
	}
}
