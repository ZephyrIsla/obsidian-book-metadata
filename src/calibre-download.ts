import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import * as path from 'path';
import { URL } from 'url';

export interface InstallerInfo {
	/** 起始地址（calibre-ebook.com/dist/...），下载时重新跟随跳转，避免签名地址过期 */
	url: string;
	/** 解析出来的实际文件名，如 calibre-64bit-9.21.0.msi */
	filename: string;
	/** 字节数；拿不到为 0 */
	size: number;
}

export interface DownloadProgress {
	received: number;
	total: number;
}

/** 每个平台对应的官方安装包入口；Linux 没有单一安装包，返回 null。 */
export function installerStartUrl(platform: string = process.platform): string | null {
	if (platform === 'win32') return 'https://calibre-ebook.com/dist/win64';
	if (platform === 'darwin') return 'https://calibre-ebook.com/dist/osx';
	return null;
}

interface HttpResult {
	res: http.IncomingMessage;
	finalUrl: string;
}

function requestFollow(
	url: string,
	method: 'GET' | 'HEAD',
	headers: Record<string, string>,
	timeoutMs: number,
	redirects = 5
): Promise<HttpResult> {
	return new Promise((resolve, reject) => {
		let parsed: URL;
		try {
			parsed = new URL(url);
		} catch (e) {
			reject(new Error(`bad url: ${url}`));
			return;
		}
		const mod = parsed.protocol === 'http:' ? http : https;
		const req = mod.request(
			parsed,
			{
				method,
				headers: {
					'User-Agent': 'obsidian-book-metadata',
					Accept: '*/*',
					...headers,
				},
			},
			(res) => {
				const status = res.statusCode || 0;
				if (status >= 300 && status < 400 && res.headers.location && redirects > 0) {
					res.resume();
					let next: string;
					try {
						next = new URL(res.headers.location, url).toString();
					} catch (e) {
						reject(new Error('bad redirect location'));
						return;
					}
					requestFollow(next, method, headers, timeoutMs, redirects - 1).then(resolve, reject);
					return;
				}
				resolve({ res, finalUrl: url });
			}
		);
		req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
		req.on('error', reject);
		req.end();
	});
}

function filenameFromDisposition(value: string | string[] | undefined): string {
	const raw = Array.isArray(value) ? value[0] : value;
	if (!raw) return '';
	const m = /filename\*?=(?:UTF-8''|")?([^";]+)/i.exec(raw);
	if (!m) return '';
	try {
		return decodeURIComponent((m[1] ?? '').trim().replace(/^"|"$/g, ''));
	} catch (e) {
		return (m[1] ?? '').trim().replace(/^"|"$/g, '');
	}
}

function safeFilename(name: string): string {
	return name.replace(/[\\/:*?"<>|\r\n]/g, '_').trim();
}

/**
 * 查询最新安装包：跟随跳转拿文件名和大小。网络不通时抛错，由界面提示改用浏览器打开官网。
 */
export async function probeInstaller(timeoutMs = 20000): Promise<InstallerInfo> {
	const start = installerStartUrl();
	if (!start) throw new Error('unsupported platform');

	const { res, finalUrl } = await requestFollow(start, 'HEAD', {}, timeoutMs);
	let status = res.statusCode || 0;
	let headers = res.headers;
	res.resume();

	let size = Number.parseInt(String(headers['content-length'] || ''), 10);
	if (!Number.isFinite(size) || size <= 0) {
		// 有的镜像不对 HEAD 返回 Content-Length：用 Range GET 问总长度
		const probe = await requestFollow(start, 'GET', { Range: 'bytes=0-0' }, timeoutMs);
		status = probe.res.statusCode || 0;
		headers = probe.res.headers;
		probe.res.resume();
		const cr = String(headers['content-range'] || '');
		const m = /\/(\d+)\s*$/.exec(cr);
		if (m && m[1]) size = Number.parseInt(m[1], 10);
	}
	if (status < 200 || status >= 300) throw new Error(`HTTP ${status}`);

	const fromDisposition = filenameFromDisposition(headers['content-disposition']);
	let fromUrl = '';
	try {
		fromUrl = decodeURIComponent(path.posix.basename(new URL(finalUrl).pathname));
	} catch (e) {
		fromUrl = '';
	}
	const filename = safeFilename(fromDisposition || fromUrl || 'calibre-installer');
	if (!filename) throw new Error('cannot resolve installer filename');
	return {
		url: start,
		filename,
		size: Number.isFinite(size) && size > 0 ? size : 0,
	};
}

/**
 * 把安装包下载到 destDir（不运行、不安装）。返回保存后的绝对路径。
 */
export async function downloadInstaller(
	info: InstallerInfo,
	destDir: string,
	onProgress?: (p: DownloadProgress) => void,
	timeoutMs = 30000
): Promise<string> {
	const dir = path.resolve(destDir);
	let stat: fs.Stats;
	try {
		stat = fs.statSync(dir);
	} catch (e) {
		throw new Error(`folder not found: ${dir}`);
	}
	if (!stat.isDirectory()) throw new Error(`not a folder: ${dir}`);
	fs.accessSync(dir, fs.constants.W_OK);

	const target = path.join(dir, safeFilename(info.filename));
	const part = target + '.part';
	const { res } = await requestFollow(info.url, 'GET', {}, timeoutMs);
	const status = res.statusCode || 0;
	if (status < 200 || status >= 300) {
		res.resume();
		throw new Error(`HTTP ${status}`);
	}
	const headerLen = Number.parseInt(String(res.headers['content-length'] || ''), 10);
	const total = Number.isFinite(headerLen) && headerLen > 0 ? headerLen : info.size;

	await new Promise<void>((resolve, reject) => {
		const out = fs.createWriteStream(part);
		let received = 0;
		let settled = false;
		const fail = (err: Error) => {
			if (settled) return;
			settled = true;
			try {
				out.destroy();
			} catch (e) {
				// ignore
			}
			res.destroy();
			try {
				fs.unlinkSync(part);
			} catch (e) {
				// ignore
			}
			reject(err);
		};
		res.on('data', (chunk: Buffer) => {
			received += chunk.length;
			if (onProgress) {
				try {
					onProgress({ received, total });
				} catch (e) {
					// ignore
				}
			}
		});
		res.on('error', (err) => fail(err instanceof Error ? err : new Error(String(err))));
		out.on('error', (err) => fail(err instanceof Error ? err : new Error(String(err))));
		out.on('finish', () => {
			if (settled) return;
			try {
				fs.renameSync(part, target);
				settled = true;
				resolve();
			} catch (e) {
				settled = true;
				try {
					fs.unlinkSync(part);
				} catch (err) {
					// ignore
				}
				reject(e instanceof Error ? e : new Error(String(e)));
			}
		});
		res.pipe(out);
	});
	return target;
}
