import * as fs from 'fs';
import * as path from 'path';
import templateSrc from 'virtual:template:template.md';
import {
	BookMetaSettings,
	DEFAULT_COVERS_SUBDIR,
	DEFAULT_OUT_DIR,
	WORKSPACE_ISBN_MAP,
	WORKSPACE_STATE,
	WORKSPACE_SUBDIRS,
	WORKSPACE_TEMPLATE,
	normalizeVaultRelative,
	resolveVaultPath,
	stripQuotes,
} from './settings-data';

export interface WorkspacePaths {
	/** 插件文件夹的库内相对路径（如 Book Metadata） */
	workspaceRel: string;
	/** 插件文件夹绝对路径 */
	root: string;
	/** 默认模板路径（<root>/template.md） */
	defaultTemplate: string;
	/** 实际使用的模板路径（自定义路径优先） */
	templateFile: string;
	templateCustom: boolean;
	templateExists: boolean;
	stateFile: string;
	isbnMapFile: string;
	reportsDir: string;
	listsDir: string;
	tablesDir: string;
	logsDir: string;
	cacheDir: string;
	cacheFile: string;
	/** 封面文件夹（自定义或 <root>/book_covers） */
	coversDir: string;
	/** 明细页输出目录 */
	outDir: string;
}

export class WorkspaceError extends Error {
	code: 'invalid' | 'exists' | 'io';

	constructor(code: WorkspaceError['code'], message?: string) {
		super(message || code);
		this.name = 'WorkspaceError';
		this.code = code;
	}
}

const INITIAL_STATE = JSON.stringify({ version: 1, books: {} }, null, 1) + '\n';
const INITIAL_ISBN_MAP = JSON.stringify({ generated: '', items: {} }, null, 1) + '\n';

/** 纯计算：不碰磁盘。设置变了以后立刻能拿到新路径。 */
export function resolveWorkspacePaths(vaultPath: string, settings: BookMetaSettings): WorkspacePaths {
	const workspaceRel = normalizeVaultRelative(settings.workspaceDir) || 'Book Metadata';
	const root = path.join(vaultPath, ...workspaceRel.split('/'));
	const defaultTemplate = path.join(root, WORKSPACE_TEMPLATE);
	const customTemplate = stripQuotes(settings.templatePath);
	const templateFile = customTemplate ? resolveVaultPath(vaultPath, customTemplate) : defaultTemplate;
	const coversCustom = stripQuotes(settings.coversDir);
	const coversDir = coversCustom
		? resolveVaultPath(vaultPath, coversCustom)
		: path.join(root, DEFAULT_COVERS_SUBDIR);
	const outDir = resolveVaultPath(vaultPath, settings.outDir || DEFAULT_OUT_DIR) || path.join(vaultPath, DEFAULT_OUT_DIR);
	return {
		workspaceRel,
		root,
		defaultTemplate,
		templateFile,
		templateCustom: !!customTemplate,
		templateExists: safeExists(templateFile),
		stateFile: path.join(root, WORKSPACE_STATE),
		isbnMapFile: path.join(root, WORKSPACE_ISBN_MAP),
		reportsDir: path.join(root, WORKSPACE_SUBDIRS.reports),
		listsDir: path.join(root, WORKSPACE_SUBDIRS.lists),
		tablesDir: path.join(root, WORKSPACE_SUBDIRS.tables),
		logsDir: path.join(root, 'logs'),
		cacheDir: path.join(root, 'cache'),
		cacheFile: path.join(root, 'cache', 'douban.json'),
		coversDir,
		outDir,
	};
}

function safeExists(p: string): boolean {
	try {
		return fs.existsSync(p);
	} catch (e) {
		return false;
	}
}

function writeIfMissing(file: string, content: string): boolean {
	try {
		if (fs.existsSync(file)) return false;
	} catch (e) {
		// fall through and try to write
	}
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const tmp = file + '.tmp';
	fs.writeFileSync(tmp, content, 'utf8');
	fs.renameSync(tmp, file);
	return true;
}

/**
 * 创建插件文件夹骨架：template.md（已存在绝不覆盖）、state.json、isbn_map.json、
 * reports / lists / tables 三个产物目录。每次加载都调用，幂等。
 */
export function ensureWorkspace(vaultPath: string, settings: BookMetaSettings): WorkspacePaths {
	if (!vaultPath) return resolveWorkspacePaths(vaultPath, settings);
	const paths = resolveWorkspacePaths(vaultPath, settings);
	fs.mkdirSync(paths.root, { recursive: true });
	for (const dir of [paths.reportsDir, paths.listsDir, paths.tablesDir, paths.logsDir, paths.cacheDir]) {
		fs.mkdirSync(dir, { recursive: true });
	}
	// 只有用户没改过默认模板、且文件确实不存在时才释放；自定义模板路径更不会碰。
	writeIfMissing(paths.defaultTemplate, templateSrc);
	writeIfMissing(paths.stateFile, INITIAL_STATE);
	writeIfMissing(paths.isbnMapFile, INITIAL_ISBN_MAP);
	return { ...paths, templateExists: safeExists(paths.templateFile) };
}

interface MoveResult {
	moved: boolean;
	from: string;
	to: string;
}

function copyTree(src: string, dst: string): void {
	const stat = fs.statSync(src);
	if (stat.isDirectory()) {
		fs.mkdirSync(dst, { recursive: true });
		for (const name of fs.readdirSync(src)) {
			copyTree(path.join(src, name), path.join(dst, name));
		}
	} else {
		fs.mkdirSync(path.dirname(dst), { recursive: true });
		fs.copyFileSync(src, dst);
	}
}

function dirIsEmpty(dir: string): boolean {
	try {
		return fs.readdirSync(dir).length === 0;
	} catch (e) {
		return true;
	}
}

/**
 * 把插件文件夹从旧位置移到新位置（库内相对路径）。整体移动，template 和数据一起走。
 * - 新旧相同：什么都不做
 * - 目标存在且非空：抛 WorkspaceError('exists')，绝不覆盖
 * - 旧目录不存在：只返回 moved:false（调用方随后 ensureWorkspace 创建新骨架）
 */
export function moveWorkspaceFolder(vaultPath: string, oldRel: string, newRelRaw: string): MoveResult {
	const newRel = normalizeVaultRelative(newRelRaw);
	if (!newRel) throw new WorkspaceError('invalid');
	const oldClean = normalizeVaultRelative(oldRel);
	if (!oldClean || oldClean === newRel) {
		return { moved: false, from: oldRel, to: newRel };
	}
	const src = path.join(vaultPath, ...oldClean.split('/'));
	const dst = path.join(vaultPath, ...newRel.split('/'));
	if (!fs.existsSync(src)) {
		return { moved: false, from: src, to: dst };
	}
	if (fs.existsSync(dst)) {
		if (!dirIsEmpty(dst)) throw new WorkspaceError('exists', dst);
		fs.rmdirSync(dst);
	}
	fs.mkdirSync(path.dirname(dst), { recursive: true });
	try {
		fs.renameSync(src, dst);
	} catch (e: any) {
		if (e && e.code === 'EXDEV') {
			copyTree(src, dst);
			fs.rmSync(src, { recursive: true, force: true });
		} else {
			throw new WorkspaceError('io', (e && e.message) || String(e));
		}
	}
	return { moved: true, from: src, to: dst };
}
