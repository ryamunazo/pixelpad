// マイギャラリー画面・新規作成モーダル・一括バックアップUI

import { getAllProjects, saveProject, deleteProject, deserializeProject, generateId, saveSettings } from './db.js';
import { getAllPalettes, getPaletteById, getBgRgba } from './palettes.js';
import { exportAllBackupJSON, importJSONFile, openExportModal, openBatchExportModal } from './export.js';
import { syncClient } from './sync.js';

export class GalleryUI {
  constructor(app) {
    this.app = app;
    this.gridEl = document.getElementById('gallery-grid');
    this.emptyEl = document.getElementById('gallery-empty');
    this.batchBarEl = document.getElementById('gallery-batch-bar');
    this.selectMode = false;
    this.selectedIds = new Set();
    this._cachedProjects = [];

    document.getElementById('btn-new-project').onclick = () => this.openNewProjectModal();
    document.getElementById('btn-empty-new').onclick = () => this.openNewProjectModal();
    document.getElementById('btn-gallery-backup').onclick = () => this.openBackupModal();

    document.getElementById('btn-gallery-select').onclick = () => this.toggleSelectMode();
    document.getElementById('btn-batch-cancel').onclick = () => this.setSelectMode(false);
    document.getElementById('btn-batch-select-all').onclick = () => {
      if (this.selectedIds.size === this._cachedProjects.length) {
        this.selectedIds.clear();
      } else {
        this._cachedProjects.forEach((p) => this.selectedIds.add(p.id));
      }
      this.refresh();
    };
    document.getElementById('btn-batch-export').onclick = () => {
      const targets = this._cachedProjects.filter((p) => this.selectedIds.has(p.id));
      if (targets.length === 0) {
        this.app.showToast('書き出す作品を選択してください');
        return;
      }
      openBatchExportModal(targets, this.app);
    };

    const syncBtn = document.getElementById('btn-gallery-sync');
    syncBtn.onclick = () => this.openSyncModal();
    syncClient.onStatusChange = (available, mode) => {
      const dot = document.getElementById('sync-status-dot');
      const label = document.getElementById('sync-status-label');
      dot.classList.toggle('hidden', !available);
      if (available) {
        label.textContent = mode === 'local' ? 'PC同期' : 'Gist同期';
      } else {
        label.textContent = '同期設定';
      }
    };
  }

  toggleSelectMode() {
    this.setSelectMode(!this.selectMode);
  }

  setSelectMode(on) {
    this.selectMode = on;
    if (!on) this.selectedIds.clear();
    this.batchBarEl.classList.toggle('hidden', !on);
    document.getElementById('btn-gallery-select').classList.toggle('btn-primary', on);
    document.getElementById('btn-gallery-select').classList.toggle('btn-secondary', !on);
    this.refresh();
  }

  async refresh() {
    const projects = await getAllProjects();
    this._cachedProjects = projects;
    this.gridEl.innerHTML = '';

    if (this.selectMode) {
      document.getElementById('batch-count-label').textContent = `${this.selectedIds.size}件選択中`;
    }

    if (projects.length === 0) {
      this.emptyEl.classList.remove('hidden');
      return;
    }
    this.emptyEl.classList.add('hidden');

    for (const proj of projects) {
      const card = document.createElement('article');
      const isSelected = this.selectMode && this.selectedIds.has(proj.id);
      card.className = 'project-card' + (isSelected ? ' selected' : '');

      const pal = getPaletteById(proj.paletteId);
      const frameCount = proj.frames ? proj.frames.length : 1;
      const dateStr = formatDate(proj.updatedAt);

      card.innerHTML = `
        <div class="project-thumb-wrap checker-bg" data-action="open">
          ${proj.thumbnail ? `<img src="${proj.thumbnail}" alt="${escapeHtml(proj.title)}">` : ''}
          ${this.selectMode ? `<span class="card-select-badge">${isSelected ? '✓' : ''}</span>` : ''}
          ${frameCount > 1 ? `<span class="frame-badge">${frameCount}F</span>` : ''}
        </div>
        <div class="project-info">
          <div class="project-title-row">
            <span class="project-title" title="${escapeHtml(proj.title)}">${escapeHtml(proj.title)}</span>
            <button class="icon-btn-sm" data-action="menu" title="メニュー">⋮</button>
          </div>
          <div class="project-meta">
            <span>${proj.width}×${proj.height}</span>
            <span>${escapeHtml(pal ? pal.name : '')}</span>
          </div>
          <div class="project-date">${dateStr}</div>
        </div>
      `;

      card.querySelector('[data-action="open"]').onclick = () => {
        if (this.selectMode) {
          if (this.selectedIds.has(proj.id)) this.selectedIds.delete(proj.id);
          else this.selectedIds.add(proj.id);
          this.refresh();
        } else {
          this.app.openProject(proj.id);
        }
      };
      card.querySelector('[data-action="menu"]').onclick = (e) => {
        e.stopPropagation();
        this.openCardMenuModal(proj);
      };

      this.gridEl.appendChild(card);
    }
  }

