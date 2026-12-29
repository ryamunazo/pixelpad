// エディタ画面UI・ツールバー・パレットポップオーバー・レイヤーパネル・等倍小窓・設定

import { saveProject, saveSettings, generateId } from './db.js';
import {
  getAllPalettes,
  getPaletteById,
  getColorLabel,
  normalizeHex,
  remapProjectToPalette,
  createOrUpdateCustomPalette,
  removeCustomPalette,
  hexToHsv,
  hsvToHex,
  generateRelatedColors
} from './palettes.js';
import { CanvasEngine } from './canvas-engine.js';
import { ToolEngine } from './tools.js';
import { HistoryManager } from './history.js';
import { GestureController } from './gestures.js';
import { AnimationController } from './animation.js';
import { TimelineUI } from './ui-timeline.js';
import { openExportModal } from './export.js';
import { syncClient } from './sync.js';

const MAX_LAYERS = 16;

export class EditorUI {
  constructor(app) {
    this.app = app;
    this.project = null;
    this.settings = app.settings;
    this.isActive = false;
    this.isPlaying = false;

    this.activeFrameIndex = 0;
    this.activeLayerIndex = 0;

    this.canvasEl = document.getElementById('main-canvas');
    this.engine = new CanvasEngine(this.canvasEl);
    this.history = new HistoryManager(50);
    this.tools = new ToolEngine(this);
    this.animation = new AnimationController(this);
    this.timelineUI = new TimelineUI(this);
    this.gestures = new GestureController(this.canvasEl, this);

    this.history.onChange = () => this.updateUndoRedoButtons();

    this._saveTimer = null;
    this._cursorX = null;
    this._cursorY = null;
    this._dragMeasureText = '';
    this.relatedBaseHex = '#FFF1E8';

    this._bindUIEvents();
    this._bindLifecycleEvents();
  }

