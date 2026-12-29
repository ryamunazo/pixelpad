// ドット絵描画ツール（鉛筆/ブレゼンハム/ピクセルパーフェクト、消しゴム、バケツ、図形、矩形選択、スポイト）

import { hexToRgba, rgbaToHex, getPaletteById, findNearestPaletteColor, getColorLabel, rgbToHsv, hsvToRgb } from './palettes.js';

export class ToolEngine {
  constructor(editor) {
    this.editor = editor;
    this.currentTool = 'pencil'; // 'pencil' | 'eraser' | 'fill' | 'shape' | 'select' | 'eyedropper'
    this.lastDrawTool = 'pencil';
    this.shapeMode = 'line'; // 'line' | 'rect' | 'rect-fill' | 'ellipse' | 'ellipse-fill'
    this.fillRef = 'current'; // 'current' | 'all'
    this.brushSize = 1;
    this.colorHex = '#FFF1E8';

    // ストローク状態
    this._isDrawing = false;
    this._beforePixels = null;
    this._lastPoint = null;
    this._startPoint = null;
    this._strokePoints = []; // ピクセルパーフェクト用

    // 選択＆クリップボード
    this.selection = null; // { x, y, w, h }
    this.floating = null;  // { x, y, w, h, pixels }
    this.clipboard = null; // { w, h, pixels }
    this._selectDragMode = null; // 'new' | 'move'
    this._selectMoveOffset = { x: 0, y: 0 };
  }

  setTool(tool) {
    if (this.currentTool === 'select' && tool !== 'select') {
      this.commitFloating();
      this.selection = null;
      this.editor.engine.selection = null;
      this.editor.engine.floating = null;
      this.editor.engine.requestRender();
    }
    if (tool === 'pencil' || tool === 'eraser') {
      this.lastDrawTool = tool;
    }
    this.currentTool = tool;
  }

  togglePencilEraser() {
    if (this.currentTool === 'eraser') {
      this.setTool('pencil');
    } else {
      this.setTool('eraser');
    }
    return this.currentTool;
  }

  getActiveLayer() {
    const proj = this.editor.project;
    if (!proj) return null;
    const frame = proj.frames[this.editor.activeFrameIndex];
    return frame ? frame.layers[this.editor.activeLayerIndex] : null;
  }

  // ==================== ポインタ操作 ====================

  onPointerDown(cx, cy) {
    const proj = this.editor.project;
    const layer = this.getActiveLayer();
    if (!proj || !layer) return;

    if (this.currentTool === 'eyedropper') {
      this.pickColorAt(cx, cy);
      return;
    }

    if (this.currentTool === 'select') {
      this._onSelectDown(cx, cy);
      return;
    }

    if (!layer.visible) {
      this.editor.showToast('非表示レイヤーには描画できません');
      return;
    }

    if (this.currentTool === 'fill') {
      if (cx < 0 || cy < 0 || cx >= proj.width || cy >= proj.height) return;
      const before = new Uint8ClampedArray(layer.pixels);
      this._floodFill(cx, cy, layer);
      this.editor.history.pushLayerPixelChange(
        this.editor.activeFrameIndex,
        this.editor.activeLayerIndex,
        before,
        layer.pixels
      );
      this.editor.onCanvasMutated();
      return;
    }

    if (this.currentTool === 'pencil' || this.currentTool === 'eraser') {
      this._isDrawing = true;
      this._beforePixels = new Uint8ClampedArray(layer.pixels);
      this._lastPoint = { x: cx, y: cy };
      this._strokePoints = [{ x: cx, y: cy }];
      this._applyBrush(layer, cx, cy, this.currentTool === 'eraser');
      this.editor.engine.requestRender();
      return;
    }

    if (this.currentTool === 'shape') {
      this._isDrawing = true;
      this._beforePixels = new Uint8ClampedArray(layer.pixels);
      const sp = this._snapPoint(cx, cy, false);
      this._startPoint = sp;
      this._lastPoint = sp;
      this._updateShapePreview(sp.x, sp.y);
    }
  }

