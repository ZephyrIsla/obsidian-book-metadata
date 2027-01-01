import * as fs from 'fs';
import * as path from 'path';
import { BridgeError, type KernelLogLine, type KernelProgressLine } from './bridge';
import type { MessageKey } from './i18n';
import type BookMetadataPlugin from './main';
import type { AuditSummary, GenerateSummary, SearchSummary } from './main';
import type { DirMapping, ExistingStrategy, FlowMode } from './settings-data';

export type SearchScope = 'all' | 'folder' | 'recent' | 'files' | 'list';
export type SearchLang = 'zh' | 'en' | 'all';
export type SingleStep = 'audit' | 'search' | 'generate';
export type ReviewStage = '' | 'audit' | 'search';

/** 任务阶段：audit 体检 → review（复核暂停）→ search 补搜 → review → generate 生成 */
export type TaskPhase = 'idle' | 'audit' | 'search' | 'review' | 'generate' | 'done' | 'cancelled' | 'error';

export interface TaskRunOptions {
	flow: FlowMode;
	/** 已解析的目录映射（不带 ask；ask 由面板/弹窗在开始时弹窗问） */
	dirMapping: DirMapping;
	scope: SearchScope;
	scopeValue: string;
	lang: SearchLang;
	/** 补搜重查已判过的（未找到 / 低） */
	redo: boolean;
	/** 联想搜不到时用主站搜索补一轮 */
	fallback: boolean;
	/** 补搜时信任元数据 ISBN（跳过置信度，直接按号查） */
	trustMeta: boolean;
	/** 不传用设置里的「已有卡片策略」 */
	strategy?: ExistingStrategy;
	limit?: number;
	/** 定时自动导入触发 */
	auto?: boolean;
}

export interface TaskState {
	running: boolean;
	flow: FlowMode | '';
	phase: TaskPhase;
	/** phase=review 时停在哪一段：audit（体检后，等复核清单）/ search（补搜后，等复核对照表） */
	reviewStage: ReviewStage;
	/** 0-100 整体进度（按阶段分段：体检 0–20、补搜 20–60、生成 60–100） */
	pct: number;
	current: number;
	total: number;
	currentName: string;
	logs: string[];
	logFile: string;
	table: string;
	report: string;
	audit: AuditSummary | null;
	search: SearchSummary | null;
	summary: GenerateSummary | null;
	auto: boolean;
	error: string;
	startedAt: string;
	finishedAt: string;
}

export function emptyTaskState(): TaskState {
	return {
		running: false,
		flow: '',
		phase: 'idle',
		reviewStage: '',
		pct: 0,
		current: 0,
		total: 0,
		currentName: '',
		logs: [],
		logFile: '',
		table: '',
		report: '',
		audit: null,
		search: null,
		summary: null,
		auto: false,
		error: '',
		startedAt: '',
		finishedAt: '',
	};
}

function pad2(n: number): string {
	return n < 10 ? '0' + n : String(n);
}

function stamp(d: Date): string {
	return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
}

