// 書き出し＆バックアップ（単体PNG / スプライトシートPNG / アニメーションGIF / JSON入出力 / Web Share API）

import { compositeFramePixels, serializeProject, deserializeProject, getAllProjects, saveProject, getAllCustomPalettes, saveCustomPalette } from './db.js';
import { getPaletteById, getBgRgba } from './palettes.js';
import { encodeGIF } from './gif-encoder.js';
import { createZipBlob } from './zip.js';

/**
 * 指定フレームをニアレストネイバー拡大したPNG Blobを生成
 */
export function renderFrameToPngBlob(project, frameIndex, scale = 1, transparent = true) {
  const pal = getPaletteById(project.paletteId);
  const bg = transparent ? null : getBgRgba(project.bgMode === 'transparent' ? 'black' : project.bgMode, pal);
  const pixels = compositeFramePixels(project.frames[frameIndex], project.width, project.height, bg);

  const src = document.createElement('canvas');
  src.width = project.width;
  src.height = project.height;
  src.getContext('2d').putImageData(new ImageData(pixels, project.width, project.height), 0, 0);

  const dst = document.createElement('canvas');
  dst.width = project.width * scale;
  dst.height = project.height * scale;
  const ctx = dst.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(src, 0, 0, dst.width, dst.height);

  return new Promise((resolve) => dst.toBlob((blob) => resolve(blob), 'image/png'));
}

/**
 * 全フレームを結合したスプライトシートPNG Blobを生成
 */
export function renderSpritesheetToPngBlob(project, { layout = 'strip', cols = 4, scale = 1, transparent = true }) {
  const count = project.frames.length;
  const actualCols = layout === 'strip' ? count : Math.max(1, Math.min(count, cols));
  const rows = Math.ceil(count / actualCols);

  const pal = getPaletteById(project.paletteId);
  const bg = transparent ? null : getBgRgba(project.bgMode === 'transparent' ? 'black' : project.bgMode, pal);

  const dst = document.createElement('canvas');
  dst.width = actualCols * project.width * scale;
  dst.height = rows * project.height * scale;
  const ctx = dst.getContext('2d');
  ctx.imageSmoothingEnabled = false;

  const src = document.createElement('canvas');
  src.width = project.width;
  src.height = project.height;
  const sctx = src.getContext('2d');

  for (let i = 0; i < count; i++) {
    const pixels = compositeFramePixels(project.frames[i], project.width, project.height, bg);
    sctx.putImageData(new ImageData(pixels, project.width, project.height), 0, 0);
    const col = i % actualCols;
    const row = Math.floor(i / actualCols);
    ctx.drawImage(
      src,
      0, 0, project.width, project.height,
      col * project.width * scale, row * project.height * scale,
      project.width * scale, project.height * scale
    );
  }

  return new Promise((resolve) => dst.toBlob((blob) => resolve(blob), 'image/png'));
}

/**
 * アニメーションGIF Blobを生成（Ping-Pong展開対応）
 */
export function renderAnimationToGifBlob(project, { scale = 4, transparent = true, bgHex = '#000000' }) {
  const count = project.frames.length;
  const seq = [];
  for (let i = 0; i < count; i++) seq.push(i);
  if (project.playMode === 'pingpong' && count > 2) {
    for (let i = count - 2; i >= 1; i--) seq.push(i);
  }

  const baseDelay = Math.round(1000 / Math.max(1, project.fps || 8));
  const framesRgba = [];
  const delaysMs = [];

  for (const idx of seq) {
    const frame = project.frames[idx];
    const rgba = compositeFramePixels(frame, project.width, project.height, null);
    framesRgba.push(rgba);
    delaysMs.push(frame.delay || baseDelay);
  }

  const bytes = encodeGIF({
    width: project.width,
    height: project.height,
    frames: framesRgba,
    delaysMs,
    scale,
    transparent,
    bgHex,
    loop: 0
  });
  return new Blob([bytes], { type: 'image/gif' });
}

/**
 * 現在フレームの各レイヤーを個別PNG化してZIPにまとめる
 */