  onPointerMove(cx, cy) {
    const proj = this.editor.project;
    const layer = this.getActiveLayer();
    if (!proj || !layer) return;

    if (this.currentTool === 'eyedropper') {
      this.pickColorAt(cx, cy);
      return;
    }

    if (this.currentTool === 'select') {
      this._onSelectMove(cx, cy);
      return;
    }

    if (!this._isDrawing) return;

    if (this.currentTool === 'pencil' || this.currentTool === 'eraser') {
      const isEraser = this.currentTool === 'eraser';
      const pp = !isEraser && this.brushSize === 1 && this.editor.settings.pixelPerfect;
      const pts = bresenhamLine(this._lastPoint.x, this._lastPoint.y, cx, cy);
      for (let i = 1; i < pts.length; i++) {
        const p = pts[i];
        if (pp) {
          this._applyPixelPerfectStep(layer, p.x, p.y);
        } else {
          this._applyBrush(layer, p.x, p.y, isEraser);
        }
      }
      this._lastPoint = { x: cx, y: cy };
      this.editor.engine.requestRender();
      return;
    }

    if (this.currentTool === 'shape') {
      const ep = this._snapPoint(cx, cy, true);
      this._lastPoint = ep;
      this._updateShapePreview(ep.x, ep.y);
    }
  }

  onPointerUp() {
    const layer = this.getActiveLayer();
    if (this.currentTool === 'select') {
      this._onSelectUp();
      return;
    }
    if (!this._isDrawing || !layer) return;

    if (this.currentTool === 'shape' && this.editor.engine.previewPixels) {
      this._commitShapeToLayer(layer, this.editor.engine.previewPixels);
      this.editor.engine.previewPixels = null;
      this.editor.setDragMeasureText('');
    }

    this.editor.history.pushLayerPixelChange(
      this.editor.activeFrameIndex,
      this.editor.activeLayerIndex,
      this._beforePixels,
      layer.pixels
    );
    this._isDrawing = false;
    this._beforePixels = null;
    this._strokePoints = [];
    this.editor.onCanvasMutated();
  }

  /**
   * 2本指ジェスチャー割り込み時などに描画中ストロークを取り消す
   */
  cancelStroke() {
    if (!this._isDrawing) return;
    const layer = this.getActiveLayer();
    if (layer && this._beforePixels) {
      layer.pixels.set(this._beforePixels);
    }
    this.editor.engine.previewPixels = null;
    this._isDrawing = false;
    this._beforePixels = null;
    this._strokePoints = [];
    this.editor.engine.requestRender();
  }

  // ==================== ブラシ＆ピクセルパーフェクト ====================

  _applyBrush(layer, cx, cy, isEraser) {
    const w = this.editor.project.width;
    const h = this.editor.project.height;
    const size = this.brushSize;
    const half = Math.floor((size - 1) / 2);
    const rgba = isEraser ? [0, 0, 0, 0] : hexToRgba(this.colorHex, 255);
    const sym = this.editor.settings.symmetryMode || 'none';
    const tone = isEraser ? 'solid' : (this.editor.settings.tonePattern || 'solid');

    for (let dy = 0; dy < size; dy++) {
      const py = cy - half + dy;
      if (py < 0 || py >= h) continue;
      for (let dx = 0; dx < size; dx++) {
        const px = cx - half + dx;
        if (px < 0 || px >= w) continue;
        for (const sp of getSymmetryPoints(px, py, w, h, sym)) {
          if (!matchesTonePattern(sp.x, sp.y, tone)) continue;
          setPixel(layer.pixels, w, sp.x, sp.y, rgba, layer.alphaLock && !isEraser);
        }
      }
    }
  }

  _applyPixelPerfectStep(layer, x, y) {
    const w = this.editor.project.width;
    const h = this.editor.project.height;
    const rgba = hexToRgba(this.colorHex, 255);
    const sym = this.editor.settings.symmetryMode || 'none';
    const pts = this._strokePoints;
    const last = pts[pts.length - 1];
    if (last && last.x === x && last.y === y) return;

    // L字角チェック: a = pts[n-2], b = pts[n-1], c = (x, y)
    if (pts.length >= 2) {
      const a = pts[pts.length - 2];
      const b = pts[pts.length - 1];
      const isDiagAC = Math.abs(a.x - x) === 1 && Math.abs(a.y - y) === 1;
      const isOrthoAB = (Math.abs(a.x - b.x) + Math.abs(a.y - b.y)) === 1;
      const isOrthoBC = (Math.abs(b.x - x) + Math.abs(b.y - y)) === 1;
      if (isDiagAC && isOrthoAB && isOrthoBC) {
        // b をストローク開始前のピクセルに戻し、点列から除去
        if (b.x >= 0 && b.y >= 0 && b.x < w && b.y < h) {
          for (const sp of getSymmetryPoints(b.x, b.y, w, h, sym)) {
            const idx = (sp.y * w + sp.x) * 4;
            layer.pixels[idx] = this._beforePixels[idx];
            layer.pixels[idx + 1] = this._beforePixels[idx + 1];
            layer.pixels[idx + 2] = this._beforePixels[idx + 2];
            layer.pixels[idx + 3] = this._beforePixels[idx + 3];
          }
        }
        pts.pop();
      }
    }

    if (x >= 0 && y >= 0 && x < w && y < h) {
      const tone = this.editor.settings.tonePattern || 'solid';
      for (const sp of getSymmetryPoints(x, y, w, h, sym)) {
        if (!matchesTonePattern(sp.x, sp.y, tone)) continue;
        setPixel(layer.pixels, w, sp.x, sp.y, rgba, layer.alphaLock);
      }
    }
    pts.push({ x, y });
  }

