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

export type ExistingStrategy = 'cover_only' | 'overwrite' | 'skip';

/** M4 批量流程：仅本地 / 全套（体检 → 补搜 → 复核 → 生成）/ 信任元数据（有号按号搜，无号按书名+作者搜，直接生成） */
export type FlowMode = 'local' | 'full' | 'trust';
export const FLOW_MODES: FlowMode[] = ['full', 'local', 'trust'];
export type DirMapping = 'flat' | 'mirror' | 'koodo_shelf' | 'ask';
export const DIR_MAPPINGS: DirMapping[] = ['flat', 'mirror', 'koodo_shelf', 'ask'];

export const ENRICH_FIELDS = [
	'authors', 'translators', 'publisher', 'year', 'original_title',
	'series', 'author_bio', 'description', 'rating', 'cover',
] as const;
export type EnrichField = (typeof ENRICH_FIELDS)[number];
export const DEFAULT_ENRICH_FIELDS: Record<EnrichField, boolean> = {
	authors: true,
	translators: true,
	publisher: true,
	year: true,
	original_title: true,
	series: true,
	author_bio: true,
	description: false,
	rating: true,
	cover: true,
};
export const DEFAULT_ENRICH_OVERWRITE = [
	'authors', 'translators', 'publisher', 'year', 'original_title', 'series', 'author_bio',
];

export const DEFAULT_FILENAME_TEMPLATE = '{title}({author})';
export const DEFAULT_PRESERVE_FIELDS = ['book_begin', 'book_end'];
export const DEFAULT_EXCLUDE_DIRS = ['@eaDir', 'temp'];

export interface BookMetaSettings {
	language: LanguageSetting;
	/** Calibre 可执行文件或安装目录；空 = 自动检测 */
	calibrePath: string;
	/** Koodo Reader 数据目录（包含 config/、book/、cover/ 的那一层）；空 = 不读取 Koodo */
	koodoDir: string;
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
	/** 文件名模板，如 {title}({author}) */
	filenameTemplate: string;
	/** 书名保留双语（`中文 = English`）；关掉只留中文那半 */
	keepBilingualTitle: boolean;
	/** 已有卡片怎么处理 */
	existingStrategy: ExistingStrategy;
	/** 重写前备份旧卡片（.bak-时间） */
	backupBeforeOverwrite: boolean;
	/** 重写时原样保留的 frontmatter 字段 */
	preserveFields: string[];
	/** 是否递归扫描子文件夹 */
	recursive: boolean;
	/** 扫描时跳过的目录名（不是路径） */
	excludeDirs: string[];
	/** M3：生成卡片时联网按 ISBN 查豆瓣补全 */
	enrichEnabled: boolean;
	enrichFields: Record<EnrichField, boolean>;
	enrichFillOnlyEmpty: boolean;
	enrichOverwriteFields: string[];
	/** M4：任务面板默认流程 */
	flow: FlowMode;
	/** M4：卡片目录映射 */
	dirMapping: DirMapping;
	/** M4：定时自动导入（只跑「信任元数据 + 无 ISBN 按书名搜」流程） */
	autoImportEnabled: boolean;
	/** 自动导入间隔天数（每天=1 / 3 / 7 / 30 / 自定义） */
	autoImportDays: number;
	/** 上次自动导入时间（ISO 8601）；空 = 还没跑过 */
	lastAutoRun: string;
}

