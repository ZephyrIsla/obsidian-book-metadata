# Book Metadata

An Obsidian plugin (desktop only) that turns an ebook library into book detail notes. It reads local metadata through [Calibre](https://calibre-ebook.com/), checks and fills ISBNs, enriches entries online, and writes timestamped, reproducible outputs.

> Status: **M0 — engineering foundation**. This milestone delivers the build pipeline, bilingual UI, Calibre detection/guidance, the embedded Python kernel and the vault plugin-folder layout. Metadata parsing, ISBN flow and page generation arrive in M1–M3.

## What works in M0

- **Source build**: TypeScript + esbuild → `main.js` (`npm run build`), watch mode (`npm run dev`).
- **Bilingual UI**: English / 简体中文 (`auto` follows Obsidian's interface language). Every command, setting, notice and dialog goes through the dictionary.
- **Calibre runtime**: auto-detects `calibre-debug` (Windows / macOS / Linux, plus `PATH`), validates the minimum version, allows a custom path. When Calibre is missing, the settings page shows a card with the installer size, a download dialog (choose a destination folder, progress bar — it only saves the installer, **never installs or runs it**), a link to the official page and short install steps.
- **Embedded Python kernel**: `python/bookmeta.py` is bundled into `main.js` as text and released at runtime to `<plugin>/scripts/<sha1>/bookmeta.py`; old hash folders are cleaned up.
- **Bridge**: `child_process.execFile('calibre-debug.exe', ['-e', kernel, '--', ...args, '--out', tmp])` — no shell, UTF-8, timeout, non-zero exit and stderr normalized into errors. Python emits JSON lines (`log` / `progress` / `result`) which are streamed back to callbacks.
- **Vault plugin folder**: on first load the plugin creates `<vault>/Book Metadata/` with `template.md` (released from the bundle, never overwritten), `state.json`, `isbn_map.json`, and `reports/`, `lists/`, `tables/`. The folder can be renamed/moved from settings; template and data move together.
- **Settings**: language, Calibre path, vault plugin folder, library folders (multiple, absolute or vault-relative, recursive), output folder, template path, cover folder. Plus a one-click environment check that runs the `--hello` kernel command.

## Project layout

```
obsidian-plugin/                 # this repository (the plugin root)
├── main.js                      # build output (gitignored)
├── manifest.json
├── styles.css
├── esbuild.config.mjs           # embeds python/*.py and templates/*.md via virtual: imports
├── src/
│   ├── main.ts                  # plugin lifecycle, commands, self check
│   ├── settings-data.ts         # settings schema, defaults, path normalization
│   ├── settings-tab.ts          # settings UI
│   ├── i18n/                    # en.ts (source of truth) + zh-cn.ts
│   ├── python.ts                # release embedded Python to scripts/<hash>/
│   ├── bridge.ts                # Calibre detection + execFile wrapper + JSON-line protocol
│   ├── workspace.ts             # vault plugin folder: template release, data skeleton, move
│   ├── calibre-download.ts      # probe installer size + download (no install)
│   └── download-modal.ts        # download dialog
├── python/
│   └── bookmeta.py              # Python kernel (M0: --version / --hello)
├── templates/
│   └── template.md              # example detail-note template
└── test/
    └── smoke-test.mjs           # headless smoke test (stubs the obsidian module)
```

## Development

Requirements: Node.js 18+ (LTS recommended) and Calibre 6.0+ installed locally for the runtime tests.

```bash
npm install
npm run build      # typecheck + production bundle → main.js
npm run dev        # rebuild on change
npm run smoke      # headless smoke test against the built main.js
```

To try it in a vault, copy `main.js`, `manifest.json` and `styles.css` into `<vault>/.obsidian/plugins/book-metadata/` and enable **Book Metadata** in Obsidian's community plugins settings.

## Vault plugin folder

```
<vault>/Book Metadata/
├── template.md      # default template (custom path optional in settings)
├── state.json       # run state (M1+)
├── isbn_map.json    # filename → ISBN map (M2+)
├── reports/         # timestamped run reports, one new file per run
├── lists/           # audit / to-check lists, one new file per run
└── tables/          # timestamped comparison tables, one new file per run
```

Design rules that stay true across milestones:

- Every report / list / table is a **new timestamped file** and contains only that run's batch.
- `template.md` is released with the plugin but **never overwritten**; custom template paths are supported.
- Calibre is the only external dependency. The plugin never installs software automatically.
- All outputs stay traceable; the plugin never renames or modifies the original ebook files.

## License

MIT © 2026 ZephyrIsla
