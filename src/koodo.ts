import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/** 目录下有 config/books.db 才算有效的 Koodo 数据目录。只读探测，不写任何东西。 */
function hasBooksDb(dir: string): boolean {
	try {
		return fs.existsSync(path.join(dir, 'config', 'books.db'));
	} catch (e) {
		return false;
	}
}

/** 用户可能填了数据目录、config 目录或带引号的路径；统一成含 config/ 的那一层。 */
export function normalizeKoodoDir(input: string): string {
	let p = String(input || '')
		.trim()
		.replace(/^["']+|["']+$/g, '')
		.trim();
	if (!p) return '';
	const clean = p.replace(/[\\/]+$/, '');
	if (!clean) return '';
	if (hasBooksDb(clean)) return path.normalize(clean);
	// 用户填成了 config 这一层（旁边就是 books.db）
	if (path.basename(clean).toLowerCase() === 'config' && hasBooksDb(path.dirname(clean))) {
		return path.normalize(path.dirname(clean));
	}
	return path.normalize(clean);
}

export function koodoDirLooksValid(dir: string): boolean {
	const d = normalizeKoodoDir(dir);
	return !!d && hasBooksDb(d);
}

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

/** 只在用户点「自动检测」时调用；不会在加载/生成时静默扫描。 */
export function koodoDirCandidates(explicit?: string): string[] {
	const out: string[] = [];
	if (explicit && explicit.trim()) out.push(normalizeKoodoDir(explicit));
	const home = os.homedir();
	const appdata = process.env.APPDATA;
	if (appdata) {
		out.push(path.join(appdata, 'koodo-reader'));
		out.push(path.join(appdata, 'Koodo Reader'));
	}
	if (process.platform === 'darwin') {
		out.push(path.join(home, 'Library', 'Application Support', 'koodo-reader'));
		out.push(path.join(home, 'Library', 'Application Support', 'Koodo Reader'));
	} else if (process.platform !== 'win32') {
		const xdg = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
		out.push(path.join(xdg, 'koodo-reader'));
		out.push(path.join(xdg, 'Koodo Reader'));
	}
	return dedupe(out);
}

export function detectKoodoDir(explicit?: string): string {
	for (const cand of koodoDirCandidates(explicit)) {
		if (koodoDirLooksValid(cand)) return normalizeKoodoDir(cand);
	}
	return '';
}
