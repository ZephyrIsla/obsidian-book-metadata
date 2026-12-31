import * as fs from 'fs';
import * as path from 'path';
import { BridgeError, type KernelLogLine, type KernelProgressLine } from './bridge';
import type { MessageKey } from './i18n';
import type BookMetadataPlugin from './main';
import type { AuditSummary, GenerateSummary, SearchSummary } from './main';
import type { DirMapping, FlowMode } from './settings-data';

export type SearchScope = 'all' | 'folder' | 'recent' | 'files' | 'list';
export type SearchLang = 'zh' | 'en' | 'all';

/** 任务阶段：audit 体检 → search 补搜 → review 等待复核（全套流程）→ generate 生成 */
export type TaskPhase = 'idle' | 'audit' | 'search' | 'review' | 'generate' | 'done' | 'cancelled' | 'error';

export interface TaskRunOptions {
	flow: FlowMode;
	/** 已解析的目录映射（不带 ask；ask 由面板在点开始时弹窗问） */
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
	limit?: number;
	/** 定时自动导入触发 */
	auto?: boolean;
}

export interface TaskState {
	running: boolean;
	flow: FlowMode | '';
	phase: TaskPhase;
	/** 0-100 整体进度（按阶段分段） */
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

/**
 * M4 任务编排器：把体检 / 补搜 / 生成串成一条龙，状态放在插件里（面板关掉再打开也能看到）。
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

	/** 正在等用户复核（全套流程补搜完成后暂停） */
	isReviewing(): boolean {
		return this.state.running && this.state.phase === 'review';
	}

	/** 复核完，继续生成 */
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
	 * @param single 只跑单步（'audit' 只体检 / 'search' 只补搜）；不传按 opts.flow 走完整流程
	 */
	async start(opts: TaskRunOptions, single?: 'audit' | 'search'): Promise<void> {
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
			single === 'audit' ? 'audit' : single === 'search' ? 'search' : opts.flow === 'local' ? 'generate' : 'audit';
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
					: (('task.head.' + opts.flow) as MessageKey);
		this.addLog('===== ' + this.t(headKey) + ' =====');
		if (opts.auto) this.addLog(this.t('task.log.auto'));
		this.addLog(
			this.t('task.log.start', {
				flow: single ? this.t(headKey) : this.t(('task.flow.' + opts.flow) as MessageKey),
				dir: this.t(('task.dirmap.' + opts.dirMapping) as MessageKey),
				scope: single === 'audit' ? '-' : opts.scope,
			})
		);

		try {
			if (single === 'audit') {
				await this.runAudit(false, 0, 100);
			} else if (single === 'search') {
				await this.runSearch(opts, 0, 100);
			} else if (opts.flow === 'local') {
				await this.runGenerate(opts, false, 0, 100);
			} else {
				// 全套 / 信任元数据：体检 → 补搜 →（全套：暂停等复核）→ 生成
				await this.runAudit(opts.flow === 'trust', 0, 25);
				await this.runSearch(opts, 25, 65);
				if (opts.flow === 'full') {
					this.patch({ phase: 'review', pct: 65, current: 0, total: 0, currentName: '' });
					this.addLog(this.t('task.log.review'));
					const cont = await new Promise<boolean>((resolve) => {
						this.reviewResolve = resolve;
					});
					this.reviewResolve = null;
					if (!cont || controller.signal.aborted) {
						this.addLog(this.t('task.log.cancelled'));
						this.finish('cancelled');
						return;
					}
					this.addLog(this.t('task.log.resume'));
				}
				await this.runGenerate(opts, undefined, 65, 100);
			}
			this.finish('done');
		} catch (e) {
			if (e instanceof BridgeError && e.code === 'cancelled') {
				this.addLog(this.t('task.log.cancelled'));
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

	private finish(phase: TaskPhase, error = ''): void {
		const patch: Partial<TaskState> = {
			phase,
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

	private async runAudit(trust: boolean, p0: number, p1: number): Promise<void> {
		this.patch({ phase: 'audit', pct: p0, current: 0, total: 0, currentName: '' });
		const res = await this.plugin.auditIsbn({
			trustMeta: trust,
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

	private async runGenerate(opts: TaskRunOptions, enrichEnabled: boolean | undefined, p0: number, p1: number): Promise<void> {
		this.patch({ phase: 'generate', pct: p0, current: 0, total: 0, currentName: '' });
		const res = await this.plugin.generateLocal({
			strategy: this.plugin.settings.existingStrategy,
			limit: opts.limit ?? 0,
			dirMapping: opts.dirMapping,
			enrichEnabled,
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