  openCardMenuModal(rawProj) {
    const backdrop = document.getElementById('modal-backdrop');
    const container = document.getElementById('modal-container');

    container.innerHTML = `
      <div class="modal-header">
        <span>${escapeHtml(rawProj.title)}</span>
        <button id="cm-close" class="icon-btn-sm">×</button>
      </div>
      <div class="modal-body">
        <button id="cm-open" class="btn btn-primary" style="width:100%;">開く</button>
        <button id="cm-rename" class="btn btn-secondary" style="width:100%;">名前変更</button>
        <button id="cm-dup" class="btn btn-secondary" style="width:100%;">複製</button>
        <button id="cm-export" class="btn btn-secondary" style="width:100%;">書き出し</button>
        <button id="cm-delete" class="btn btn-danger" style="width:100%;">削除</button>
      </div>
    `;

    const close = () => backdrop.classList.add('hidden');
    container.querySelector('#cm-close').onclick = close;
    container.querySelector('#cm-open').onclick = () => {
      close();
      this.app.openProject(rawProj.id);
    };
    container.querySelector('#cm-rename').onclick = async () => {
      const next = prompt('新しい作品名を入力してください', rawProj.title);
      if (next && next.trim()) {
        rawProj.title = next.trim();
        const saved = await saveProject(rawProj);
        syncClient.pushProject(saved);
        await this.refresh();
        this.app.showToast('名前を変更しました');
      }
      close();
    };
    container.querySelector('#cm-dup').onclick = async () => {
      const cloned = structuredClone(rawProj);
      cloned.id = generateId();
      cloned.title = `${rawProj.title} のコピー`;
      cloned.createdAt = Date.now();
      cloned.updatedAt = Date.now();
      const saved = await saveProject(cloned);
      syncClient.pushProject(saved);
      await this.refresh();
      this.app.showToast('作品を複製しました');
      close();
    };
    container.querySelector('#cm-export').onclick = async () => {
      const fullProj = await deserializeProject(rawProj);
      openExportModal(fullProj, 0, this.app);
    };
    container.querySelector('#cm-delete').onclick = async () => {
      if (confirm(`「${rawProj.title}」を削除しますか？この操作は取り消せません。`)) {
        await deleteProject(rawProj.id);
        syncClient.deleteRemoteProject(rawProj.id);
        await this.refresh();
        this.app.showToast('削除しました');
      }
      close();
    };

    backdrop.classList.remove('hidden');
  }

