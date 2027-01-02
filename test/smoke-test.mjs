// Smoke test for the built plugin (main.js) without Obsidian.
// Stubs the 'obsidian' module, loads the bundle, and exercises:
//   workspace release / template non-overwrite / i18n / Calibre detection /
//   Python kernel release + hello over JSON lines / workspace move.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import Module from 'node:module';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

const notices = [];
class Notice {
	constructor(message) {
		this.message = String(message ?? '');
		notices.push(this.message);
	}
	hide() {}
	setMessage(m) {
		this.message = String(m ?? '');
	}
}
class Plugin {
	constructor(app, manifest) {
		this.app = app;
		this.manifest = manifest;
		this._data = null;
		this._commands = [];
	}
	async loadData() {
		return this._data;
	}
	async saveData(d) {
		this._data = JSON.parse(JSON.stringify(d));
	}
	addSettingTab() {}
	addRibbonIcon() {
		return {};
	}
	addCommand(cmd) {
		this._commands.push(cmd);
		return cmd;
	}
	registerView() {}
}
class PluginSettingTab {
	constructor(app, plugin) {
		this.app = app;
		this.plugin = plugin;
		this.containerEl = {};
	}
}
class Setting {}
class ButtonComponent {}
class TextComponent {}
class ItemView {
	constructor(leaf) {
		this.leaf = leaf;
		this.contentEl = {};
	}
}
class Modal {
	constructor(app) {
		this.app = app;
		this.contentEl = {};
		this.titleEl = {};
	}
}
class TextAreaComponent {}
class DropdownComponent {}

const obsidianStub = {
	Notice,
	Plugin,
	PluginSettingTab,
	Setting,
	ButtonComponent,
	TextComponent,
	TextAreaComponent,
	DropdownComponent,
	ItemView,
	Modal,
	getLanguage: () => 'zh-CN',
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
	if (request === 'obsidian') return obsidianStub;
	return originalLoad.call(this, request, parent, isMain);
};

const built = require(path.join(root, 'main.js'));
const BookMetadataPlugin = built.default || built;

const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-smoke-'));
const vault = path.join(tmp, 'vault');
const pluginDir = path.join(vault, '.obsidian', 'plugins', manifest.id);
fs.mkdirSync(pluginDir, { recursive: true });

let passed = 0;
function ok(cond, label) {
	assert.ok(cond, label);
	passed++;
	console.log('  PASS', label);
}