  _bindLifecycleEvents() {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && this.isActive && this.project) {
        this.saveNow();
      }
    });
  }

  _bindUIEvents() {
    // 上部バー
    document.getElementById('btn-back-gallery').onclick = async () => {
      this.animation.stop();
      this.animation.stopPip();
      this.tools.commitFloating();
      await this.saveNow();
      this.settings.lastProjectId = null;
      this.saveCurrentSettings();
      this.isActive = false;
      this.app.showGallery();
    };

    document.getElementById('btn-undo').onclick = () => this.undo();
    document.getElementById('btn-redo').onclick = () => this.redo();

    // 表示メニュー
    const viewPop = document.getElementById('popover-view');
    document.getElementById('btn-view-menu').onclick = (e) => {
      e.stopPropagation();
      this._closePopoversExcept(viewPop);
      viewPop.classList.toggle('hidden');
    };

    document.getElementById('opt-grid-1px').onchange = (e) => {
      this.settings.showGrid1px = e.target.checked;
      this.saveCurrentSettings();
      this.engine.requestRender();
    };
    document.getElementById('opt-tile-grid').onchange = (e) => {
      this.settings.tileGridSize = Number(e.target.value);
      this.saveCurrentSettings();
      this.engine.requestRender();
    };
    document.getElementById('opt-snap-grid').onchange = (e) => {
      this.settings.snapToGrid = e.target.checked;
      this.saveCurrentSettings();
      this.showToast(e.target.checked ? 'グリッドスナップ ON' : 'グリッドスナップ OFF');
    };
    document.getElementById('opt-checker-style').onchange = (e) => {
      this.settings.checkerStyle = e.target.value;
      this.saveCurrentSettings();
      this.engine.requestRender();
    };
    document.getElementById('opt-pip-visible').onchange = (e) => {
      this.settings.showPip = e.target.checked;
      this.saveCurrentSettings();
      this.syncPipVisibility();
    };
    document.getElementById('opt-flip-display').onchange = (e) => {
      this.engine.flipDisplayX = e.target.checked;
      this.engine.requestRender();
    };

    // 書き出し＆設定
    document.getElementById('btn-export').onclick = () => {
      if (!this.project) return;
      this.animation.stop();
      this.tools.commitFloating();
      openExportModal(this.project, this.activeFrameIndex, this.app);
    };
    document.getElementById('btn-settings').onclick = () => this.openSettingsModal();

    // 左ツールバー
    document.getElementById('btn-quick-toggle-pe').onclick = () => {
      const next = this.tools.togglePencilEraser();
      this.syncToolButtons();
      this.showToast(next === 'eraser' ? '消しゴムに切替' : '鉛筆に切替');
    };

    document.querySelectorAll('.tool-btn[data-tool]').forEach((btn) => {
      btn.onclick = () => {
        this.tools.setTool(btn.dataset.tool);
        this.syncToolButtons();
      };
    });

    const brushSlider = document.getElementById('brush-size-slider');
    brushSlider.oninput = (e) => {
      this.tools.brushSize = Number(e.target.value);
      this.updateBrushSizeUI();
    };

    document.getElementById('btn-pixel-perfect').onclick = () => {
      this.settings.pixelPerfect = !this.settings.pixelPerfect;
      this.saveCurrentSettings();
      this.syncPixelPerfectBtn();
    };

    document.getElementById('btn-symmetry').onclick = () => {
      const order = ['none', 'x', 'y', 'xy'];
      const cur = order.indexOf(this.settings.symmetryMode || 'none');
      this.settings.symmetryMode = order[(cur + 1) % order.length];
      this.saveCurrentSettings();
      this.syncSymmetryBtn();
      this.engine.requestRender();
      const names = { none: '対称描画 OFF', x: '左右対称 ON', y: '上下対称 ON', xy: '4方向対称 ON' };
      this.showToast(names[this.settings.symmetryMode]);
    };

    document.getElementById('btn-tone').onclick = () => {
      const order = ['solid', '75', '50', '25'];
      const cur = order.indexOf(this.settings.tonePattern || 'solid');
      this.settings.tonePattern = order[(cur + 1) % order.length];
      this.saveCurrentSettings();
      this.syncToneBtn();
      const names = { solid: 'トーン: 通常(100%)', '75': 'トーン: 75%', '50': 'トーン: 50%(市松)', '25': 'トーン: 25%' };
      this.showToast(names[this.settings.tonePattern]);
    };

    // 下部クイックドック
    const palPop = document.getElementById('popover-palette');
    document.getElementById('btn-current-color').onclick = (e) => {
      e.stopPropagation();
      this._closePopoversExcept(palPop);
      palPop.classList.toggle('hidden');
      if (!palPop.classList.contains('hidden')) {
        this.refreshPalettePopover();
      }
    };
    document.getElementById('btn-palette-close').onclick = () => palPop.classList.add('hidden');

    document.getElementById('btn-dock-anim').onclick = () => {
      this.timelineUI.toggle();
    };

    const layerPanel = document.getElementById('layer-panel');
    document.getElementById('btn-dock-layers').onclick = () => {
      const hidden = layerPanel.classList.toggle('hidden');
      document.getElementById('btn-dock-layers').classList.toggle('active', !hidden);
      if (!hidden) this.refreshLayerPanel();
    };
    document.getElementById('btn-layer-close').onclick = () => {
      layerPanel.classList.add('hidden');
      document.getElementById('btn-dock-layers').classList.remove('active');
    };

    document.getElementById('btn-dock-fit').onclick = () => {
      this.engine.fitToScreen();
      this.updateStatusBar();
    };

    // パレットポップオーバー内
    document.getElementById('palette-select').onchange = (e) => {
      this._onPaletteChanged(e.target.value);
    };
    document.getElementById('palette-lock-toggle').onchange = (e) => {
      if (!this.project) return;
      const pal = getPaletteById(this.project.paletteId);
      if (pal.isFree) {
        e.target.checked = false;
        this.project.paletteLocked = false;
      } else {
        this.project.paletteLocked = e.target.checked;
      }
      this.refreshPalettePopover();
      this.scheduleAutoSave();
    };
    document.getElementById('palette-index-toggle').onchange = (e) => {
      this.settings.showPaletteIndex = e.target.checked;
      this.saveCurrentSettings();
      this.refreshPalettePopover();
    };
    document.getElementById('btn-palette-custom').onclick = () => this.openCustomPaletteModal();

    const freeColorInput = document.getElementById('free-color-input');
    const freeHexInput = document.getElementById('free-hex-input');
    freeColorInput.oninput = (e) => {
      const hex = normalizeHex(e.target.value);
      freeHexInput.value = hex;
      this.setActiveColor(hex, false);
      this._syncHsvFromHex(hex);
    };
    freeHexInput.onchange = (e) => {
      const hex = normalizeHex(e.target.value);
      freeHexInput.value = hex;
      freeColorInput.value = hex;
      this.setActiveColor(hex);
    };
    this._bindHsvPicker();
    document.getElementById('btn-add-fav-color').onclick = () => {
      const hex = normalizeHex(this.tools.colorHex);
      const favs = this.settings.favoriteColors || [];
      if (!favs.includes(hex)) {
        favs.push(hex);
        this.settings.favoriteColors = favs;
        this.saveCurrentSettings();
        this.refreshPalettePopover();
      }
    };

    // レイヤーパネル操作
    document.getElementById('btn-layer-add').onclick = () => this.addLayer();
    document.getElementById('btn-layer-dup').onclick = () => this.duplicateLayer();
    document.getElementById('btn-layer-merge-down').onclick = () => this.mergeLayerDown();
    document.getElementById('btn-layer-merge-all').onclick = () => this.mergeAllLayers();
    document.getElementById('btn-layer-alphalock').onclick = () => this.toggleAlphaLock();
    document.getElementById('btn-layer-flip-h').onclick = () => this.flipLayer('h', false);
    document.getElementById('btn-layer-flip-v').onclick = () => this.flipLayer('v', false);
    document.getElementById('btn-layer-outline').onclick = () => this.tools.applyOutline();
    document.getElementById('btn-color-replace').onclick = () => this.openColorReplaceModal();
    document.getElementById('btn-hsv-adjust').onclick = () => this.openHsvAdjustModal();
    document.getElementById('btn-frame-flip-h').onclick = () => this.flipLayer('h', true);
    document.getElementById('btn-frame-flip-v').onclick = () => this.flipLayer('v', true);

    const opacitySlider = document.getElementById('layer-opacity-slider');
    opacitySlider.oninput = (e) => {
      const layer = this.getActiveLayer();
      if (!layer) return;
      layer.opacity = Number(e.target.value);
      document.getElementById('layer-opacity-val').textContent = `${layer.opacity}%`;
      this.engine.requestRender();
      this.renderPip();
    };
    opacitySlider.onchange = () => this.scheduleAutoSave();

    // 等倍プレビュー小窓
    document.getElementById('btn-pip-play').onclick = () => this.animation.togglePipPlay();
    document.getElementById('btn-pip-tile').onclick = () => {
      this.settings.pipTiled = !this.settings.pipTiled;
      this.saveCurrentSettings();
      this.renderPip();
    };
    document.getElementById('btn-pip-scale').onclick = () => {
      const scales = [1, 2, 4];
      const cur = scales.indexOf(this.settings.pipScale || 2);
      this.settings.pipScale = scales[(cur + 1) % scales.length];
      this.saveCurrentSettings();
      this.renderPip();
    };
    document.getElementById('btn-pip-close').onclick = () => {
      this.settings.showPip = false;
      document.getElementById('opt-pip-visible').checked = false;
      this.saveCurrentSettings();
      this.syncPipVisibility();
    };

    // キャンバス外タップでポップオーバーを閉じる
    this.canvasEl.addEventListener('pointerdown', () => {
      this._closePopoversExcept(null);
    });
  }

  _closePopoversExcept(keepEl) {
    [
      document.getElementById('popover-view'),
      document.getElementById('popover-palette'),
      document.getElementById('popover-onion')
    ].forEach((el) => {
      if (el && el !== keepEl) el.classList.add('hidden');
    });
  }

  // ==================== プロジェクト読み込み ====================

  loadProject(project, initialFrameIndex = 0) {
    this.project = project;
    this.settings = this.app.settings;
    this.activeFrameIndex = Math.max(0, Math.min(initialFrameIndex, project.frames.length - 1));
    this.activeLayerIndex = project.frames[this.activeFrameIndex].layers.length - 1;
    this.isActive = true;
    this.isPlaying = false;

    this.settings.lastProjectId = project.id;
    this.settings.lastFrameIndex = this.activeFrameIndex;
    this.saveCurrentSettings();

    this.history.clear();
    this.tools.selection = null;
    this.tools.floating = null;
    this.engine.selection = null;
    this.engine.floating = null;
    this.engine.flipDisplayX = false;
    document.getElementById('opt-flip-display').checked = false;

    // 初期色をパレットの視認しやすい色に設定
    const pal = getPaletteById(project.paletteId);
    const defaultColor = pal.colors[7] || pal.colors[1] || pal.colors[0] || '#FFFFFF';
    this.tools.colorHex = defaultColor;
    this.relatedBaseHex = normalizeHex(defaultColor);

    this.engine.setProject(project, this.settings);
    this.engine.activeFrameIndex = this.activeFrameIndex;
    this.engine.resize();
    this.engine.fitToScreen();

    // UI同期
    document.getElementById('opt-grid-1px').checked = !!this.settings.showGrid1px;
    document.getElementById('opt-tile-grid').value = String(this.settings.tileGridSize || 0);
    document.getElementById('opt-snap-grid').checked = !!this.settings.snapToGrid;
    document.getElementById('opt-checker-style').value = this.settings.checkerStyle || 'dark';
    document.getElementById('opt-pip-visible').checked = !!this.settings.showPip;

    this.syncToolButtons();
    this.updateBrushSizeUI();
    this.syncPixelPerfectBtn();
    this.syncSymmetryBtn();
    this.syncToneBtn();
    this.refreshQuickPalette();
    this.updateCurrentColorUI();
    this.updateUndoRedoButtons();
    this.updateDockBadges();
    this.updateStatusBar();
    this.syncPipVisibility();
    this.timelineUI.close();
    document.getElementById('layer-panel').classList.add('hidden');
    document.getElementById('btn-dock-layers').classList.remove('active');
    this._closePopoversExcept(null);
  }

  getActiveLayer() {
    if (!this.project) return null;
    const f = this.project.frames[this.activeFrameIndex];
    return f ? f.layers[this.activeLayerIndex] : null;
  }

  selectFrame(index) {
    if (!this.project || index < 0 || index >= this.project.frames.length) return;
    this.tools.commitFloating();
    this.activeFrameIndex = index;
    this.settings.lastFrameIndex = index;
    this.saveCurrentSettings();
    const frame = this.project.frames[index];
    this.activeLayerIndex = Math.min(this.activeLayerIndex, frame.layers.length - 1);
    this.engine.activeFrameIndex = index;
    this.engine.requestRender();
    this.updateStatusBar();
    this.updateDockBadges();
    this.timelineUI.highlightActiveFrame();
    this.refreshLayerPanel();
    this.renderPip();
  }

  // ==================== Undo / Redo & 自動保存 ====================

  undo() {
    if (!this.project) return;
    this.tools.commitFloating();
    const ok = this.history.undo(this.project, (fi, li) => {
      this.activeFrameIndex = fi;
      this.activeLayerIndex = li;
      this.engine.activeFrameIndex = fi;
    });
    if (ok) {
      this.onStructureMutated();
      this.showToast('元に戻しました');
    }
  }

  redo() {
    if (!this.project) return;
    this.tools.commitFloating();
    const ok = this.history.redo(this.project, (fi, li) => {
      this.activeFrameIndex = fi;
      this.activeLayerIndex = li;
      this.engine.activeFrameIndex = fi;
    });
    if (ok) {
      this.onStructureMutated();
      this.showToast('やり直しました');
    }
  }

  updateUndoRedoButtons() {
    document.getElementById('btn-undo').disabled = !this.history.canUndo();
    document.getElementById('btn-redo').disabled = !this.history.canRedo();
  }

  onCanvasMutated() {
    this.engine.requestRender();
    this.timelineUI.updateCurrentFrameThumb();
    this.refreshLayerPanel();
    this.renderPip();
    this.scheduleAutoSave();
  }

  onStructureMutated() {
    this.engine.activeFrameIndex = this.activeFrameIndex;
    this.engine.requestRender();
    this.updateStatusBar();
    this.updateDockBadges();
    this.refreshLayerPanel();
    this.timelineUI.refresh();
    this.renderPip();
    this.scheduleAutoSave();
  }

  scheduleAutoSave() {
    if (!this.project) return;
    const ind = document.getElementById('save-indicator');
    ind.textContent = '保存中...';
    if (this._saveTimer) clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => this.saveNow(), 500);
  }

  async saveNow() {
    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    if (!this.project) return;
    const ind = document.getElementById('save-indicator');
    try {
      const saved = await saveProject(this.project);
      syncClient.pushProject(saved);
      ind.textContent = '保存済';
      setTimeout(() => {
        if (ind.textContent === '保存済') ind.textContent = '';
      }, 1500);
    } catch (err) {
      console.error('AutoSave failed:', err);
      ind.textContent = '保存失敗';
    }
  }

  async saveCurrentSettings() {
    await saveSettings(this.settings);
  }

  // ==================== ステータス＆ツールUI ====================

  setDragMeasureText(text) {
    this._dragMeasureText = text || '';
    this.updateStatusBar();
  }

  updateStatusBar(cx = this._cursorX, cy = this._cursorY) {
    this._cursorX = cx;
    this._cursorY = cy;
    if (!this.project) return;
    if (this._dragMeasureText) {
      document.getElementById('status-info').textContent = this._dragMeasureText;
      return;
    }
    const zoom = this.engine.getZoomPercent();
    const xStr = typeof cx === 'number' && cx >= 0 && cx < this.project.width ? String(cx).padStart(2, '0') : '--';
    const yStr = typeof cy === 'number' && cy >= 0 && cy < this.project.height ? String(cy).padStart(2, '0') : '--';
    const fStr = `${this.activeFrameIndex + 1}/${this.project.frames.length}F`;
    document.getElementById('status-info').textContent = `${zoom}% | X:${xStr} Y:${yStr} | ${fStr}`;
  }

  updateDockBadges() {
    if (!this.project) return;
    document.getElementById('badge-frame-count').textContent = `${this.project.frames.length}F`;
    const frame = this.project.frames[this.activeFrameIndex];
    document.getElementById('badge-layer-count').textContent = String(frame ? frame.layers.length : 1);
  }

  syncToolButtons() {
    document.querySelectorAll('.tool-btn[data-tool]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tool === this.tools.currentTool);
    });
    const quickBtn = document.getElementById('btn-quick-toggle-pe');
    quickBtn.classList.toggle('active', this.tools.currentTool === 'eraser');
    this.updateToolSubbar();
  }

  updateBrushSizeUI() {
    const s = this.tools.brushSize;
    document.getElementById('brush-size-val').textContent = `${s}px`;
    document.getElementById('brush-size-slider').value = String(s);
    const dotPx = Math.max(2, Math.min(14, s));
    document.getElementById('brush-size-preview').style.setProperty('--brush-dot', `${dotPx}px`);
  }

  syncPixelPerfectBtn() {
    document.getElementById('btn-pixel-perfect').classList.toggle('active', !!this.settings.pixelPerfect);
  }

  syncSymmetryBtn() {
    const mode = this.settings.symmetryMode || 'none';
    const btn = document.getElementById('btn-symmetry');
    const lbl = document.getElementById('symmetry-label');
    btn.classList.toggle('active', mode !== 'none');
    const map = { none: '対称', x: '左右', y: '上下', xy: '4方' };
    lbl.textContent = map[mode] || '対称';
  }

  syncToneBtn() {
    const tone = this.settings.tonePattern || 'solid';
    const btn = document.getElementById('btn-tone');
    const lbl = document.getElementById('tone-label');
    btn.classList.toggle('active', tone !== 'solid');
    const map = { solid: '通常', '75': '75%', '50': '50%', '25': '25%' };
    lbl.textContent = map[tone] || '通常';
  }

  updateToolSubbar() {
    const bar = document.getElementById('tool-subbar');
    const tool = this.tools.currentTool;

    if (tool === 'shape') {
      bar.classList.remove('hidden');
      const modes = [
        ['line', '直線'],
        ['rect', '矩形(枠)'],
        ['rect-fill', '矩形(塗)'],
        ['ellipse', '楕円(枠)'],
        ['ellipse-fill', '楕円(塗)']
      ];
      bar.innerHTML = modes
        .map(([id, label]) => `<button class="chip-btn ${this.tools.shapeMode === id ? 'active' : ''}" data-shape="${id}">${label}</button>`)
        .join('');
      bar.querySelectorAll('[data-shape]').forEach((btn) => {
        btn.onclick = () => {
          this.tools.shapeMode = btn.dataset.shape;
          this.updateToolSubbar();
        };
      });
    } else if (tool === 'fill') {
      bar.classList.remove('hidden');
      bar.innerHTML = `
        <span style="font-size:11px;color:var(--text-muted);">参照:</span>
        <button class="chip-btn ${this.tools.fillRef === 'current' ? 'active' : ''}" data-ref="current">現在レイヤー</button>
        <button class="chip-btn ${this.tools.fillRef === 'all' ? 'active' : ''}" data-ref="all">全レイヤー</button>
      `;
      bar.querySelectorAll('[data-ref]').forEach((btn) => {
        btn.onclick = () => {
          this.tools.fillRef = btn.dataset.ref;
          this.updateToolSubbar();
        };
      });
    } else if (tool === 'select') {
      bar.classList.remove('hidden');
      const hasSel = !!this.tools.selection;
      const hasClip = !!this.tools.clipboard;
      bar.innerHTML = `
        <button class="chip-btn" data-act="flipH" ${hasSel ? '' : 'disabled'}>左右反転</button>
        <button class="chip-btn" data-act="flipV" ${hasSel ? '' : 'disabled'}>上下反転</button>
        <button class="chip-btn" data-act="rotate90" ${hasSel ? '' : 'disabled'}>90°回転</button>
        <button class="chip-btn" data-act="duplicate" ${hasSel ? '' : 'disabled'}>複製</button>
        <button class="chip-btn" data-act="copy" ${hasSel ? '' : 'disabled'}>コピー</button>
        <button class="chip-btn" data-act="cut" ${hasSel ? '' : 'disabled'}>切取</button>
        <button class="chip-btn" data-act="paste" ${hasClip ? '' : 'disabled'}>貼付</button>
        <button class="chip-btn danger-chip" data-act="delete" ${hasSel ? '' : 'disabled'}>削除</button>
        <button class="chip-btn" data-act="deselect" ${hasSel ? '' : 'disabled'}>解除</button>
      `;
      bar.querySelectorAll('[data-act]').forEach((btn) => {
        btn.onclick = () => this.tools.selectionAction(btn.dataset.act);
      });
    } else {
      bar.classList.add('hidden');
      bar.innerHTML = '';
    }
  }

  // ==================== パレットUI & アプリ内HSVピッカー ====================

  _bindHsvPicker() {
    this._hsv = { h: 0, s: 1, v: 1 };
    const svCanvas = document.getElementById('hsv-sv-canvas');
    const hueSlider = document.getElementById('hsv-hue-slider');

    const pickFromEvent = (e) => {
      const rect = svCanvas.getBoundingClientRect();
      const s = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const v = Math.max(0, Math.min(1, 1 - (e.clientY - rect.top) / rect.height));
      this._hsv.s = s;
      this._hsv.v = v;
      const hex = hsvToHex(this._hsv.h, this._hsv.s, this._hsv.v);
      this.setActiveColor(hex, false);
      this._updateHsvCursor();
      this._refreshRelatedColorsInPopover(hex);
      document.getElementById('free-color-input').value = hex;
      document.getElementById('free-hex-input').value = hex;
    };

    let dragging = false;
    svCanvas.addEventListener('pointerdown', (e) => {
      dragging = true;
      svCanvas.setPointerCapture(e.pointerId);
      pickFromEvent(e);
    });
    svCanvas.addEventListener('pointermove', (e) => {
      if (dragging) pickFromEvent(e);
    });
    svCanvas.addEventListener('pointerup', () => {
      if (dragging) {
        dragging = false;
        this._recordRecentColor(this.tools.colorHex);
      }
    });

    hueSlider.oninput = (e) => {
      this._hsv.h = Number(e.target.value);
      this._drawHsvSvCanvas();
      const hex = hsvToHex(this._hsv.h, this._hsv.s, this._hsv.v);
      this.setActiveColor(hex, false);
      this._refreshRelatedColorsInPopover(hex);
      document.getElementById('free-color-input').value = hex;
      document.getElementById('free-hex-input').value = hex;
    };
    hueSlider.onchange = () => this._recordRecentColor(this.tools.colorHex);
  }

  _syncHsvFromHex(hex) {
    this._hsv = hexToHsv(hex);
    document.getElementById('hsv-hue-slider').value = String(Math.round(this._hsv.h));
    this._drawHsvSvCanvas();
    this._updateHsvCursor();
  }

  _drawHsvSvCanvas() {
    const c = document.getElementById('hsv-sv-canvas');
    const ctx = c.getContext('2d');
    const w = c.width, h = c.height;
    ctx.fillStyle = hsvToHex(this._hsv.h, 1, 1);
    ctx.fillRect(0, 0, w, h);

    const whiteGrad = ctx.createLinearGradient(0, 0, w, 0);
    whiteGrad.addColorStop(0, '#ffffff');
    whiteGrad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = whiteGrad;
    ctx.fillRect(0, 0, w, h);

    const blackGrad = ctx.createLinearGradient(0, 0, 0, h);
    blackGrad.addColorStop(0, 'rgba(0,0,0,0)');
    blackGrad.addColorStop(1, '#000000');
    ctx.fillStyle = blackGrad;
    ctx.fillRect(0, 0, w, h);
  }

  _updateHsvCursor() {
    const cur = document.getElementById('hsv-sv-cursor');
    cur.style.left = `${(this._hsv.s * 100).toFixed(1)}%`;
    cur.style.top = `${((1 - this._hsv.v) * 100).toFixed(1)}%`;
  }

  _recordRecentColor(hex) {
    const norm = normalizeHex(hex);
    const list = (this.settings.recentColors || []).filter((c) => normalizeHex(c) !== norm);
    list.unshift(norm);
    this.settings.recentColors = list.slice(0, 12);
    this.saveCurrentSettings();
  }

  _refreshRelatedColorsInPopover(baseHex = this.relatedBaseHex) {
    const bar = document.getElementById('related-colors-bar');
    if (!bar) return;
    const related = generateRelatedColors(baseHex || this.tools.colorHex);
    const activeHex = normalizeHex(this.tools.colorHex);
    bar.innerHTML = '';
    related.forEach((c, idx) => {
      const b = document.createElement('button');
      b.className = 'related-swatch' + (normalizeHex(c) === activeHex ? ' center-color' : '');
      b.style.backgroundColor = c;
      b.title = idx === 3 ? `基準色: ${c}` : `近い色: ${c}`;
      // 類似色バーからの選択では基準色を固定したまま描画色だけ切り替える
      b.onclick = () => this.setActiveColor(c, true, false);
      bar.appendChild(b);
    });
  }

  setActiveColor(hex, refreshPopover = true, updateRelatedBase = true) {
    const norm = normalizeHex(hex);
    this.tools.colorHex = norm;
    if (updateRelatedBase) {
      this.relatedBaseHex = norm;
    }
    if (refreshPopover) this._recordRecentColor(norm);
    this.updateCurrentColorUI();
    this.refreshQuickPalette();
    if (refreshPopover && !document.getElementById('popover-palette').classList.contains('hidden')) {
      this.refreshPalettePopover();
    }
  }

  updateCurrentColorUI() {
    document.getElementById('current-color-swatch').style.backgroundColor = this.tools.colorHex;
  }

  refreshQuickPalette() {
    if (!this.project) return;
    const pal = getPaletteById(this.project.paletteId);
    const bar = document.getElementById('quick-palette-bar');
    bar.innerHTML = '';

    // 自由色パレット選択時のみ、基準色からの「近い色・明暗ランプ7色」＋最近使った色を表示
    if (pal.isFree) {
      const tag = document.createElement('span');
      tag.className = 'quick-bar-tag';
      tag.textContent = '近い色';
      bar.appendChild(tag);

      const activeHex = normalizeHex(this.tools.colorHex);
      const related = generateRelatedColors(this.relatedBaseHex || activeHex);
      related.forEach((hex, idx) => {
        const btn = document.createElement('button');
        btn.className = 'quick-swatch' + (normalizeHex(hex) === activeHex ? ' active' : '');
        btn.style.backgroundColor = hex;
        btn.title = idx === 3 ? `基準色: ${hex}` : `近い色: ${hex}`;
        btn.onclick = () => this.setActiveColor(hex, true, false);
        bar.appendChild(btn);
      });

      const sep = document.createElement('div');
      sep.className = 'divider-v';
      bar.appendChild(sep);

      const recents = (this.settings.recentColors || []).slice(0, 6);
      recents.forEach((hex) => {
        const btn = document.createElement('button');
        btn.className = 'quick-swatch';
        btn.style.backgroundColor = hex;
        btn.title = `最近の色: ${hex}`;
        btn.onclick = () => this.setActiveColor(hex, true, true);
        bar.appendChild(btn);
      });
      return;
    }

    pal.colors.forEach((hex) => {
      const btn = document.createElement('button');
      btn.className = 'quick-swatch' + (normalizeHex(hex) === normalizeHex(this.tools.colorHex) ? ' active' : '');
      btn.style.backgroundColor = hex;
      btn.title = hex;
      btn.onclick = () => this.setActiveColor(hex);
      bar.appendChild(btn);
    });
  }

  refreshPalettePopover() {
    if (!this.project) return;
    const allPals = getAllPalettes();
    const sel = document.getElementById('palette-select');
    sel.innerHTML = allPals
      .map((p) => `<option value="${p.id}" ${p.id === this.project.paletteId ? 'selected' : ''}>${p.name}</option>`)
      .join('');

    const pal = getPaletteById(this.project.paletteId);
    const lockChk = document.getElementById('palette-lock-toggle');
    lockChk.checked = !pal.isFree && !!this.project.paletteLocked;
    lockChk.disabled = !!pal.isFree;

    const idxChk = document.getElementById('palette-index-toggle');
    idxChk.checked = !!this.settings.showPaletteIndex;

    const swatchBox = document.getElementById('palette-swatches');
    swatchBox.innerHTML = '';
    swatchBox.classList.toggle('hidden', !!pal.isFree);
    if (!pal.isFree) {
      pal.colors.forEach((hex, idx) => {
        const btn = document.createElement('button');
        btn.className = 'swatch' + (normalizeHex(hex) === normalizeHex(this.tools.colorHex) ? ' active' : '');
        btn.style.backgroundColor = hex;
        btn.title = `${getColorLabel(pal, idx)}: ${hex}`;
        if (this.settings.showPaletteIndex) {
          const span = document.createElement('span');
          span.className = 'swatch-idx';
          span.textContent = getColorLabel(pal, idx);
          btn.appendChild(span);
        }
        btn.onclick = () => this.setActiveColor(hex);
        swatchBox.appendChild(btn);
      });
    }

    // 自由色ピッカー（制限OFFまたは自由色モード時のみ表示）
    const freeBox = document.getElementById('free-color-picker');
    const allowFree = pal.isFree || !this.project.paletteLocked;
    freeBox.classList.toggle('hidden', !allowFree);
    if (allowFree) {
      document.getElementById('free-color-input').value = this.tools.colorHex;
      document.getElementById('free-hex-input').value = this.tools.colorHex;
      this._syncHsvFromHex(this.tools.colorHex);
      this._refreshRelatedColorsInPopover(this.relatedBaseHex || this.tools.colorHex);

      const recentBox = document.getElementById('recent-colors-bar');
      recentBox.innerHTML = '';
      (this.settings.recentColors || []).forEach((hex) => {
        const b = document.createElement('button');
        b.className = 'fav-swatch';
        b.style.backgroundColor = hex;
        b.title = hex;
        b.onclick = () => this.setActiveColor(hex);
        recentBox.appendChild(b);
      });

      const favBox = document.getElementById('fav-swatches');
      favBox.innerHTML = '';
      (this.settings.favoriteColors || []).forEach((hex) => {
        const b = document.createElement('button');
        b.className = 'fav-swatch';
        b.style.backgroundColor = hex;
        b.title = hex;
        b.onclick = () => this.setActiveColor(hex);
        favBox.appendChild(b);
      });
    }
  }

  _onPaletteChanged(newPaletteId) {
    if (!this.project || newPaletteId === this.project.paletteId) return;
    const newPal = getPaletteById(newPaletteId);

    if (newPal.isFree) {
      this.project.paletteId = newPaletteId;
      this.project.paletteLocked = false;
      this.refreshPalettePopover();
      this.refreshQuickPalette();
      this.scheduleAutoSave();
      return;
    }

    // 既存ドットを自動減色リマップするか維持するか選択
    const doRemap = confirm(
      `パレットを「${newPal.name}」へ変更します。\n\nOK: 全フレームの既存ドットを最も近い色へ自動減色（リマップ）する\nキャンセル: 既存ドットはそのまま維持してパレットだけ切り替える`
    );

    if (doRemap) {
      const before = this.history.captureFullState(this.project, this.activeFrameIndex, this.activeLayerIndex);
      this.project.paletteId = newPaletteId;
      remapProjectToPalette(this.project, newPal);
      const after = this.history.captureFullState(this.project, this.activeFrameIndex, this.activeLayerIndex);
      this.history.pushFullSnapshot(before, after);
      this.onStructureMutated();
      this.showToast('全フレームを新しいパレットへ減色しました');
    } else {
      this.project.paletteId = newPaletteId;
      this.scheduleAutoSave();
    }

    if (this.project.paletteLocked && !newPal.colors.includes(this.tools.colorHex)) {
      this.setActiveColor(newPal.colors[0] || '#000000');
    }
    this.refreshPalettePopover();
    this.refreshQuickPalette();
  }

  openCustomPaletteModal() {
    const backdrop = document.getElementById('modal-backdrop');
    const container = document.getElementById('modal-container');
    const curPal = getPaletteById(this.project.paletteId);
    const isEditingCustom = !curPal.builtin;

    let workingColors = [...curPal.colors];
    let palName = isEditingCustom ? curPal.name : `${curPal.name} カスタム`;
    let maxColors = isEditingCustom ? (curPal.maxColors || 16) : 16;

    const render = () => {
      container.innerHTML = `
        <div class="modal-header">
          <span>カスタムパレット編集</span>
          <button id="cp-close" class="icon-btn-sm">×</button>
        </div>
        <div class="modal-body">
          <div class="form-group">
            <label class="form-label">パレット名</label>
            <input type="text" id="cp-name" value="${palName}">
          </div>
          <div class="form-row-inline">
            <span>色数上限</span>
            <select id="cp-max">
              <option value="4" ${maxColors === 4 ? 'selected' : ''}>4色</option>
              <option value="8" ${maxColors === 8 ? 'selected' : ''}>8色</option>
              <option value="16" ${maxColors === 16 ? 'selected' : ''}>16色</option>
              <option value="32" ${maxColors === 32 ? 'selected' : ''}>32色</option>
              <option value="0" ${maxColors === 0 ? 'selected' : ''}>制限なし</option>
            </select>
          </div>
          <div class="form-group">
            <label class="form-label">登録色 (${workingColors.length}${maxColors > 0 ? '/' + maxColors : ''}) — タップで削除</label>
            <div id="cp-swatches" class="palette-swatches"></div>
          </div>
          <div class="hsv-row">
            <input type="color" id="cp-add-color" value="#29ADFF">
            <button id="cp-add-btn" class="btn btn-secondary">＋色を追加</button>
          </div>
        </div>
        <div class="modal-footer">
          ${isEditingCustom ? '<button id="cp-delete" class="btn btn-danger">削除</button>' : ''}
          <button id="cp-save-new" class="btn btn-secondary">新規保存</button>
          ${isEditingCustom ? '<button id="cp-save" class="btn btn-primary">上書き保存</button>' : ''}
        </div>
      `;

      const sw = container.querySelector('#cp-swatches');
      workingColors.forEach((hex, idx) => {
        const b = document.createElement('button');
        b.className = 'swatch';
        b.style.backgroundColor = hex;
        b.title = `${hex} (クリックで削除)`;
        b.onclick = () => {
          if (workingColors.length <= 1) return;
          workingColors.splice(idx, 1);
          render();
        };
        sw.appendChild(b);
      });

      container.querySelector('#cp-close').onclick = () => backdrop.classList.add('hidden');
      container.querySelector('#cp-name').oninput = (e) => { palName = e.target.value; };
      container.querySelector('#cp-max').onchange = (e) => {
        maxColors = Number(e.target.value);
        if (maxColors > 0 && workingColors.length > maxColors) {
          workingColors = workingColors.slice(0, maxColors);
        }
        render();
      };
      container.querySelector('#cp-add-btn').onclick = () => {
        if (maxColors > 0 && workingColors.length >= maxColors) {
          this.showToast(`上限(${maxColors}色)に達しています`);
          return;
        }
        workingColors.push(normalizeHex(container.querySelector('#cp-add-color').value));
        render();
      };

      const saveFn = async (overwrite) => {
        const saved = await createOrUpdateCustomPalette({
          id: overwrite && isEditingCustom ? curPal.id : undefined,
          name: palName.trim() || 'カスタムパレット',
          maxColors,
          colors: workingColors
        });
        this.project.paletteId = saved.id;
        this.refreshPalettePopover();
        this.refreshQuickPalette();
        this.scheduleAutoSave();
        backdrop.classList.add('hidden');
        this.showToast('カスタムパレットを保存しました');
      };

      container.querySelector('#cp-save-new').onclick = () => saveFn(false);
      const saveBtn = container.querySelector('#cp-save');
      if (saveBtn) saveBtn.onclick = () => saveFn(true);

      const delBtn = container.querySelector('#cp-delete');
      if (delBtn) {
        delBtn.onclick = async () => {
          if (!confirm(`カスタムパレット「${curPal.name}」を削除しますか？`)) return;
          await removeCustomPalette(curPal.id);
          this.project.paletteId = 'pico8';
          this.refreshPalettePopover();
          this.refreshQuickPalette();
          this.scheduleAutoSave();
          backdrop.classList.add('hidden');
        };
      }
    };

    render();
    backdrop.classList.remove('hidden');
  }

  // ==================== レイヤーパネル ====================

  refreshLayerPanel() {
    const panel = document.getElementById('layer-panel');
    if (!this.project || panel.classList.contains('hidden')) return;

    const frame = this.project.frames[this.activeFrameIndex];
    const activeLayer = frame.layers[this.activeLayerIndex];
    if (activeLayer) {
      document.getElementById('layer-opacity-slider').value = String(activeLayer.opacity);
      document.getElementById('layer-opacity-val').textContent = `${activeLayer.opacity}%`;
      document.getElementById('btn-layer-alphalock').classList.toggle('active', !!activeLayer.alphaLock);
    }

    const listEl = document.getElementById('layer-list');
    listEl.innerHTML = '';

    // UI上は最前面を上にする（逆順表示）
    for (let i = frame.layers.length - 1; i >= 0; i--) {
      const layer = frame.layers[i];
      const item = document.createElement('div');
      item.className = 'layer-item' + (i === this.activeLayerIndex ? ' active' : '');

      const thumb = document.createElement('canvas');
      thumb.className = 'layer-thumb checker-bg';
      thumb.width = this.project.width;
      thumb.height = this.project.height;
      thumb.getContext('2d').putImageData(new ImageData(layer.pixels, this.project.width, this.project.height), 0, 0);

      const info = document.createElement('div');
      info.className = 'layer-info';
      info.innerHTML = `
        <span class="layer-name">${layer.name}</span>
        <span class="layer-sub">${layer.opacity}% ${layer.alphaLock ? '・αロック' : ''}</span>
      `;

      const btns = document.createElement('div');
      btns.className = 'layer-item-btns';

      const btnVis = document.createElement('button');
      btnVis.className = 'icon-btn-sm';
      btnVis.title = '表示/非表示';
      btnVis.innerHTML = layer.visible
        ? '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>'
        : '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 19c-7 0-11-7-11-7a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 5c7 0 11 7 11 7a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';
      btnVis.style.opacity = layer.visible ? '1' : '0.45';
      btnVis.onclick = (e) => {
        e.stopPropagation();
        layer.visible = !layer.visible;
        this.onCanvasMutated();
      };

      const btnUp = document.createElement('button');
      btnUp.className = 'icon-btn-sm';
      btnUp.title = '上へ移動';
      btnUp.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="18 15 12 9 6 15"/></svg>';
      btnUp.disabled = i === frame.layers.length - 1;
      btnUp.onclick = (e) => {
        e.stopPropagation();
        this.moveLayer(i, i + 1);
      };

      const btnDown = document.createElement('button');
      btnDown.className = 'icon-btn-sm';
      btnDown.title = '下へ移動';
      btnDown.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="6 9 12 15 18 9"/></svg>';
      btnDown.disabled = i === 0;
      btnDown.onclick = (e) => {
        e.stopPropagation();
        this.moveLayer(i, i - 1);
      };

      const btnDel = document.createElement('button');
      btnDel.className = 'icon-btn-sm';
      btnDel.title = 'レイヤー削除';
      btnDel.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>';
      btnDel.disabled = frame.layers.length <= 1;
      btnDel.onclick = (e) => {
        e.stopPropagation();
        this.deleteLayer(i);
      };

      btns.append(btnVis, btnUp, btnDown, btnDel);
      item.append(thumb, info, btns);
      item.onclick = () => {
        this.tools.commitFloating();
        this.activeLayerIndex = i;
        this.refreshLayerPanel();
      };

      listEl.appendChild(item);
    }
  }

  addLayer() {
    const frame = this.project.frames[this.activeFrameIndex];
    if (frame.layers.length >= MAX_LAYERS) {
      this.showToast(`レイヤーは最大${MAX_LAYERS}枚までです`);
      return;
    }
    const before = this.history.captureFullState(this.project, this.activeFrameIndex, this.activeLayerIndex);
    const newLayer = {
      id: generateId(),
      name: `レイヤー ${frame.layers.length + 1}`,
      visible: true,
      opacity: 100,
      alphaLock: false,
      pixels: new Uint8ClampedArray(this.project.width * this.project.height * 4)
    };
    const insertIdx = this.activeLayerIndex + 1;
    frame.layers.splice(insertIdx, 0, newLayer);
    this.activeLayerIndex = insertIdx;
    const after = this.history.captureFullState(this.project, this.activeFrameIndex, this.activeLayerIndex);
    this.history.pushFullSnapshot(before, after);
    this.onStructureMutated();
  }

  duplicateLayer() {
    const frame = this.project.frames[this.activeFrameIndex];
    if (frame.layers.length >= MAX_LAYERS) {
      this.showToast(`レイヤーは最大${MAX_LAYERS}枚までです`);
      return;
    }
    const before = this.history.captureFullState(this.project, this.activeFrameIndex, this.activeLayerIndex);
    const cur = frame.layers[this.activeLayerIndex];
    const cloned = {
      id: generateId(),
      name: `${cur.name} コピー`,
      visible: cur.visible,
      opacity: cur.opacity,
      alphaLock: cur.alphaLock,
      pixels: new Uint8ClampedArray(cur.pixels)
    };
    const insertIdx = this.activeLayerIndex + 1;
    frame.layers.splice(insertIdx, 0, cloned);
    this.activeLayerIndex = insertIdx;
    const after = this.history.captureFullState(this.project, this.activeFrameIndex, this.activeLayerIndex);
    this.history.pushFullSnapshot(before, after);
    this.onStructureMutated();
  }

  moveLayer(fromIdx, toIdx) {
    const frame = this.project.frames[this.activeFrameIndex];
    if (toIdx < 0 || toIdx >= frame.layers.length) return;
    const before = this.history.captureFullState(this.project, this.activeFrameIndex, this.activeLayerIndex);
    const [moved] = frame.layers.splice(fromIdx, 1);
    frame.layers.splice(toIdx, 0, moved);
    if (this.activeLayerIndex === fromIdx) this.activeLayerIndex = toIdx;
    const after = this.history.captureFullState(this.project, this.activeFrameIndex, this.activeLayerIndex);
    this.history.pushFullSnapshot(before, after);
    this.onStructureMutated();
  }

  deleteLayer(idx) {
    const frame = this.project.frames[this.activeFrameIndex];
    if (frame.layers.length <= 1) return;
    const before = this.history.captureFullState(this.project, this.activeFrameIndex, this.activeLayerIndex);
    frame.layers.splice(idx, 1);
    this.activeLayerIndex = Math.min(this.activeLayerIndex, frame.layers.length - 1);
    const after = this.history.captureFullState(this.project, this.activeFrameIndex, this.activeLayerIndex);
    this.history.pushFullSnapshot(before, after);
    this.onStructureMutated();
  }

  toggleAlphaLock() {
    const layer = this.getActiveLayer();
    if (!layer) return;
    layer.alphaLock = !layer.alphaLock;
    this.refreshLayerPanel();
    this.scheduleAutoSave();
    this.showToast(layer.alphaLock ? 'アルファロック ON' : 'アルファロック OFF');
  }

  mergeLayerDown() {
    const frame = this.project.frames[this.activeFrameIndex];
    if (this.activeLayerIndex <= 0) {
      this.showToast('下に結合できるレイヤーがありません');
      return;
    }
    const before = this.history.captureFullState(this.project, this.activeFrameIndex, this.activeLayerIndex);
    const upper = frame.layers[this.activeLayerIndex];
    const lower = frame.layers[this.activeLayerIndex - 1];
    lower.pixels = blendTwoLayers(lower.pixels, upper.pixels, upper.opacity, this.project.width, this.project.height);
    frame.layers.splice(this.activeLayerIndex, 1);
    this.activeLayerIndex--;
    const after = this.history.captureFullState(this.project, this.activeFrameIndex, this.activeLayerIndex);
    this.history.pushFullSnapshot(before, after);
    this.onStructureMutated();
  }

  mergeAllLayers() {
    const frame = this.project.frames[this.activeFrameIndex];
    if (frame.layers.length <= 1) return;
    const before = this.history.captureFullState(this.project, this.activeFrameIndex, this.activeLayerIndex);
    const c = document.createElement('canvas');
    c.width = this.project.width;
    c.height = this.project.height;
    this.engine.compositeFrameToCanvas(this.activeFrameIndex, c, c.getContext('2d'));
    const merged = new Uint8ClampedArray(c.getContext('2d').getImageData(0, 0, c.width, c.height).data);
    frame.layers = [{
      id: generateId(),
      name: '結合レイヤー',
      visible: true,
      opacity: 100,
      alphaLock: false,
      pixels: merged
    }];
    this.activeLayerIndex = 0;
    const after = this.history.captureFullState(this.project, this.activeFrameIndex, this.activeLayerIndex);
    this.history.pushFullSnapshot(before, after);
    this.onStructureMutated();
  }

  flipLayer(axis, wholeFrame) {
    const frame = this.project.frames[this.activeFrameIndex];
    const targets = wholeFrame ? frame.layers : [frame.layers[this.activeLayerIndex]];
    const before = this.history.captureFullState(this.project, this.activeFrameIndex, this.activeLayerIndex);
    const w = this.project.width;
    const h = this.project.height;

    for (const layer of targets) {
      const src = layer.pixels;
      const dst = new Uint8ClampedArray(src.length);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const nx = axis === 'h' ? (w - 1 - x) : x;
          const ny = axis === 'v' ? (h - 1 - y) : y;
          const si = (y * w + x) * 4;
          const di = (ny * w + nx) * 4;
          dst[di] = src[si]; dst[di + 1] = src[si + 1]; dst[di + 2] = src[si + 2]; dst[di + 3] = src[si + 3];
        }
      }
      layer.pixels = dst;
    }

    const after = this.history.captureFullState(this.project, this.activeFrameIndex, this.activeLayerIndex);
    this.history.pushFullSnapshot(before, after);
    this.onStructureMutated();
  }

  // ==================== 等倍プレビュー小窓 ====================

  syncPipVisibility() {
    const pip = document.getElementById('preview-pip');
    pip.classList.toggle('hidden', !this.settings.showPip);
    if (this.settings.showPip) {
      this.renderPip();
    } else {
      this.animation.stopPip();
    }
  }

  updatePipButton() {
    document.getElementById('btn-pip-play').textContent = this.animation.pipPlaying ? '⏸' : '▶';
  }

  renderPip(frameIndex = null) {
    if (!this.settings.showPip || !this.project) return;
    const scale = this.settings.pipScale || 2;
    const tiled = !!this.settings.pipTiled;
    document.getElementById('btn-pip-scale').textContent = `${scale}x`;
    const tileBtn = document.getElementById('btn-pip-tile');
    if (tileBtn) tileBtn.classList.toggle('active', tiled);
    const idx = frameIndex !== null ? frameIndex : (this.animation.pipPlaying ? this.animation.pipFrameIndex : this.activeFrameIndex);
    this.engine.renderPip(document.getElementById('pip-canvas'), scale, idx, tiled);
  }

  // ==================== 色置換・色調補正モーダル ====================

  openColorReplaceModal() {
    const backdrop = document.getElementById('modal-backdrop');
    const container = document.getElementById('modal-container');
    const curHex = this.tools.colorHex;

    container.innerHTML = `
      <div class="modal-header">
        <span>色の一括置換（2Pカラー作成）</span>
        <button id="cr-close" class="icon-btn-sm">×</button>
      </div>
      <div class="modal-body">
        <div class="form-row-inline">
          <span>変更前の色</span>
          <input type="color" id="cr-from" value="${curHex}" style="width:44px;height:28px;">
        </div>
        <div class="form-row-inline">
          <span>変更後の色</span>
          <input type="color" id="cr-to" value="#29ADFF" style="width:44px;height:28px;">
        </div>
        <div class="form-row-inline">
          <span>対象範囲</span>
          <select id="cr-scope">
            <option value="layer">現在のレイヤーのみ</option>
            <option value="frame" selected>現在のフレーム全体</option>
            <option value="all">全フレームすべて</option>
          </select>
        </div>
      </div>
      <div class="modal-footer">
        <button id="cr-cancel" class="btn btn-secondary">キャンセル</button>
        <button id="cr-apply" class="btn btn-primary">置換を実行</button>
      </div>
    `;

    const close = () => backdrop.classList.add('hidden');
    container.querySelector('#cr-close').onclick = close;
    container.querySelector('#cr-cancel').onclick = close;
    container.querySelector('#cr-apply').onclick = () => {
      const fromHex = container.querySelector('#cr-from').value;
      const toHex = container.querySelector('#cr-to').value;
      const scope = container.querySelector('#cr-scope').value;
      const count = this.tools.replaceColor(fromHex, toHex, scope);
      this.showToast(count > 0 ? `${count}ピクセルを置換しました` : '一致する色が見つかりませんでした');
      close();
    };
    backdrop.classList.remove('hidden');
  }

  openHsvAdjustModal() {
    const backdrop = document.getElementById('modal-backdrop');
    const container = document.getElementById('modal-container');

    container.innerHTML = `
      <div class="modal-header">
        <span>色調補正（色相・彩度・明度）</span>
        <button id="ha-close" class="icon-btn-sm">×</button>
      </div>
      <div class="modal-body">
        <div class="form-row-inline">
          <span>色相 (H)</span>
          <input type="range" id="ha-h" min="-180" max="180" value="0" style="flex:1;">
          <span id="ha-h-val" style="width:42px;text-align:right;">0°</span>
        </div>
        <div class="form-row-inline">
          <span>彩度 (S)</span>
          <input type="range" id="ha-s" min="-100" max="100" value="0" style="flex:1;">
          <span id="ha-s-val" style="width:42px;text-align:right;">0%</span>
        </div>
        <div class="form-row-inline">
          <span>明度 (V)</span>
          <input type="range" id="ha-v" min="-100" max="100" value="0" style="flex:1;">
          <span id="ha-v-val" style="width:42px;text-align:right;">0%</span>
        </div>
        <div class="form-row-inline">
          <span>対象範囲</span>
          <select id="ha-scope">
            <option value="layer" selected>現在のレイヤーのみ</option>
            <option value="frame">現在のフレーム全体</option>
            <option value="all">全フレームすべて</option>
          </select>
        </div>
      </div>
      <div class="modal-footer">
        <button id="ha-cancel" class="btn btn-secondary">キャンセル</button>
        <button id="ha-apply" class="btn btn-primary">補正を適用</button>
      </div>
    `;

    const close = () => backdrop.classList.add('hidden');
    container.querySelector('#ha-close').onclick = close;
    container.querySelector('#ha-cancel').onclick = close;

    const hIn = container.querySelector('#ha-h');
    const sIn = container.querySelector('#ha-s');
    const vIn = container.querySelector('#ha-v');
    hIn.oninput = () => { container.querySelector('#ha-h-val').textContent = `${hIn.value}°`; };
    sIn.oninput = () => { container.querySelector('#ha-s-val').textContent = `${sIn.value}%`; };
    vIn.oninput = () => { container.querySelector('#ha-v-val').textContent = `${vIn.value}%`; };

    container.querySelector('#ha-apply').onclick = () => {
      this.tools.adjustHsv(Number(hIn.value), Number(sIn.value), Number(vIn.value), container.querySelector('#ha-scope').value);
      this.showToast('色調補正を適用しました');
      close();
    };
    backdrop.classList.remove('hidden');
  }

  // ==================== 設定モーダル ====================

  openSettingsModal() {
    const backdrop = document.getElementById('modal-backdrop');
    const container = document.getElementById('modal-container');
    const curAccent = this.settings.accentColor || '#29ADFF';
    const curWsBg = this.settings.workspaceBg || '';
    const accentPresets = ['#29ADFF', '#FF77A8', '#00E436', '#FFA300', '#A970FF'];

    container.innerHTML = `
      <div class="modal-header">
        <span>設定</span>
        <button id="st-close" class="icon-btn-sm">×</button>
      </div>
      <div class="modal-body">
        <div class="form-group">
          <label class="form-label">作品タイトル</label>
          <input type="text" id="st-title" value="${this.project.title}">
        </div>
        <label class="toggle-row">
          <span>Apple Pencil優先（ペン描画・指ジェスチャー分離）</span>
          <input type="checkbox" id="st-pen-only" ${this.settings.penOnlyMode ? 'checked' : ''}>
        </label>
        <p class="export-hint">ON: Apple Pencilのみ描画、指はパン・ズーム・2本指Undo・3本指Redo・長押しスポイト専用。<br>OFF: 1本指でも描画可能（2本指でズーム＆Undo）。</p>
        <div class="form-row-inline">
          <span>UIテーマ</span>
          <select id="st-theme">
            <option value="dark" ${this.settings.theme === 'dark' ? 'selected' : ''}>ダーク（推奨）</option>
            <option value="light" ${this.settings.theme === 'light' ? 'selected' : ''}>ライト</option>
          </select>
        </div>
        <div class="form-row-inline">
          <span>アクセントカラー</span>
          <div style="display:flex;align-items:center;gap:4px;">
            ${accentPresets.map((c) => `<button type="button" class="fav-swatch st-accent-preset" data-c="${c}" style="background:${c};"></button>`).join('')}
            <input type="color" id="st-accent" value="${curAccent}" style="width:28px;height:24px;padding:0;border:1px solid var(--border);">
          </div>
        </div>
        <div class="form-row-inline">
          <span>キャンバス外背景色</span>
          <div style="display:flex;align-items:center;gap:6px;">
            <input type="color" id="st-ws-bg" value="${curWsBg || '#121212'}" style="width:28px;height:24px;padding:0;border:1px solid var(--border);">
            <button type="button" id="st-ws-bg-reset" class="chip-btn">標準に戻す</button>
          </div>
        </div>
        <div class="form-row-inline">
          <span>ツールバー配置（利き手）</span>
          <select id="st-toolbar-side">
            <option value="left" ${(this.settings.toolbarSide || 'left') === 'left' ? 'selected' : ''}>左側（標準）</option>
            <option value="right" ${this.settings.toolbarSide === 'right' ? 'selected' : ''}>右側（左利き向け）</option>
          </select>
        </div>
        <label class="toggle-row">
          <span>起動時に前回の作業状態を自動復元</span>
          <input type="checkbox" id="st-restore-session" ${this.settings.restoreLastSession !== false ? 'checked' : ''}>
        </label>
      </div>
      <div class="modal-footer">
        <button id="st-done" class="btn btn-primary">完了</button>
      </div>
    `;

    const close = () => {
      const nextTitle = container.querySelector('#st-title').value.trim();
      if (nextTitle && nextTitle !== this.project.title) {
        this.project.title = nextTitle;
        this.scheduleAutoSave();
      }
      backdrop.classList.add('hidden');
    };

    container.querySelector('#st-close').onclick = close;
    container.querySelector('#st-done').onclick = close;

    container.querySelector('#st-pen-only').onchange = (e) => {
      this.settings.penOnlyMode = e.target.checked;
      this.saveCurrentSettings();
    };
    container.querySelector('#st-theme').onchange = (e) => {
      this.settings.theme = e.target.value;
      this.app.applyAppearanceSettings();
      this.saveCurrentSettings();
      this.engine.requestRender();
    };
    const setAccent = (hex) => {
      this.settings.accentColor = hex;
      container.querySelector('#st-accent').value = hex;
      this.app.applyAppearanceSettings();
      this.saveCurrentSettings();
    };
    container.querySelectorAll('.st-accent-preset').forEach((b) => {
      b.onclick = () => setAccent(b.dataset.c);
    });
    container.querySelector('#st-accent').oninput = (e) => setAccent(e.target.value);

    container.querySelector('#st-ws-bg').oninput = (e) => {
      this.settings.workspaceBg = e.target.value;
      this.saveCurrentSettings();
      this.engine.requestRender();
    };
    container.querySelector('#st-ws-bg-reset').onclick = () => {
      this.settings.workspaceBg = '';
      this.saveCurrentSettings();
      this.engine.requestRender();
    };
    container.querySelector('#st-toolbar-side').onchange = (e) => {
      this.settings.toolbarSide = e.target.value;
      this.app.applyAppearanceSettings();
      this.saveCurrentSettings();
    };
    container.querySelector('#st-restore-session').onchange = (e) => {
      this.settings.restoreLastSession = e.target.checked;
      this.saveCurrentSettings();
    };

    backdrop.classList.remove('hidden');
  }

  showToast(msg) {
    this.app.showToast(msg);
  }
}

function blendTwoLayers(lowerPx, upperPx, upperOpacity, w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  ctx.putImageData(new ImageData(lowerPx, w, h), 0, 0);

  const u = document.createElement('canvas');
  u.width = w;
  u.height = h;
  u.getContext('2d').putImageData(new ImageData(upperPx, w, h), 0, 0);

  ctx.globalAlpha = upperOpacity / 100;
  ctx.drawImage(u, 0, 0);
  return new Uint8ClampedArray(ctx.getImageData(0, 0, w, h).data);
}