  openNewProjectModal() {
    const backdrop = document.getElementById('modal-backdrop');
    const container = document.getElementById('modal-container');
    const palettes = getAllPalettes();

    container.innerHTML = `
      <div class="modal-header">
        <span>新規作成</span>
        <button id="np-close" class="icon-btn-sm">×</button>
      </div>
      <div class="modal-body">
        <div class="form-group">
          <label class="form-label">タイトル</label>
          <input type="text" id="np-title" placeholder="空欄なら自動命名（無題_日時）">
        </div>
        <div class="form-group">
          <label class="form-label">キャンバスサイズ（上限 256×256）</label>
          <div class="preset-row">
            <button type="button" class="chip-btn np-size-preset" data-s="8">8×8</button>
            <button type="button" class="chip-btn np-size-preset" data-s="16">16×16</button>
            <button type="button" class="chip-btn np-size-preset active" data-s="32">32×32</button>
            <button type="button" class="chip-btn np-size-preset" data-s="64">64×64</button>
            <button type="button" class="chip-btn np-size-preset" data-s="128">128×128</button>
          </div>
          <div class="size-inputs">
            <input type="number" id="np-width" min="1" max="256" value="32">
            <span>×</span>
            <input type="number" id="np-height" min="1" max="256" value="32">
            <span>px</span>
          </div>
        </div>
        <div class="form-group">
          <label class="form-label">初期パレット</label>
          <select id="np-palette">
            ${palettes.map((p) => `<option value="${p.id}">${escapeHtml(p.name)}</option>`).join('')}
          </select>
          <label class="toggle-row" style="margin-top:4px;">
            <span>色数制限ロック（パレット外の色を禁止）</span>
            <input type="checkbox" id="np-lock" checked>
          </label>
        </div>
        <div class="form-group">
          <label class="form-label">初期背景</label>
          <select id="np-bg">
            <option value="transparent">透明</option>
            <option value="black">黒 (#000000)</option>
            <option value="white">白 (#FFFFFF)</option>
            <option value="palette0">パレット0番色</option>
          </select>
        </div>
      </div>
      <div class="modal-footer">
        <button id="np-cancel" class="btn btn-secondary">キャンセル</button>
        <button id="np-create" class="btn btn-primary">作成</button>
      </div>
    `;

    const close = () => backdrop.classList.add('hidden');
    container.querySelector('#np-close').onclick = close;
    container.querySelector('#np-cancel').onclick = close;

    const wInput = container.querySelector('#np-width');
    const hInput = container.querySelector('#np-height');
    const palSelect = container.querySelector('#np-palette');
    const lockChk = container.querySelector('#np-lock');

    container.querySelectorAll('.np-size-preset').forEach((btn) => {
      btn.onclick = () => {
        container.querySelectorAll('.np-size-preset').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        wInput.value = btn.dataset.s;
        hInput.value = btn.dataset.s;
      };
    });

    palSelect.onchange = () => {
      const pal = getPaletteById(palSelect.value);
      lockChk.checked = !pal.isFree;
    };

    container.querySelector('#np-create').onclick = async () => {
      const w = Math.max(1, Math.min(256, parseInt(wInput.value, 10) || 32));
      const h = Math.max(1, Math.min(256, parseInt(hInput.value, 10) || 32));
      const rawTitle = container.querySelector('#np-title').value.trim();
      const title = rawTitle || `無題_${formatShortNow()}`;
      const paletteId = palSelect.value;
      const palette = getPaletteById(paletteId);
      const paletteLocked = palette.isFree ? false : lockChk.checked;
      const bgMode = container.querySelector('#np-bg').value;

      const pixels = new Uint8ClampedArray(w * h * 4);
      if (bgMode !== 'transparent') {
        const bg = getBgRgba(bgMode, palette);
        for (let i = 0; i < pixels.length; i += 4) {
          pixels[i] = bg[0]; pixels[i + 1] = bg[1]; pixels[i + 2] = bg[2]; pixels[i + 3] = bg[3];
        }
      }

      const project = {
        id: generateId(),
        title,
        width: w,
        height: h,
        paletteId,
        paletteLocked,
        bgMode,
        fps: 8,
        playMode: 'loop',
        frames: [{
          id: generateId(),
          delay: null,
          layers: [{
            id: generateId(),
            name: 'レイヤー 1',
            visible: true,
            opacity: 100,
            alphaLock: false,
            pixels
          }]
        }],
        createdAt: Date.now(),
        updatedAt: Date.now()
      };

      const saved = await saveProject(project);
      syncClient.pushProject(saved);
      close();
      this.app.openProjectInstance(project);
    };

    backdrop.classList.remove('hidden');
  }

