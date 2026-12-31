import { App, Modal } from 'obsidian';
import type BookMetadataPlugin from './main';
import { DIR_MAPPINGS, type DirMapping } from './settings-data';
import type { MessageKey } from './i18n';

/**
 * 「每次选择」目录映射（M4）：面板里点开始时弹窗问这次卡片怎么放文件夹。
 * 选完回调映射名；直接关掉回调 null（取消本次运行）。
 */
export class DirMappingModal extends Modal {
	private picked = false;

	constructor(
		app: App,
		private plugin: BookMetadataPlugin,
		private onPick: (m: DirMapping | null) => void
	) {
		super(app);
	}

	private t(key: MessageKey): string {
		return this.plugin.t(key);
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('bm-dirmap-modal');
		this.titleEl.setText(this.t('dirmapAsk.title'));
		contentEl.createDiv({ cls: 'bm-hint', text: this.t('dirmapAsk.desc') });
		for (const m of DIR_MAPPINGS) {
			if (m === 'ask') continue;
			const row = contentEl.createDiv({ cls: 'bm-dirmap-row' });
			const btn = row.createEl('button', { text: this.t(('task.dirmap.' + m) as MessageKey), cls: 'mod-cta' });
			btn.addEventListener('click', () => {
				this.picked = true;
				this.close();
				this.onPick(m);
			});
			row.createDiv({
				cls: 'bm-hint',
				text: this.t(('settings.workflow.dirmap.' + m + '.hint') as MessageKey),
			});
		}
		const actions = contentEl.createDiv({ cls: 'bm-modal-actions' });
		const cancel = actions.createEl('button', { text: this.t('dirmapAsk.cancel') });
		cancel.addEventListener('click', () => this.close());
	}

	onClose(): void {
		this.contentEl.empty();
		if (!this.picked) this.onPick(null);
	}
}
