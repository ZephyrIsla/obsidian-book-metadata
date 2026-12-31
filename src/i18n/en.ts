/**
 * English messages (source of truth for keys).
 * zh-cn.ts is typed against keyof typeof en, so adding a key here makes the
 * compiler complain until it is translated.
 */
export const en = {
	// ------------------------------------------------------------ commands / ribbon
	'cmd.selfCheck': 'Run environment check',
	'cmd.openWorkspace': 'Open plugin folder',
	'ribbon.openSettings': 'Book Metadata settings',

	// ------------------------------------------------------------ notices
	'notice.selfCheck.running': 'Checking environment…',
	'notice.selfCheck.ok':
		'Calibre {calibre} · Python {python} · kernel v{version}\nHello: {message}\nPlugin folder: {workspace}',
	'notice.selfCheck.failed': 'Environment check failed: {msg}',
	'notice.workspace.moved': 'Plugin folder moved to {path}',
	'notice.workspace.moveFailed': 'Could not move the plugin folder: {msg}',
	'notice.workspace.openedFailed': 'Could not open the folder: {path}',
	'notice.workspace.invalid': 'Use a relative path inside the vault (no leading slash, no ..).',
	'notice.workspace.exists':
		'Target folder already exists and is not empty: {path}. Choose another name or remove it first.',

	// ------------------------------------------------------------ errors
	'err.calibreNotFound':
		'Calibre not found (need {min} or newer). Install Calibre or set its path in settings.',
	'err.calibreTooOld': 'Calibre {version} is older than the required {min}. Please update Calibre.',
	'err.timeout': 'The Python kernel timed out.',
	'err.bridge': 'Python kernel error: {msg}',
	'err.unknown': 'Unknown error: {msg}',

	// ------------------------------------------------------------ settings: language
	'settings.language.heading': 'Language',
	'settings.language.name': 'Interface language',
	'settings.language.desc':
		"Auto follows Obsidian's interface language. Command names in the command palette refresh after the plugin is reloaded.",
	'settings.language.auto': 'Auto (follow Obsidian)',
	'settings.language.zh': '简体中文',
	'settings.language.en': 'English',

	// ------------------------------------------------------------ settings: calibre
	'settings.calibre.heading': 'Calibre runtime',
	'settings.calibre.name': 'Calibre path',
	'settings.calibre.desc':
		"Book Metadata runs its Python kernel inside Calibre and uses Calibre's tools to read ebook metadata and covers. Leave empty to auto-detect.",
	'settings.calibre.placeholder': 'Auto-detect (e.g. C:\\Program Files\\Calibre2\\calibre-debug.exe)',
	'settings.detect': 'Detect',
	'settings.calibre.checking': 'Checking…',
	'settings.calibre.detected': 'Found: {path} (calibre {version})',
	'settings.calibre.notFound': 'Not found. Install Calibre, or enter its path above.',
	'settings.calibre.tooOld': 'Found {version} at {path}, but {min} or newer is required.',
	'settings.calibre.downloadTitle': 'Calibre is required',
	'settings.calibre.downloadDesc':
		'Calibre is free and open source. The installer is about {size} MB. Install it yourself — nothing is installed automatically — then click Detect.',
	'settings.calibre.download': 'Download installer…',
	'settings.calibre.downloadSite': 'Download Calibre',
	'settings.calibre.openSite': 'Open download page',
	'settings.calibre.sizeUnknown': 'unknown',
	'settings.calibre.installSteps':
		'1. Run the installer and keep the default options.\n2. Come back and click Detect.\n3. Installed somewhere else? Enter that folder above.',

	// ------------------------------------------------------------ settings: workspace
	'settings.koodo.heading': 'Koodo Reader',
	'settings.koodo.dir.name': 'Koodo data folder',
	'settings.koodo.dir.desc':
		'The folder containing config/, book/ and cover/ (not the config folder itself). Opened read-only; works while Koodo is running. Leave empty to skip Koodo: the bookshelves / status / reading_progress / koodo placeholders will be empty.',
	'settings.koodo.dir.placeholder': 'e.g. F:////MINE////Koodo Reader',
	'settings.koodo.found': 'Data OK: {path}',
	'settings.koodo.notFound': 'config/books.db not found under this folder.',
	'settings.koodo.notSet': 'Not set: bookshelves / status / reading_progress / koodo placeholders will be empty.',

	'settings.workspace.heading': 'Plugin folder & data',
	'settings.workspace.name': 'Plugin folder (inside the vault)',
	'settings.workspace.desc':
		'All plugin data lives here: template.md, state.json, isbn_map.json, and the reports / lists / tables folders. Changing this moves the whole folder; template and data follow automatically.',
	'settings.workspace.placeholder': 'Book Metadata',
	'settings.workspace.move': 'Move folder',
	'settings.workspace.current': 'Current location: {path}',
	'settings.workspace.open': 'Open folder',
	'settings.workspace.content':
		'Contains: template.md · state.json · isbn_map.json · reports/ · lists/ · tables/',
	'settings.workspace.invalid': 'Use a relative path inside the vault (no leading slash, no ..).',
	'settings.workspace.exists':
		'Target folder already exists and is not empty: {path}. Choose another name or remove it first.',

	// ------------------------------------------------------------ settings: paths
	'settings.paths.heading': 'Book library & output',
	'settings.library.name': 'Library folders',
	'settings.library.desc':
		'One folder per line. Absolute paths (even outside the vault) or vault-relative paths both work. Subfolders are scanned recursively; hidden folders (the vault config dir, trash) are skipped.',
	'settings.library.placeholder': 'F:\\Books\nor Books/Inbox',
	'settings.library.status': '{valid} of {total} folders exist',
	'settings.library.statusNone':
		'No library folder yet. Add one so the plugin knows where to find ebooks.',
	'settings.library.missing': 'Missing: {list}',
	'settings.outDir.name': 'Output folder for detail notes',
	'settings.outDir.desc':
		'Vault-relative folder where generated book detail notes are written. Leave empty to use "Book Details".',
	'settings.outDir.placeholder': 'Book Details',
	'settings.template.name': 'Template file',
	'settings.template.desc':
		'Vault-relative or absolute path. Leave empty to use the default template in the plugin folder (template.md), which is released automatically and never overwritten.',
	'settings.template.statusOk': 'Using: {path}',
	'settings.template.statusMissing': 'Template not found: {path} (falls back to the default)',
	'settings.template.defaultHint': 'Default: {path}',
	'settings.covers.name': 'Cover folder',
	'settings.covers.desc':
		'Where generated cover images are saved. Vault-relative or absolute. Leave empty to use book_covers inside the plugin folder.',
	'settings.covers.defaultHint': 'Default: {path}',

	// ------------------------------------------------------------ settings: self check
	'settings.selfcheck.heading': 'Environment check',
	'settings.selfcheck.desc':
		'Detects Calibre, releases the Python kernel, runs a hello command and checks the plugin folder.',
	'settings.selfcheck.button': 'Run check',
	'settings.selfcheck.running': 'Running…',
	'settings.selfcheck.fail': 'Failed: {msg}',

	// ------------------------------------------------------------ settings: about
	'settings.about.heading': 'About',
	'settings.about.text':
		'Book Metadata {version}. Reads ebook metadata through Calibre, audits ISBNs, enriches online and builds detail notes; every output is timestamped and traceable. Calibre is the only external dependency.',

	// ------------------------------------------------------------ download modal
	'download.title': 'Download Calibre installer',
	'download.desc':
		'The installer is saved to the folder below. Nothing is installed or run automatically.',
	'download.folder': 'Save to folder',
	'download.defaultHint': 'Default downloads folder: {path}',
	'download.probing': 'Looking up the latest installer…',
	'download.info': 'File: {name} · {size} MB',
	'download.probeFailed':
		'Could not reach the download server ({msg}). You can still open the download page in your browser.',
	'download.download': 'Download',
	'download.cancel': 'Cancel',
	'download.starting': 'Starting download…',
	'download.progress': 'Downloading {name}: {percent}% ({done} / {total} MB)',
	'download.done': 'Saved to {path}. Run the installer yourself; the plugin will not run it.',
	'download.failed': 'Download failed: {msg}',
	'download.openSite': 'Open download page',
	'download.close': 'Close',
	'download.linuxOnly':
		'Automatic download is only available on Windows and macOS. Please use the download page.',
	'download.badFolder': 'Folder does not exist or is not writable: {path}',

	// ------------------------------------------------------------ M1: local generation
	'cmd.generateLocal': 'Generate local detail notes (current settings)',
	'cmd.openGenerate': 'Generate detail notes… (choose options)',
	'notice.generate.running': 'Generating local detail notes…',
	'notice.generate.busy': 'A generation task is already running.',
	'notice.generate.done':
		'Done: new {new}, rewritten {rewrite}, cover added {cover}, skipped {skipped}, failed {failed}. Report: {report}',
	'notice.generate.noFiles': 'No ebooks found. Check the library folders setting.',
	'notice.generate.cancelled': 'Generation stopped (cards already written are kept).',
	'err.cancelled': 'Cancelled.',

	// ------------------------------------------------------------ M2a: metadata ISBN audit (offline)
	'cmd.auditIsbn': 'Audit metadata ISBNs (offline)',
	'notice.audit.running': 'Auditing metadata ISBNs…',
	'notice.audit.busy': 'A task is already running.',
	'notice.audit.noFiles': 'No ebooks found to audit. Check the library folders setting.',
	'notice.audit.done':
		'Audit done: {files} files, {withIsbn} with ISBN. Written to isbn_map {written}, already in map {inMap}, map wins {mapFix}; suspect {suspect}, sets {sets}, disabled untouched {disabled}. The list has been opened.',
	// ------------------------------------------------------------ M2b: search panel (online)
	'cmd.openSearchPanel': 'Open task panel',
	'search.title': 'Task panel',
	'search.desc':
		'Pick a flow and a scope, then run from audit to generation in one go. The full flow pauses after search so you can review the comparison table.',
	'search.scope.name': 'Scope',
	'search.scope.all': 'Whole library',
	'search.scope.folder': 'Folder',
	'search.scope.recent': 'Recent N days',
	'search.scope.files': 'File names / keywords',
	'search.scope.list': 'List file',
	'search.scope.folder.ph': 'Folder path (absolute or vault-relative)',
	'search.scope.recent.ph': 'Days, e.g. 7',
	'search.scope.files.ph': 'One file name or keyword per line',
	'search.scope.list.ph': 'Empty = lists/_latest.txt',
	'search.lang.name': 'Language',
	'search.lang.zh': 'Chinese books only',
	'search.lang.en': 'English books only',
	'search.lang.all': 'All',
	'search.opt.fallback': 'Fall back to main-site book search when suggestions fail',
	'search.opt.redo': 'Include already judged books (retry not-found / low confidence)',
	'search.opt.trustMeta': 'Trust metadata ISBN (skip search and confidence, look it up directly)',
	'search.btn.audit': 'Audit (offline)',
	'search.btn.run': 'Search (online)',
	'search.btn.stop': 'Stop',
	'search.btn.openTable': 'Open comparison table',
	'search.btn.openLists': 'Open lists folder',
	'search.status.idle': 'Idle',
	'search.status.auditing': 'Auditing…',
	'search.status.searching': 'Searching…',
	'search.status.stopping': 'Stopping…',
	'search.status.done': 'Done: {done} books (high {high}, mid {mid}, low {low}, not found {none})',
	'search.status.blocked': 'Douban rejected the requests (rate limit / captcha); stopped. Finished results are saved.',
	'search.status.noTodo': 'No books in scope need a search.',
	'search.summary.line': 'Scanned {total} → to search {todo} (already in map {skipped}, other language {lang})',
	'search.log.title': 'Log',
	'search.log.empty': '(not run yet)',
	'search.noLeaf': 'Cannot open the sidebar panel (no right sidebar available).',
	'notice.search.busy': 'A task is already running.',

	// ------------------------------------------------------------ M3: online enrichment
	'settings.enrich.heading': 'Online enrichment (Douban by ISBN while generating)',
	'settings.enrich.desc':
		'While generating cards, books with a valid ISBN in isbn_map are looked up on Douban by ISBN; books without one are skipped (no title search).',
	'settings.enrich.enabled.name': 'Enable online enrichment',
	'settings.enrich.enabled.desc': 'Off = local metadata only, no network.',
	'settings.enrich.fields.name': 'Fields to fill from Douban (one switch each)',
	'settings.enrich.field.authors': 'Authors',
	'settings.enrich.field.translators': 'Translators',
	'settings.enrich.field.publisher': 'Publisher',
	'settings.enrich.field.year': 'Year',
	'settings.enrich.field.original_title': 'Original title',
	'settings.enrich.field.series': 'Series',
	'settings.enrich.field.author_bio': 'Author bio',
	'settings.enrich.field.description': 'Description (off by default: prefer the book embedded one)',
	'settings.enrich.field.rating': 'Rating (not in the default template; placeholder {{y.rating}})',
	'settings.enrich.field.cover': 'Cover (only when the book has no embedded cover)',
	'settings.enrich.fillOnly.name': 'Only fill empty fields',
	'settings.enrich.fillOnly.desc':
		'On: keep existing local values (except fields listed under "force overwrite"); Off: Douban values always replace local ones.',
	'settings.enrich.overwrite.name': 'Fields to force overwrite',
	'settings.enrich.overwrite.desc':
		'Comma separated; these fields are replaced by Douban values even when a local value exists. Default: authors, translators, publisher, year, original_title, series, author_bio. Add description to let Douban overwrite the description.',

	'settings.isbn.heading': 'ISBN audit & map',
	'settings.isbn.desc':
		'Offline check of metadata ISBNs: valid ones (checksum, Chinese registration group) are written into isbn_map; bad checksums, Chinese books with foreign ISBNs and box sets are listed separately. Card generation reads ISBN from isbn_map only.',
	'settings.isbn.run': 'Audit metadata ISBNs (offline)',
	'settings.isbn.openLists': 'Open lists folder',

	'settings.generate.heading': 'Local generation (offline)',
	'settings.generate.desc':
		'Scan the library, read metadata and covers through Calibre, and write detail notes from the template. No network access in this mode.',
	'settings.generate.run': 'Generate local detail notes…',

	'settings.strategy.name': 'Existing cards',
	'settings.strategy.desc': 'What to do when a detail note already exists:',
	'settings.strategy.cover_only': 'Add cover only (recommended first run)',
	'settings.strategy.cover_only.hint':
		'Card without a cover → add the cover field; card with a cover → skip.',
	'settings.strategy.overwrite': 'Rewrite from template',
	'settings.strategy.overwrite.hint':
		'Rewrite existing cards from the template (keeps preserved fields and hand-written body lines; can back up first).',
	'settings.strategy.skip': 'Skip existing cards',
	'settings.strategy.skip.hint': 'Leave existing cards untouched; only create cards for new books.',

	'settings.filename.name': 'Filename template',
	'settings.filename.desc':
		'Placeholders: {title} {author} {year} {format}. ".md" is added automatically and illegal characters are cleaned. Default: {title}({author}).',
	'settings.filename.placeholder': '{title}({author})',
	'settings.bilingual.name': 'Keep bilingual title (original title)',
	'settings.bilingual.desc':
		'On: keep "中文 = English" as is. Off: keep only the Chinese half.',
	'settings.backup.name': 'Back up old cards before overwriting',
	'settings.backup.desc': 'Saves the old note as "xxx.md.bak-<timestamp>" before rewriting.',
	'settings.preserve.name': 'Fields preserved verbatim on rewrite',
	'settings.preserve.desc':
		'Comma separated, e.g. book_begin, book_end. When the old card has a value, its raw block is copied over. Fields filled automatically by the template or Koodo should not be listed here.',
	'settings.recursive.name': 'Scan subfolders recursively',
	'settings.recursive.desc': 'Off: only look at the top level of each library folder.',
	'settings.exclude.name': 'Excluded folders',
	'settings.exclude.desc':
		'One folder name per line (names, not paths). Folders with these names are skipped while scanning.',
	'settings.exclude.placeholder': '@eaDir\ntemp',

	'generate.title': 'Generate local detail notes (offline)',
	'generate.info.library': 'Library folders: {valid} of {total} exist',
	'generate.info.none': 'No usable library folder yet. Add one in settings first.',
	'generate.info.out': 'Output: {path}',
	'generate.info.template': 'Template: {path}',
	'generate.info.templateMissing': 'Template not found: {path}',
	'generate.info.covers': 'Covers: {path}',
	'generate.strategy': 'Existing cards',
	'generate.limit': 'Limit (0 = all)',
	'generate.limit.placeholder': '0',
	'generate.start': 'Start',
	'generate.stop': 'Stop',
	'generate.close': 'Close',
	'generate.openSettings': 'Open settings',
	'generate.openReports': 'Open reports folder',
	'generate.running': 'Generating…',
	'generate.progress': '{current} / {total} · {name}',
	'generate.started': 'Started: {total} books',
	'generate.stopping': 'Stopping…',
	'generate.stopped': 'Stopped (cards already written are kept; the report may be incomplete).',
	'generate.finished':
		'Done: new {new}, rewritten {rewrite}, cover added {cover}, skipped {skipped}, failed {failed}, no ISBN {noIsbn}',
	'generate.report': 'Report: {path}',
	'generate.noFiles': 'No ebooks found.',
	'generate.logEmpty': '(log will appear here)',
	'generate.failed': 'Generation failed: {msg}',
	'generate.busy': 'A generation task is already running.',

	// ------------------------------------------------------------ M4: batch workflow / task panel
	'cmd.runTrustFlow': 'Run trust-metadata flow (trust ISBN → title search for missing → generate)',
	'notice.auto.running': 'Running auto import (trust-metadata flow)…',
	'notice.auto.done':
		'Auto import done: new {new}, rewritten {rewrite}, cover added {cover}, skipped {skipped}, failed {failed}. Report: {report}',
	'notice.auto.donePlain': 'Auto import done.',
	'notice.auto.failed': 'Auto import failed: {msg}',

	'settings.workflow.heading': 'Batch workflow',
	'settings.workflow.flow.name': 'Default flow',
	'settings.workflow.flow.desc': 'Initial choice in the task panel; the panel can still change it per run.',
	'settings.workflow.flow.full': 'Full flow (audit → search → review → generate)',
	'settings.workflow.flow.full.hint':
		'Audit ISBNs offline → search Douban for pending books → pause so you can review the comparison table → generate cards.',
	'settings.workflow.flow.local': 'Local metadata only (offline)',
	'settings.workflow.flow.local.hint': 'No audit, no search, no online enrichment; generate from local metadata only.',
	'settings.workflow.flow.trust': 'Trust metadata (ISBN if present; title + author search when missing)',
	'settings.workflow.flow.trust.hint':
		'Metadata ISBNs go straight into isbn_map without checksum checks; books without one are searched by title + author; then cards are generated directly. Scheduled auto import also uses this flow.',
	'settings.workflow.dirmap.name': 'Folder mapping',
	'settings.workflow.dirmap.desc': 'How generated cards are placed under the output folder.',
	'settings.workflow.dirmap.flat': 'Flat (one folder)',
	'settings.workflow.dirmap.flat.hint': 'All cards directly under the output folder.',
	'settings.workflow.dirmap.mirror': 'Mirror library folders',
	'settings.workflow.dirmap.mirror.hint':
		'Recreate each library folder structure under the output folder and put cards there.',
	'settings.workflow.dirmap.koodo_shelf': 'Follow Koodo shelves',
	'settings.workflow.dirmap.koodo_shelf.hint':
		'One subfolder per Koodo shelf (first shelf of the book); unmatched books go to the output folder root.',
	'settings.workflow.dirmap.ask': 'Ask every time',
	'settings.workflow.dirmap.ask.hint':
		'Ask which mapping to use each time a run starts in the panel. Scheduled auto import falls back to flat.',

	'settings.auto.heading': 'Scheduled auto import',
	'settings.auto.enabled.name': 'Enable scheduled auto import',
	'settings.auto.enabled.desc':
		'Runs the trust-metadata flow in the background (metadata ISBN first; title + author search when missing; then generate). Cards follow the folder mapping above.',
	'settings.auto.days.name': 'Interval',
	'settings.auto.days.desc': 'Only the trust-metadata flow runs on schedule.',
	'settings.auto.days.1': 'Every day',
	'settings.auto.days.3': 'Every 3 days',
	'settings.auto.days.7': 'Every 7 days',
	'settings.auto.days.30': 'Every 30 days',
	'settings.auto.days.custom': 'Custom',
	'settings.auto.custom.ph': 'Days',
	'settings.auto.last': 'Last auto run: {time}',
	'settings.auto.never': 'Last auto run: never',
	'settings.auto.runNow': 'Run once now (trust-metadata flow)',

	'task.title': 'Task panel',
	'task.flow.name': 'Flow',
	'task.flow.full': 'Full flow (audit → review → search → generate)',
	'task.flow.local': 'Local metadata only (offline)',
	'task.flow.trust': 'Trust metadata (ISBN first; title + author when missing)',
	'task.flow.full.hint': 'Audit offline → search online → pause for review → generate.',
	'task.flow.local.hint': 'No audit, no search, no online enrichment.',
	'task.flow.trust.hint':
		'Metadata ISBNs are trusted as-is; books without one are searched by title + author; then generate directly.',
	'task.dirmap.name': 'Folder mapping',
	'task.dirmap.flat': 'Flat (output folder)',
	'task.dirmap.mirror': 'Mirror library folders',
	'task.dirmap.koodo_shelf': 'Follow Koodo shelves',
	'task.dirmap.ask': 'Ask every time',
	'task.btn.start': 'Start',
	'task.btn.resume': 'Continue to generate',
	'task.btn.stop': 'Stop',
	'task.btn.minimize': 'Minimize',
	'task.btn.expand': 'Expand',
	'task.btn.openLog': 'Open task log',
	'task.btn.openTable': 'Open comparison table',
	'task.btn.openReport': 'Open report',
	'task.btn.auditOnly': 'Audit only (offline)',
	'task.btn.searchOnly': 'Search only (online)',
	'task.phase.idle': 'Idle',
	'task.phase.audit': 'Auditing',
	'task.phase.search': 'Searching',
	'task.phase.review': 'Waiting for review',
	'task.phase.generate': 'Generating',
	'task.phase.done': 'Done',
	'task.phase.cancelled': 'Stopped',
	'task.phase.error': 'Error',
	'task.progress.overall': '{phase} · {pct}%',
	'task.progress.current': '{current}/{total} · {name}',
	'task.status.review':
		'Search finished and the comparison table is ready. Review it, then click Continue to generate; Stop cancels this run.',
	'task.status.reviewBlocked':
		'Douban rejected the search requests, so this round stopped early. Click Continue to generate (confirmed ISBNs are still used), or Stop to cancel.',
	'task.status.auto': '(scheduled auto import)',
	'task.log.title': 'Task log',
	'task.log.empty': '(not run yet)',
	'task.log.auto': 'Triggered by scheduled auto import',
	'task.log.start': 'Flow: {flow}; folder mapping: {dir}; scope: {scope}',
	'task.log.stopping': 'Stopping…',
	'task.log.review': 'Search finished. Waiting for review: click Continue to generate, or Stop to cancel.',
	'task.log.resume': 'Review done, generating…',
	'task.log.cancelled': 'Task stopped (cards already written are kept).',
	'task.log.error': 'Task failed: {msg}',
	'task.log.done': 'Task finished.',
	'task.log.auditDone':
		'Audit done: {files} files, {withIsbn} with ISBN; written to map {written}, already in map {inMap}, suspect {suspect}, placeholders {placeholders}.',
	'task.log.searchDone': 'Search done: {done} books (high {high}, mid {mid}, low {low}, not found {none}).',
	'task.log.generateDone':
		'Generation done: {total} books; new {new}, rewritten {rewrite}, cover added {cover}, skipped {skipped}, failed {failed}.',
	'task.head.audit': 'Audit only (offline)',
	'task.head.search': 'Search only (online)',
	'task.head.local': 'Local metadata generation',
	'task.head.full': 'Full flow',
	'task.head.trust': 'Trust-metadata flow',
	'dirmapAsk.title': 'Choose folder mapping',
	'dirmapAsk.desc': 'Where should the cards of this run go?',
	'dirmapAsk.cancel': 'Cancel',
} as const;

export type MessageKey = keyof typeof en;