  openBackupModal() {
    const backdrop = document.getElementById('modal-backdrop');
    const container = document.getElementById('modal-container');

    container.innerHTML = `
      <div class="modal-header">
        <span>データ管理・バックアップ</span>
        <button id="bk-close" class="icon-btn-sm">×</button>
      </div>
      <div class="modal-body">
        <p class="export-hint">全プロジェクトとカスタムパレットを1つのJSONファイルに一括書き出し、またはJSONファイル（単体／一括）から復元できます。</p>
        <button id="bk-export-all" class="btn btn-primary" style="width:100%;">全データをJSONでバックアップ</button>
        <div class="form-group">
          <label class="form-label">JSONファイルから読み込み / 復元</label>
          <input type="file" id="bk-import-file" accept=".json,application/json">
        </div>
      </div>
      <div class="modal-footer">
        <button id="bk-done" class="btn btn-secondary">閉じる</button>
      </div>
    `;

    const close = () => backdrop.classList.add('hidden');
    container.querySelector('#bk-close').onclick = close;
    container.querySelector('#bk-done').onclick = close;

    container.querySelector('#bk-export-all').onclick = async () => {
      await exportAllBackupJSON();
      this.app.showToast('全データを書き出しました');
    };

    container.querySelector('#bk-import-file').onchange = async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const res = await importJSONFile(file);
        await this.app.reloadPalettes();
        await this.refresh();
        this.app.showToast(`読み込み完了: 作品${res.importedProjects}件 / パレット${res.importedPalettes}件`);
        close();
      } catch (err) {
        alert('読み込みに失敗しました: ' + err.message);
      }
    };

    backdrop.classList.remove('hidden');
  }

  openSyncModal() {
    const backdrop = document.getElementById('modal-backdrop');
    const container = document.getElementById('modal-container');
    const s = this.app.settings;

    container.innerHTML = `
      <div class="modal-header">
        <span>クラウド同期（PC ⇔ タブレット）</span>
        <button id="sy-close" class="icon-btn-sm">×</button>
      </div>
      <div class="modal-body">
        <p class="export-hint">
          現在の状態: <strong>${syncClient.available ? (syncClient.mode === 'local' ? 'ローカルPC同期サーバー接続中' : '非公開 GitHub Gist 同期中') : '未接続（ローカルIndexedDBのみ）'}</strong>
        </p>
        <div class="form-group">
          <label class="form-label">GitHub Personal Access Token（gist 権限のみ）</label>
          <input type="text" id="sy-token" value="${escapeHtml(s.gistToken || '')}" placeholder="ghp_xxxxxxxxxxxx">
          <p class="export-hint">GitHub Pages 等でどこからでも同期したい場合に設定します。トークンはこの端末内にのみ保存され、非公開Gistに自動同期されます。</p>
        </div>
        <div class="form-group">
          <label class="form-label">Gist ID（空欄なら自動検出・自動作成）</label>
          <input type="text" id="sy-gist-id" value="${escapeHtml(s.gistId || '')}" placeholder="自動設定">
        </div>
      </div>
      <div class="modal-footer">
        <button id="sy-clear" class="btn btn-secondary">解除</button>
        <button id="sy-save-sync" class="btn btn-primary">保存して今すぐ同期</button>
      </div>
    `;

    const close = () => backdrop.classList.add('hidden');
    container.querySelector('#sy-close').onclick = close;

    container.querySelector('#sy-clear').onclick = async () => {
      s.gistToken = '';
      s.gistId = '';
      await saveSettings(s);
      syncClient.configureGist('', '');
      await syncClient.checkAvailability();
      this.app.showToast('クラウド同期設定を解除しました');
      close();
    };

    container.querySelector('#sy-save-sync').onclick = async () => {
      const token = container.querySelector('#sy-token').value.trim();
      const gistId = container.querySelector('#sy-gist-id').value.trim();
      s.gistToken = token;
      s.gistId = gistId;
      await saveSettings(s);
      syncClient.configureGist(token, gistId);
      await syncClient.checkAvailability();
      const res = await syncClient.syncAll();
      if (res.synced) {
        await this.app.reloadPalettes();
        await this.refresh();
        this.app.showToast(`同期完了（取得${res.pulledCount || 0}件 / 送信${res.pushedCount || 0}件）`);
        close();
      } else {
        alert('同期に失敗しました。トークンの権限（gist）やネットワークを確認してください。' + (res.error ? `\n(${res.error})` : ''));
      }
    };

    backdrop.classList.remove('hidden');
  }
}

function formatDate(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${d.getFullYear()}/${mm}/${dd} ${hh}:${mi}`;
}

function formatShortNow() {
  const d = new Date();
  return `${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}_${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
}

function escapeHtml(s) {
  return String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
