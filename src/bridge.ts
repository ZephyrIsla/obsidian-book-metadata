import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ensureScripts, ScriptPaths } from './python';
import type { Locale } from './i18n';

/** 低于这个版本不干活：需要 Calibre 自带的 Python 3.10+ 与内置 PIL。 */
export const MIN_CALIBRE_VERSION = '6.0.0';

export type BridgeErrorCode = 'calibre' | 'calibre-too-old' | 'timeout' | 'bridge' | 'cancelled';

export class BridgeError extends Error {
	code: BridgeErrorCode;
	data?: any;

	constructor(code: BridgeErrorCode, message?: string, data?: any) {
		super(message || code);
		this.name = 'BridgeError';
		this.code = code;
		this.data = data;
	}
}

export interface CalibreInfo {
	exe: string;
	version: string;
}

export interface ExecOutcome {
	code: number;
	stdout: string;
	stderr: string;
	timedOut: boolean;
	cancelled: boolean;
}

export interface BridgeEnv {
	/** 插件安装目录（vault/.obsidian/plugins/book-metadata） */
	pluginDir: string;
	/** 库根目录 */
	vaultPath: string;
}

export interface KernelLogLine {
	type: 'log';
	level?: string;
	message: string;
}

export interface KernelProgressLine {
	type: 'progress';
	current: number;
	total: number;
	message?: string;
}

export interface CallOptions {
	timeoutMs?: number;
	onLog?: (line: KernelLogLine) => void;
	onProgress?: (line: KernelProgressLine) => void;
	/** 取消时中止 calibre-debug 子进程（Python 被终止，已写的卡片保留） */
	signal?: AbortSignal;
}

const EXE_NAME = process.platform === 'win32' ? 'calibre-debug.exe' : 'calibre-debug';

// ---------------------------------------------------------------- versions

export function compareVersions(a: string, b: string): number {
	const pa = String(a || '').split(/[.\-+_]/).map((x) => parseInt(x, 10));
	const pb = String(b || '').split(/[.\-+_]/).map((x) => parseInt(x, 10));
	for (let i = 0; i < Math.max(pa.length, pb.length, 3); i++) {
		const x = Number.isFinite(pa[i]) ? (pa[i] as number) : 0;
		const y = Number.isFinite(pb[i]) ? (pb[i] as number) : 0;
		if (x !== y) return x < y ? -1 : 1;
	}
	return 0;
}

export function versionAtLeast(version: string, minimum: string): boolean {
	return compareVersions(version, minimum) >= 0;
}

// ---------------------------------------------------------------- exec

/**
 * 统一用 execFile + 参数数组，不走 shell（Windows 路径带空格 / & 也不会被解释）。
 * onLine 会逐行收到 stdout（UTF-8），用来解析 Python 内核的 JSON 行日志。
 */
export function execFileCapture(
	exe: string,
	args: string[],
	timeoutMs: number,
	onLine?: (line: string) => void,
	signal?: AbortSignal
): Promise<ExecOutcome> {
	return new Promise((resolve) => {
		let done = false;
		const child = execFile(
			exe,
			args,
			{ windowsHide: true, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8', signal },
			(err: any, stdout: string | Buffer, stderr: string | Buffer) => {
				if (done) return;
				done = true;
				const cancelled = !!(err && (err.name === 'AbortError' || err.code === 'ABORT_ERR'));
				const timedOut = !!(err && !cancelled && (err.killed === true || err.signal === 'SIGTERM'));
				let code = 0;
				if (err) code = typeof err.code === 'number' ? err.code : 1;
				resolve({
					code,
					stdout: String(stdout || ''),
					stderr: String(stderr || ''),
					timedOut,
					cancelled,
				});
			}
		);

		if (onLine) {
			let buf = '';
			child.stdout?.on('data', (chunk: string | Buffer) => {
				buf += String(chunk);
				let idx: number;
				while ((idx = buf.indexOf('\n')) >= 0) {
					const line = buf.slice(0, idx).replace(/\r$/, '');
					buf = buf.slice(idx + 1);
					if (line.trim()) {
						try {
							onLine(line);
						} catch (e) {
							// 回调里出事不影响进程收尾
						}
					}
				}
			});
			child.on('close', () => {
				if (buf.trim()) {
					try {
						onLine(buf.trim());
					} catch (e) {
						// ignore
					}
				}
				buf = '';
			});
		}
		child.on('error', () => {
			// execFile 的 error 也会进 callback；这里只兜底，避免未捕获异常
		});
	});
}

// ---------------------------------------------------------------- calibre

function dedupe(list: string[]): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const item of list) {
		if (!item) continue;
		const key = process.platform === 'win32' ? item.toLowerCase() : item;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(item);
	}
	return out;
}