function clock(d: Date): string {
	return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function dateTime(d: Date): string {
	return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${clock(d)}`;
}

/** 翻译函数签名（插件 / 面板 / 弹窗都用它把状态渲染成文案） */
export type TaskTranslate = (key: MessageKey, params?: Record<string, string | number>) => string;

/** 状态行文案（面板与生成弹窗共用） */
export function taskStatusText(t: TaskTranslate, s: TaskState): string {
	const label = t(('task.phase.' + s.phase) as MessageKey);
	if (s.running && s.phase === 'review') {
		if (s.reviewStage === 'audit') return t('task.status.reviewAudit');
		return s.search && s.search.blocked ? t('task.status.reviewBlocked') : t('task.status.review');
	}
	if (s.phase === 'error') {
		return s.error ? t('task.status.error', { phase: label, msg: s.error }) : label;
	}
	if (s.running && (s.phase === 'audit' || s.phase === 'search' || s.phase === 'generate') && s.total > 0) {
		const part = t('task.progress.current', {
			current: s.current,
			total: s.total,
			name: s.currentName || '',
		});
		return `${t('task.progress.overall', { phase: label, pct: s.pct })} · ${part}`;
	}
	const overall = t('task.progress.overall', { phase: label, pct: s.pct });
	return s.auto ? `${overall} ${t('task.status.auto')}` : overall;
}

/** 当前任务 / 完成摘要行（面板与生成弹窗共用） */
export function taskCurrentText(t: TaskTranslate, s: TaskState): string {
	if (s.running && s.total > 0 && s.phase !== 'review') {
		return t('task.progress.current', {
			current: s.current,
			total: s.total,
			name: s.currentName || '',
		});
	}
	if (s.summary && s.phase === 'done') {
		return t('generate.finished', {
			new: s.summary.new,
			rewrite: s.summary.rewrite,
			cover: s.summary.cover_added,
			skipped: s.summary.skipped,
			failed: s.summary.failed,
			noIsbn: s.summary.no_isbn,
		});
	}
	return '';
}

/** 复核暂停时「继续」按钮的文案 */
export function taskResumeKey(s: TaskState): MessageKey {
	return s.reviewStage === 'audit' ? 'task.btn.resumeAudit' : 'task.btn.resume';
}

/**
 * 任务编排器（M4）：把体检 / 补搜 / 生成串成一条龙，状态放在插件里（面板关掉再打开也能看到）。
 *
 * 流程：
 *  - local：只生成（不联网补全）
 *  - full ：体检 → 暂停复核（待查清单）→ 补搜 → 暂停复核（对照表）→ 生成
 *  - trust：体检（信任元数据）→ 补搜（无号按书名+作者搜）→ 生成（不暂停）
 * 单步：audit（只体检）/ search（只补搜）/ generate（只生成：按 map 联网补全 + 写卡，遵循全局设置）
 *
 * 每次运行新建一个带时间戳的日志文件（logs/任务日志-时间.log），只含本次批次。
 */
export class TaskRunner {
	state: TaskState = emptyTaskState();
	private listeners = new Set<(s: TaskState) => void>();
	private abort: AbortController | null = null;
	private reviewResolve: ((cont: boolean) => void) | null = null;

	constructor(private plugin: BookMetadataPlugin) {}

	private t(key: MessageKey, params?: Record<string, string | number>): string {
		return this.plugin.t(key, params);
	}

	subscribe(fn: (s: TaskState) => void): () => void {
		this.listeners.add(fn);
		return () => {
			this.listeners.delete(fn);
		};
	}

	snapshot(): TaskState {
		return { ...this.state, logs: this.state.logs.slice() };
	}

	private emit(): void {
		const snap = this.snapshot();
		for (const fn of this.listeners) {
			try {
				fn(snap);
			} catch (e) {
				// 面板刷新失败不影响任务
			}
		}
	}

	private patch(p: Partial<TaskState>): void {
		Object.assign(this.state, p);
		this.emit();
	}

	private addLog(line: string): void {
		const text = line ?? '';
		const full = `[${clock(new Date())}] ${text}`;
		this.state.logs.push(full);
		if (this.state.logs.length > 3000) this.state.logs = this.state.logs.slice(-3000);
		if (this.state.logFile) {
			try {
				fs.appendFileSync(this.state.logFile, full + '\n', 'utf8');
			} catch (e) {
				// 日志文件写不了不影响任务
			}
		}
		this.emit();
	}

	/** 正在等用户复核（全套流程暂停在体检后或补搜后） */
	isReviewing(): boolean {
		return this.state.running && this.state.phase === 'review';
	}

	/** 复核完，继续下一步（体检后 → 继续补搜；补搜后 → 继续生成） */
	resume(): void {
		const r = this.reviewResolve;
		this.reviewResolve = null;
		if (r) r(true);
	}

	/** 停止本次任务（运行中终止子进程；复核暂停时直接取消） */
	stop(): void {
		if (!this.state.running) return;
		if (this.state.phase !== 'review') this.addLog(this.t('task.log.stopping'));
		try {
			this.abort?.abort();
		} catch (e) {
			// ignore
		}
		const r = this.reviewResolve;
		this.reviewResolve = null;
		if (r) r(false);
	}

	/**
	 * 开始一次任务。
	 * @param opts 运行参数
	 * @param single 只跑单步（'audit' 只体检 / 'search' 只补搜 / 'generate' 只生成）；不传按 opts.flow 走完整流程
	 */
	async start(opts: TaskRunOptions, single?: SingleStep): Promise<void> {
		if (this.state.running) throw new BridgeError('bridge', this.t('notice.search.busy'));
		if (this.plugin.isGenerating()) throw new BridgeError('bridge', this.t('notice.search.busy'));
		const controller = new AbortController();
		this.abort = controller;
		const now = new Date();
		let logFile = '';
		try {
			const logsDir = this.plugin.workspacePaths().logsDir;
			fs.mkdirSync(logsDir, { recursive: true });
			logFile = path.join(logsDir, `任务日志-${stamp(now)}.log`);
		} catch (e) {
			logFile = '';
		}
		const flow: FlowMode | '' = single ? '' : opts.flow;
		const firstPhase: TaskPhase =
			single === 'audit'
				? 'audit'
				: single === 'search'
					? 'search'
					: single === 'generate' || opts.flow === 'local'
						? 'generate'
						: 'audit';
		this.state = {
			...emptyTaskState(),
			running: true,
			flow,
			phase: firstPhase,
			logFile,
			auto: !!opts.auto,
			startedAt: dateTime(now),
		};
		this.emit();

		const headKey: MessageKey =
			single === 'audit'
				? 'task.head.audit'
				: single === 'search'
					? 'task.head.search'
					: single === 'generate'
						? 'task.head.generate'
						: (('task.head.' + opts.flow) as MessageKey);
		const flowLabel = single ? this.t(headKey) : this.t(('task.flow.' + opts.flow) as MessageKey);
		this.addLog('===== ' + this.t(headKey) + ' =====');
		if (opts.auto) this.addLog(this.t('task.log.auto'));
		this.addLog(
			this.t('task.log.start', {
				flow: flowLabel,
				dir: single ? '-' : this.t(('task.dirmap.' + opts.dirMapping) as MessageKey),
				scope:
					this.t(('search.scope.' + opts.scope) as MessageKey) +
					(opts.scope === 'all' ? '' : ` ${opts.scopeValue}`),
			})
		);

		try {
			if (single === 'audit') {
				await this.runAudit(opts, false, 0, 100);
			} else if (single === 'search') {
				await this.runSearch(opts, 0, 100);
			} else if (single === 'generate') {
				await this.runGenerate(opts, undefined, 0, 100);
			} else if (opts.flow === 'local') {
				await this.runGenerate(opts, false, 0, 100);
			} else if (opts.flow === 'trust') {
				// 信任元数据：体检（不校验）→ 补搜（无号按书名+作者）→ 生成，中途不停
				await this.runAudit(opts, true, 0, 20);
				await this.runSearch(opts, 20, 60);
				await this.runGenerate(opts, undefined, 60, 100);
			} else {
				// 全套流程：体检 → 复核（待查清单）→ 补搜 → 复核（对照表）→ 生成
				await this.runAudit(opts, false, 0, 20);
				if (!(await this.waitForReview('audit'))) {
					this.finish('cancelled');
					return;
				}
				await this.runSearch(opts, 20, 60);
				if (!(await this.waitForReview('search'))) {
					this.finish('cancelled');
					return;
				}
				await this.runGenerate(opts, undefined, 60, 100);
			}
			this.finish('done');
		} catch (e) {
			if (e instanceof BridgeError && e.code === 'cancelled') {
				this.finish('cancelled');
			} else {
				const msg = this.plugin.describeError(e);
				this.addLog(this.t('task.log.error', { msg }));
				this.finish('error', msg);
			}
		} finally {
			this.abort = null;
			this.reviewResolve = null;
		}
	}

	/** 停在复核点等用户点「继续」；返回 false = 被停止/取消 */
	private async waitForReview(stage: 'audit' | 'search'): Promise<boolean> {
		this.patch({
			phase: 'review',
			reviewStage: stage,
			pct: stage === 'audit' ? 20 : 60,
			current: 0,
			total: 0,
			currentName: '',
		});
		this.addLog(stage === 'audit' ? this.t('task.log.reviewAudit') : this.t('task.log.review'));
		const cont = await new Promise<boolean>((resolve) => {
			this.reviewResolve = resolve;
		});
		this.reviewResolve = null;
		if (!cont || (this.abort && this.abort.signal.aborted)) {
			return false; // 由 start() 里的 finish('cancelled') 统一记「任务已停止」
		}
		this.patch({ reviewStage: '' });
		this.addLog(stage === 'audit' ? this.t('task.log.resumeSearch') : this.t('task.log.resume'));
		return true;
	}

	private finish(phase: TaskPhase, error = ''): void {
		const patch: Partial<TaskState> = {
			phase,
			reviewStage: '',
			running: false,
			finishedAt: dateTime(new Date()),
			error: error || this.state.error,
		};
		if (phase === 'done') {
			patch.pct = 100;
			patch.current = 0;
			patch.total = 0;
			patch.currentName = '';
		}
		Object.assign(this.state, patch);
		if (phase === 'done') this.addLog(this.t('task.log.done'));
		else if (phase === 'cancelled') this.addLog(this.t('task.log.cancelled'));
		this.emit();
	}

	private progress(p0: number, p1: number, p: KernelProgressLine): void {
		const frac = p.total ? Math.max(0, Math.min(1, p.current / p.total)) : 0;
		this.patch({
			pct: Math.round(p0 + (p1 - p0) * frac),
			current: p.current,
			total: p.total,
			currentName: p.message || '',
		});
	}

	private logLine(prefix: string, l: KernelLogLine): void {
		if (l && l.message) this.addLog(`${prefix} ${l.message}`);
	}

	private async runAudit(opts: TaskRunOptions, trust: boolean, p0: number, p1: number): Promise<void> {
		this.patch({ phase: 'audit', pct: p0, current: 0, total: 0, currentName: '' });
		const res = await this.plugin.auditIsbn({
			trustMeta: trust,
			scope: opts.scope,
			scopeValue: opts.scopeValue,
			signal: this.abort?.signal,
			onLog: (l) => this.logLine('[体检]', l),
			onProgress: (p) => this.progress(p0, p1, p),
		});
		const s = res.summary;
		if (s) {
			this.addLog(
				`[体检] ${this.t('task.log.auditDone', {
					files: s.files,
					withIsbn: s.with_isbn,
					written: s.written,
					inMap: s.in_map,
					suspect: s.suspect,
					placeholders: s.placeholders ?? 0,
				})}`
			);
		}
		this.patch({ audit: s || null, pct: p1, current: 0, total: 0, currentName: '' });
	}

	private async runSearch(opts: TaskRunOptions, p0: number, p1: number): Promise<void> {
		this.patch({ phase: 'search', pct: p0, current: 0, total: 0, currentName: '' });
		const res = await this.plugin.searchIsbn(
			{
				scope: opts.scope,
				scope_value: opts.scopeValue,
				lang: opts.lang,
				redo: opts.redo,
				fallback_main_search: opts.fallback,
				trust_meta_isbn: opts.trustMeta,
				limit: Math.max(0, Math.floor(opts.limit || 0)),
			},
			{
				signal: this.abort?.signal,
				onLog: (l) => this.logLine('[补搜]', l),
				onProgress: (p) => this.progress(p0, p1, p),
			}
		);
		const s = res.summary;
		if (s) {
			if (s.blocked) {
				this.addLog(`[补搜] ${s.message || this.t('search.status.blocked')}`);
			} else if (!s.todo) {
				this.addLog(`[补搜] ${this.t('search.status.noTodo')}`);
			} else {
				this.addLog(
					`[补搜] ${this.t('task.log.searchDone', {
						done: s.done,
						high: s.high,
						mid: s.mid,
						low: s.low,
						none: s.none,
					})}`
				);
			}
		}
		this.patch({
			search: s || null,
			table: res.table || '',
			pct: p1,
			current: 0,
			total: 0,
			currentName: '',
		});
	}

	private async runGenerate(
		opts: TaskRunOptions,
		enrichEnabled: boolean | undefined,
		p0: number,
		p1: number
	): Promise<void> {
		this.patch({ phase: 'generate', pct: p0, current: 0, total: 0, currentName: '' });
		const res = await this.plugin.generateLocal({
			strategy: opts.strategy || this.plugin.settings.existingStrategy,
			limit: opts.limit ?? 0,
			dirMapping: opts.dirMapping,
			enrichEnabled,
			scope: opts.scope,
			scopeValue: opts.scopeValue,
			signal: this.abort?.signal,
			onLog: (l) => this.logLine('[生成]', l),
			onProgress: (p) => this.progress(p0, p1, p),
		});
		const s = res.summary;
		if (s) {
			this.addLog(
				`[生成] ${this.t('task.log.generateDone', {
					total: s.total,
					new: s.new,
					rewrite: s.rewrite,
					cover: s.cover_added,
					skipped: s.skipped,
					failed: s.failed,
				})}`
			);
			if (s.report) this.addLog(`[生成] ${this.t('generate.report', { path: s.report })}`);
		}
		this.patch({
			summary: s || null,
			report: (s && s.report) || res.report || '',
			pct: p1,
			current: 0,
			total: 0,
			currentName: '',
		});
	}
}
