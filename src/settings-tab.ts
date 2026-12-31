import { App, ButtonComponent, Notice, PluginSettingTab, Setting } from 'obsidian';
import type { TextComponent } from 'obsidian';
import type BookMetadataPlugin from './main';
import { MIN_CALIBRE_VERSION, versionAtLeast } from './bridge';
import { probeInstaller } from './calibre-download';
import { CalibreDownloadModal } from './download-modal';
import { LocalGenerateModal } from './generate-modal';
import { detectKoodoDir, koodoDirLooksValid, normalizeKoodoDir } from './koodo';
import type { LanguageSetting, MessageKey } from './i18n';
import {
	DEFAULT_FILENAME_TEMPLATE,
	DIR_MAPPINGS,
	DirMapping,
	ENRICH_FIELDS,
	ExistingStrategy,
	FLOW_MODES,
	FlowMode,
	normalizeVaultRelative,
	splitCsv,
	splitLines,
	stripQuotes,
} from './settings-data';
import { WorkspaceError } from './workspace';

function strategyKey(s: ExistingStrategy, hint = false): MessageKey {
	return ('settings.strategy.' + s + (hint ? '.hint' : '')) as MessageKey;
}

const CALIBRE_DOWNLOAD_PAGE: Record<string, string> = {
	'zh-cn': 'https://calibre-ebook.com/zh_CN/download',
	en: 'https://calibre-ebook.com/download',
};

function mbText(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes <= 0) return '';
	return (bytes / 1024 / 1024).toFixed(0);
}

export class BookMetadataSettingTab extends PluginSettingTab {
	plugin: BookMetadataPlugin;