/** 把用户填的路径（exe、安装目录、或 calibre.exe）统一成 calibre-debug 可执行文件 */
export function normalizeCalibreExe(input: string): string {
	const p = String(input || '')
		.trim()
		.replace(/^["']+|["']+$/g, '');
	if (!p) return '';
	try {
		if (fs.statSync(p).isDirectory()) return path.join(p, EXE_NAME);
	} catch (e) {
		// 路径还不存在：按字符串猜
	}
	const base = path.basename(p).toLowerCase();
	if (base === EXE_NAME.toLowerCase()) return p;
	if (path.extname(p).toLowerCase() === '.exe') {
		return path.join(path.dirname(p), EXE_NAME);
	}
	if (!path.extname(p)) return path.join(p, EXE_NAME);
	return p;
}

export function calibreCandidates(explicitPath?: string): string[] {
	const out: string[] = [];
	if (explicitPath && explicitPath.trim()) out.push(normalizeCalibreExe(explicitPath));
	if (process.env.CALIBRE_DEBUG) out.push(normalizeCalibreExe(process.env.CALIBRE_DEBUG));

	const home = os.homedir();
	if (process.platform === 'win32') {
		out.push('C:\\Program Files\\Calibre2\\' + EXE_NAME);
		out.push('C:\\Program Files (x86)\\Calibre2\\' + EXE_NAME);
		const local = process.env.LOCALAPPDATA;
		if (local) {
			out.push(path.join(local, 'Programs', 'Calibre2', EXE_NAME));
			out.push(path.join(local, 'Programs', 'calibre', EXE_NAME));
		}
	} else if (process.platform === 'darwin') {
		out.push('/Applications/calibre.app/Contents/MacOS/calibre-debug');
		out.push(path.join(home, 'Applications', 'calibre.app', 'Contents', 'MacOS', 'calibre-debug'));
	} else {
		out.push('/usr/bin/calibre-debug');
		out.push('/usr/local/bin/calibre-debug');
		out.push('/opt/calibre/calibre-debug');
		out.push(path.join(home, '.local', 'bin', 'calibre-debug'));
	}

	const pathEnv = process.env.PATH || (process.env as any).Path || '';
	for (const dir of String(pathEnv).split(path.delimiter)) {
		const d = dir.trim().replace(/^"|"$/g, '');
		if (d) out.push(path.join(d, EXE_NAME));
	}
	return dedupe(out);
}

export async function verifyCalibre(exe: string): Promise<CalibreInfo | null> {
	try {
		if (!fs.existsSync(exe)) return null;
	} catch (e) {
		return null;
	}
	const r = await execFileCapture(exe, ['--version'], 10000);
	const text = (r.stdout + '\n' + r.stderr).trim();
	if (r.code !== 0 || !/calibre/i.test(text)) return null;
	const m = text.match(/calibre\s+([\w.\-]+)/i);
	return { exe, version: m ? m[1] : '?' };
}

/** 依次验证候选路径，返回第一个能跑的 calibre-debug；都不行返回 null */
export async function detectCalibre(explicitPath?: string): Promise<CalibreInfo | null> {
	for (const cand of calibreCandidates(explicitPath)) {
		const info = await verifyCalibre(cand);
		if (info) return info;
	}
	return null;
}

// ---------------------------------------------------------------- bridge

export class BookMetaBridge {
	private calibre: CalibreInfo | null = null;
	private calibreCheckedFor = '';

	constructor(
		private env: BridgeEnv,
		private getCalibrePath: () => string
	) {}

	/** 设置页改了 Calibre 路径后调用，让下次重新探测 */
	forgetCalibre(): void {
		this.calibre = null;
		this.calibreCheckedFor = '';
	}

	async findCalibre(force = false): Promise<CalibreInfo | null> {
		const explicit = (this.getCalibrePath() || '').trim();
		if (!force && this.calibre && this.calibreCheckedFor === explicit) return this.calibre;
		this.calibre = await detectCalibre(explicit);
		this.calibreCheckedFor = explicit;
		return this.calibre;
	}

	scriptPaths(): ScriptPaths {
		return ensureScripts(this.env.pluginDir);
	}

	/**
	 * 调一次 Python 内核：
	 *   calibre-debug -e scripts/<hash>/bookmeta.py -- <args...> --out <tmp.json>
	 * stdout 的 JSON 行（log / progress）实时回调；最终结果优先读 --out 文件。
	 */
	async call<T = any>(args: string[], opts: CallOptions = {}): Promise<T> {
		const calibre = await this.findCalibre();
		if (!calibre) throw new BridgeError('calibre');
		if (!versionAtLeast(calibre.version, MIN_CALIBRE_VERSION)) {
			throw new BridgeError('calibre-too-old', undefined, {
				version: calibre.version,
				min: MIN_CALIBRE_VERSION,
			});
		}

		const scripts = ensureScripts(this.env.pluginDir);
		const outPath = path.join(
			os.tmpdir(),
			`book-meta-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`
		);
		const full = ['-e', scripts.kernel, '--', ...args, '--out', outPath];
		let resultLine: any = null;

		try {
			const r = await execFileCapture(calibre.exe, full, opts.timeoutMs ?? 120000, (line) => {
				let obj: any;
				try {
					obj = JSON.parse(line);
				} catch (e) {
					return; // 非 JSON 行（calibre-debug 自己的输出）忽略
				}
				if (!obj || typeof obj !== 'object') return;
				if (obj.type === 'log') opts.onLog?.(obj as KernelLogLine);
				else if (obj.type === 'progress') opts.onProgress?.(obj as KernelProgressLine);
				else if (obj.type === 'result') resultLine = obj;
			}, opts.signal);

			if (r.cancelled) throw new BridgeError('cancelled');

			let data: any = null;
			try {
				data = JSON.parse(fs.readFileSync(outPath, 'utf8'));
			} catch (e) {
				data = null;
			}
			if (!data && resultLine) data = resultLine;

			if (r.timedOut) throw new BridgeError('timeout', undefined, data);
			if (data && data.ok) return data as T;

			let msg = data && (data.error || data.message) ? String(data.error || data.message) : '';
			if (!msg) {
				const lines = r.stderr
					.trim()
					.split(/\r?\n/)
					.map((x) => x.trim())
					.filter(Boolean);
				msg = lines.length ? lines[lines.length - 1] : `exit ${r.code}`;
			}
			throw new BridgeError('bridge', msg, data);
		} finally {
			try {
				fs.unlinkSync(outPath);
			} catch (e) {
				// ignore
			}
		}
	}

	/** 轻量探测：内核版本 / Python 版本 */
	async version(timeoutMs = 20000): Promise<any> {
		return this.call(['--version'], { timeoutMs });
	}

	/** 验收用的 hello 命令：验证 execFile → calibre-debug → Python 内核 → JSON 行 全链路 */
	async hello(lang: Locale, opts: CallOptions = {}): Promise<any> {
		return this.call(['--hello', '--lang', lang], { timeoutMs: 30000, ...opts });
	}
}
