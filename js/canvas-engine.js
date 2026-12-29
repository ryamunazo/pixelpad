// キャンバス描画エンジン（ズーム/パン座標変換、レイヤー合成、オニオンスキン、グリッド、ルーペ）

import { getBgRgba, getPaletteById, rgbaToHex } from './palettes.js';
import { compositeFramePixels } from './db.js';

export class CanvasEngine {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });

    this.project = null;
    this.activeFrameIndex = 0;
    this.settings = {};

    // ビュー状態（scale = 1ドットあたりのCSSピクセル数。1.0 = 100%, 0.5 = 50%, 64 = 6400%）
    this.scale = 16;
    this.offsetX = 100;
    this.offsetY = 100;
    this.flipDisplayX = false;

    // オーバーレイ状態
    this.previewPixels = null; // Uint8ClampedArray (図形プレビュー等)
    this.selection = null;     // { x, y, w, h }
    this.floating = null;      // { x, y, w, h, pixels }
    this.loupe = null;         // { screenX, screenY, cx, cy, hex, label, alpha }

    // オフスクリーン合成用
    this._compCanvas = document.createElement('canvas');
    this._compCtx = this._compCanvas.getContext('2d');
    this._layerCanvas = document.createElement('canvas');
    this._layerCtx = this._layerCanvas.getContext('2d');
    this._onionCanvas = document.createElement('canvas');
    this._onionCtx = this._onionCanvas.getContext('2d');

    this._needsRender = false;
    this._antsOffset = 0;

    this._resizeObserver = new ResizeObserver(() => this.resize());
    this._resizeObserver.observe(canvas.parentElement || document.body);
    this.resize();
  }

  setProject(project, settings) {
    this.project = project;
    this.settings = settings || {};
    this.activeFrameIndex = 0;
    if (project) {
      this._compCanvas.width = project.width;
      this._compCanvas.height = project.height;
      this._layerCanvas.width = project.width;
      this._layerCanvas.height = project.height;
      this._onionCanvas.width = project.width;
      this._onionCanvas.height = project.height;
    }
    this.requestRender();
  }

  resize() {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const rect = parent.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.cssWidth = Math.max(1, rect.width);
    this.cssHeight = Math.max(1, rect.height);
    this.canvas.width = Math.round(this.cssWidth * dpr);
    this.canvas.height = Math.round(this.cssHeight * dpr);
    this.dpr = dpr;
    this.requestRender();
  }

  fitToScreen(padLeft = 64, padRight = 24, padTop = 24, padBottom = 24) {
    if (!this.project) return;
    const availW = Math.max(64, this.cssWidth - padLeft - padRight);
    const availH = Math.max(64, this.cssHeight - padTop - padBottom);
    const s = Math.min(availW / this.project.width, availH / this.project.height) * 0.9;
    this.scale = Math.max(0.5, Math.min(64, s));
    const drawW = this.project.width * this.scale;
    const drawH = this.project.height * this.scale;
    this.offsetX = padLeft + (availW - drawW) / 2;
    this.offsetY = padTop + (availH - drawH) / 2;
    this.requestRender();
  }

  zoomAt(factor, screenX, screenY) {
    const prevScale = this.scale;
    const nextScale = Math.max(0.5, Math.min(64, prevScale * factor));
    const ratio = nextScale / prevScale;
    this.offsetX = screenX - (screenX - this.offsetX) * ratio;
    this.offsetY = screenY - (screenY - this.offsetY) * ratio;
    this.scale = nextScale;
    this.requestRender();
  }

  panBy(dx, dy) {
    this.offsetX += dx;
    this.offsetY += dy;
    this.requestRender();
  }

  getZoomPercent() {
    return Math.round(this.scale * 100);
  }

  screenToCanvas(clientX, clientY) {
    if (!this.project) return { x: -1, y: -1 };
    const rect = this.canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    let cx = Math.floor((sx - this.offsetX) / this.scale);
    const cy = Math.floor((sy - this.offsetY) / this.scale);
    if (this.flipDisplayX) {
      cx = this.project.width - 1 - cx;
    }
    return { x: cx, y: cy, screenX: sx, screenY: sy };
  }

  requestRender() {
    if (this._needsRender) return;
    this._needsRender = true;
    requestAnimationFrame(() => {
      this._needsRender = false;
      this.render();
    });
  }

  compositeFrameToCanvas(frameIndex, targetCanvas, targetCtx) {
    const proj = this.project;
    if (!proj || !proj.frames[frameIndex]) return;
    const w = proj.width;
    const h = proj.height;
    if (targetCanvas.width !== w || targetCanvas.height !== h) {
      targetCanvas.width = w;
      targetCanvas.height = h;
    }
    const merged = compositeFramePixels(proj.frames[frameIndex], w, h, null);
    targetCtx.putImageData(new ImageData(merged, w, h), 0, 0);
  }

  sampleCompositePixel(cx, cy, frameIndex = this.activeFrameIndex) {
    if (!this.project) return [0, 0, 0, 0];
    if (cx < 0 || cy < 0 || cx >= this.project.width || cy >= this.project.height) return [0, 0, 0, 0];
    this.compositeFrameToCanvas(frameIndex, this._compCanvas, this._compCtx);
    const data = this._compCtx.getImageData(cx, cy, 1, 1).data;
    return [data[0], data[1], data[2], data[3]];
  }

  render() {
    const ctx = this.ctx;
    const dpr = this.dpr || 1;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 背景クリア
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    ctx.fillStyle = this.settings.workspaceBg || (isLight ? '#d8d8d8' : '#121212');
    ctx.fillRect(0, 0, this.cssWidth, this.cssHeight);

    if (!this.project) {
      ctx.restore();
      return;
    }

    const proj = this.project;
    const w = proj.width;
    const h = proj.height;
    const drawW = w * this.scale;
    const drawH = h * this.scale;

    ctx.save();
    // キャンバス枠のクリッピングと反転対応
    if (this.flipDisplayX) {
      ctx.translate(this.offsetX + drawW, this.offsetY);
      ctx.scale(-1, 1);
    } else {
      ctx.translate(this.offsetX, this.offsetY);
    }

    // 1. キャンバス背景（チェッカーボードまたは指定背景色）
    this._drawCanvasBackground(ctx, w, h, drawW, drawH);

    // 2. オニオンスキン（背面）
    const onionPos = this.settings.onionPosition || 'back';
    if (this.settings.onionEnabled && onionPos === 'back' && proj.frames.length > 1) {
      this._drawOnionSkin(ctx, drawW, drawH);
    }

    // 3. 現在フレーム合成＆描画
    this.compositeFrameToCanvas(this.activeFrameIndex, this._compCanvas, this._compCtx);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this._compCanvas, 0, 0, w, h, 0, 0, drawW, drawH);

    // 4. 選択フローティングバッファ
    if (this.floating) {
      const fl = this.floating;
      const fc = document.createElement('canvas');
      fc.width = fl.w;
      fc.height = fl.h;
      fc.getContext('2d').putImageData(new ImageData(fl.pixels, fl.w, fl.h), 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(fc, 0, 0, fl.w, fl.h, fl.x * this.scale, fl.y * this.scale, fl.w * this.scale, fl.h * this.scale);
    }

    // 5. 図形などの描画中プレビュー
    if (this.previewPixels) {
      this._layerCtx.putImageData(new ImageData(this.previewPixels, w, h), 0, 0);
      ctx.save();
      ctx.globalAlpha = 0.85;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(this._layerCanvas, 0, 0, w, h, 0, 0, drawW, drawH);
      ctx.restore();
    }

    // 6. オニオンスキン（前面）
    if (this.settings.onionEnabled && onionPos === 'front' && proj.frames.length > 1) {
      this._drawOnionSkin(ctx, drawW, drawH);
    }

    // 7. グリッド＆タイル補助線
    this._drawGrids(ctx, w, h, drawW, drawH);

    // 8. キャンバス外枠
    ctx.strokeStyle = isLight ? 'rgba(0,0,0,0.45)' : 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 1;
    ctx.strokeRect(-0.5, -0.5, drawW + 1, drawH + 1);

    // 9. 選択範囲の枠
    if (this.selection) {
      const s = this.selection;
      const sx = s.x * this.scale;
      const sy = s.y * this.scale;
      const sw = s.w * this.scale;
      const sh = s.h * this.scale;
      ctx.save();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#000000';
      ctx.strokeRect(sx + 0.5, sy + 0.5, sw - 1, sh - 1);
      ctx.strokeStyle = '#ffffff';
      ctx.setLineDash([4, 4]);
      ctx.strokeRect(sx + 0.5, sy + 0.5, sw - 1, sh - 1);
      ctx.restore();
    }

    ctx.restore();

    // 10. スポイトルーペ（画面座標で描画）
    if (this.loupe) {
      this._drawLoupe(ctx, this.loupe);
    }

    ctx.restore();
  }

  _drawCanvasBackground(ctx, w, h, drawW, drawH) {
    const pal = getPaletteById(this.project.paletteId);
    const bg = getBgRgba(this.project.bgMode, pal);
    if (bg[3] > 0) {
      ctx.fillStyle = `rgb(${bg[0]},${bg[1]},${bg[2]})`;
      ctx.fillRect(0, 0, drawW, drawH);
      return;
    }
    // 透過時の背景表示スタイル（ダーク市松 / ライト市松 / 真っ白 / 真っ黒）
    const style = this.settings.checkerStyle || 'dark';
    if (style === 'white') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, drawW, drawH);
      return;
    }
    if (style === 'black') {
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, drawW, drawH);
      return;
    }

    const c1 = style === 'light' ? '#e6e6e6' : '#2a2a2a';
    const c2 = style === 'light' ? '#ffffff' : '#363636';
    ctx.fillStyle = c1;
    ctx.fillRect(0, 0, drawW, drawH);
    ctx.fillStyle = c2;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, drawW, drawH);
    ctx.clip();
    if (this.scale >= 4) {
      // 拡大時は「1ドット＝1マス」でドットと完全に連動させる
      for (let y = 0; y < h; y++) {
        const y0 = Math.round(y * this.scale);
        const y1 = Math.round((y + 1) * this.scale);
        for (let x = (y % 2); x < w; x += 2) {
          const x0 = Math.round(x * this.scale);
          const x1 = Math.round((x + 1) * this.scale);
          ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
        }
      }
    } else {
      // 縮小時はチカチカしないよう最小8pxの市松模様にする
      const cellPx = 8;
      const cols = Math.ceil(drawW / cellPx);
      const rows = Math.ceil(drawH / cellPx);
      for (let y = 0; y < rows; y++) {
        for (let x = (y % 2); x < cols; x += 2) {
          ctx.fillRect(x * cellPx, y * cellPx, cellPx, cellPx);
        }
      }
    }
    ctx.restore();
  }

  _drawOnionSkin(ctx, drawW, drawH) {
    const proj = this.project;
    const cur = this.activeFrameIndex;
    const range = this.settings.onionRange || 'both1';
    const baseAlpha = (this.settings.onionOpacity || 30) / 100;
    const useTint = (this.settings.onionTint || 'tint') === 'tint';

    const targets = [];
    if (range === 'prev1') {
      if (cur - 1 >= 0) targets.push({ idx: cur - 1, dir: -1, alpha: baseAlpha });
    } else if (range === 'both1') {
      if (cur - 1 >= 0) targets.push({ idx: cur - 1, dir: -1, alpha: baseAlpha });
      if (cur + 1 < proj.frames.length) targets.push({ idx: cur + 1, dir: 1, alpha: baseAlpha });
    } else if (range === 'both2') {
      if (cur - 2 >= 0) targets.push({ idx: cur - 2, dir: -1, alpha: baseAlpha * 0.55 });
      if (cur - 1 >= 0) targets.push({ idx: cur - 1, dir: -1, alpha: baseAlpha });
      if (cur + 1 < proj.frames.length) targets.push({ idx: cur + 1, dir: 1, alpha: baseAlpha });
      if (cur + 2 < proj.frames.length) targets.push({ idx: cur + 2, dir: 1, alpha: baseAlpha * 0.55 });
    }

    for (const t of targets) {
      this.compositeFrameToCanvas(t.idx, this._onionCanvas, this._onionCtx);
      if (useTint) {
        this._onionCtx.save();
        this._onionCtx.globalCompositeOperation = 'source-atop';
        this._onionCtx.fillStyle = t.dir < 0 ? 'rgba(255, 60, 80, 0.72)' : 'rgba(50, 160, 255, 0.72)';
        this._onionCtx.fillRect(0, 0, proj.width, proj.height);
        this._onionCtx.restore();
      }
      ctx.save();
      ctx.globalAlpha = t.alpha;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(this._onionCanvas, 0, 0, proj.width, proj.height, 0, 0, drawW, drawH);
      ctx.restore();
    }
  }

  _drawGrids(ctx, w, h, drawW, drawH) {
    // 1px グリッド（拡大率が十分ある時のみ）
    if (this.settings.showGrid1px && this.scale >= 6) {
      const style = this.settings.checkerStyle || 'dark';
      const isBrightBg = this.project.bgMode === 'white' || (this.project.bgMode === 'transparent' && (style === 'light' || style === 'white'));
      ctx.strokeStyle = isBrightBg ? 'rgba(0, 0, 0, 0.14)' : 'rgba(255, 255, 255, 0.12)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = 1; x < w; x++) {
        const px = Math.round(x * this.scale) + 0.5;
        ctx.moveTo(px, 0);
        ctx.lineTo(px, drawH);
      }
      for (let y = 1; y < h; y++) {
        const py = Math.round(y * this.scale) + 0.5;
        ctx.moveTo(0, py);
        ctx.lineTo(drawW, py);
      }
      ctx.stroke();
    }

    // タイル補助線 (8x8 / 16x16)
    const tile = Number(this.settings.tileGridSize) || 0;
    if (tile > 0) {
      ctx.strokeStyle = 'rgba(41, 173, 255, 0.55)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = tile; x < w; x += tile) {
        const px = Math.round(x * this.scale) + 0.5;
        ctx.moveTo(px, 0);
        ctx.lineTo(px, drawH);
      }
      for (let y = tile; y < h; y += tile) {
        const py = Math.round(y * this.scale) + 0.5;
        ctx.moveTo(0, py);
        ctx.lineTo(drawW, py);
      }
      ctx.stroke();
    }

    // 対称描画ガイド線
    const sym = this.settings.symmetryMode || 'none';
    if (sym !== 'none') {
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 119, 168, 0.85)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      if (sym === 'x' || sym === 'xy') {
        const mx = Math.round((w / 2) * this.scale) + 0.5;
        ctx.moveTo(mx, 0);
        ctx.lineTo(mx, drawH);
      }
      if (sym === 'y' || sym === 'xy') {
        const my = Math.round((h / 2) * this.scale) + 0.5;
        ctx.moveTo(0, my);
        ctx.lineTo(drawW, my);
      }
      ctx.stroke();
      ctx.restore();
    }
  }

  _drawLoupe(ctx, loupe) {
    const r = 38;
    const lx = Math.max(r + 12, Math.min(this.cssWidth - r - 12, loupe.screenX));
    const ly = Math.max(r + 16, loupe.screenY - 72);

    ctx.save();
    // 外側リング（取得色）
    ctx.beginPath();
    ctx.arc(lx, ly, r + 5, 0, Math.PI * 2);
    ctx.fillStyle = loupe.alpha > 0 ? loupe.hex : '#333333';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();

    // 拡大プレビュー領域
    ctx.beginPath();
    ctx.arc(lx, ly, r, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = '#222222';
    ctx.fillRect(lx - r, ly - r, r * 2, r * 2);

    // 周囲 7x7 ピクセルを拡大表示
    const cell = Math.floor((r * 2) / 7);
    const half = 3;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(
      this._compCanvas,
      loupe.cx - half, loupe.cy - half, 7, 7,
      lx - cell * 3.5, ly - cell * 3.5, cell * 7, cell * 7
    );

    // 中央1pxターゲット枠
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(lx - cell / 2, ly - cell / 2, cell, cell);
    ctx.restore();

    // ラベル表示
    const text = loupe.alpha > 0 ? (loupe.label ? `${loupe.label} ${loupe.hex}` : loupe.hex) : '透明';
    ctx.save();
    ctx.font = '11px monospace';
    const tw = ctx.measureText(text).width + 10;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.85)';
    ctx.fillRect(lx - tw / 2, ly + r + 8, tw, 18);
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, lx, ly + r + 17);
    ctx.restore();
  }

  renderPip(pipCanvas, pipScale, frameIndex, tiled = false) {
    if (!this.project || !pipCanvas) return;
    const w = this.project.width;
    const h = this.project.height;
    const repeat = tiled ? 3 : 1;
    const tileW = w * pipScale;
    const tileH = h * pipScale;
    const outW = tileW * repeat;
    const outH = tileH * repeat;
    if (pipCanvas.width !== outW || pipCanvas.height !== outH) {
      pipCanvas.width = outW;
      pipCanvas.height = outH;
    }
    const pctx = pipCanvas.getContext('2d');
    pctx.imageSmoothingEnabled = false;
    pctx.clearRect(0, 0, outW, outH);

    const pal = getPaletteById(this.project.paletteId);
    const bg = getBgRgba(this.project.bgMode, pal);
    if (bg[3] > 0) {
      pctx.fillStyle = `rgb(${bg[0]},${bg[1]},${bg[2]})`;
      pctx.fillRect(0, 0, outW, outH);
    }

    this.compositeFrameToCanvas(frameIndex, this._compCanvas, this._compCtx);
    for (let ty = 0; ty < repeat; ty++) {
      for (let tx = 0; tx < repeat; tx++) {
        pctx.drawImage(this._compCanvas, 0, 0, w, h, tx * tileW, ty * tileH, tileW, tileH);
      }
    }
  }
}
