import { ItemView, Notice, WorkspaceLeaf } from 'obsidian';
import type BookMetadataPlugin from './main';
import { BridgeError } from './bridge';
import type { MessageKey } from './i18n';
import { DirMappingModal } from './dirmap-modal';
import {
	TaskRunner,
	type SearchLang,
	type SearchScope,
	type TaskPhase,
	type TaskRunOptions,
	type TaskState,
} from './task-runner';
import { DIR_MAPPINGS, FLOW_MODES, type DirMapping, type FlowMode } from './settings-data';

export const VIEW_TYPE_BM_SEARCH = 'bm-search-panel';

interface PanelState {
	flow: FlowMode;
	dirMapping: DirMapping;
	scope: SearchScope;
	scopeValue: string;
	lang: SearchLang;
	redo: boolean;
	fallback: boolean;
	trustMeta: boolean;
	limit: number;
}

/**
 * 侧边栏「任务面板」（M4）：流程三选一 + 范围 + 目录映射 → 一键从体检跑到生成。
 * 运行状态在 plugin.taskRunner 里，面板只是展示与发指令：关掉/收起面板任务照跑，回来继续看。
 */
export class SearchPanelView extends ItemView {
	plugin: BookMetadataPlugin;
	private minimized = false;
	private unsubscribe: (() => void) | null = null;
	private applyTimer: any = null;
	private lastLogCount = -1;

	private rootEl: HTMLElement | null = null;
	private bodyEl: HTMLElement | null = null;
	private miniEl: HTMLElement | null = null;
	private miniTextEl: HTMLElement | null = null;
	private miniBarEl: HTMLElement | null = null;
	private minBtn: HTMLButtonElement | null = null;
	private flowHintEl: HTMLElement | null = null;
	private dirHintEl: HTMLElement | null = null;
	private statusEl: HTMLElement | null = null;
	private progressBar: HTMLElement | null = null;
	private currentEl: HTMLElement | null = null;
	private logEl: HTMLElement | null = null;
	private startBtn: HTMLButtonElement | null = null;
	private resumeBtn: HTMLButtonElement | null = null;
	private stopBtn: HTMLButtonElement | null = null;
	private auditBtn: HTMLButtonElement | null = null;
	private searchBtn: HTMLButtonElement | null = null;
	private logBtn: HTMLButtonElement | null = null;
	private tableBtn: HTMLButtonElement | null = null;
	private reportBtn: HTMLButtonElement | null = null;
	private logFile = '';
	private tableFile = '';
	private reportFile = '';

	private state: PanelState;

	constructor(leaf: WorkspaceLeaf, plugin: BookMetadataPlugin) {
		super(leaf);
		this.plugin = plugin;
		this.state = {
			flow: plugin.settings.flow || 'full',
			dirMapping: plugin.settings.dirMapping || 'flat',
			scope: 'all',
			scopeValue: '',
			lang: 'zh',
			redo: false,
			fallback: true,
			trustMeta: false,
			limit: 0,
		};
	}

	getViewType(): string {
		return VIEW_TYPE_BM_SEARCH;
	}

	getDisplayText(): string {
		return this.t('task.title');
	}

	getIcon(): string {
		return 'search';
	}

	private t(key: MessageKey, params?: Record<string, string | number>): string {
		return this.plugin.t(key, params);
	}

	private runner(): TaskRunner {
		return this.plugin.taskRunner;
	}

	async onOpen(): Promise<void> {
		this.render();
		this.unsubscribe = this.runner().subscribe(() => this.scheduleApply());
		this.applyState(this.runner().snapshot());
	}

	async onClose(): Promise<void> {
		this.unsubscribe?.();
		this.unsubscribe = null;
		if (this.applyTimer) {
			try {
				clearTimeout(this.applyTimer);
			} catch (e) {
				// ignore
			}
			this.applyTimer = null;
		}
	}

	private scheduleApply(): void {
		if (this.applyTimer) return;
		this.applyTimer = setTimeout(() => {
			this.applyTimer = null;
			this.applyState(this.runner().snapshot());
		}, 40);
	}

