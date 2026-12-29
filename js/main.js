// PixelPad エントリポイント（初期化・画面遷移・Service Worker登録）

import { openDB, getProject, deserializeProject, getSettings } from './db.js';
import { loadCustomPalettes } from './palettes.js';
import { GalleryUI } from './ui-gallery.js';
import { EditorUI } from './ui-editor.js';
import { syncClient } from './sync.js';

class PixelPadApp {
  constructor() {
    this.settings = null;
    this.galleryUI = null;
    this.editorUI = null;
    this._toastTimer = null;
  }

  async init() {
    await openDB();
    this.settings = await getSettings();
    await loadCustomPalettes();

    // テーマ・アクセント色・利き手レイアウト適用
    this.applyAppearanceSettings();

    this.galleryUI = new GalleryUI(this);
    this.editorUI = new EditorUI(this);

    // モーダル背景クリックで閉じる
    const backdrop = document.getElementById('modal-backdrop');
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) backdrop.classList.add('hidden');
    });

    // PCローカル同期サーバー or 非公開GitHub Gist が設定されていれば起動時に自動同期
    syncClient.configureGist(this.settings.gistToken, this.settings.gistId);
    const syncRes = await syncClient.syncAll();
    if (syncRes.synced) {
      await loadCustomPalettes();
    }

    // 前回の作業状態を自動復元（設定ONかつ直前に作品を開いていた場合）
    let restored = false;
    if (this.settings.restoreLastSession !== false && this.settings.lastProjectId) {
      const raw = await getProject(this.settings.lastProjectId);
      if (raw) {
        const project = await deserializeProject(raw);
        this.openProjectInstance(project, this.settings.lastFrameIndex || 0);
        restored = true;
      }
    }
    if (!restored) {
      await this.showGallery();
    }
    this._registerServiceWorker();
  }

  applyAppearanceSettings() {
    const s = this.settings || {};
    const root = document.documentElement;
    root.setAttribute('data-theme', s.theme || 'dark');
    root.setAttribute('data-toolbar-side', s.toolbarSide || 'left');
    if (s.accentColor) {
      root.style.setProperty('--accent', s.accentColor);
    }
  }

  async reloadPalettes() {
    await loadCustomPalettes();
  }

  async showGallery() {
    document.getElementById('editor-view').classList.remove('active');
    document.getElementById('gallery-view').classList.add('active');
    if (syncClient.available) {
      syncClient.syncAll().then(() => this.galleryUI.refresh());
    }
    await this.galleryUI.refresh();
  }

  async openProject(id) {
    const raw = await getProject(id);
    if (!raw) {
      this.showToast('プロジェクトが見つかりませんでした');
      return;
    }
    const project = await deserializeProject(raw);
    this.openProjectInstance(project);
  }

  openProjectInstance(project, initialFrameIndex = 0) {
    document.getElementById('gallery-view').classList.remove('active');
    document.getElementById('editor-view').classList.add('active');
    this.editorUI.loadProject(project, initialFrameIndex);
  }

  showToast(message) {
    const el = document.getElementById('toast');
    el.textContent = message;
    el.classList.remove('hidden');
    if (this._toastTimer) clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => {
      el.classList.add('hidden');
    }, 2000);
  }

  _registerServiceWorker() {
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      navigator.serviceWorker.register('./sw.js').catch((err) => {
        console.warn('SW registration failed:', err);
      });
    }
  }
}

const app = new PixelPadApp();
window.__pixelpad = app;
app.init().catch((err) => console.error('PixelPad init error:', err));
