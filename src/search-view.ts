import { ItemView, Notice, WorkspaceLeaf } from 'obsidian';
import type BookMetadataPlugin from './main';
import { BridgeError } from './bridge';
import type { MessageKey } from './i18n';

export const VIEW_TYPE_BM_SEARCH = 'bm-search-panel';

type Scope = 'all' | 'folder' | 'recent' | 'files' | 'list';
type Lang = 'zh' | 'en' | 'all';

interface PanelState {
	scope: Scope;
	scopeValue: string;
	lang: Lang;
	redo: boolean;
	fallback: boolean;
	trustMeta: boolean;
	limit: number;
}

/** 侧边栏「ISBN 补搜」面板（M2b）：体检（离线）+ 补搜（联网），进度 / 日志 / 停止。 */
export class SearchPanelView extends ItemView {
	plugin: BookMetadataPlugin;
	private running = false;
	private abort: AbortController | null = null;
	private logs: string[] = [];
	private lastTable = '';

	private statusEl: HTMLElement | null = null;
	private progressBar: HTMLElement | null = null;
	private logEl: HTMLElement | null = null;
	private summaryEl: HTMLElement | null = null;
	private auditBtn: HTMLButtonElement | null = null;
	private runBtn: HTMLButtonElement | null = null;
	private stopBtn: HTMLButtonElement | null = null;
	private tableBtn: HTMLButtonElement | null = null;
	private scopeInputEl: HTMLElement | null = null;
	private state: PanelState = {
		scope: 'all',
		scopeValue: '',
		lang: 'zh',
		redo: false,
		fallback: true,
		trustMeta: false,
		limit: 0,
	};

	constructor(leaf: WorkspaceLeaf, plugin: BookMetadataPlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return VIEW_TYPE_BM_SEARCH;
	}

	getDisplayText(): string {
		return this.t('search.title');
	}

	getIcon(): string {
		return 'search';
	}

	private t(key: MessageKey, params?: Record<string, string | number>): string {
		return this.plugin.t(key, params);
	}

	async onOpen(): Promise<void> {
		this.render();
	}

	async onClose(): Promise<void> {
		this.abort?.abort();
	}