  /**
   * 1pxアウトライン（縁取り）自動生成
   */
  applyOutline() {
    const proj = this.editor.project;
    const layer = this.getActiveLayer();
    if (!proj || !layer) return;
    if (!layer.visible) {
      this.editor.showToast('非表示レイヤーには実行できません');
      return;
    }
    const w = proj.width;
    const h = proj.height;
    const before = new Uint8ClampedArray(layer.pixels);
    const rgba = hexToRgba(this.colorHex, 255);
    const src = before;

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        if (src[idx + 3] > 0) continue; // 既に塗られている場所はそのまま
        const hasOpaqueNeighbor =
          (x > 0 && src[(y * w + (x - 1)) * 4 + 3] > 0) ||
          (x < w - 1 && src[(y * w + (x + 1)) * 4 + 3] > 0) ||
          (y > 0 && src[((y - 1) * w + x) * 4 + 3] > 0) ||
          (y < h - 1 && src[((y + 1) * w + x) * 4 + 3] > 0);
        if (hasOpaqueNeighbor) {
          layer.pixels[idx] = rgba[0];
          layer.pixels[idx + 1] = rgba[1];
          layer.pixels[idx + 2] = rgba[2];
          layer.pixels[idx + 3] = rgba[3];
        }
      }
    }

    this.editor.history.pushLayerPixelChange(
      this.editor.activeFrameIndex,
      this.editor.activeLayerIndex,
      before,
      layer.pixels
    );
    this.editor.onCanvasMutated();
    this.editor.showToast('現在色で1px縁取りを追加しました');
  }

  /**
   * 色の一括置換（ライブ色変え / 2Pカラー作成）
   * @param {string} fromHex
   * @param {string} toHex
   * @param {'layer'|'frame'|'all'} scope
   */
  replaceColor(fromHex, toHex, scope = 'frame') {
    const proj = this.editor.project;
    if (!proj) return 0;
    const fromRgba = hexToRgba(fromHex, 255);
    const toRgba = hexToRgba(toHex, 255);
    const before = this.editor.history.captureFullState(proj, this.editor.activeFrameIndex, this.editor.activeLayerIndex);

    const targets = this._collectScopeLayers(scope);
    let replaced = 0;
    for (const layer of targets) {
      const px = layer.pixels;
      for (let i = 0; i < px.length; i += 4) {
        if (px[i + 3] === 0) continue;
        if (px[i] === fromRgba[0] && px[i + 1] === fromRgba[1] && px[i + 2] === fromRgba[2]) {
          px[i] = toRgba[0];
          px[i + 1] = toRgba[1];
          px[i + 2] = toRgba[2];
          replaced++;
        }
      }
    }

    if (replaced > 0) {
      const after = this.editor.history.captureFullState(proj, this.editor.activeFrameIndex, this.editor.activeLayerIndex);
      this.editor.history.pushFullSnapshot(before, after);
      this.editor.onStructureMutated();
    }
    return replaced;
  }

  /**
   * 色調補正（色相・彩度・明度の一括調整）
   * @param {number} dHue -180..180
   * @param {number} dSat -100..100
   * @param {number} dVal -100..100
   * @param {'layer'|'frame'|'all'} scope
   */
  adjustHsv(dHue, dSat, dVal, scope = 'layer') {
    const proj = this.editor.project;
    if (!proj) return;
    const before = this.editor.history.captureFullState(proj, this.editor.activeFrameIndex, this.editor.activeLayerIndex);
    const targets = this._collectScopeLayers(scope);

    for (const layer of targets) {
      const px = layer.pixels;
      for (let i = 0; i < px.length; i += 4) {
        if (px[i + 3] === 0) continue;
        const hsv = rgbToHsv(px[i], px[i + 1], px[i + 2]);
        const nh = (hsv.h + dHue + 360) % 360;
        const ns = Math.max(0, Math.min(1, hsv.s + dSat / 100));
        const nv = Math.max(0, Math.min(1, hsv.v + dVal / 100));
        const [r, g, b] = hsvToRgb(nh, ns, nv);
        px[i] = r;
        px[i + 1] = g;
        px[i + 2] = b;
      }
    }

    const after = this.editor.history.captureFullState(proj, this.editor.activeFrameIndex, this.editor.activeLayerIndex);
    this.editor.history.pushFullSnapshot(before, after);
    this.editor.onStructureMutated();
  }

  _collectScopeLayers(scope) {
    const proj = this.editor.project;
    if (scope === 'layer') {
      const l = this.getActiveLayer();
      return l ? [l] : [];
    }
    if (scope === 'frame') {
      const f = proj.frames[this.editor.activeFrameIndex];
      return f ? f.layers : [];
    }
    const list = [];
    for (const f of proj.frames) {
      for (const l of f.layers) list.push(l);
    }
    return list;
  }

  _snapPoint(x, y, isEnd) {
    const tile = Number(this.editor.settings.tileGridSize) || 0;
    if (!this.editor.settings.snapToGrid || tile <= 0) return { x, y };
    const w = this.editor.project.width;
    const h = this.editor.project.height;
    let sx = Math.floor(x / tile) * tile;
    let sy = Math.floor(y / tile) * tile;
    if (isEnd) {
      sx = Math.min(w - 1, sx + tile - 1);
      sy = Math.min(h - 1, sy + tile - 1);
    }
    return { x: Math.max(0, Math.min(w - 1, sx)), y: Math.max(0, Math.min(h - 1, sy)) };
  }

  // ==================== バケツ塗りつぶし（キューBFS） ====================

  _floodFill(sx, sy, layer) {
    const proj = this.editor.project;
    const w = proj.width;
    const h = proj.height;
    const rgba = hexToRgba(this.colorHex, 255);

    // 参照先ピクセル配列を取得
    let refPixels = layer.pixels;
    if (this.fillRef === 'all') {
      this.editor.engine.compositeFrameToCanvas(
        this.editor.activeFrameIndex,
        this.editor.engine._compCanvas,
        this.editor.engine._compCtx
      );
      refPixels = this.editor.engine._compCtx.getImageData(0, 0, w, h).data;
    }

    const startIdx = (sy * w + sx) * 4;
    const tr = refPixels[startIdx];
    const tg = refPixels[startIdx + 1];
    const tb = refPixels[startIdx + 2];
    const ta = refPixels[startIdx + 3];

    if (this.fillRef === 'current' && tr === rgba[0] && tg === rgba[1] && tb === rgba[2] && ta === rgba[3]) {
      return;
    }

    const visited = new Uint8Array(w * h);
    const queue = new Int32Array(w * h);
    let head = 0;
    let tail = 0;
    queue[tail++] = sy * w + sx;
    visited[sy * w + sx] = 1;

    const tone = this.editor.settings.tonePattern || 'solid';
    while (head < tail) {
      const pos = queue[head++];
      const x = pos % w;
      const y = (pos - x) / w;

      if (matchesTonePattern(x, y, tone)) {
        setPixel(layer.pixels, w, x, y, rgba, layer.alphaLock);
      }

      const neighbors = [
        x > 0 ? pos - 1 : -1,
        x < w - 1 ? pos + 1 : -1,
        y > 0 ? pos - w : -1,
        y < h - 1 ? pos + w : -1
      ];

      for (let i = 0; i < 4; i++) {
        const npos = neighbors[i];
        if (npos < 0 || visited[npos]) continue;
        const ni = npos * 4;
        if (
          refPixels[ni] === tr &&
          refPixels[ni + 1] === tg &&
          refPixels[ni + 2] === tb &&
          refPixels[ni + 3] === ta
        ) {
          visited[npos] = 1;
          queue[tail++] = npos;
        }
      }
    }
  }

  // ==================== 図形ツール ====================

  _updateShapePreview(x1, y1) {
    const w = this.editor.project.width;
    const h = this.editor.project.height;
    const buf = new Uint8ClampedArray(w * h * 4);
    const rgba = hexToRgba(this.colorHex, 255);
    const x0 = this._startPoint.x;
    const y0 = this._startPoint.y;

    const sym = this.editor.settings.symmetryMode || 'none';
    const tone = this.editor.settings.tonePattern || 'solid';
    const plot = (x, y) => {
      if (x < 0 || y < 0 || x >= w || y >= h) return;
      for (const sp of getSymmetryPoints(x, y, w, h, sym)) {
        if (!matchesTonePattern(sp.x, sp.y, tone)) continue;
        const idx = (sp.y * w + sp.x) * 4;
        buf[idx] = rgba[0];
        buf[idx + 1] = rgba[1];
        buf[idx + 2] = rgba[2];
        buf[idx + 3] = rgba[3];
      }
    };

    // ドラッグ中の寸法・角度をステータスバーへ通知
    const dw = Math.abs(x1 - x0) + 1;
    const dh = Math.abs(y1 - y0) + 1;
    if (this.shapeMode === 'line') {
      const deg = Math.round((Math.atan2(y1 - y0, x1 - x0) * 180 / Math.PI + 360) % 360);
      const dist = Math.hypot(x1 - x0, y1 - y0).toFixed(1);
      this.editor.setDragMeasureText(`${dw}×${dh} L:${dist} ${deg}°`);
    } else {
      this.editor.setDragMeasureText(`${dw}×${dh} (${Math.min(x0, x1)},${Math.min(y0, y1)})`);
    }

    if (this.shapeMode === 'line') {
      for (const p of bresenhamLine(x0, y0, x1, y1)) plot(p.x, p.y);
    } else if (this.shapeMode === 'rect' || this.shapeMode === 'rect-fill') {
      const minX = Math.min(x0, x1), maxX = Math.max(x0, x1);
      const minY = Math.min(y0, y1), maxY = Math.max(y0, y1);
      if (this.shapeMode === 'rect-fill') {
        for (let y = minY; y <= maxY; y++) {
          for (let x = minX; x <= maxX; x++) plot(x, y);
        }
      } else {
        for (let x = minX; x <= maxX; x++) { plot(x, minY); plot(x, maxY); }
        for (let y = minY; y <= maxY; y++) { plot(minX, y); plot(maxX, y); }
      }
    } else if (this.shapeMode === 'ellipse' || this.shapeMode === 'ellipse-fill') {
      drawPixelEllipse(x0, y0, x1, y1, this.shapeMode === 'ellipse-fill', plot);
    }

    this.editor.engine.previewPixels = buf;
    this.editor.engine.requestRender();
  }

  _commitShapeToLayer(layer, previewBuf) {
    const w = this.editor.project.width;
    const h = this.editor.project.height;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        if (previewBuf[idx + 3] === 0) continue;
        setPixel(layer.pixels, w, x, y, [previewBuf[idx], previewBuf[idx + 1], previewBuf[idx + 2], previewBuf[idx + 3]], layer.alphaLock);
      }
    }
  }

  // ==================== スポイト ====================

  pickColorAt(cx, cy, showLoupePos = null) {
    const proj = this.editor.project;
    if (!proj) return null;
    const [r, g, b, a] = this.editor.engine.sampleCompositePixel(cx, cy);
    let hex = rgbaToHex(r, g, b);
    let label = '';

    if (a > 0) {
      const pal = getPaletteById(proj.paletteId);
      if (proj.paletteLocked && !pal.isFree) {
        hex = findNearestPaletteColor(r, g, b, pal.colors);
        const idx = pal.colors.indexOf(hex);
        if (idx >= 0) label = getColorLabel(pal, idx);
      } else if (pal && pal.colors) {
        const idx = pal.colors.indexOf(hex);
        if (idx >= 0) label = getColorLabel(pal, idx);
      }
      this.editor.setActiveColor(hex);
    }

    if (showLoupePos) {
      this.editor.engine.loupe = {
        screenX: showLoupePos.screenX,
        screenY: showLoupePos.screenY,
        cx,
        cy,
        hex,
        label,
        alpha: a
      };
      this.editor.engine.requestRender();
    }
    return { hex, alpha: a };
  }

  hideLoupe() {
    if (this.editor.engine.loupe) {
      this.editor.engine.loupe = null;
      this.editor.engine.requestRender();
    }
  }

  // ==================== 矩形選択 ====================

  _onSelectDown(cx, cy) {
    const s = this.selection;
    if (s && cx >= s.x && cx < s.x + s.w && cy >= s.y && cy < s.y + s.h) {
      // 選択範囲内のドラッグ -> 移動開始
      this._selectDragMode = 'move';
      this._selectMoveOffset = { x: cx - s.x, y: cy - s.y };
      if (!this.floating) {
        this._liftSelectionToFloating();
      }
    } else {
      // 既存のフローティングを確定してから新規選択
      this.commitFloating();
      this._selectDragMode = 'new';
      const sp = this._snapPoint(cx, cy, false);
      this._startPoint = sp;
      this.selection = { x: sp.x, y: sp.y, w: 1, h: 1 };
      this.editor.engine.selection = this.selection;
      this.editor.engine.requestRender();
    }
  }

  _onSelectMove(cx, cy) {
    const proj = this.editor.project;
    if (this._selectDragMode === 'new' && this._startPoint) {
      const ep = this._snapPoint(cx, cy, true);
      const x0 = Math.max(0, Math.min(proj.width - 1, this._startPoint.x));
      const y0 = Math.max(0, Math.min(proj.height - 1, this._startPoint.y));
      const x1 = Math.max(0, Math.min(proj.width - 1, ep.x));
      const y1 = Math.max(0, Math.min(proj.height - 1, ep.y));
      this.selection = {
        x: Math.min(x0, x1),
        y: Math.min(y0, y1),
        w: Math.abs(x1 - x0) + 1,
        h: Math.abs(y1 - y0) + 1
      };
      this.editor.engine.selection = this.selection;
      this.editor.setDragMeasureText(`選択 ${this.selection.w}×${this.selection.h}`);
      this.editor.engine.requestRender();
    } else if (this._selectDragMode === 'move' && this.floating) {
      const nx = cx - this._selectMoveOffset.x;
      const ny = cy - this._selectMoveOffset.y;
      this.floating.x = nx;
      this.floating.y = ny;
      this.selection.x = nx;
      this.selection.y = ny;
      this.editor.engine.selection = this.selection;
      this.editor.engine.floating = this.floating;
      this.editor.engine.requestRender();
    }
  }

  _onSelectUp() {
    this._selectDragMode = null;
    this.editor.setDragMeasureText('');
    this.editor.updateToolSubbar();
  }

  _liftSelectionToFloating() {
    const layer = this.getActiveLayer();
    const s = this.selection;
    if (!layer || !s) return;
    const w = this.editor.project.width;
    const h = this.editor.project.height;
    this._floatingBeforeLayer = new Uint8ClampedArray(layer.pixels);
    const buf = new Uint8ClampedArray(s.w * s.h * 4);

    for (let dy = 0; dy < s.h; dy++) {
      const sy = s.y + dy;
      if (sy < 0 || sy >= h) continue;
      for (let dx = 0; dx < s.w; dx++) {
        const sx = s.x + dx;
        if (sx < 0 || sx >= w) continue;
        const srcIdx = (sy * w + sx) * 4;
        const dstIdx = (dy * s.w + dx) * 4;
        buf[dstIdx] = layer.pixels[srcIdx];
        buf[dstIdx + 1] = layer.pixels[srcIdx + 1];
        buf[dstIdx + 2] = layer.pixels[srcIdx + 2];
        buf[dstIdx + 3] = layer.pixels[srcIdx + 3];
        // 元レイヤーから切り抜き
        layer.pixels[srcIdx] = 0;
        layer.pixels[srcIdx + 1] = 0;
        layer.pixels[srcIdx + 2] = 0;
        layer.pixels[srcIdx + 3] = 0;
      }
    }
    this.floating = { x: s.x, y: s.y, w: s.w, h: s.h, pixels: buf };
    this.editor.engine.floating = this.floating;
  }

  commitFloating() {
    if (!this.floating) return;
    const layer = this.getActiveLayer();
    if (!layer) return;
    const w = this.editor.project.width;
    const h = this.editor.project.height;
    const before = this._floatingBeforeLayer || new Uint8ClampedArray(layer.pixels);
    const fl = this.floating;

    for (let dy = 0; dy < fl.h; dy++) {
      const ty = fl.y + dy;
      if (ty < 0 || ty >= h) continue;
      for (let dx = 0; dx < fl.w; dx++) {
        const tx = fl.x + dx;
        if (tx < 0 || tx >= w) continue;
        const srcIdx = (dy * fl.w + dx) * 4;
        if (fl.pixels[srcIdx + 3] === 0) continue;
        const dstIdx = (ty * w + tx) * 4;
        layer.pixels[dstIdx] = fl.pixels[srcIdx];
        layer.pixels[dstIdx + 1] = fl.pixels[srcIdx + 1];
        layer.pixels[dstIdx + 2] = fl.pixels[srcIdx + 2];
        layer.pixels[dstIdx + 3] = fl.pixels[srcIdx + 3];
      }
    }

    this.floating = null;
    this._floatingBeforeLayer = null;
    this.editor.engine.floating = null;
    this.editor.history.pushLayerPixelChange(
      this.editor.activeFrameIndex,
      this.editor.activeLayerIndex,
      before,
      layer.pixels
    );
    this.editor.onCanvasMutated();
  }

  selectionAction(action) {
    const layer = this.getActiveLayer();
    if (!layer) return;

    if (action === 'paste') {
      if (!this.clipboard) {
        this.editor.showToast('クリップボードが空です');
        return;
      }
      this.commitFloating();
      this._floatingBeforeLayer = new Uint8ClampedArray(layer.pixels);
      this.floating = {
        x: 0,
        y: 0,
        w: this.clipboard.w,
        h: this.clipboard.h,
        pixels: new Uint8ClampedArray(this.clipboard.pixels)
      };
      this.selection = { x: 0, y: 0, w: this.clipboard.w, h: this.clipboard.h };
      this.editor.engine.selection = this.selection;
      this.editor.engine.floating = this.floating;
      this.editor.engine.requestRender();
      this.editor.showToast('貼り付けました（ドラッグで移動可）');
      return;
    }

    if (!this.selection) return;

    if (action === 'deselect') {
      this.commitFloating();
      this.selection = null;
      this.editor.engine.selection = null;
      this.editor.engine.requestRender();
      this.editor.updateToolSubbar();
      return;
    }

    if (action === 'copy') {
      const data = this._extractSelectionPixels();
      this.clipboard = { w: this.selection.w, h: this.selection.h, pixels: data };
      this.editor.showToast('選択範囲をコピーしました');
      return;
    }

    if (action === 'cut') {
      if (!this.floating) this._liftSelectionToFloating();
      this.clipboard = {
        w: this.floating.w,
        h: this.floating.h,
        pixels: new Uint8ClampedArray(this.floating.pixels)
      };
      const before = this._floatingBeforeLayer;
      this.floating = null;
      this._floatingBeforeLayer = null;
      this.editor.engine.floating = null;
      this.editor.history.pushLayerPixelChange(
        this.editor.activeFrameIndex,
        this.editor.activeLayerIndex,
        before,
        layer.pixels
      );
      this.editor.onCanvasMutated();
      this.editor.showToast('切り取りました');
      return;
    }

    if (action === 'delete') {
      if (!this.floating) this._liftSelectionToFloating();
      const before = this._floatingBeforeLayer;
      this.floating = null;
      this._floatingBeforeLayer = null;
      this.editor.engine.floating = null;
      this.editor.history.pushLayerPixelChange(
        this.editor.activeFrameIndex,
        this.editor.activeLayerIndex,
        before,
        layer.pixels
      );
      this.editor.onCanvasMutated();
      return;
    }

    if (action === 'duplicate') {
      const data = this._extractSelectionPixels();
      this.commitFloating();
      this._floatingBeforeLayer = new Uint8ClampedArray(layer.pixels);
      const nx = Math.min(this.editor.project.width - 1, this.selection.x + 2);
      const ny = Math.min(this.editor.project.height - 1, this.selection.y + 2);
      this.floating = { x: nx, y: ny, w: this.selection.w, h: this.selection.h, pixels: data };
      this.selection = { x: nx, y: ny, w: this.selection.w, h: this.selection.h };
      this.editor.engine.selection = this.selection;
      this.editor.engine.floating = this.floating;
      this.editor.engine.requestRender();
      return;
    }

    // 変形系（左右反転 / 上下反転 / 90度回転）
    if (!this.floating) this._liftSelectionToFloating();
    const fl = this.floating;

    if (action === 'flipH') {
      const out = new Uint8ClampedArray(fl.pixels.length);
      for (let y = 0; y < fl.h; y++) {
        for (let x = 0; x < fl.w; x++) {
          const si = (y * fl.w + x) * 4;
          const di = (y * fl.w + (fl.w - 1 - x)) * 4;
          out[di] = fl.pixels[si]; out[di + 1] = fl.pixels[si + 1];
          out[di + 2] = fl.pixels[si + 2]; out[di + 3] = fl.pixels[si + 3];
        }
      }
      fl.pixels = out;
    } else if (action === 'flipV') {
      const out = new Uint8ClampedArray(fl.pixels.length);
      for (let y = 0; y < fl.h; y++) {
        for (let x = 0; x < fl.w; x++) {
          const si = (y * fl.w + x) * 4;
          const di = ((fl.h - 1 - y) * fl.w + x) * 4;
          out[di] = fl.pixels[si]; out[di + 1] = fl.pixels[si + 1];
          out[di + 2] = fl.pixels[si + 2]; out[di + 3] = fl.pixels[si + 3];
        }
      }
      fl.pixels = out;
    } else if (action === 'rotate90') {
      const nw = fl.h;
      const nh = fl.w;
      const out = new Uint8ClampedArray(nw * nh * 4);
      for (let y = 0; y < fl.h; y++) {
        for (let x = 0; x < fl.w; x++) {
          const si = (y * fl.w + x) * 4;
          const nx = fl.h - 1 - y;
          const ny = x;
          const di = (ny * nw + nx) * 4;
          out[di] = fl.pixels[si]; out[di + 1] = fl.pixels[si + 1];
          out[di + 2] = fl.pixels[si + 2]; out[di + 3] = fl.pixels[si + 3];
        }
      }
      fl.w = nw;
      fl.h = nh;
      fl.pixels = out;
      this.selection.w = nw;
      this.selection.h = nh;
    }
    this.editor.engine.requestRender();
  }

  _extractSelectionPixels() {
    if (this.floating) return new Uint8ClampedArray(this.floating.pixels);
    const layer = this.getActiveLayer();
    const s = this.selection;
    const w = this.editor.project.width;
    const h = this.editor.project.height;
    const buf = new Uint8ClampedArray(s.w * s.h * 4);
    for (let dy = 0; dy < s.h; dy++) {
      const sy = s.y + dy;
      if (sy < 0 || sy >= h) continue;
      for (let dx = 0; dx < s.w; dx++) {
        const sx = s.x + dx;
        if (sx < 0 || sx >= w) continue;
        const si = (sy * w + sx) * 4;
        const di = (dy * s.w + dx) * 4;
        buf[di] = layer.pixels[si]; buf[di + 1] = layer.pixels[si + 1];
        buf[di + 2] = layer.pixels[si + 2]; buf[di + 3] = layer.pixels[si + 3];
      }
    }
    return buf;
  }
}