	// ------------------------------------------------------------ 渲染

	private render(): void {
		const root = this.contentEl;
		root.empty();
		root.addClass('bm-task-panel');
		this.rootEl = root;

		// 标题 + 最小化
		const head = root.createDiv({ cls: 'bm-task-head' });
		head.createEl('h4', { text: this.t('task.title'), cls: 'bm-task-title' });
		const minBtn = head.createEl('button', { text: this.t('task.btn.minimize'), cls: 'bm-task-min-btn' });
		minBtn.addEventListener('click', () => this.toggleMinimize());
		this.minBtn = minBtn;
		root.createDiv({ cls: 'bm-hint', text: this.t('search.desc') });

		// 最小化后只显示这一条：状态 + 小进度条
		const mini = root.createDiv({ cls: 'bm-task-mini' });
		this.miniTextEl = mini.createDiv({ cls: 'bm-task-mini-text' });
		const miniWrap = mini.createDiv({ cls: 'bm-download-progress bm-task-mini-bar' });
		this.miniBarEl = miniWrap.createDiv({ cls: 'bm-download-bar' });
		mini.addEventListener('click', () => {
			if (this.minimized) this.toggleMinimize();
		});
		this.miniEl = mini;

		const body = root.createDiv({ cls: 'bm-task-body' });
		this.bodyEl = body;

		// ---- 流程 ----
		const flowRow = body.createDiv({ cls: 'bm-field' });
		flowRow.createDiv({ cls: 'bm-field-label', text: this.t('task.flow.name') });
		const flowSel = flowRow.createEl('select', { cls: 'dropdown bm-search-select' });
		for (const f of FLOW_MODES) {
			const opt = flowSel.createEl('option', { text: this.t(('task.flow.' + f) as MessageKey) });
			opt.value = f;
			if (f === this.state.flow) opt.selected = true;
		}
		this.flowHintEl = flowRow.createDiv({ cls: 'bm-hint', text: this.t(('task.flow.' + this.state.flow + '.hint') as MessageKey) });
		flowSel.addEventListener('change', () => {
			this.state.flow = flowSel.value as FlowMode;
			if (this.flowHintEl) this.flowHintEl.setText(this.t(('task.flow.' + this.state.flow + '.hint') as MessageKey));
		});

		// ---- 目录映射 ----
		const dirRow = body.createDiv({ cls: 'bm-field' });
		dirRow.createDiv({ cls: 'bm-field-label', text: this.t('task.dirmap.name') });
		const dirSel = dirRow.createEl('select', { cls: 'dropdown bm-search-select' });
		for (const d of DIR_MAPPINGS) {
			const opt = dirSel.createEl('option', { text: this.t(('task.dirmap.' + d) as MessageKey) });
			opt.value = d;
			if (d === this.state.dirMapping) opt.selected = true;
		}
		this.dirHintEl = dirRow.createDiv({
			cls: 'bm-hint',
			text: this.t(('settings.workflow.dirmap.' + this.state.dirMapping + '.hint') as MessageKey),
		});
		dirSel.addEventListener('change', () => {
			this.state.dirMapping = dirSel.value as DirMapping;
			if (this.dirHintEl) {
				this.dirHintEl.setText(
					this.t(('settings.workflow.dirmap.' + this.state.dirMapping + '.hint') as MessageKey)
				);
			}
			// 面板里的选择写回设置，下次打开保持
			this.plugin.settings.dirMapping = this.state.dirMapping;
			void this.plugin.saveSettings();
		});

		// ---- 范围 ----
		const scopeRow = body.createDiv({ cls: 'bm-field' });
		scopeRow.createDiv({ cls: 'bm-field-label', text: this.t('search.scope.name') });
		const scopeSel = scopeRow.createEl('select', { cls: 'dropdown bm-search-select' });
		for (const s of ['all', 'folder', 'recent', 'files', 'list'] as SearchScope[]) {
			const opt = scopeSel.createEl('option', { text: this.t(('search.scope.' + s) as MessageKey) });
			opt.value = s;
			if (s === this.state.scope) opt.selected = true;
		}
		const scopeInputEl = scopeRow.createDiv({ cls: 'bm-search-scope-value' });
		const renderScopeInput = (): void => {
			scopeInputEl.empty();
			const sc = this.state.scope;
			if (sc === 'all') return;
			if (sc === 'folder' || sc === 'recent' || sc === 'list') {
				const inp = scopeInputEl.createEl('input', {
					cls: 'bm-search-input',
					type: 'text',
					placeholder: this.t(('search.scope.' + sc + '.ph') as MessageKey),
				});
				inp.value = this.state.scopeValue;
				inp.addEventListener('input', () => (this.state.scopeValue = inp.value));
			} else if (sc === 'files') {
				const ta = scopeInputEl.createEl('textarea', {
					cls: 'bm-search-input',
					placeholder: this.t('search.scope.files.ph'),
				});
				ta.rows = 3;
				ta.value = this.state.scopeValue;
				ta.addEventListener('input', () => (this.state.scopeValue = ta.value));
			}
		};
		scopeSel.addEventListener('change', () => {
			this.state.scope = scopeSel.value as SearchScope;
			this.state.scopeValue = '';
			renderScopeInput();
		});
		renderScopeInput();

		// ---- 语言 ----
		const langRow = body.createDiv({ cls: 'bm-field' });
		langRow.createDiv({ cls: 'bm-field-label', text: this.t('search.lang.name') });
		const langSel = langRow.createEl('select', { cls: 'dropdown bm-search-select' });
		for (const l of ['zh', 'en', 'all'] as SearchLang[]) {
			const opt = langSel.createEl('option', { text: this.t(('search.lang.' + l) as MessageKey) });
			opt.value = l;
			if (l === this.state.lang) opt.selected = true;
		}
		langSel.addEventListener('change', () => (this.state.lang = langSel.value as SearchLang));

		// ---- 选项 ----
		const optBox = body.createDiv({ cls: 'bm-search-opts' });
		const addCheck = (key: MessageKey, get: () => boolean, set: (v: boolean) => void): void => {
			const row = optBox.createDiv({ cls: 'bm-check' });
			const cb = row.createEl('input', { type: 'checkbox' });
			cb.checked = get();
			cb.addEventListener('change', () => set(cb.checked));
			const lab = row.createEl('label', { text: this.t(key) });
			lab.addEventListener('click', () => {
				cb.checked = !cb.checked;
				set(cb.checked);
			});
		};
		addCheck('search.opt.fallback', () => this.state.fallback, (v) => (this.state.fallback = v));
		addCheck('search.opt.redo', () => this.state.redo, (v) => (this.state.redo = v));
		addCheck('search.opt.trustMeta', () => this.state.trustMeta, (v) => (this.state.trustMeta = v));

		// ---- 主按钮 ----
		const btnRow = body.createDiv({ cls: 'bm-card-actions bm-task-actions' });
		const startBtn = btnRow.createEl('button', { text: this.t('task.btn.start'), cls: 'mod-cta' });
		startBtn.addEventListener('click', () => void this.onStart());
		const resumeBtn = btnRow.createEl('button', { text: this.t('task.btn.resume'), cls: 'mod-cta' });
		resumeBtn.addEventListener('click', () => this.runner().resume());
		resumeBtn.toggle(false);
		const stopBtn = btnRow.createEl('button', { text: this.t('task.btn.stop') });
		stopBtn.disabled = true;
		stopBtn.addEventListener('click', () => this.runner().stop());
		this.startBtn = startBtn;
		this.resumeBtn = resumeBtn;
		this.stopBtn = stopBtn;

		// ---- 单独步骤 ----
		const singleRow = body.createDiv({ cls: 'bm-card-actions bm-task-actions' });
		const auditBtn = singleRow.createEl('button', { text: this.t('task.btn.auditOnly') });
		auditBtn.addEventListener('click', () => void this.startSingle('audit'));
		const searchBtn = singleRow.createEl('button', { text: this.t('task.btn.searchOnly') });
		searchBtn.addEventListener('click', () => void this.startSingle('search'));
		this.auditBtn = auditBtn;
		this.searchBtn = searchBtn;

		// ---- 状态 / 进度 / 当前任务 / 日志 ----
		this.statusEl = body.createDiv({ cls: 'bm-status bm-task-status', text: this.t('task.phase.idle') });
		const progWrap = body.createDiv({ cls: 'bm-download-progress' });
		this.progressBar = progWrap.createDiv({ cls: 'bm-download-bar' });
		this.currentEl = body.createDiv({ cls: 'bm-status bm-task-current' });
		const logHead = body.createDiv({ cls: 'bm-field-label', text: this.t('task.log.title') });
		logHead.addClass('bm-search-log-title');
		this.logEl = body.createDiv({ cls: 'bm-pre bm-search-log bm-task-log' });
		this.logEl.setText(this.t('task.log.empty'));

		// ---- 成果文件 ----
		const linkRow = body.createDiv({ cls: 'bm-card-actions bm-task-actions' });
		const logBtn = linkRow.createEl('button', { text: this.t('task.btn.openLog') });
		logBtn.disabled = true;
		logBtn.addEventListener('click', () => void this.plugin.openAbsPath(this.logFile));
		const tableBtn = linkRow.createEl('button', { text: this.t('task.btn.openTable') });
		tableBtn.disabled = true;
		tableBtn.addEventListener('click', () => void this.plugin.openAbsPath(this.tableFile));
		const reportBtn = linkRow.createEl('button', { text: this.t('task.btn.openReport') });
		reportBtn.disabled = true;
		reportBtn.addEventListener('click', () => void this.plugin.openAbsPath(this.reportFile));
		const listsBtn = linkRow.createEl('button', { text: this.t('search.btn.openLists') });
		listsBtn.addEventListener('click', () => void this.plugin.openListsFolder());
		this.logBtn = logBtn;
		this.tableBtn = tableBtn;
		this.reportBtn = reportBtn;

		this.applyMinimized();
	}

