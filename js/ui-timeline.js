// 折りたたみ式アニメーションタイムラインUI・オニオンスキン設定UI

export class TimelineUI {
  constructor(editor) {
    this.editor = editor;
    this.drawerEl = document.getElementById('timeline-drawer');
    this.stripEl = document.getElementById('frame-strip');
    this.onionPopEl = document.getElementById('popover-onion');
    this.btnPlay = document.getElementById('btn-anim-play');
    this.btnMode = document.getElementById('btn-anim-mode');
    this.fpsDisplay = document.getElementById('fps-display');
    this.btnOnion = document.getElementById('btn-onion-toggle');

    this._bindEvents();
  }

  _bindEvents() {
    this.btnPlay.onclick = () => this.editor.animation.togglePlay();

    this.btnMode.onclick = () => {
      const proj = this.editor.project;
      if (!proj) return;
      proj.playMode = proj.playMode === 'loop' ? 'pingpong' : 'loop';
      this.updateControls();
      this.editor.scheduleAutoSave();
    };

    document.getElementById('btn-fps-dec').onclick = () => this._changeFps(-1);
    document.getElementById('btn-fps-inc').onclick = () => this._changeFps(1);

    this.btnOnion.onclick = () => {
      this.editor.settings.onionEnabled = !this.editor.settings.onionEnabled;
      this.editor.saveCurrentSettings();
      this.updateControls();
      this.editor.engine.requestRender();
    };

    document.getElementById('btn-onion-settings').onclick = (e) => {
      e.stopPropagation();
      this._syncOnionPopover();
      this.onionPopEl.classList.toggle('hidden');
    };

    document.getElementById('onion-range').onchange = (e) => {
      this.editor.settings.onionRange = e.target.value;
      this.editor.saveCurrentSettings();
      this.editor.engine.requestRender();
    };
    document.getElementById('onion-opacity').oninput = (e) => {
      const val = Number(e.target.value);
      this.editor.settings.onionOpacity = val;
      document.getElementById('onion-opacity-val').textContent = `${val}%`;
      this.editor.saveCurrentSettings();
      this.editor.engine.requestRender();
    };
    document.getElementById('onion-tint').onchange = (e) => {
      this.editor.settings.onionTint = e.target.value;
      this.editor.saveCurrentSettings();
      this.editor.engine.requestRender();
    };
    document.getElementById('onion-position').onchange = (e) => {
      this.editor.settings.onionPosition = e.target.value;
      this.editor.saveCurrentSettings();
      this.editor.engine.requestRender();
    };

    document.getElementById('btn-frame-add').onclick = () => this.editor.animation.addEmptyFrame();
    document.getElementById('btn-frame-dup').onclick = () => this.editor.animation.duplicateCurrentFrame();
    document.getElementById('btn-frame-left').onclick = () => this.editor.animation.moveCurrentFrame(-1);
    document.getElementById('btn-frame-right').onclick = () => this.editor.animation.moveCurrentFrame(1);
    document.getElementById('btn-frame-del').onclick = () => this.editor.animation.deleteCurrentFrame();
  }

  _changeFps(delta) {
    const proj = this.editor.project;
    if (!proj) return;
    proj.fps = Math.max(1, Math.min(24, (proj.fps || 8) + delta));
    this.updateControls();
    this.editor.scheduleAutoSave();
  }

  _syncOnionPopover() {
    const s = this.editor.settings;
    document.getElementById('onion-range').value = s.onionRange || 'both1';
    document.getElementById('onion-opacity').value = s.onionOpacity || 30;
    document.getElementById('onion-opacity-val').textContent = `${s.onionOpacity || 30}%`;
    document.getElementById('onion-tint').value = s.onionTint || 'tint';
    document.getElementById('onion-position').value = s.onionPosition || 'back';
  }

  toggle() {
    const isHidden = this.drawerEl.classList.toggle('hidden');
    document.getElementById('btn-dock-anim').classList.toggle('active', !isHidden);
    if (!isHidden) {
      this.refresh();
    } else {
      this.onionPopEl.classList.add('hidden');
    }
  }

  close() {
    this.drawerEl.classList.add('hidden');
    this.onionPopEl.classList.add('hidden');
    document.getElementById('btn-dock-anim').classList.remove('active');
  }

  updateControls() {
    const proj = this.editor.project;
    if (!proj) return;
    this.fpsDisplay.textContent = `${proj.fps || 8} FPS`;
    this.btnMode.textContent = proj.playMode === 'pingpong' ? 'ピンポン' : 'ループ';
    this.btnOnion.classList.toggle('active', !!this.editor.settings.onionEnabled);
  }

  updatePlayState(playing) {
    this.btnPlay.textContent = playing ? '⏸' : '▶';
    this.btnPlay.classList.toggle('active', playing);
  }

  refresh() {
    const proj = this.editor.project;
    if (!proj) return;
    this.updateControls();
    this.updatePlayState(this.editor.animation.isPlaying);

    this.stripEl.innerHTML = '';
    const w = proj.width;
    const h = proj.height;

    proj.frames.forEach((frame, idx) => {
      const card = document.createElement('div');
      card.className = 'frame-card checker-bg' + (idx === this.editor.activeFrameIndex ? ' active' : '');
      card.dataset.index = String(idx);

      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      this.editor.engine.compositeFrameToCanvas(idx, c, c.getContext('2d'));

      const num = document.createElement('span');
      num.className = 'frame-num';
      num.textContent = String(idx + 1);

      card.appendChild(c);
      card.appendChild(num);

      card.onclick = () => {
        if (this.editor.animation.isPlaying) this.editor.animation.stop();
        this.editor.selectFrame(idx);
      };

      this.stripEl.appendChild(card);
    });
  }

  updateCurrentFrameThumb() {
    const proj = this.editor.project;
    if (!proj || this.drawerEl.classList.contains('hidden')) return;
    const idx = this.editor.activeFrameIndex;
    const card = this.stripEl.querySelector(`.frame-card[data-index="${idx}"]`);
    if (!card) return;
    const c = card.querySelector('canvas');
    if (c) {
      this.editor.engine.compositeFrameToCanvas(idx, c, c.getContext('2d'));
    }
  }

  highlightActiveFrame() {
    const idx = this.editor.activeFrameIndex;
    this.stripEl.querySelectorAll('.frame-card').forEach((card) => {
      card.classList.toggle('active', Number(card.dataset.index) === idx);
    });
  }
}
