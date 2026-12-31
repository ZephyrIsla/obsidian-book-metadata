import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import kernelSrc from 'virtual:python:bookmeta.py';
import protoSrc from 'virtual:python:bm_proto.py';
import cleanSrc from 'virtual:python:bm_clean.py';
import engineSrc from 'virtual:python:bm_engine.py';
import koodoSrc from 'virtual:python:bm_koodo.py';
import isbnSrc from 'virtual:python:bm_isbn.py';
import doubanSrc from 'virtual:python:bm_douban.py';
import searchSrc from 'virtual:python:bm_search.py';
import enrichSrc from 'virtual:python:bm_enrich.py';

export interface ScriptPaths {
	/** 释放目录（含内容 hash，升级后自动换新） */
	dir: string;
	/** Python 内核入口（bookmeta.py） */
	kernel: string;
	hash: string;
}

/** 内核源文件表：以后加脚本就往这里加，构建时都会嵌进 main.js。 */
const SOURCES: Record<string, string> = {
	'bookmeta.py': kernelSrc,
	'bm_proto.py': protoSrc,
	'bm_clean.py': cleanSrc,
	'bm_engine.py': engineSrc,
	'bm_koodo.py': koodoSrc,
	'bm_isbn.py': isbnSrc,
	'bm_douban.py': doubanSrc,
	'bm_search.py': searchSrc,
	'bm_enrich.py': enrichSrc,
};

/** 所有 Python 文件的内容指纹：内容一变，hash 就变。 */
export function pythonBundleHash(): string {
	const h = crypto.createHash('sha1');
	for (const name of Object.keys(SOURCES).sort()) {
		h.update(name, 'utf8');
		h.update('\0', 'utf8');
		h.update(SOURCES[name] ?? '', 'utf8');
		h.update('\0', 'utf8');
	}
	return h.digest('hex').slice(0, 12);
}

/**
 * 把内嵌的 Python 内核释放到 <pluginDir>/scripts/<hash>/。
 * 已存在且内容一致就不重写；只清理同一目录下 12 位 hex 的旧版本文件夹。
 */
export function ensureScripts(pluginDir: string): ScriptPaths {
	const hash = pythonBundleHash();
	const dir = path.join(pluginDir, 'scripts', hash);
	for (const [name, src] of Object.entries(SOURCES)) {
		const target = path.join(dir, name);
		if (!sameFile(target, src)) {
			fs.mkdirSync(dir, { recursive: true });
			writeAtomic(target, src);
		}
	}
	cleanupOldVersions(path.join(pluginDir, 'scripts'), hash);
	return { dir, kernel: path.join(dir, 'bookmeta.py'), hash };
}

function sameFile(p: string, expected: string): boolean {
	try {
		return fs.readFileSync(p, 'utf8') === expected;
	} catch (e) {
		return false;
	}
}

function writeAtomic(p: string, content: string): void {
	const tmp = p + '.tmp';
	fs.writeFileSync(tmp, content, 'utf8');
	fs.renameSync(tmp, p);
}

function cleanupOldVersions(scriptsRoot: string, current: string): void {
	try {
		for (const name of fs.readdirSync(scriptsRoot)) {
			if (name === current || !/^[0-9a-f]{12}$/.test(name)) continue;
			try {
				fs.rmSync(path.join(scriptsRoot, name), { recursive: true, force: true });
			} catch (e) {
				// 被占用清不掉不影响使用
			}
		}
	} catch (e) {
		// scripts 根目录不存在时忽略
	}
}
