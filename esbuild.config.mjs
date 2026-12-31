import esbuild from 'esbuild';
import process from 'process';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { builtinModules } from 'node:module';

const root = path.dirname(fileURLToPath(import.meta.url));
const prod = process.argv[2] === 'production';

/**
 * 把 Python 内核（python/*.py）和示例模板（templates/template.md）当成文本打进 main.js。
 * Obsidian 社区市场只分发 main.js / manifest.json / styles.css，带不了 .py / .md，
 * 所以运行时由 src/python.ts 按内容 hash 释放到插件目录 scripts/<hash>/，
 * 模板由 src/workspace.ts 释放到 <vault>/<插件文件夹>/template.md（已存在就不覆盖）。
 */
const embedPlugin = {
	name: 'bm-embed',
	setup(build) {
		build.onResolve({ filter: /^virtual:(python|template):/ }, (args) => {
			if (args.path.startsWith('virtual:template:')) {
				const name = args.path.slice('virtual:template:'.length);
				return { path: path.join(root, 'templates', name), namespace: 'bm-embed' };
			}
			const name = args.path.slice('virtual:python:'.length);
			return { path: path.join(root, 'python', name), namespace: 'bm-embed' };
		});
		build.onLoad({ filter: /.*/, namespace: 'bm-embed' }, (args) => {
			const src = fs.readFileSync(args.path, 'utf8');
			return {
				contents: `export default ${JSON.stringify(src)};`,
				loader: 'js',
				watchFiles: [args.path],
			};
		});
	},
};

/** @type {import('esbuild').BuildOptions} */
const options = {
	absWorkingDir: root,
	entryPoints: ['src/main.ts'],
	bundle: true,
	external: [
		'obsidian',
		'electron',
		'@codemirror/*',
		'@lezer/*',
		...builtinModules,
		...builtinModules.map((m) => `node:${m}`),
	],
	plugins: [embedPlugin],
	format: 'cjs',
	target: 'es2018',
	logLevel: 'info',
	sourcemap: prod ? false : 'inline',
	treeShaking: true,
	minify: prod,
	outfile: 'main.js',
};

if (prod) {
	await esbuild.build(options);
} else {
	const ctx = await esbuild.context(options);
	await ctx.watch();
}