	private toggleMinimize(): void {
		this.minimized = !this.minimized;
		this.applyMinimized();
		this.applyState(this.runner().snapshot());
	}

	private applyMinimized(): void {
		if (this.rootEl) this.rootEl.toggleClass('is-minimized', this.minimized);
		if (this.minBtn) this.minBtn.setText(this.minimized ? this.t('task.btn.expand') : this.t('task.btn.minimize'));
	}

	// ------------------------------------------------------------ 状态刷新

	private phaseLabel(phase: TaskPhase): string {
		return this.t(('task.phase.' + phase) as MessageKey);
	}

	private statusText(s: TaskState): string {
		const label = this.phaseLabel(s.phase);
		if (s.running && s.phase === 'review') {
			return s.search && s.search.blocked ? this.t('task.status.reviewBlocked') : this.t('task.status.review');
		}
		if (s.phase === 'error') return s.error ? `${label}：${s.error}` : label;
		if (s.running && (s.phase === 'audit' || s.phase === 'search' || s.phase === 'generate') && s.total > 0) {
			const part = this.t('task.progress.current', {
				current: s.current,
				total: s.total,
				name: s.currentName || '',
			});
			return `${this.t('task.progress.overall', { phase: label, pct: s.pct })} · ${part}`;
		}
		const overall = this.t('task.progress.overall', { phase: label, pct: s.pct });
		return s.auto ? `${overall} ${this.t('task.status.auto')}` : overall;
	}