	private render(): void {
		const root = this.contentEl;
		root.empty();
		root.addClass('bm-search-panel');

		root.createEl('h4', { text: this.t('search.title'), cls: 'bm-search-title' });
		root.createDiv({ cls: 'bm-hint', text: this.t('search.desc') });

		// ---- 范围 ----
		const scopeRow = root.createDiv({ cls: 'bm-field' });
		scopeRow.createDiv({ cls: 'bm-field-label', text: this.t('search.scope.name') });
		const scopeSel = scopeRow.createEl('select', { cls: 'dropdown bm-search-select' });
		for (const s of ['all', 'folder', 'recent', 'files', 'list'] as Scope[]) {
			const opt = scopeSel.createEl('option', { text: this.t(('search.scope.' + s) as MessageKey) });
			opt.value = s;
			if (s === this.state.scope) opt.selected = true;
		}
		this.scopeInputEl = scopeRow.createDiv({ cls: 'bm-search-scope-value' });
		const renderScopeInput = (): void => {
			const host = this.scopeInputEl;
			if (!host) return;
			host.empty();
			const sc = this.state.scope;
			if (sc === 'all') return;
			if (sc === 'folder') {
				const inp = host.createEl('input', {
					cls: 'bm-search-input',
					type: 'text',
					placeholder: this.t('search.scope.folder.ph'),
				});
				inp.value = this.state.scopeValue;
				inp.addEventListener('input', () => (this.state.scopeValue = inp.value));
			} else if (sc === 'recent') {
				const inp = host.createEl('input', {
					cls: 'bm-search-input',
					type: 'text',
					placeholder: this.t('search.scope.recent.ph'),
				});
				inp.value = this.state.scopeValue;
				inp.addEventListener('input', () => (this.state.scopeValue = inp.value));
			} else if (sc === 'files') {
				const ta = host.createEl('textarea', {
					cls: 'bm-search-input',
					placeholder: this.t('search.scope.files.ph'),
				});
				ta.rows = 3;
				ta.value = this.state.scopeValue;
				ta.addEventListener('input', () => (this.state.scopeValue = ta.value));
			} else if (sc === 'list') {
				const inp = host.createEl('input', {
					cls: 'bm-search-input',
					type: 'text',
					placeholder: this.t('search.scope.list.ph'),
				});
				inp.value = this.state.scopeValue;
				inp.addEventListener('input', () => (this.state.scopeValue = inp.value));
			}
		};
		scopeSel.addEventListener('change', () => {
			this.state.scope = scopeSel.value as Scope;
			this.state.scopeValue = '';
			renderScopeInput();
		});
		renderScopeInput();

		// ---- 语言 ----
		const langRow = root.createDiv({ cls: 'bm-field' });
		langRow.createDiv({ cls: 'bm-field-label', text: this.t('search.lang.name') });
		const langSel = langRow.createEl('select', { cls: 'dropdown bm-search-select' });
		for (const l of ['zh', 'en', 'all'] as Lang[]) {
			const opt = langSel.createEl('option', { text: this.t(('search.lang.' + l) as MessageKey) });
			opt.value = l;
			if (l === this.state.lang) opt.selected = true;
		}
		langSel.addEventListener('change', () => (this.state.lang = langSel.value as Lang));

		// ---- 选项 ----
		const optBox = root.createDiv({ cls: 'bm-search-opts' });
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

		// ---- 按钮 ----
		const btnRow = root.createDiv({ cls: 'bm-card-actions bm-search-actions' });
		const auditBtn = btnRow.createEl('button', { text: this.t('search.btn.audit') });
		auditBtn.addEventListener('click', () => void this.runAudit());
		const runBtn = btnRow.createEl('button', { text: this.t('search.btn.run'), cls: 'mod-cta' });
		runBtn.addEventListener('click', () => void this.runSearch());
		const stopBtn = btnRow.createEl('button', { text: this.t('search.btn.stop') });
		stopBtn.disabled = true;
		stopBtn.addEventListener('click', () => this.stop());
		this.auditBtn = auditBtn;
		this.runBtn = runBtn;
		this.stopBtn = stopBtn;

		// ---- 状态 / 进度 / 日志 ----
		this.statusEl = root.createDiv({ cls: 'bm-status', text: this.t('search.status.idle') });
		const progWrap = root.createDiv({ cls: 'bm-download-progress' });
		this.progressBar = progWrap.createDiv({ cls: 'bm-download-bar' });
		this.setProgress(0);
		this.summaryEl = root.createDiv({ cls: 'bm-status bm-search-summary', text: '' });
		const logHead = root.createDiv({ cls: 'bm-field-label', text: this.t('search.log.title') });
		logHead.addClass('bm-search-log-title');
		this.logEl = root.createDiv({ cls: 'bm-pre bm-search-log' });
		this.logEl.setText(this.t('search.log.empty'));

		// ---- 结果文件 ----
		const linkRow = root.createDiv({ cls: 'bm-card-actions bm-search-actions' });
		const tableBtn = linkRow.createEl('button', { text: this.t('search.btn.openTable') });
		tableBtn.disabled = !this.lastTable;
		tableBtn.addEventListener('click', () => this.openTable());
		this.tableBtn = tableBtn;
		const listsBtn = linkRow.createEl('button', { text: this.t('search.btn.openLists') });
		listsBtn.addEventListener('click', () => void this.plugin.openListsFolder());
	}

	private setProgress(pct: number): void {
		this.progressBar?.style.setProperty('--bm-progress', `${Math.max(0, Math.min(100, pct))}%`);
	}

	private setBusy(busy: boolean): void {
		this.running = busy;
		if (this.auditBtn) this.auditBtn.disabled = busy;
		if (this.runBtn) this.runBtn.disabled = busy;
		if (this.stopBtn) this.stopBtn.disabled = !busy;
	}

	private appendLog(line: string): void {
		this.logs.push(line);
		if (this.logs.length > 400) this.logs = this.logs.slice(-400);
		if (this.logEl) this.logEl.setText(this.logs.join('\n'));
		if (this.logEl) this.logEl.scrollTop = this.logEl.scrollHeight;
	}