// ==================== アルゴリズムヘルパー ====================

function setPixel(pixels, width, x, y, rgba, alphaLock) {
  const idx = (y * width + x) * 4;
  if (alphaLock && pixels[idx + 3] === 0) return;
  pixels[idx] = rgba[0];
  pixels[idx + 1] = rgba[1];
  pixels[idx + 2] = rgba[2];
  pixels[idx + 3] = rgba[3];
}

export function matchesTonePattern(x, y, pattern) {
  if (!pattern || pattern === 'solid') return true;
  const px = ((x % 2) + 2) % 2;
  const py = ((y % 2) + 2) % 2;
  if (pattern === '50') return (px + py) % 2 === 0;
  if (pattern === '25') return px === 0 && py === 0;
  if (pattern === '75') return !(px === 1 && py === 1);
  return true;
}

export function getSymmetryPoints(x, y, w, h, mode) {
  const pts = [{ x, y }];
  const mx = w - 1 - x;
  const my = h - 1 - y;
  if (mode === 'x') {
    if (mx !== x) pts.push({ x: mx, y });
  } else if (mode === 'y') {
    if (my !== y) pts.push({ x, y: my });
  } else if (mode === 'xy') {
    if (mx !== x) pts.push({ x: mx, y });
    if (my !== y) pts.push({ x, y: my });
    if (mx !== x && my !== y) pts.push({ x: mx, y: my });
  }
  return pts;
}

