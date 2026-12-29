// Undo / Redo 履歴管理（最大50ステップ・フレーム＆レイヤー対応）

export class HistoryManager {
  constructor(maxSteps = 50) {
    this.maxSteps = maxSteps;
    this.undoStack = [];
    this.redoStack = [];
    this.onChange = null;
  }

  clear() {
    this.undoStack = [];
    this.redoStack = [];
    this._notify();
  }

  canUndo() {
    return this.undoStack.length > 0;
  }

  canRedo() {
    return this.redoStack.length > 0;
  }

  /**
   * レイヤーピクセル差分（軽量スナップショット）を積む
   */
  pushLayerPixelChange(frameIndex, layerIndex, beforePixels, afterPixels) {
    // 変更がなければ積まない
    if (pixelsEqual(beforePixels, afterPixels)) return;
    this._push({
      type: 'layer-pixels',
      frameIndex,
      layerIndex,
      before: new Uint8ClampedArray(beforePixels),
      after: new Uint8ClampedArray(afterPixels)
    });
  }

  /**
   * 構造変更（レイヤー増減/並替/結合、フレーム操作、パレット減色等）を積む
   */
  pushFullSnapshot(beforeState, afterState) {
    this._push({
      type: 'full',
      before: beforeState,
      after: afterState
    });
  }

  captureFullState(project, activeFrameIndex, activeLayerIndex) {
    return {
      activeFrameIndex,
      activeLayerIndex,
      paletteId: project.paletteId,
      paletteLocked: project.paletteLocked,
      frames: project.frames.map((f) => ({
        id: f.id,
        delay: f.delay,
        layers: f.layers.map((l) => ({
          id: l.id,
          name: l.name,
          visible: l.visible,
          opacity: l.opacity,
          alphaLock: l.alphaLock,
          pixels: new Uint8ClampedArray(l.pixels)
        }))
      }))
    };
  }

  _push(entry) {
    this.undoStack.push(entry);
    if (this.undoStack.length > this.maxSteps) {
      this.undoStack.shift();
    }
    this.redoStack = [];
    this._notify();
  }

  undo(project, setIndices) {
    if (!this.canUndo()) return false;
    const entry = this.undoStack.pop();
    this.redoStack.push(entry);
    this._apply(project, entry, 'before', setIndices);
    this._notify();
    return true;
  }

  redo(project, setIndices) {
    if (!this.canRedo()) return false;
    const entry = this.redoStack.pop();
    this.undoStack.push(entry);
    this._apply(project, entry, 'after', setIndices);
    this._notify();
    return true;
  }

  _apply(project, entry, dir, setIndices) {
    if (entry.type === 'layer-pixels') {
      const frame = project.frames[entry.frameIndex];
      if (frame && frame.layers[entry.layerIndex]) {
        frame.layers[entry.layerIndex].pixels = new Uint8ClampedArray(entry[dir]);
        if (setIndices) setIndices(entry.frameIndex, entry.layerIndex);
      }
    } else if (entry.type === 'full') {
      const state = entry[dir];
      project.paletteId = state.paletteId;
      project.paletteLocked = state.paletteLocked;
      project.frames = state.frames.map((f) => ({
        id: f.id,
        delay: f.delay,
        layers: f.layers.map((l) => ({
          id: l.id,
          name: l.name,
          visible: l.visible,
          opacity: l.opacity,
          alphaLock: l.alphaLock,
          pixels: new Uint8ClampedArray(l.pixels)
        }))
      }));
      if (setIndices) {
        setIndices(
          Math.min(state.activeFrameIndex, project.frames.length - 1),
          Math.min(state.activeLayerIndex, project.frames[Math.min(state.activeFrameIndex, project.frames.length - 1)].layers.length - 1)
        );
      }
    }
  }

  _notify() {
    if (this.onChange) this.onChange();
  }
}

function pixelsEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}
