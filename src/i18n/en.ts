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
	'settings.calibre.openSite': 'Open download page',
	'settings.calibre.sizeUnknown': 'unknown',
	'settings.calibre.installSteps':
		'1. Run the installer and keep the default options.\n2. Come back and click Detect.\n3. Installed somewhere else? Enter that folder above.',

	// ------------------------------------------------------------ settings: workspace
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
		'One folder per line. Absolute paths (even outside the vault) or vault-relative paths both work. Subfolders are scanned recursively; .obsidian and .trash are skipped.',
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
		'Book Metadata {version} (M0). Reads ebook metadata through Calibre, builds detail notes, and keeps every output timestamped and traceable. Calibre is the only external dependency.',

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
} as const;

export type MessageKey = keyof typeof en;
