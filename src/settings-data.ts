import * as path from 'path';
import type { LanguageSetting } from './i18n';

export const DEFAULT_WORKSPACE_DIR = 'Book Metadata';
export const DEFAULT_OUT_DIR = 'Book Details';
export const DEFAULT_COVERS_SUBDIR = 'book_covers';
export const WORKSPACE_TEMPLATE = 'template.md';
export const WORKSPACE_STATE = 'state.json';
export const WORKSPACE_ISBN_MAP = 'isbn_map.json';
/** 插件文件夹下的固定子目录（每次产物都是新文件，不覆盖旧的） */
export const WORKSPACE_SUBDIRS = {
	reports: 'reports',
	lists: 'lists',
	tables: 'tables',
} as const;

export interface BookMetaSettings {
	language: LanguageSetting;
	/** Calibre 可执行文件或安装目录；空 = 自动检测 */
	calibrePath: string;
	/** 库内相对路径：模板与全部数据都放这个文件夹；设置里可移动 */
	workspaceDir: string;
	/** 库内相对路径：生成的书籍明细页 */
	outDir: string;
	/** 总书库目录（绝对路径或库内相对路径，可多个、可递归） */
	libraryDirs: string[];
	/** 模板文件（库内相对路径或绝对路径）；空 = <workspaceDir>/template.md */
	templatePath: string;
	/** 封面文件夹（库内相对路径或绝对路径）；空 = <workspaceDir>/book_covers */
	coversDir: string;
}

export const DEFAULT_SETTINGS: BookMetaSettings = {
	language: 'auto',
	calibrePath: '',
	workspaceDir: DEFAULT_WORKSPACE_DIR,
	outDir: DEFAULT_OUT_DIR,
	libraryDirs: [],
	templatePath: '',
	coversDir: '',
};

export function stripQuotes(input: unknown): string {
	return String(input ?? '')
		.trim()
		.replace(/^["']+|["']+$/g, '')
		.trim();
}

export function isAbsolutePath(p: string): boolean {
	return /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('/') || p.startsWith('\\\\');
}

/**
 * 校验并归一化「库内相对路径」。不合法（绝对路径、..、.obsidian、空）返回 null。
 */
export function normalizeVaultRelative(input: unknown): string | null {
	const raw = stripQuotes(input).replace(/\\/g, '/');
	if (!raw) return null;
	if (isAbsolutePath(raw)) return null;
	const parts = raw
		.split('/')
		.map((s) => s.trim())
		.filter((s) => s && s !== '.');
	if (!parts.length) return null;
	for (const part of parts) {
		if (part === '..' || part === '.obsidian' || part === '.trash') return null;
	}
	return parts.join('/');
}

/** 每行一个目录。允许绝对路径（库外）和库内相对路径；去空行、去重。 */
export function splitLines(input: unknown): string[] {
	const text = Array.isArray(input) ? input.join('\n') : String(input ?? '');
	const out: string[] = [];
	const seen = new Set<string>();
	for (const line of text.split(/\r?\n/)) {
		const v = stripQuotes(line);
		if (!v) continue;
		const key = v.replace(/\\/g, '/').toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(v);
	}
	return out;
}

/** 绝对路径原样（归一化分隔符）；相对路径按库根目录解析。 */
export function resolveVaultPath(vaultPath: string, p: string): string {
	const raw = stripQuotes(p);
	if (!raw) return '';
	if (isAbsolutePath(raw)) return path.normalize(raw);
	return path.join(vaultPath, ...raw.replace(/\\/g, '/').split('/').filter(Boolean));
}

/** 把 data.json 里的原始值收敛成合法设置（缺字段、坏字段都回退默认）。 */
export function normalizeSettings(raw: any): BookMetaSettings {
	const r = raw && typeof raw === 'object' ? raw : {};
	const lang: LanguageSetting =
		r.language === 'zh-cn' || r.language === 'en' || r.language === 'auto' ? r.language : 'auto';
	const workspaceDir = normalizeVaultRelative(r.workspaceDir) || DEFAULT_WORKSPACE_DIR;
	const outDir = normalizeVaultRelative(r.outDir) || DEFAULT_OUT_DIR;
	let libraryDirs: string[];
	if (Array.isArray(r.libraryDirs)) {
		libraryDirs = splitLines(r.libraryDirs);
	} else if (typeof r.libraryDirs === 'string') {
		libraryDirs = splitLines(r.libraryDirs);
	} else {
		libraryDirs = [];
	}
	return {
		language: lang,
		calibrePath: stripQuotes(r.calibrePath),
		workspaceDir,
		outDir,
		libraryDirs,
		templatePath: stripQuotes(r.templatePath),
		coversDir: stripQuotes(r.coversDir),
	};
}
