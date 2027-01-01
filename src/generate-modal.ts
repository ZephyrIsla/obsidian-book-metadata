import { App, ButtonComponent, Modal, Setting, TextComponent, DropdownComponent } from 'obsidian';
import type BookMetadataPlugin from './main';
import { BridgeError } from './bridge';
import type { MessageKey } from './i18n';
import { DirMappingModal } from './dirmap-modal';
import {
	taskCurrentText,
	taskResumeKey,
	taskStatusText,
	type TaskState,
} from './task-runner';
import {
	DIR_MAPPINGS,
	FLOW_MODES,
	type DirMapping,
	type ExistingStrategy,
	type FlowMode,
} from './settings-data';

const STRATEGIES: ExistingStrategy[] = ['cover_only', 'overwrite', 'skip'];

/**
 * 「生成明细页」弹窗（M4 改版）：选流程（全套 / 仅本地 / 信任元数据）、目录映射、已有卡片策略、
 * 数量上限，走 plugin.taskRunner（与侧边栏任务面板同一套编排、同一份状态）：
 * 全套流程体检后、补搜后各停一次等复核；进度 / 当前任务 / 日志 / 继续 / 停止都在这里。
 * 关掉弹窗不会停止任务，可在右侧栏「任务面板」接着看、接着继续。
 */
export class GenerateModal extends Modal {
	plugin: BookMetadataPlugin;
	private flow: FlowMode;
	private dirMapping: DirMapping;
	private strategy: ExistingStrategy;
	private limit = 0;
	private busy = false;
	private unsub: (() => void) | null = null;
	private applyTimer: any = null;
	private lastLogCount = -1;

	private flowDd: DropdownComponent | null = null;
	private flowHintEl: HTMLElement | null = null;
	private dirDd: DropdownComponent | null = null;
	private dirHintEl: HTMLElement | null = null;
	private stratDd: DropdownComponent | null = null;
	private stratHintEl: HTMLElement | null = null;
	private limitInput: TextComponent | null = null;
	private statusEl: HTMLElement | null = null;
	private progressWrap: HTMLElement | null = null;
	private progressBar: HTMLElement | null = null;
	private currentEl: HTMLElement | null = null;
	private logEl: HTMLElement | null = null;
	private summaryEl: HTMLElement | null = null;
	private startBtn: ButtonComponent | null = null;
	private resumeBtn: ButtonComponent | null = null;
	private stopBtn: ButtonComponent | null = null;
	private tableBtn: ButtonComponent | null = null;
	private reportBtn: ButtonComponent | null = null;
	private logBtn: ButtonComponent | null = null;

	constructor(app: App, plugin: BookMetadataPlugin) {
		super(app);
		this.plugin = plugin;
		this.flow = plugin.settings.flow || 'full';
		this.dirMapping = plugin.settings.dirMapping || 'flat';
		this.strategy = plugin.settings.existingStrategy;
	}

	private t(key: MessageKey, params?: Record<string, string | number>): string {
		return this.plugin.t(key, params);
	}

	private flowHint(f: FlowMode): string {
		return this.t(('task.flow.' + f + '.hint') as MessageKey);
	}

	private dirHint(d: DirMapping): string {
		return this.t(('settings.workflow.dirmap.' + d + '.hint') as MessageKey);
	}