export async function renderLayersToZipBlob(project, frameIndex, { scale = 1, visibleOnly = true } = {}) {
  const frame = project.frames[frameIndex];
  const safeTitle = (project.title || 'pixelpad').replace(/[\\/:*?"<>|]/g, '_');
  const files = [];

  const src = document.createElement('canvas');
  src.width = project.width;
  src.height = project.height;
  const sctx = src.getContext('2d');

  const dst = document.createElement('canvas');
  dst.width = project.width * scale;
  dst.height = project.height * scale;
  const dctx = dst.getContext('2d');
  dctx.imageSmoothingEnabled = false;

  for (let i = 0; i < frame.layers.length; i++) {
    const layer = frame.layers[i];
    if (visibleOnly && !layer.visible) continue;
    sctx.clearRect(0, 0, project.width, project.height);
    sctx.putImageData(new ImageData(layer.pixels, project.width, project.height), 0, 0);
    dctx.clearRect(0, 0, dst.width, dst.height);
    dctx.save();
    dctx.globalAlpha = layer.opacity / 100;
    dctx.drawImage(src, 0, 0, dst.width, dst.height);
    dctx.restore();

    const blob = await new Promise((resolve) => dst.toBlob((b) => resolve(b), 'image/png'));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const safeLayerName = (layer.name || `layer_${i + 1}`).replace(/[\\/:*?"<>|]/g, '_');
    const num = String(i + 1).padStart(2, '0');
    files.push({ name: `${safeTitle}_${num}_${safeLayerName}_${scale}x.png`, data: bytes });
  }

  return createZipBlob(files);
}

/**
 * Web Share API（iPad写真保存対応）またはダウンロード実行
 */
export async function shareOrDownloadBlob(blob, filename, preferShare = false) {
  if (preferShare && navigator.canShare) {
    const file = new File([blob], filename, { type: blob.type });
    if (navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: filename });
        return 'shared';
      } catch (err) {
        if (err.name === 'AbortError') return 'cancelled';
      }
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
  return 'downloaded';
}

// ==================== 書き出しモーダルUI ====================

export function openExportModal(project, activeFrameIndex, app) {
  let activeTab = 'png'; // 'png' | 'sheet' | 'gif' | 'json'
  let currentBlob = null;
  let currentFilename = '';
  let previewUrl = null;

  const safeTitle = (project.title || 'pixelpad').replace(/[\\/:*?"<>|]/g, '_');

  const cleanupUrl = () => {
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      previewUrl = null;
    }
  };

  const backdrop = document.getElementById('modal-backdrop');
  const container = document.getElementById('modal-container');

  const renderModal = () => {
    cleanupUrl();
    container.innerHTML = `
      <div class="modal-header">
        <span>書き出し</span>
        <button id="exp-close" class="icon-btn-sm">×</button>
      </div>
      <div class="modal-body">
        <div class="tab-row">
          <button class="tab-btn ${activeTab === 'png' ? 'active' : ''}" data-tab="png">静止画PNG</button>
          <button class="tab-btn ${activeTab === 'layers' ? 'active' : ''}" data-tab="layers">レイヤー別ZIP</button>
          <button class="tab-btn ${activeTab === 'sheet' ? 'active' : ''}" data-tab="sheet">スプライト</button>
          <button class="tab-btn ${activeTab === 'gif' ? 'active' : ''}" data-tab="gif">アニメGIF</button>
          <button class="tab-btn ${activeTab === 'json' ? 'active' : ''}" data-tab="json">JSON</button>
        </div>

        <div id="exp-options"></div>

        <div id="exp-preview-area" class="export-preview-box hidden">
          <img id="exp-preview-img" alt="書き出しプレビュー">
          <div id="exp-preview-meta" class="export-hint"></div>
          <div class="export-hint">iPadでは画像を長押しして「写真に保存」もできます</div>
        </div>
      </div>
      <div class="modal-footer">
        <button id="exp-share" class="btn btn-secondary hidden">共有 / 写真へ保存</button>
        <button id="exp-download" class="btn btn-primary">ダウンロード</button>
      </div>
    `;

    container.querySelector('#exp-close').onclick = () => {
      cleanupUrl();
      backdrop.classList.add('hidden');
    };

    container.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.onclick = () => {
        activeTab = btn.dataset.tab;
        renderModal();
      };
    });

    const optEl = container.querySelector('#exp-options');
    const previewArea = container.querySelector('#exp-preview-area');
    const previewImg = container.querySelector('#exp-preview-img');
    const previewMeta = container.querySelector('#exp-preview-meta');
    const btnDownload = container.querySelector('#exp-download');
    const btnShare = container.querySelector('#exp-share');

    const updatePreview = async (blob, filename, metaText) => {
      cleanupUrl();
      currentBlob = blob;
      currentFilename = filename;
      if (blob && blob.type.startsWith('image/')) {
        previewUrl = URL.createObjectURL(blob);
        previewImg.src = previewUrl;
        previewMeta.textContent = metaText;
        previewArea.classList.remove('hidden');

        if (navigator.canShare) {
          const f = new File([blob], filename, { type: blob.type });
          if (navigator.canShare({ files: [f] })) {
            btnShare.classList.remove('hidden');
          }
        }
      } else {
        previewArea.classList.add('hidden');
        btnShare.classList.add('hidden');
      }
    };

    if (activeTab === 'png') {
      optEl.innerHTML = `
        <div class="form-row-inline">
          <span>倍率（ニアレストネイバー）</span>
          <select id="exp-png-scale">
            <option value="1">1x (${project.width}×${project.height})</option>
            <option value="4" selected>4x (${project.width * 4}×${project.height * 4})</option>
            <option value="8">8x (${project.width * 8}×${project.height * 8})</option>
            <option value="16">16x (${project.width * 16}×${project.height * 16})</option>
          </select>
        </div>
        <label class="toggle-row">
          <span>背景透過</span>
          <input type="checkbox" id="exp-png-trans" checked>
        </label>
      `;
      const refresh = async () => {
        const scale = Number(optEl.querySelector('#exp-png-scale').value);
        const trans = optEl.querySelector('#exp-png-trans').checked;
        const blob = await renderFrameToPngBlob(project, activeFrameIndex, scale, trans);
        updatePreview(blob, `${safeTitle}_f${activeFrameIndex + 1}_${scale}x.png`, `${project.width * scale}×${project.height * scale}px PNG`);
      };
      optEl.querySelector('#exp-png-scale').onchange = refresh;
      optEl.querySelector('#exp-png-trans').onchange = refresh;
      refresh();
    } else if (activeTab === 'layers') {
      const frame = project.frames[activeFrameIndex];
      optEl.innerHTML = `
        <p class="export-hint">現在フレームの各レイヤーを個別のPNGファイルに分けて1つのZIPにまとめます（計 ${frame.layers.length} レイヤー）。</p>
        <div class="form-row-inline">
          <span>倍率（ニアレストネイバー）</span>
          <select id="exp-layers-scale">
            <option value="1" selected>1x (${project.width}×${project.height})</option>
            <option value="4">4x (${project.width * 4}×${project.height * 4})</option>
            <option value="8">8x (${project.width * 8}×${project.height * 8})</option>
            <option value="16">16x (${project.width * 16}×${project.height * 16})</option>
          </select>
        </div>
        <label class="toggle-row">
          <span>表示中レイヤーのみ書き出す</span>
          <input type="checkbox" id="exp-layers-vis" checked>
        </label>
      `;
      const refresh = async () => {
        const scale = Number(optEl.querySelector('#exp-layers-scale').value);
        const visibleOnly = optEl.querySelector('#exp-layers-vis').checked;
        const blob = await renderLayersToZipBlob(project, activeFrameIndex, { scale, visibleOnly });
        updatePreview(blob, `${safeTitle}_f${activeFrameIndex + 1}_layers_${scale}x.zip`, '');
      };
      optEl.querySelector('#exp-layers-scale').onchange = refresh;
      optEl.querySelector('#exp-layers-vis').onchange = refresh;
      refresh();
    } else if (activeTab === 'sheet') {
      optEl.innerHTML = `
        <div class="form-row-inline">
          <span>レイアウト</span>
          <select id="exp-sheet-layout">
            <option value="strip">横一列 (Strip)</option>
            <option value="grid">グリッド指定</option>
          </select>
        </div>
        <div class="form-row-inline" id="exp-sheet-cols-row" style="display:none;">
          <span>列数</span>
          <input type="number" id="exp-sheet-cols" min="1" max="32" value="4" style="width:72px;">
        </div>
        <div class="form-row-inline">
          <span>倍率</span>
          <select id="exp-sheet-scale">
            <option value="1" selected>1x (ゲーム素材向け等倍)</option>
            <option value="4">4x</option>
            <option value="8">8x</option>
          </select>
        </div>
        <label class="toggle-row">
          <span>背景透過</span>
          <input type="checkbox" id="exp-sheet-trans" checked>
        </label>
      `;
      const layoutSel = optEl.querySelector('#exp-sheet-layout');
      const colsRow = optEl.querySelector('#exp-sheet-cols-row');
      const colsInput = optEl.querySelector('#exp-sheet-cols');
      const scaleSel = optEl.querySelector('#exp-sheet-scale');
      const transChk = optEl.querySelector('#exp-sheet-trans');

      const refresh = async () => {
        const layout = layoutSel.value;
        colsRow.style.display = layout === 'grid' ? 'flex' : 'none';
        const cols = Math.max(1, Number(colsInput.value) || 4);
        const scale = Number(scaleSel.value);
        const trans = transChk.checked;
        const blob = await renderSpritesheetToPngBlob(project, { layout, cols, scale, transparent: trans });
        const actualCols = layout === 'strip' ? project.frames.length : Math.min(project.frames.length, cols);
        const rows = Math.ceil(project.frames.length / actualCols);
        updatePreview(
          blob,
          `${safeTitle}_sheet_${scale}x.png`,
          `${actualCols * project.width * scale}×${rows * project.height * scale}px (${project.frames.length}フレーム)`
        );
      };
      layoutSel.onchange = refresh;
      colsInput.oninput = refresh;
      scaleSel.onchange = refresh;
      transChk.onchange = refresh;
      refresh();
    } else if (activeTab === 'gif') {
      optEl.innerHTML = `
        <div class="form-row-inline">
          <span>倍率</span>
          <select id="exp-gif-scale">
            <option value="1">1x</option>
            <option value="4" selected>4x</option>
            <option value="8">8x</option>
            <option value="16">16x</option>
          </select>
        </div>
        <label class="toggle-row">
          <span>背景透過</span>
          <input type="checkbox" id="exp-gif-trans" checked>
        </label>
        <div class="form-row-inline" id="exp-gif-bg-row" style="display:none;">
          <span>背景色</span>
          <input type="color" id="exp-gif-bg" value="#000000">
        </div>
        <div class="export-hint">FPS: ${project.fps} / モード: ${project.playMode === 'pingpong' ? 'ピンポン' : 'ループ'} / ${project.frames.length}フレーム</div>
      `;
      const scaleSel = optEl.querySelector('#exp-gif-scale');
      const transChk = optEl.querySelector('#exp-gif-trans');
      const bgRow = optEl.querySelector('#exp-gif-bg-row');
      const bgInput = optEl.querySelector('#exp-gif-bg');

      const refresh = () => {
        const scale = Number(scaleSel.value);
        const trans = transChk.checked;
        bgRow.style.display = trans ? 'none' : 'flex';
        const blob = renderAnimationToGifBlob(project, { scale, transparent: trans, bgHex: bgInput.value });
        updatePreview(
          blob,
          `${safeTitle}_${scale}x.gif`,
          `${project.width * scale}×${project.height * scale}px GIF (${(blob.size / 1024).toFixed(1)} KB)`
        );
      };
      scaleSel.onchange = refresh;
      transChk.onchange = refresh;
      bgInput.oninput = refresh;
      refresh();
    } else if (activeTab === 'json') {
      optEl.innerHTML = `
        <p class="export-hint">全フレーム・全レイヤー・パレット設定を含むプロジェクトJSONファイルを書き出します。</p>
      `;
      const serialized = serializeProject(project);
      const jsonStr = JSON.stringify({ format: 'pixelpad-project', version: 1, project: serialized }, null, 2);
      const blob = new Blob([jsonStr], { type: 'application/json' });
      updatePreview(blob, `${safeTitle}.pixelpad.json`, '');
    }

    btnDownload.onclick = async () => {
      if (!currentBlob) return;
      await shareOrDownloadBlob(currentBlob, currentFilename, false);
      app.showToast('ファイルをダウンロードしました');
    };

    btnShare.onclick = async () => {
      if (!currentBlob) return;
      const res = await shareOrDownloadBlob(currentBlob, currentFilename, true);
      if (res === 'shared') app.showToast('共有しました');
    };
  };

  renderModal();
  backdrop.classList.remove('hidden');
}

// ==================== 全データ一括バックアップ／復元 ====================

export async function exportAllBackupJSON() {
  const projects = await getAllProjects();
  const palettes = await getAllCustomPalettes();
  const payload = {
    format: 'pixelpad-backup',
    version: 1,
    exportedAt: new Date().toISOString(),
    projects,
    palettes
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const dateStr = new Date().toISOString().slice(0, 10);
  await shareOrDownloadBlob(blob, `pixelpad-backup-${dateStr}.json`, false);
}

export async function importJSONFile(file) {
  const text = await file.text();
  const data = JSON.parse(text);
  let importedProjects = 0;
  let importedPalettes = 0;

  if (data.format === 'pixelpad-backup') {
    for (const pal of data.palettes || []) {
      await saveCustomPalette(pal);
      importedPalettes++;
    }
    for (const rawProj of data.projects || []) {
      const proj = await deserializeProject(rawProj);
      await saveProject(proj);
      importedProjects++;
    }
  } else if (data.format === 'pixelpad-project' && data.project) {
    const proj = await deserializeProject(data.project);
    await saveProject(proj);
    importedProjects++;
  } else if (data.frames && data.width && data.height) {
    const proj = await deserializeProject(data);
    await saveProject(proj);
    importedProjects++;
  } else {
    throw new Error('対応していないJSON形式です');
  }

  return { importedProjects, importedPalettes };
}

// ==================== ギャラリー複数作品の一括ZIP書き出し ====================

export function openBatchExportModal(rawProjects, app) {
  const backdrop = document.getElementById('modal-backdrop');
  const container = document.getElementById('modal-container');

  container.innerHTML = `
    <div class="modal-header">
      <span>一括書き出し (${rawProjects.length}作品)</span>
      <button id="be-close" class="icon-btn-sm">×</button>
    </div>
    <div class="modal-body">
      <div class="form-row-inline">
        <span>出力形式</span>
        <select id="be-format">
          <option value="png">静止画PNG（各作品の1フレーム目）</option>
          <option value="sheet">スプライトシートPNG（横一列）</option>
          <option value="gif">アニメーションGIF</option>
        </select>
      </div>
      <div class="form-row-inline">
        <span>倍率</span>
        <select id="be-scale">
          <option value="1">1x (等倍)</option>
          <option value="4" selected>4x</option>
          <option value="8">8x</option>
        </select>
      </div>
      <label class="toggle-row">
        <span>背景透過</span>
        <input type="checkbox" id="be-trans" checked>
      </label>
      <p id="be-progress" class="export-hint">選択した全作品を1つのZIPファイルにまとめて書き出します。</p>
    </div>
    <div class="modal-footer">
      <button id="be-cancel" class="btn btn-secondary">キャンセル</button>
      <button id="be-run" class="btn btn-primary">ZIPで一括書き出し</button>
    </div>
  `;

  const close = () => backdrop.classList.add('hidden');
  container.querySelector('#be-close').onclick = close;
  container.querySelector('#be-cancel').onclick = close;

  container.querySelector('#be-run').onclick = async () => {
    const format = container.querySelector('#be-format').value;
    const scale = Number(container.querySelector('#be-scale').value);
    const trans = container.querySelector('#be-trans').checked;
    const progEl = container.querySelector('#be-progress');
    const runBtn = container.querySelector('#be-run');
    runBtn.disabled = true;

    try {
      const files = [];
      const usedNames = new Set();
      for (let i = 0; i < rawProjects.length; i++) {
        progEl.textContent = `生成中... (${i + 1} / ${rawProjects.length})`;
        const proj = await deserializeProject(rawProjects[i]);
        let baseName = (proj.title || `project_${i + 1}`).replace(/[\\/:*?"<>|]/g, '_');
        let ext = format === 'gif' ? 'gif' : 'png';
        let fileName = `${baseName}_${scale}x.${ext}`;
        let dupIdx = 2;
        while (usedNames.has(fileName)) {
          fileName = `${baseName}_${dupIdx++}_${scale}x.${ext}`;
        }
        usedNames.add(fileName);

        let blob;
        if (format === 'png') {
          blob = await renderFrameToPngBlob(proj, 0, scale, trans);
        } else if (format === 'sheet') {
          blob = await renderSpritesheetToPngBlob(proj, { layout: 'strip', cols: proj.frames.length, scale, transparent: trans });
        } else {
          blob = renderAnimationToGifBlob(proj, { scale, transparent: trans, bgHex: '#000000' });
        }
        files.push({ name: fileName, data: new Uint8Array(await blob.arrayBuffer()) });
      }

      const zipBlob = createZipBlob(files);
      const dateStr = new Date().toISOString().slice(0, 10);
      await shareOrDownloadBlob(zipBlob, `pixelpad-batch-${format}-${dateStr}.zip`, false);
      app.showToast(`${files.length}作品をZIPで書き出しました`);
      close();
    } catch (err) {
      alert('一括書き出しに失敗しました: ' + err.message);
      runBtn.disabled = false;
    }
  };

  backdrop.classList.remove('hidden');
}