export const DEFAULT_SETTINGS: BookMetaSettings = {
	language: 'auto',
	calibrePath: '',
	koodoDir: '',
	workspaceDir: DEFAULT_WORKSPACE_DIR,
	outDir: DEFAULT_OUT_DIR,
	libraryDirs: [],
	templatePath: '',
	coversDir: '',
	filenameTemplate: DEFAULT_FILENAME_TEMPLATE,
	keepBilingualTitle: true,
	existingStrategy: 'cover_only',
	backupBeforeOverwrite: true,
	preserveFields: [...DEFAULT_PRESERVE_FIELDS],
	recursive: true,
	excludeDirs: [...DEFAULT_EXCLUDE_DIRS],
	enrichEnabled: true,
	enrichFields: { ...DEFAULT_ENRICH_FIELDS },
	enrichFillOnlyEmpty: true,
	enrichOverwriteFields: [...DEFAULT_ENRICH_OVERWRITE],
	flow: 'full',
	dirMapping: 'flat',
	autoImportEnabled: false,
	autoImportDays: 7,
	lastAutoRun: '',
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
		// 不允许 .. 和任何以 . 开头的隐藏目录（含用户的配置目录、回收站）
		if (part === '..' || part.startsWith('.')) return null;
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

/** 逗号 / 顿号 / 换行分隔的字段名列表（去空、去重、保序）。 */
export function splitCsv(input: unknown): string[] {
	const text = Array.isArray(input) ? input.join(',') : String(input ?? '');
	const out: string[] = [];
	const seen = new Set<string>();
	for (const piece of text.split(/[,，、\r\n]+/)) {
		const v = piece.trim();
		if (!v) continue;
		const key = v.toLowerCase();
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
	const strategy: ExistingStrategy =
		r.existingStrategy === 'overwrite' || r.existingStrategy === 'skip' || r.existingStrategy === 'cover_only'
			? r.existingStrategy
			: DEFAULT_SETTINGS.existingStrategy;
	const filenameTemplate =
		typeof r.filenameTemplate === 'string' && r.filenameTemplate.trim()
			? r.filenameTemplate.trim()
			: DEFAULT_FILENAME_TEMPLATE;
	const preserveFields =
		r.preserveFields !== undefined ? splitCsv(r.preserveFields) : [...DEFAULT_PRESERVE_FIELDS];
	const excludeDirs =
		r.excludeDirs !== undefined ? splitLines(r.excludeDirs) : [...DEFAULT_EXCLUDE_DIRS];
	const ef: Record<EnrichField, boolean> = { ...DEFAULT_ENRICH_FIELDS };
	if (r.enrichFields && typeof r.enrichFields === 'object') {
		for (const f of ENRICH_FIELDS) {
			if (r.enrichFields[f] !== undefined) ef[f] = !!r.enrichFields[f];
		}
	}
	const overwrite =
		r.enrichOverwriteFields !== undefined
			? splitCsv(r.enrichOverwriteFields)
			: [...DEFAULT_ENRICH_OVERWRITE];
	const flow: FlowMode = FLOW_MODES.includes(r.flow) ? (r.flow as FlowMode) : DEFAULT_SETTINGS.flow;
	const dirMapping: DirMapping = DIR_MAPPINGS.includes(r.dirMapping)
		? (r.dirMapping as DirMapping)
		: DEFAULT_SETTINGS.dirMapping;
	const daysRaw = Math.floor(Number(r.autoImportDays));
	const autoImportDays = Number.isFinite(daysRaw) && daysRaw >= 1 ? Math.min(daysRaw, 365) : DEFAULT_SETTINGS.autoImportDays;
	return {
		language: lang,
		calibrePath: stripQuotes(r.calibrePath),
		koodoDir: stripQuotes(r.koodoDir),
		workspaceDir,
		outDir,
		libraryDirs,
		templatePath: stripQuotes(r.templatePath),
		coversDir: stripQuotes(r.coversDir),
		filenameTemplate,
		keepBilingualTitle: r.keepBilingualTitle === undefined ? true : !!r.keepBilingualTitle,
		existingStrategy: strategy,
		backupBeforeOverwrite: r.backupBeforeOverwrite === undefined ? true : !!r.backupBeforeOverwrite,
		preserveFields,
		recursive: r.recursive === undefined ? true : !!r.recursive,
		excludeDirs,
		enrichEnabled: r.enrichEnabled === undefined ? true : !!r.enrichEnabled,
		enrichFields: ef,
		enrichFillOnlyEmpty: r.enrichFillOnlyEmpty === undefined ? true : !!r.enrichFillOnlyEmpty,
		enrichOverwriteFields: overwrite,
		flow,
		dirMapping,
		autoImportEnabled: r.autoImportEnabled === undefined ? false : !!r.autoImportEnabled,
		autoImportDays,
		lastAutoRun: typeof r.lastAutoRun === 'string' ? r.lastAutoRun : '',
	};
}