	private stratHint(s: ExistingStrategy): string {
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
		contentEl.createDiv({ cls: 'bm-hint', text: this.t('generate.modal.hint') });

		// ---- 流程 ----
		const flowSetting = new Setting(contentEl)
			.setName(this.t('task.flow.name'))
			.setDesc(this.flowHint(this.flow))
			.addDropdown((dd) => {
				this.flowDd = dd;
				for (const f of FLOW_MODES) dd.addOption(f, this.t(('task.flow.' + f) as MessageKey));
				dd.setValue(this.flow);
				dd.onChange((v) => {
					this.flow = v as FlowMode;
					this.flowHintEl?.setText(this.flowHint(this.flow));
				});
			});
		flowSetting.settingEl.addClass('bm-run-option');
		this.flowHintEl = flowSetting.descEl;

		// ---- 目录映射 ----
		const dirSetting = new Setting(contentEl)
			.setName(this.t('task.dirmap.name'))
			.setDesc(this.dirHint(this.dirMapping))
			.addDropdown((dd) => {
				this.dirDd = dd;
				for (const d of DIR_MAPPINGS) dd.addOption(d, this.t(('task.dirmap.' + d) as MessageKey));
				dd.setValue(this.dirMapping);
				dd.onChange((v) => {
					this.dirMapping = v as DirMapping;
					this.dirHintEl?.setText(this.dirHint(this.dirMapping));
				});
			});
		dirSetting.settingEl.addClass('bm-run-option');
		this.dirHintEl = dirSetting.descEl;

		// ---- 已有卡片策略 ----
		const strategySetting = new Setting(contentEl)
			.setName(this.t('generate.strategy'))
			.setDesc(this.stratHint(this.strategy))
			.addDropdown((dd) => {
				this.stratDd = dd;
				for (const s of STRATEGIES) dd.addOption(s, this.t(('settings.strategy.' + s) as MessageKey));
				dd.setValue(this.strategy);
				dd.onChange((v) => {
					this.strategy = v as ExistingStrategy;
					this.stratHintEl?.setText(this.stratHint(this.strategy));
				});
			});
		strategySetting.settingEl.addClass('bm-run-option');
		this.stratHintEl = strategySetting.descEl;

		// ---- 数量上限 ----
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

		// ---- 状态 / 进度 / 当前任务 / 日志 ----
		this.statusEl = contentEl.createDiv({ cls: 'bm-status bm-task-status' });
		this.progressWrap = contentEl.createDiv({ cls: 'bm-download-progress' });
		this.progressBar = this.progressWrap.createDiv({ cls: 'bm-download-bar' });
		this.progressWrap.toggle(false);
		this.currentEl = contentEl.createDiv({ cls: 'bm-status bm-task-current' });
		this.logEl = contentEl.createDiv({ cls: 'bm-pre bm-run-log' });
		this.logEl.setText(this.t('generate.logEmpty'));
		this.logEl.toggle(false);
		this.summaryEl = contentEl.createDiv({ cls: 'bm-status bm-run-summary' });

		// ---- 按钮 ----
		const row = contentEl.createDiv({ cls: 'bm-modal-actions' });
		this.startBtn = new ButtonComponent(row)
			.setButtonText(this.t('generate.start'))
			.setCta()
			.onClick(() => void this.start());
		this.resumeBtn = new ButtonComponent(row)
			.setButtonText(this.t('task.btn.resume'))
			.setCta()
			.onClick(() => this.plugin.taskRunner.resume());
		this.resumeBtn.buttonEl.toggle(false);
		this.stopBtn = new ButtonComponent(row)
			.setButtonText(this.t('generate.stop'))
			.setDisabled(true)
			.onClick(() => this.plugin.taskRunner.stop());
		this.tableBtn = new ButtonComponent(row)
			.setButtonText(this.t('task.btn.openTable'))
			.onClick(() => void this.plugin.openAbsPath(this.plugin.taskRunner.state.table));
		this.tableBtn.buttonEl.toggle(false);
		this.logBtn = new ButtonComponent(row)
			.setButtonText(this.t('task.btn.openLog'))
			.onClick(() => void this.plugin.openAbsPath(this.plugin.taskRunner.state.logFile));
		this.logBtn.buttonEl.toggle(false);
		this.reportBtn = new ButtonComponent(row)
			.setButtonText(this.t('task.btn.openReport'))
			.onClick(() => void this.plugin.openAbsPath(this.plugin.taskRunner.state.report));
		this.reportBtn.buttonEl.toggle(false);
		new ButtonComponent(row)
			.setButtonText(this.t('generate.openSettings'))
			.onClick(() => {
				this.close();
				this.plugin.openSettingsTab();
			});
		new ButtonComponent(row)
			.setButtonText(this.t('generate.close'))
			.onClick(() => this.close());

		// 没书库 / 没模板时不让点开始
		if (lib.total === 0 || lib.valid === 0 || !paths.templateExists) {
			this.startBtn.setDisabled(true);
		}

		this.unsub = this.plugin.taskRunner.subscribe(() => this.scheduleApply());
		this.applyState(this.plugin.taskRunner.snapshot());
	}