async function main() {
	const app = {
		vault: {
			adapter: { getBasePath: () => vault },
			configDir: '.obsidian',
		},
		workspace: {},
		setting: {},
	};
	const plugin = new BookMetadataPlugin(app, manifest);
	await plugin.onload();

	// 1. workspace skeleton released at <vault>/Book Metadata
	const ws = path.join(vault, 'Book Metadata');
	ok(fs.existsSync(path.join(ws, 'template.md')), 'template.md released');
	ok(
		fs.readFileSync(path.join(ws, 'template.md'), 'utf8') ===
			fs.readFileSync(path.join(root, 'templates', 'template.md'), 'utf8'),
		'template content matches templates/template.md'
	);
	for (const f of ['state.json', 'isbn_map.json']) {
		ok(fs.existsSync(path.join(ws, f)), `${f} created`);
		assert.doesNotThrow(() => JSON.parse(fs.readFileSync(path.join(ws, f), 'utf8')));
	}
	for (const d of ['reports', 'lists', 'tables']) {
		ok(fs.existsSync(path.join(ws, d)) && fs.statSync(path.join(ws, d)).isDirectory(), `${d}/ created`);
	}

	// 2. template is never overwritten
	const custom = '---\n# my custom template\n---\n';
	fs.writeFileSync(path.join(ws, 'template.md'), custom, 'utf8');
	plugin.ensureWorkspace();
	ok(fs.readFileSync(path.join(ws, 'template.md'), 'utf8') === custom, 'template.md not overwritten');

	// 3. i18n: auto follows Obsidian language (zh-CN), manual switch works
	ok(plugin.t('cmd.selfCheck') === '运行环境自检', 'auto locale picks zh-CN');
	plugin.settings.language = 'en';
	plugin.refreshLocale();
	ok(plugin.t('cmd.selfCheck') === 'Run environment check', 'locale switches to en');
	ok(
		plugin._commands.some((c) => c.name === 'Run environment check'),
		'command names refreshed after locale switch'
	);
	plugin.settings.language = 'zh-cn';
	plugin.refreshLocale();
	ok(plugin.t('cmd.selfCheck') === '运行环境自检', 'locale switches to zh-cn');

	// 4. library dir validation
	plugin.settings.libraryDirs = [path.join(tmp, 'nope'), vault];
	const ls = plugin.libraryStatus();
	ok(ls.total === 2 && ls.valid === 1 && ls.missing.length === 1, 'libraryStatus counts valid/missing');

	// 5. Calibre detected + Python kernel released + hello runs
	const calibre = await plugin.bridge.findCalibre(true);
	ok(calibre && /\d+\.\d+/.test(calibre.version), `Calibre detected: ${calibre && calibre.version}`);
	ok(calibre.exe.toLowerCase().includes('calibre-debug'), 'calibre-debug.exe located');

	const logs = [];
	const progress = [];
	const hello = await plugin.bridge.hello('zh-cn', {
		onLog: (l) => logs.push(l.message),
		onProgress: (p) => progress.push(p),
	});
	ok(hello.ok === true && typeof hello.python === 'string', 'hello returned ok + python version');
	ok(hello.message.includes('你好'), 'hello message localized (zh-cn)');
	ok(/^\d+\.\d+\.\d+$/.test(hello.version), 'kernel version reported');
	ok(logs.length >= 1, 'JSON log lines streamed to callback');
	ok(progress.length === 3 && progress[2].current === 3, 'JSON progress lines streamed to callback');

	const scriptsRoot = path.join(pluginDir, 'scripts');
	const hashDirs = fs.readdirSync(scriptsRoot).filter((n) => /^[0-9a-f]{12}$/.test(n));
	ok(hashDirs.length === 1, 'one hashed scripts dir released');
	ok(
		fs.existsSync(path.join(scriptsRoot, hashDirs[0], 'bookmeta.py')),
		'bookmeta.py released under scripts/<hash>/'
	);
	ok(plugin.bridge.scriptPaths().hash === hashDirs[0], 'script hash stable on repeat call');

	// 6. full self check (zh)
	const check = await plugin.selfCheck();
	ok(check.ok && check.text.includes(calibre.version), 'selfCheck ok and includes Calibre version');
	ok(check.text.includes('你好'), 'selfCheck text carries hello message (localized)');

	// 6b. local generation wiring (M1): empty library → total 0; config carries new fields
	plugin.settings.libraryDirs = [];
	plugin.settings.existingStrategy = 'overwrite';
	plugin.settings.filenameTemplate = '{title}';
	const genCfg = plugin.buildEngineConfig('overwrite', 3);
	ok(genCfg.strategy === 'overwrite' && genCfg.limit === 3, 'engine config strategy/limit');
	ok(genCfg.filename_template === '{title}' && genCfg.keep_bilingual_title === true, 'engine config naming fields');
	ok(
		['.epub', '.pdf', '.azw3', '.mobi', '.azw', '.cbz', '.cbr'].every((e) => genCfg.include_ext.includes(e)),
		'engine config include_ext covers azw3/mobi/azw/cbz/cbr'
	);
	ok(Array.isArray(genCfg.preserve_fields) && genCfg.preserve_fields.includes('book_begin') && !genCfg.preserve_fields.includes('collections'), 'engine config preserve fields (template-driven, no hardcoded collections)');
	ok(genCfg.koodo_dir === '', 'engine config koodo_dir empty by default');
	ok(genCfg.enrich && genCfg.enrich.fields && genCfg.enrich.fields.description === false && genCfg.enrich.fields.rating === true, 'engine config enrich defaults (description off, rating on)');
	ok(typeof genCfg.lists_dir === 'string' && genCfg.lists_dir.endsWith('lists'), 'engine config lists_dir');
	ok(typeof genCfg.tables_dir === 'string' && genCfg.tables_dir.endsWith('tables'), 'engine config tables_dir');
	ok(typeof genCfg.logs_dir === 'string' && typeof genCfg.cache_dir === 'string', 'engine config logs/cache dirs');
	const emptyRun = await plugin.generateLocal({ strategy: 'overwrite', limit: 1 });
	ok(emptyRun.ok === true && emptyRun.summary.total === 0, 'generateLocal with empty library returns total 0');
	const emptyAudit = await plugin.auditIsbn();
	ok(emptyAudit.ok === true && emptyAudit.summary.files === 0, 'auditIsbn with empty library returns files 0');
	const emptySearch = await plugin.searchIsbn({ scope: 'all', lang: 'all', redo: false, limit: 0 });
	ok(emptySearch.ok === true && emptySearch.summary.todo === 0, 'searchIsbn with empty library returns todo 0 (no network needed)');

	// 6c. M4: workflow settings, dir mapping config, trust audit config, auto import timer logic
	ok(plugin.settings.flow === 'full' && plugin.settings.dirMapping === 'flat', 'M4 defaults: flow=full, dirMapping=flat');
	ok(plugin.settings.autoImportEnabled === false && plugin.settings.autoImportDays === 7 && plugin.settings.lastAutoRun === '', 'M4 defaults: auto import off / 7 days / never run');
	ok(genCfg.dir_mapping === 'flat', 'engine config dir_mapping default flat');
	const cfgMirror = plugin.buildEngineConfig('overwrite', 0, { dirMapping: 'mirror' });
	ok(cfgMirror.dir_mapping === 'mirror', 'engine config dir_mapping mirror');
	const cfgShelf = plugin.buildEngineConfig('overwrite', 0, { dirMapping: 'koodo_shelf' });
	ok(cfgShelf.dir_mapping === 'koodo_shelf', 'engine config dir_mapping koodo_shelf');
	const cfgAsk = plugin.buildEngineConfig('overwrite', 0, { dirMapping: 'ask' });
	ok(cfgAsk.dir_mapping === 'flat', 'engine config dir_mapping ask falls back to flat');
	const cfgLocal = plugin.buildEngineConfig('overwrite', 0, { enrichEnabled: false });
	ok(cfgLocal.enrich && cfgLocal.enrich.enabled === false, 'engine config enrichEnabled=false for local flow');
	ok(genCfg.enrich && genCfg.enrich.enabled === true, 'engine config enrich follows settings by default');
	ok(genCfg.scope === 'all' && genCfg.scope_value === '', 'engine config scope defaults to all');
	const cfgScope = plugin.buildEngineConfig('overwrite', 0, { scope: 'files', scopeValue: '金枝' });
	ok(cfgScope.scope === 'files' && cfgScope.scope_value === '金枝', 'engine config carries scope / scope_value');

	// TaskRunner starts idle and subscribes/emits
	ok(plugin.taskRunner && plugin.taskRunner.state.phase === 'idle' && plugin.taskRunner.state.running === false, 'task runner starts idle');
	ok(plugin.taskRunner.state.reviewStage === '' && plugin.taskRunner.isReviewing() === false, 'task runner starts with no review stage');
	let seenStates = 0;
	const unsub = plugin.taskRunner.subscribe(() => seenStates++);
	ok(typeof unsub === 'function', 'task runner subscribe returns unsubscribe');
	unsub();

	// trust audit passes audit.trust_meta into the kernel config (intercept bridge.call, no real run)
	let capturedCfg = null;
	const realCall = plugin.bridge.call.bind(plugin.bridge);
	plugin.bridge.call = async (args, opts) => {
		const idx = args.indexOf('--config');
		if (idx >= 0) capturedCfg = JSON.parse(fs.readFileSync(args[idx + 1], 'utf8'));
		return { ok: true, summary: { files: 0, with_isbn: 0, no_isbn: 0, failed: 0, written: 0, in_map: 0, map_fix: 0, suspect: 0, bad_fmt: 0, bad_group: 0, sets: 0, disabled: 0 }, list_md: '', list_txt: '', latest: '' };
	};
	await plugin.auditIsbn({ trustMeta: true, scope: 'files', scopeValue: '金枝' });
	plugin.bridge.call = realCall;
	ok(capturedCfg && capturedCfg.audit && capturedCfg.audit.trust_meta === true, 'auditIsbn({trustMeta:true}) sets audit.trust_meta in config');
	ok(capturedCfg && capturedCfg.scope === 'files' && capturedCfg.scope_value === '金枝', 'auditIsbn passes scope / scope_value into config');
	capturedCfg = null;
	plugin.bridge.call = async (args, opts) => {
		const idx = args.indexOf('--config');
		if (idx >= 0) capturedCfg = JSON.parse(fs.readFileSync(args[idx + 1], 'utf8'));
		return { ok: true, summary: { files: 0, with_isbn: 0, no_isbn: 0, failed: 0, written: 0, in_map: 0, map_fix: 0, suspect: 0, bad_fmt: 0, bad_group: 0, sets: 0, disabled: 0 }, list_md: '', list_txt: '', latest: '' };
	};
	await plugin.auditIsbn();
	plugin.bridge.call = realCall;
	ok(capturedCfg && !capturedCfg.audit, 'auditIsbn() without trustMeta leaves audit config empty');

	// auto import due logic
	plugin.settings.autoImportEnabled = false;
	ok(plugin.autoImportDue() === false, 'autoImportDue false when disabled');
	plugin.settings.autoImportEnabled = true;
	plugin.settings.autoImportDays = 3;
	plugin.settings.lastAutoRun = '';
	ok(plugin.autoImportDue() === true, 'autoImportDue true when never run');
	const now = Date.now();
	plugin.settings.lastAutoRun = new Date(now - 2 * 86400 * 1000).toISOString();
	ok(plugin.autoImportDue(now) === false, 'autoImportDue false before interval elapsed');
	plugin.settings.lastAutoRun = new Date(now - 4 * 86400 * 1000).toISOString();
	ok(plugin.autoImportDue(now) === true, 'autoImportDue true after interval elapsed');
	plugin.settings.autoImportEnabled = false;
	plugin.settings.lastAutoRun = '';

	// 7. custom template path resolution
	plugin.settings.templatePath = 'custom/tpl.md';
	await plugin.saveSettings();
	let paths = plugin.workspacePaths();
	ok(paths.templateCustom && paths.templateExists === false, 'custom template missing flagged');
	ok(paths.templateFile === path.join(vault, 'custom', 'tpl.md'), 'custom template path resolved');
	plugin.settings.templatePath = '';
	await plugin.saveSettings();

	// 8. move workspace folder (template + data move together)
	const targetName = 'Meta Export';
	const moved = await plugin.moveWorkspaceTo(targetName);
	const newRoot = path.join(vault, targetName);
	ok(moved.moved === true, 'workspace move reported moved');
	ok(!fs.existsSync(ws), 'old workspace folder removed');
	ok(fs.readFileSync(path.join(newRoot, 'template.md'), 'utf8') === custom, 'custom template moved intact');
	ok(fs.existsSync(path.join(newRoot, 'state.json')), 'state.json moved');
	ok(plugin.settings.workspaceDir === targetName, 'settings.workspaceDir updated');
	ok(plugin._data && plugin._data.workspaceDir === targetName, 'settings persisted via saveData');

	// 9. move refuses non-empty target
	const occupied = path.join(vault, 'Occupied');
	fs.mkdirSync(occupied, { recursive: true });
	fs.writeFileSync(path.join(occupied, 'keep.txt'), 'x', 'utf8');
	let refused = false;
	try {
		await plugin.moveWorkspaceTo('Occupied');
	} catch (e) {
		refused = e.code === 'exists';
	}
	ok(refused, 'move refuses to overwrite non-empty target');
	ok(plugin.settings.workspaceDir === targetName, 'settings unchanged after refused move');

	// 10. invalid workspace path rejected
	let invalid = false;
	try {
		await plugin.moveWorkspaceTo('../escape');
	} catch (e) {
		invalid = e.code === 'invalid';
	}
	ok(invalid, 'invalid workspace path rejected');

	console.log(`\nAll ${passed} checks passed.`);
}

try {
	await main();
} catch (e) {
	console.error('\nSMOKE TEST FAILED:', e && e.stack ? e.stack : e);
	process.exitCode = 1;
} finally {
	try {
		fs.rmSync(tmp, { recursive: true, force: true });
	} catch (e) {
		// ignore
	}
}