export function bresenhamLine(x0, y0, x1, y1) {
  const pts = [];
  let dx = Math.abs(x1 - x0);
  let dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx - dy;

  while (true) {
    pts.push({ x: x0, y: y0 });
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 > -dy) { err -= dy; x0 += sx; }
    if (e2 < dx) { err += dx; y0 += sy; }
  }
  return pts;
}

function drawPixelEllipse(x0, y0, x1, y1, filled, plot) {
  const minX = Math.min(x0, x1);
  const maxX = Math.max(x0, x1);
  const minY = Math.min(y0, y1);
  const maxY = Math.max(y0, y1);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const rx = (maxX - minX) / 2;
  const ry = (maxY - minY) / 2;

  if (rx < 0.5 && ry < 0.5) {
    plot(minX, minY);
    return;
  }
  if (rx < 0.5) {
    for (let y = minY; y <= maxY; y++) plot(minX, y);
    return;
  }
  if (ry < 0.5) {
    for (let x = minX; x <= maxX; x++) plot(x, minY);
    return;
  }

  if (filled) {
    for (let y = minY; y <= maxY; y++) {
      const dy = (y - cy) / (ry + 0.25);
      const val = 1 - dy * dy;
      if (val < 0) continue;
      const span = Math.sqrt(val) * (rx + 0.25);
      const lx = Math.ceil(cx - span);
      const rxEnd = Math.floor(cx + span);
      for (let x = lx; x <= rxEnd; x++) plot(x, y);
    }
  } else {
    // 境界ピクセルをスキャンライン法で綺麗にプロット
    const steps = Math.max(16, Math.ceil(Math.PI * 2 * Math.max(rx, ry) * 2));
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      const px = Math.round(cx + Math.cos(a) * rx);
      const py = Math.round(cy + Math.sin(a) * ry);
      plot(px, py);
    }
  }
}