	private scheduleApply(): void {
		if (this.applyTimer) return;
		this.applyTimer = setTimeout(() => {
			this.applyTimer = null;
			this.applyState(this.plugin.taskRunner.snapshot());
		}, 40);
	}

	private setOptionDisabled(disabled: boolean): void {
		this.flowDd?.setDisabled(disabled);
		this.dirDd?.setDisabled(disabled);
		this.stratDd?.setDisabled(disabled);
		this.limitInput?.setDisabled(disabled);
	}

	private applyState(s: TaskState): void {
		const running = !!s.running;
		const review = running && s.phase === 'review';
		const started = s.phase !== 'idle';

		if (this.statusEl) {
			this.statusEl.removeClass('bm-ok', 'bm-err');
			this.statusEl.setText(taskStatusText((k, p) => this.t(k, p), s));
			if (s.phase === 'error') this.statusEl.addClass('bm-err');
			if (s.phase === 'done') this.statusEl.addClass('bm-ok');
		}
		if (this.currentEl) this.currentEl.setText(taskCurrentText((k, p) => this.t(k, p), s));
		if (this.progressWrap) this.progressWrap.toggle(started);
		if (this.progressBar) {
			const pct = Math.max(0, Math.min(100, Math.round(s.pct || 0)));
			this.progressBar.style.setProperty('--bm-progress', `${pct}%`);
		}

		this.setOptionDisabled(running);
		if (this.startBtn) this.startBtn.setDisabled(running || this.busy);
		if (this.resumeBtn) {
			this.resumeBtn.buttonEl.toggle(review);
			this.resumeBtn.setDisabled(!review);
			if (review) this.resumeBtn.setButtonText(this.t(taskResumeKey(s)));
		}
		if (this.stopBtn) this.stopBtn.setDisabled(!running);
		if (this.tableBtn) this.tableBtn.buttonEl.toggle(!!s.table);
		if (this.reportBtn) this.reportBtn.buttonEl.toggle(!!s.report);
		if (this.logBtn) this.logBtn.buttonEl.toggle(!!s.logFile);

		if (this.logEl) {
			if (s.logs.length) {
				this.logEl.toggle(true);
				this.logEl.setText(s.logs.slice(-300).join('\n'));
				if (s.logs.length !== this.lastLogCount) this.logEl.scrollTop = this.logEl.scrollHeight;
			} else {
				this.logEl.setText(this.t('generate.logEmpty'));
				this.logEl.toggle(false);
			}
		}
		this.lastLogCount = s.logs.length;

		if (this.summaryEl) {
			this.summaryEl.setText(s.report ? this.t('generate.report', { path: s.report }) : '');
		}
	}

	private async start(): Promise<void> {
		const runner = this.plugin.taskRunner;
		if (runner.state.running || this.plugin.isGenerating()) return;
		let dm: DirMapping = this.dirMapping;
		if (dm === 'ask') {
			const picked = await new Promise<DirMapping | null>((resolve) => {
				new DirMappingModal(this.app, this.plugin, (m) => resolve(m)).open();
			});
			if (!picked) return;
			dm = picked;
		}
		this.busy = true;
		try {
			await runner.start({
				flow: this.flow,
				dirMapping: dm,
				scope: 'all',
				scopeValue: '',
				lang: 'zh',
				redo: false,
				fallback: true,
				trustMeta: false,
				strategy: this.strategy,
				limit: Math.max(0, Math.floor(this.limit || 0)),
			});
		} catch (e) {
			if (e instanceof BridgeError && e.code === 'bridge') {
				this.statusEl?.setText(e.message);
			} else {
				this.statusEl?.setText(this.plugin.describeError(e));
			}
		} finally {
			this.busy = false;
		}
		this.applyState(runner.snapshot());
	}

	onClose(): void {
		// 关掉弹窗不停止任务：任务状态在 taskRunner 里，可在右侧栏「任务面板」继续看 / 继续
		this.unsub?.();
		this.unsub = null;
		if (this.applyTimer) {
			try {
				clearTimeout(this.applyTimer);
			} catch (e) {
				// ignore
			}
			this.applyTimer = null;
		}
		this.contentEl.empty();
	}
}
