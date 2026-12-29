// アニメーション管理（フレームCRUD・再生ループ・Ping-Pong・FPS制御）

import { generateId } from './db.js';

export const MAX_FRAMES = 32;

export class AnimationController {
  constructor(editor) {
    this.editor = editor;
    this.isPlaying = false;
    this._rafId = null;
    this._lastTick = 0;
    this._playSeqIdx = 0;

    // 等倍プレビュー小窓の独立再生
    this.pipPlaying = false;
    this._pipRafId = null;
    this._pipLastTick = 0;
    this._pipSeqIdx = 0;
    this.pipFrameIndex = 0;
  }

  getPlaybackSequence(frameCount, playMode) {
    const seq = [];
    for (let i = 0; i < frameCount; i++) seq.push(i);
    if (playMode === 'pingpong' && frameCount > 2) {
      for (let i = frameCount - 2; i >= 1; i--) seq.push(i);
    }
    return seq;
  }

  // ==================== フレームCRUD ====================

  addEmptyFrame() {
    const proj = this.editor.project;
    if (!proj) return;
    if (proj.frames.length >= MAX_FRAMES) {
      this.editor.showToast(`フレームは最大${MAX_FRAMES}枚までです`);
      return;
    }
    const before = this.editor.history.captureFullState(proj, this.editor.activeFrameIndex, this.editor.activeLayerIndex);
    const newFrame = {
      id: generateId(),
      delay: null,
      layers: [{
        id: generateId(),
        name: 'レイヤー 1',
        visible: true,
        opacity: 100,
        alphaLock: false,
        pixels: new Uint8ClampedArray(proj.width * proj.height * 4)
      }]
    };
    const insertIdx = this.editor.activeFrameIndex + 1;
    proj.frames.splice(insertIdx, 0, newFrame);
    this.editor.activeFrameIndex = insertIdx;
    this.editor.activeLayerIndex = 0;
    const after = this.editor.history.captureFullState(proj, this.editor.activeFrameIndex, this.editor.activeLayerIndex);
    this.editor.history.pushFullSnapshot(before, after);
    this.editor.onStructureMutated();
  }

  duplicateCurrentFrame() {
    const proj = this.editor.project;
    if (!proj) return;
    if (proj.frames.length >= MAX_FRAMES) {
      this.editor.showToast(`フレームは最大${MAX_FRAMES}枚までです`);
      return;
    }
    const before = this.editor.history.captureFullState(proj, this.editor.activeFrameIndex, this.editor.activeLayerIndex);
    const cur = proj.frames[this.editor.activeFrameIndex];
    const cloned = {
      id: generateId(),
      delay: cur.delay,
      layers: cur.layers.map((l) => ({
        id: generateId(),
        name: l.name,
        visible: l.visible,
        opacity: l.opacity,
        alphaLock: l.alphaLock,
        pixels: new Uint8ClampedArray(l.pixels)
      }))
    };
    const insertIdx = this.editor.activeFrameIndex + 1;
    proj.frames.splice(insertIdx, 0, cloned);
    this.editor.activeFrameIndex = insertIdx;
    const after = this.editor.history.captureFullState(proj, this.editor.activeFrameIndex, this.editor.activeLayerIndex);
    this.editor.history.pushFullSnapshot(before, after);
    this.editor.onStructureMutated();
  }

  moveCurrentFrame(delta) {
    const proj = this.editor.project;
    if (!proj) return;
    const cur = this.editor.activeFrameIndex;
    const target = cur + delta;
    if (target < 0 || target >= proj.frames.length) return;
    const before = this.editor.history.captureFullState(proj, this.editor.activeFrameIndex, this.editor.activeLayerIndex);
    const [moved] = proj.frames.splice(cur, 1);
    proj.frames.splice(target, 0, moved);
    this.editor.activeFrameIndex = target;
    const after = this.editor.history.captureFullState(proj, this.editor.activeFrameIndex, this.editor.activeLayerIndex);
    this.editor.history.pushFullSnapshot(before, after);
    this.editor.onStructureMutated();
  }