	private clearLogs(): void {
		this.logs = [];
		if (this.logEl) this.logEl.setText('');
	}

	private stop(): void {
		if (this.abort) {
			this.abort.abort();
			if (this.statusEl) this.statusEl.setText(this.t('search.status.stopping'));
		}
	}

	private openTable(): void {
		if (!this.lastTable) return;
		const rel = this.plugin.vaultRelPath(this.lastTable);
		const ws: any = this.plugin.app.workspace as any;
		if (rel && ws && typeof ws.openLinkText === 'function') {
			void ws.openLinkText(rel, '', true);
		} else {
			new Notice(this.lastTable, 8000);
		}
	}

	private async runAudit(): Promise<void> {
		if (this.running) return;
		this.clearLogs();
		this.setBusy(true);
		this.setProgress(0);
		if (this.statusEl) this.statusEl.setText(this.t('search.status.auditing'));
		try {
			const res = await this.plugin.runAuditIsbn();
			if (res && res.summary) {
				const s = res.summary;
				const pct = 100;
				this.setProgress(pct);
				const text = this.t('notice.audit.done', {
					files: s.files,
					withIsbn: s.with_isbn,
					written: s.written,
					inMap: s.in_map,
					mapFix: s.map_fix,
					suspect: s.suspect,
					sets: s.sets,
					disabled: s.disabled,
				});
				this.appendLog(text);
				if (this.statusEl) this.statusEl.setText(text);
			}
		} catch (e) {
			new Notice(this.plugin.describeError(e), 12000);
		} finally {
			this.setBusy(false);
		}
	}

	private collectOptions(): Record<string, unknown> {
		return {
			scope: this.state.scope,
			scope_value: this.state.scopeValue,
			lang: this.state.lang,
			redo: this.state.redo,
			fallback_main_search: this.state.fallback,
			trust_meta_isbn: this.state.trustMeta,
			limit: Math.max(0, Math.floor(this.state.limit || 0)),
		};
	}

	private async runSearch(): Promise<void> {
		if (this.running) return;
		this.clearLogs();
		this.abort = new AbortController();
		this.setBusy(true);
		this.setProgress(0);
		if (this.statusEl) this.statusEl.setText(this.t('search.status.searching'));
		if (this.summaryEl) this.summaryEl.setText('');
		try {
			const res = await this.plugin.searchIsbn(this.collectOptions(), {
				signal: this.abort.signal,
				onProgress: (p) => {
					const pct = p.total ? Math.floor((p.current / p.total) * 100) : 0;
					this.setProgress(pct);
					if (this.statusEl) {
						this.statusEl.setText(
							`${this.t('search.status.searching')} ${p.current}/${p.total}${p.message ? ' · ' + p.message : ''}`
						);
					}
				},
				onLog: (l) => this.appendLog(l.message),
			});
			const s = res.summary;
			this.lastTable = res.table || '';
			if (this.tableBtn) this.tableBtn.disabled = !this.lastTable;
			let text: string;
			if (s.blocked) {
				text = this.t('search.status.blocked');
				this.setProgress(0);
			} else if (!s.todo) {
				text = this.t('search.status.noTodo');
			} else {
				text = this.t('search.status.done', {
					done: s.done,
					high: s.high,
					mid: s.mid,
					low: s.low,
					none: s.none,
				});
				this.setProgress(100);
			}
			if (this.statusEl) this.statusEl.setText(text);
			if (this.summaryEl) {
				this.summaryEl.setText(
					this.t('search.summary.line', {
						total: s.total,
						todo: s.todo,
						skipped: s.skipped_map,
						lang: s.skipped_lang,
					})
				);
			}
		} catch (e) {
			if (e instanceof BridgeError && e.code === 'cancelled') {
				if (this.statusEl) this.statusEl.setText(this.t('notice.generate.cancelled'));
			} else {
				new Notice(this.plugin.describeError(e), 12000);
				if (this.statusEl) this.statusEl.setText(this.plugin.describeError(e));
			}
		} finally {
			this.abort = null;
			this.setBusy(false);
		}
	}
}