	private applyState(s: TaskState): void {
		const status = this.statusText(s);
		const pct = Math.max(0, Math.min(100, Math.round(s.pct || 0)));
		if (this.rootEl) this.rootEl.toggleClass('is-running', !!s.running);
		if (this.statusEl) this.statusEl.setText(status);
		if (this.currentEl) {
			const cur =
				s.running && s.total > 0 && s.phase !== 'review'
					? this.t('task.progress.current', {
							current: s.current,
							total: s.total,
							name: s.currentName || '',
						})
					: s.summary && s.phase === 'done'
						? this.t('generate.finished', {
								new: s.summary.new,
								rewrite: s.summary.rewrite,
								cover: s.summary.cover_added,
								skipped: s.summary.skipped,
								failed: s.summary.failed,
								noIsbn: s.summary.no_isbn,
							})
						: '';
			this.currentEl.setText(cur);
		}
		if (this.progressBar) this.progressBar.style.setProperty('--bm-progress', `${pct}%`);
		if (this.miniTextEl) this.miniTextEl.setText(status);
		if (this.miniBarEl) this.miniBarEl.style.setProperty('--bm-progress', `${pct}%`);

		const running = !!s.running;
		const review = running && s.phase === 'review';
		if (this.startBtn) this.startBtn.disabled = running;
		if (this.auditBtn) this.auditBtn.disabled = running;
		if (this.searchBtn) this.searchBtn.disabled = running;
		if (this.stopBtn) this.stopBtn.disabled = !running;
		if (this.resumeBtn) {
			this.resumeBtn.toggle(review);
			this.resumeBtn.disabled = !review;
		}

		this.logFile = s.logFile || '';
		this.tableFile = s.table || '';
		this.reportFile = s.report || '';
		if (this.logBtn) this.logBtn.disabled = !this.logFile;
		if (this.tableBtn) this.tableBtn.disabled = !this.tableFile;
		if (this.reportBtn) this.reportBtn.disabled = !this.reportFile;

		if (this.logEl) {
			if (s.logs.length) {
				this.logEl.setText(s.logs.join('\n'));
				if (s.logs.length !== this.lastLogCount) this.logEl.scrollTop = this.logEl.scrollHeight;
			} else {
				this.logEl.setText(this.t('task.log.empty'));
			}
		}
		this.lastLogCount = s.logs.length;
	}