	constructor(app: App, plugin: BookMetadataPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		containerEl.addClass('bm-settings');
		const plugin = this.plugin;
		const t = plugin.t.bind(plugin);
		const s = plugin.settings;

		// ------------------------------------------------------------ 语言
		new Setting(containerEl).setName(t('settings.language.heading')).setHeading();
		new Setting(containerEl)
			.setName(t('settings.language.name'))
			.setDesc(t('settings.language.desc'))
			.addDropdown((dd) => {
				dd.addOption('auto', t('settings.language.auto'));
				dd.addOption('zh-cn', t('settings.language.zh'));
				dd.addOption('en', t('settings.language.en'));
				dd.setValue(s.language);
				dd.onChange(async (v) => {
					s.language = v as LanguageSetting;
					await plugin.saveSettings();
					plugin.refreshLocale();
					this.display();
				});
			});

		// ------------------------------------------------------------ Calibre
		new Setting(containerEl).setName(t('settings.calibre.heading')).setHeading();
		let calibreText: TextComponent | null = null;
		let calibreStatusEl: HTMLElement | null = null;
		let calibreCardEl: HTMLElement | null = null;

		const refreshCalibre = async (): Promise<void> => {
			if (!calibreStatusEl || !calibreCardEl) return;
			calibreStatusEl.removeClass('bm-ok', 'bm-err');
			calibreStatusEl.setText(t('settings.calibre.checking'));
			const info = await plugin.bridge.findCalibre(true);
			if (!info) {
				calibreStatusEl.setText(t('settings.calibre.notFound'));
				calibreStatusEl.addClass('bm-err');
				renderDownloadCard(calibreCardEl);
				calibreCardEl.toggle(true);
				return;
			}
			if (!versionAtLeast(info.version, MIN_CALIBRE_VERSION)) {
				calibreStatusEl.setText(
					t('settings.calibre.tooOld', { version: info.version, path: info.exe, min: MIN_CALIBRE_VERSION })
				);
				calibreStatusEl.addClass('bm-err');
				renderDownloadCard(calibreCardEl);
				calibreCardEl.toggle(true);
				return;
			}
			calibreStatusEl.setText(t('settings.calibre.detected', { path: info.exe, version: info.version }));
			calibreStatusEl.addClass('bm-ok');
			calibreCardEl.toggle(false);
			calibreCardEl.empty();
		};

		const renderDownloadCard = (card: HTMLElement): void => {
			card.empty();
			card.createDiv({ cls: 'bm-card-title', text: t('settings.calibre.downloadTitle') });
			const descEl = card.createDiv({ cls: 'bm-card-desc' });
			descEl.setText(
				t('settings.calibre.downloadDesc', {
					size: t('settings.calibre.sizeUnknown'),
				})
			);
			card.createDiv({ cls: 'bm-card-desc bm-pre', text: t('settings.calibre.installSteps') });
			const actions = card.createDiv({ cls: 'bm-card-actions' });
			new ButtonComponent(actions)
				.setButtonText(t('settings.calibre.download'))
				.setCta()
				.onClick(() => new CalibreDownloadModal(plugin.app, plugin).open());
			new ButtonComponent(actions)
				.setButtonText(t('settings.calibre.openSite'))
				.onClick(() => window.open(CALIBRE_DOWNLOAD_PAGE[plugin.locale] || CALIBRE_DOWNLOAD_PAGE.en, '_blank'));
			// 后台查一下最新安装包大小，查到就把「unknown MB」换成真实数字（不阻塞卡片显示）
			probeInstaller()
				.then((info) => {
					const size = mbText(info.size);
					if (size) descEl.setText(t('settings.calibre.downloadDesc', { size }));
				})
				.catch(() => {
					// 网络不通就保持 unknown，界面上的「打开官网下载页」仍然可用
				});
		};

		new Setting(containerEl)
			.setName(t('settings.calibre.name'))
			.setDesc(t('settings.calibre.desc'))
			.addText((text) => {
				calibreText = text;
				text
					.setPlaceholder(t('settings.calibre.placeholder'))
					.setValue(s.calibrePath)
					.onChange(async (v) => {
						s.calibrePath = v.trim();
						await plugin.saveSettings();
						plugin.bridge.forgetCalibre();
						void refreshCalibre();
					});
			})
			.addButton((btn) => {
				btn.setButtonText(t('settings.detect')).onClick(() => {
					void (async () => {
						const info = await plugin.bridge.findCalibre(true);
						if (info) {
							s.calibrePath = info.exe;
							await plugin.saveSettings();
							calibreText?.setValue(info.exe);
						}
						await refreshCalibre();
					})();
				});
			})
			.addButton((btn) => {
				btn.setButtonText(t('settings.calibre.downloadSite')).onClick(() => {
					window.open(CALIBRE_DOWNLOAD_PAGE[plugin.locale] || CALIBRE_DOWNLOAD_PAGE.en, '_blank');
				});
			});

		calibreStatusEl = containerEl.createDiv({ cls: 'bm-status' });
		calibreCardEl = containerEl.createDiv({ cls: 'bm-card' });
		calibreCardEl.toggle(false);

		// 环境自检（运行 Python 内核的 hello）
		let checkEl: HTMLElement | null = null;
		new Setting(containerEl)
			.setName(t('settings.selfcheck.heading'))
			.setDesc(t('settings.selfcheck.desc'))
			.addButton((btn) => {
				btn.setButtonText(t('settings.selfcheck.button')).onClick(() => {
					void (async () => {
						if (!checkEl) return;
						checkEl.toggle(true);
						checkEl.removeClass('bm-ok', 'bm-err');
						checkEl.setText(t('settings.selfcheck.running'));
						const r = await plugin.selfCheck();
						checkEl.setText(r.text);
						checkEl.addClass(r.ok ? 'bm-ok' : 'bm-err');
						if (!r.ok) checkEl.setText(t('settings.selfcheck.fail', { msg: r.text }));
					})();
				});
			});
		checkEl = containerEl.createDiv({ cls: 'bm-pre' });
		checkEl.toggle(false);

		// ------------------------------------------------------------ Koodo Reader
		new Setting(containerEl).setName(t('settings.koodo.heading')).setHeading();
		let koodoText: TextComponent | null = null;
		const koodoStatusEl = containerEl.createDiv({ cls: 'bm-status' });
		const updateKoodoStatus = (): void => {
			const dir = normalizeKoodoDir(s.koodoDir);
			koodoStatusEl.removeClass('bm-ok', 'bm-err');
			if (!dir) {
				koodoStatusEl.setText(t('settings.koodo.notSet'));
				return;
			}
			if (koodoDirLooksValid(dir)) {
				koodoStatusEl.setText(t('settings.koodo.found', { path: dir }));
				koodoStatusEl.addClass('bm-ok');
			} else {
				koodoStatusEl.setText(t('settings.koodo.notFound'));
				koodoStatusEl.addClass('bm-err');
			}
		};
		new Setting(containerEl)
			.setName(t('settings.koodo.dir.name'))
			.setDesc(t('settings.koodo.dir.desc'))
			.addText((text) => {
				koodoText = text;
				text
					.setPlaceholder(t('settings.koodo.dir.placeholder'))
					.setValue(s.koodoDir)
					.onChange(async (v) => {
						s.koodoDir = v.trim();
						await plugin.saveSettings();
						updateKoodoStatus();
					});
			})
			.addButton((btn) => {
				btn.setButtonText(t('settings.detect')).onClick(() => {
					const found = detectKoodoDir(s.koodoDir);
					if (found) {
						s.koodoDir = found;
						koodoText?.setValue(found);
						void plugin.saveSettings();
					}
					updateKoodoStatus();
				});
			});
		containerEl.appendChild(koodoStatusEl);
		updateKoodoStatus();

		// ------------------------------------------------------------ 插件文件夹
		new Setting(containerEl).setName(t('settings.workspace.heading')).setHeading();
		let workspaceText: TextComponent | null = null;
		const workspaceStatusEl = containerEl.createDiv({ cls: 'bm-status' });
		const workspaceContentEl = containerEl.createDiv({ cls: 'bm-hint' });
		const refreshWorkspaceStatus = (): void => {
			const p = plugin.workspacePaths();
			workspaceStatusEl.setText(t('settings.workspace.current', { path: p.root }));
			workspaceContentEl.setText(t('settings.workspace.content'));
		};
		new Setting(containerEl)
			.setName(t('settings.workspace.name'))
			.setDesc(t('settings.workspace.desc'))
			.addText((text) => {
				workspaceText = text;
				text.setPlaceholder(t('settings.workspace.placeholder')).setValue(s.workspaceDir);
			})
			.addButton((btn) => {
				btn.setButtonText(t('settings.workspace.move')).onClick(() => {
					void (async () => {
						const raw = workspaceText?.getValue() || '';
						const target = normalizeVaultRelative(raw);
						if (!target) {
							new Notice(t('notice.workspace.invalid'));
							return;
						}
						if (target === plugin.settings.workspaceDir) {
							refreshWorkspaceStatus();
							return;
						}
						try {
							const r = await plugin.moveWorkspaceTo(target);
							if (r.moved) new Notice(t('notice.workspace.moved', { path: r.paths.root }));
							this.display();
						} catch (e) {
							const msg = e instanceof WorkspaceError && e.code === 'exists'
								? t('notice.workspace.exists', { path: e.message })
								: t('notice.workspace.moveFailed', { msg: (e as any)?.message || String(e) });
							new Notice(msg, 8000);
						}
					})();
				});
			});
		const wsActions = containerEl.createDiv({ cls: 'bm-card-actions' });
		new ButtonComponent(wsActions)
			.setButtonText(t('settings.workspace.open'))
			.onClick(() => void plugin.openWorkspaceFolder());
		refreshWorkspaceStatus();

		// ------------------------------------------------------------ 书库与输出
		new Setting(containerEl).setName(t('settings.paths.heading')).setHeading();
		const libStatusEl = containerEl.createDiv({ cls: 'bm-status' });
		const refreshLibraryStatus = (): void => {
			const st = plugin.libraryStatus();
			libStatusEl.removeClass('bm-ok', 'bm-err');
			if (!st.total) {
				libStatusEl.setText(t('settings.library.statusNone'));
				return;
			}
			libStatusEl.setText(
				t('settings.library.status', { valid: st.valid, total: st.total }) +
					(st.missing.length ? ` · ${t('settings.library.missing', { list: st.missing.join(', ') })}` : '')
			);
			libStatusEl.addClass(st.valid && !st.missing.length ? 'bm-ok' : st.valid ? 'bm-ok' : 'bm-err');
		};
		const libSetting = new Setting(containerEl)
			.setName(t('settings.library.name'))
			.setDesc(t('settings.library.desc'))
			.addTextArea((ta) => {
				ta.setPlaceholder(t('settings.library.placeholder'));
				ta.setValue(s.libraryDirs.join('\n'));
				ta.inputEl.rows = 4;
				ta.inputEl.addClass('bm-setting-textarea');
				ta.onChange(async (v) => {
					s.libraryDirs = splitLines(v);
					await plugin.saveSettings();
					refreshLibraryStatus();
				});
			});
		libSetting.settingEl.addClass('bm-stacked');
		refreshLibraryStatus();

		new Setting(containerEl)
			.setName(t('settings.outDir.name'))
			.setDesc(t('settings.outDir.desc'))
			.addText((text) => {
				text
					.setPlaceholder(t('settings.outDir.placeholder'))
					.setValue(s.outDir)
					.onChange(async (v) => {
						const norm = normalizeVaultRelative(v);
						if (norm) {
							s.outDir = norm;
							await plugin.saveSettings();
						}
					});
			});

		let templateStatusEl: HTMLElement | null = null;
		let templateHintEl: HTMLElement | null = null;
		const refreshTemplateStatus = (): void => {
			if (!templateStatusEl || !templateHintEl) return;
			const p = plugin.workspacePaths();
			templateHintEl.setText(t('settings.template.defaultHint', { path: p.defaultTemplate }));
			templateStatusEl.removeClass('bm-ok', 'bm-err');
			if (p.templateExists) {
				templateStatusEl.setText(t('settings.template.statusOk', { path: p.templateFile }));
				templateStatusEl.addClass('bm-ok');
			} else {
				templateStatusEl.setText(t('settings.template.statusMissing', { path: p.templateFile }));
				templateStatusEl.addClass('bm-err');
			}
		};
		new Setting(containerEl)
			.setName(t('settings.template.name'))
			.setDesc(t('settings.template.desc'))
			.addText((text) => {
				text.setValue(s.templatePath).onChange(async (v) => {
					s.templatePath = stripQuotes(v);
					await plugin.saveSettings();
					refreshTemplateStatus();
				});
			});
		templateStatusEl = containerEl.createDiv({ cls: 'bm-status' });
		templateHintEl = containerEl.createDiv({ cls: 'bm-hint' });
		refreshTemplateStatus();

		let coversHintEl: HTMLElement | null = null;
		const refreshCoversHint = (): void => {
			if (!coversHintEl) return;
			coversHintEl.setText(
				t('settings.covers.defaultHint', { path: plugin.workspacePaths().coversDir })
			);
		};
		new Setting(containerEl)
			.setName(t('settings.covers.name'))
			.setDesc(t('settings.covers.desc'))
			.addText((text) => {
				text.setValue(s.coversDir).onChange(async (v) => {
					s.coversDir = stripQuotes(v);
					await plugin.saveSettings();
					refreshCoversHint();
				});
			});
		coversHintEl = containerEl.createDiv({ cls: 'bm-hint' });
		refreshCoversHint();

		// ------------------------------------------------------------ 本地生成
		new Setting(containerEl).setName(t('settings.generate.heading')).setHeading();
		const genActions = containerEl.createDiv({ cls: 'bm-card-actions' });
		new ButtonComponent(genActions)
			.setButtonText(t('settings.generate.run'))
			.setCta()
			.onClick(() => new LocalGenerateModal(plugin.app, plugin).open());
		containerEl.createDiv({ cls: 'bm-hint', text: t('settings.generate.desc') });

		const strategyHintEl = containerEl.createDiv({ cls: 'bm-hint' });
		new Setting(containerEl)
			.setName(t('settings.strategy.name'))
			.setDesc(t('settings.strategy.desc'))
			.addDropdown((dd) => {
				for (const v of ['cover_only', 'overwrite', 'skip'] as ExistingStrategy[]) {
					dd.addOption(v, t(strategyKey(v)));
				}
				dd.setValue(s.existingStrategy);
				dd.onChange(async (v) => {
					s.existingStrategy = v as ExistingStrategy;
					await plugin.saveSettings();
					strategyHintEl.setText(t(strategyKey(s.existingStrategy, true)));
				});
			});
		strategyHintEl.setText(t(strategyKey(s.existingStrategy, true)));

		new Setting(containerEl)
			.setName(t('settings.filename.name'))
			.setDesc(t('settings.filename.desc'))
			.addText((text) => {
				text
					.setPlaceholder(t('settings.filename.placeholder'))
					.setValue(s.filenameTemplate)
					.onChange(async (v) => {
						s.filenameTemplate = v.trim() || DEFAULT_FILENAME_TEMPLATE;
						await plugin.saveSettings();
					});
			});
		new Setting(containerEl)
			.setName(t('settings.bilingual.name'))
			.setDesc(t('settings.bilingual.desc'))
			.addToggle((tg) =>
				tg.setValue(s.keepBilingualTitle).onChange(async (v) => {
					s.keepBilingualTitle = v;
					await plugin.saveSettings();
				})
			);
		new Setting(containerEl)
			.setName(t('settings.backup.name'))
			.setDesc(t('settings.backup.desc'))
			.addToggle((tg) =>
				tg.setValue(s.backupBeforeOverwrite).onChange(async (v) => {
					s.backupBeforeOverwrite = v;
					await plugin.saveSettings();
				})
			);
		new Setting(containerEl)
			.setName(t('settings.preserve.name'))
			.setDesc(t('settings.preserve.desc'))
			.addText((text) => {
				text.setValue(s.preserveFields.join(', ')).onChange(async (v) => {
					s.preserveFields = splitCsv(v);
					await plugin.saveSettings();
				});
			});
		new Setting(containerEl)
			.setName(t('settings.recursive.name'))
			.setDesc(t('settings.recursive.desc'))
			.addToggle((tg) =>
				tg.setValue(s.recursive).onChange(async (v) => {
					s.recursive = v;
					await plugin.saveSettings();
				})
			);
		const exclSetting = new Setting(containerEl)
			.setName(t('settings.exclude.name'))
			.setDesc(t('settings.exclude.desc'))
			.addTextArea((ta) => {
				ta.setPlaceholder(t('settings.exclude.placeholder'));
				ta.setValue(s.excludeDirs.join('\n'));
				ta.inputEl.rows = 4;
				ta.inputEl.addClass('bm-setting-textarea');
				ta.onChange(async (v) => {
					s.excludeDirs = splitLines(v);
					await plugin.saveSettings();
				});
			});
		exclSetting.settingEl.addClass('bm-stacked');

		// ------------------------------------------------------------ ISBN 体检（M2a）
		new Setting(containerEl).setName(t('settings.isbn.heading')).setHeading();
		const isbnActions = containerEl.createDiv({ cls: 'bm-card-actions' });
		new ButtonComponent(isbnActions)
			.setButtonText(t('settings.isbn.run'))
			.setCta()
			.onClick(() => {
				void plugin.runAuditIsbn();
			});
		new ButtonComponent(isbnActions)
			.setButtonText(t('settings.isbn.openLists'))
			.onClick(() => {
				void plugin.openListsFolder();
			});
		containerEl.createDiv({ cls: 'bm-hint', text: t('settings.isbn.desc') });

		// ------------------------------------------------------------ 联网补全（M3）
		new Setting(containerEl).setName(t('settings.enrich.heading')).setHeading();
		containerEl.createDiv({ cls: 'bm-hint', text: t('settings.enrich.desc') });
		new Setting(containerEl)
			.setName(t('settings.enrich.enabled.name'))
			.setDesc(t('settings.enrich.enabled.desc'))
			.addToggle((tg) =>
				tg.setValue(s.enrichEnabled).onChange(async (v) => {
					s.enrichEnabled = v;
					await plugin.saveSettings();
				})
			);
		containerEl.createDiv({ cls: 'bm-field-label', text: t('settings.enrich.fields.name') });
		for (const f of ENRICH_FIELDS) {
			new Setting(containerEl)
				.setName(t(('settings.enrich.field.' + f) as MessageKey))
				.addToggle((tg) =>
					tg.setValue(!!s.enrichFields[f]).onChange(async (v) => {
						s.enrichFields = { ...s.enrichFields, [f]: v };
						await plugin.saveSettings();
					})
				);
		}
		new Setting(containerEl)
			.setName(t('settings.enrich.fillOnly.name'))
			.setDesc(t('settings.enrich.fillOnly.desc'))
			.addToggle((tg) =>
				tg.setValue(s.enrichFillOnlyEmpty).onChange(async (v) => {
					s.enrichFillOnlyEmpty = v;
					await plugin.saveSettings();
				})
			);
		new Setting(containerEl)
			.setName(t('settings.enrich.overwrite.name'))
			.setDesc(t('settings.enrich.overwrite.desc'))
			.addText((text) => {
				text.setValue(s.enrichOverwriteFields.join(', ')).onChange(async (v) => {
					s.enrichOverwriteFields = splitCsv(v);
					await plugin.saveSettings();
				});
			});

		// ------------------------------------------------------------ 批量工作流（M4）
		new Setting(containerEl).setName(t('settings.workflow.heading')).setHeading();
		const flowHintEl = containerEl.createDiv({ cls: 'bm-hint' });
		new Setting(containerEl)
			.setName(t('settings.workflow.flow.name'))
			.setDesc(t('settings.workflow.flow.desc'))
			.addDropdown((dd) => {
				for (const f of FLOW_MODES) dd.addOption(f, t(('settings.workflow.flow.' + f) as MessageKey));
				dd.setValue(s.flow);
				dd.onChange(async (v) => {
					s.flow = v as FlowMode;
					await plugin.saveSettings();
					flowHintEl.setText(t(('settings.workflow.flow.' + s.flow + '.hint') as MessageKey));
				});
			});
		flowHintEl.setText(t(('settings.workflow.flow.' + s.flow + '.hint') as MessageKey));

		const dirHintEl = containerEl.createDiv({ cls: 'bm-hint' });
		new Setting(containerEl)
			.setName(t('settings.workflow.dirmap.name'))
			.setDesc(t('settings.workflow.dirmap.desc'))
			.addDropdown((dd) => {
				for (const d of DIR_MAPPINGS) dd.addOption(d, t(('settings.workflow.dirmap.' + d) as MessageKey));
				dd.setValue(s.dirMapping);
				dd.onChange(async (v) => {
					s.dirMapping = v as DirMapping;
					await plugin.saveSettings();
					dirHintEl.setText(t(('settings.workflow.dirmap.' + s.dirMapping + '.hint') as MessageKey));
				});
			});
		dirHintEl.setText(t(('settings.workflow.dirmap.' + s.dirMapping + '.hint') as MessageKey));
		const workflowActions = containerEl.createDiv({ cls: 'bm-card-actions' });
		new ButtonComponent(workflowActions)
			.setButtonText(t('cmd.openSearchPanel'))
			.onClick(() => void plugin.openSearchPanel());

		// ------------------------------------------------------------ 定时自动导入（M4）
		new Setting(containerEl).setName(t('settings.auto.heading')).setHeading();
		new Setting(containerEl)
			.setName(t('settings.auto.enabled.name'))
			.setDesc(t('settings.auto.enabled.desc'))
			.addToggle((tg) =>
				tg.setValue(s.autoImportEnabled).onChange(async (v) => {
					s.autoImportEnabled = v;
					await plugin.saveSettings();
				})
			);

		const PRESETS = [1, 3, 7, 30];
		let customMode = !PRESETS.includes(s.autoImportDays);
		let customDays = customMode ? s.autoImportDays : 7;
		let daysText: TextComponent | null = null;
		const syncDaysInput = (): void => {
			if (!daysText) return;
			daysText.inputEl.style.display = customMode ? '' : 'none';
			if (customMode) daysText.setValue(String(customDays));
		};
		new Setting(containerEl)
			.setName(t('settings.auto.days.name'))
			.setDesc(t('settings.auto.days.desc'))
			.addDropdown((dd) => {
				for (const d of PRESETS) dd.addOption(String(d), t(('settings.auto.days.' + d) as MessageKey));
				dd.addOption('custom', t('settings.auto.days.custom'));
				dd.setValue(customMode ? 'custom' : String(s.autoImportDays));
				dd.onChange(async (v) => {
					customMode = v === 'custom';
					s.autoImportDays = customMode ? customDays : parseInt(v, 10) || 7;
					await plugin.saveSettings();
					syncDaysInput();
				});
			})
			.addText((text) => {
				daysText = text;
				text.inputEl.type = 'number';
				text.inputEl.min = '1';
				text.inputEl.addClass('bm-run-limit');
				text.setPlaceholder(t('settings.auto.custom.ph'));
				text.onChange(async (v) => {
					const n = Math.floor(Number(v));
					if (!Number.isFinite(n) || n < 1) return;
					customDays = Math.min(n, 365);
					if (customMode) {
						s.autoImportDays = customDays;
						await plugin.saveSettings();
					}
				});
			});
		syncDaysInput();

		const autoStatusEl = containerEl.createDiv({ cls: 'bm-status' });
		const autoActions = containerEl.createDiv({ cls: 'bm-card-actions' });
		let runNowBtn: ButtonComponent | null = null;
		const refreshAutoStatus = (): void => {
			const ms = Date.parse(s.lastAutoRun || '');
			if (Number.isFinite(ms)) {
				autoStatusEl.setText(t('settings.auto.last', { time: new Date(ms).toLocaleString() }));
			} else {
				autoStatusEl.setText(t('settings.auto.never'));
			}
			runNowBtn?.setDisabled(!!plugin.taskRunner?.state.running);
		};
		runNowBtn = new ButtonComponent(autoActions)
			.setButtonText(t('settings.auto.runNow'))
			.setCta()
			.onClick(() => {
				void (async () => {
					refreshAutoStatus();
					await plugin.runAutoImport(false);
					refreshAutoStatus();
				})();
			});
		refreshAutoStatus();

		// ------------------------------------------------------------ 关于
		new Setting(containerEl).setName(t('settings.about.heading')).setHeading();
		const aboutEl = containerEl.createDiv({ cls: 'bm-hint' });
		aboutEl.setText(t('settings.about.text', { version: plugin.manifest.version }));

		// 首次显示后异步刷新 Calibre 状态与下载卡片
		void refreshCalibre();
	}
}