  deleteCurrentFrame() {
    const proj = this.editor.project;
    if (!proj) return;
    if (proj.frames.length <= 1) {
      this.editor.showToast('最後の1フレームは削除できません');
      return;
    }
    const before = this.editor.history.captureFullState(proj, this.editor.activeFrameIndex, this.editor.activeLayerIndex);
    proj.frames.splice(this.editor.activeFrameIndex, 1);
    this.editor.activeFrameIndex = Math.min(this.editor.activeFrameIndex, proj.frames.length - 1);
    const curFrame = proj.frames[this.editor.activeFrameIndex];
    this.editor.activeLayerIndex = Math.min(this.editor.activeLayerIndex, curFrame.layers.length - 1);
    const after = this.editor.history.captureFullState(proj, this.editor.activeFrameIndex, this.editor.activeLayerIndex);
    this.editor.history.pushFullSnapshot(before, after);
    this.editor.onStructureMutated();
  }

  // ==================== メインキャンバス再生 ====================

  togglePlay() {
    if (this.isPlaying) this.stop();
    else this.play();
  }

  play() {
    const proj = this.editor.project;
    if (!proj || proj.frames.length <= 1) {
      this.editor.showToast('再生するには2フレーム以上必要です');
      return;
    }
    this.editor.tools.commitFloating();
    this.isPlaying = true;
    this.editor.isPlaying = true;
    this._playSeqIdx = 0;
    this._lastTick = performance.now();
    this.editor.timelineUI.updatePlayState(true);

    const loop = (now) => {
      if (!this.isPlaying) return;
      const seq = this.getPlaybackSequence(proj.frames.length, proj.playMode);
      const frameIdx = seq[this._playSeqIdx % seq.length];
      const frame = proj.frames[frameIdx];
      const delay = frame?.delay || (1000 / Math.max(1, proj.fps || 8));

      if (now - this._lastTick >= delay) {
        this._lastTick = now;
        this._playSeqIdx = (this._playSeqIdx + 1) % seq.length;
        const nextIdx = seq[this._playSeqIdx];
        this.editor.activeFrameIndex = nextIdx;
        this.editor.engine.activeFrameIndex = nextIdx;
        this.editor.engine.requestRender();
        this.editor.updateStatusBar();
        this.editor.timelineUI.highlightActiveFrame();
      }
      this._rafId = requestAnimationFrame(loop);
    };
    this._rafId = requestAnimationFrame(loop);
  }

  stop() {
    if (!this.isPlaying) return;
    this.isPlaying = false;
    this.editor.isPlaying = false;
    if (this._rafId) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
    this.editor.timelineUI.updatePlayState(false);
    this.editor.refreshLayerPanel();
  }

  // ==================== 等倍プレビュー小窓再生 ====================

  togglePipPlay() {
    if (this.pipPlaying) this.stopPip();
    else this.startPip();
  }

  startPip() {
    const proj = this.editor.project;
    if (!proj) return;
    this.pipPlaying = true;
    this._pipSeqIdx = 0;
    this._pipLastTick = performance.now();
    this.editor.updatePipButton();

    const loop = (now) => {
      if (!this.pipPlaying) return;
      const seq = this.getPlaybackSequence(proj.frames.length, proj.playMode);
      const delay = 1000 / Math.max(1, proj.fps || 8);
      if (now - this._pipLastTick >= delay) {
        this._pipLastTick = now;
        this._pipSeqIdx = (this._pipSeqIdx + 1) % seq.length;
        this.pipFrameIndex = seq[this._pipSeqIdx];
        this.editor.renderPip(this.pipFrameIndex);
      }
      this._pipRafId = requestAnimationFrame(loop);
    };
    this._pipRafId = requestAnimationFrame(loop);
  }

  stopPip() {
    this.pipPlaying = false;
    if (this._pipRafId) {
      cancelAnimationFrame(this._pipRafId);
      this._pipRafId = null;
    }
    this.editor.updatePipButton();
    this.editor.renderPip();
  }
}