	// ------------------------------------------------------------ 操作

	private collectOptions(dirMapping: DirMapping): TaskRunOptions {
		return {
			flow: this.state.flow,
			dirMapping,
			scope: this.state.scope,
			scopeValue: this.state.scopeValue,
			lang: this.state.lang,
			redo: this.state.redo,
			fallback: this.state.fallback,
			trustMeta: this.state.trustMeta,
			limit: Math.max(0, Math.floor(this.state.limit || 0)),
		};
	}

	/** 「每次选择」：弹窗问这次用哪种目录映射；取消返回 null */
	private askDirMapping(): Promise<DirMapping | null> {
		return new Promise((resolve) => {
			new DirMappingModal(this.app, this.plugin, (m) => resolve(m)).open();
		});
	}

	private async onStart(): Promise<void> {
		if (this.runner().state.running || this.plugin.isGenerating()) {
			new Notice(this.t('notice.search.busy'), 5000);
			return;
		}
		let dm: DirMapping = this.state.dirMapping;
		if (dm === 'ask') {
			const picked = await this.askDirMapping();
			if (!picked) return;
			dm = picked;
		}
		try {
			await this.runner().start(this.collectOptions(dm));
		} catch (e) {
			if (e instanceof BridgeError && e.code === 'bridge') {
				new Notice(e.message, 8000);
			} else {
				new Notice(this.plugin.describeError(e), 12000);
			}
		}
	}

	private async startSingle(kind: 'audit' | 'search'): Promise<void> {
		if (this.runner().state.running || this.plugin.isGenerating()) {
			new Notice(this.t('notice.search.busy'), 5000);
			return;
		}
		try {
			await this.runner().start(this.collectOptions('flat'), kind);
		} catch (e) {
			if (e instanceof BridgeError && e.code === 'bridge') {
				new Notice(e.message, 8000);
			} else {
				new Notice(this.plugin.describeError(e), 12000);
			}
		}
	}
}
