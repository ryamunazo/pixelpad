// タッチジェスチャー・Apple Pencil優先（パームリジェクション）・PC操作制御

export class GestureController {
  constructor(canvas, editor) {
    this.canvas = canvas;
    this.editor = editor;

    this.activePointers = new Map(); // pointerId -> { x, y, startX, startY, type, time }
    this.mode = 'idle'; // 'idle' | 'draw' | 'pan' | 'pinch' | 'loupe'
    this.drawPointerId = null;
    this.spacePressed = false;

    // タップ判定（2本指Undo / 3本指Redo）
    this.maxTouchCount = 0;
    this.touchStartTime = 0;
    this.touchMovedFar = false;

    // ピンチ状態
    this.prevPinchDist = 0;
    this.prevPinchMid = { x: 0, y: 0 };

    // 長押しスポイトタイマー
    this.longPressTimer = null;
    this.loupePointerId = null;

    this._bindEvents();
  }

  _bindEvents() {
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => this._onPointerDown(e));
    c.addEventListener('pointermove', (e) => this._onPointerMove(e));
    c.addEventListener('pointerup', (e) => this._onPointerUp(e));
    c.addEventListener('pointercancel', (e) => this._onPointerUp(e));
    c.addEventListener('contextmenu', (e) => e.preventDefault());

    // PC向けホイールズーム
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      const rect = c.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
      this.editor.engine.zoomAt(factor, sx, sy);
      this.editor.updateStatusBar();
    }, { passive: false });

    // PC向けキーショートカット（Spaceでパン、Ctrl+Z/Y）
    window.addEventListener('keydown', (e) => {
      if (!this.editor.isActive) return;
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') return;

      if (e.code === 'Space') {
        e.preventDefault();
        this.spacePressed = true;
        c.style.cursor = 'grab';
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) this.editor.redo();
        else this.editor.undo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        this.editor.redo();
      }
    });

    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') {
        this.spacePressed = false;
        c.style.cursor = 'crosshair';
      }
    });
  }

  _clearLongPress() {
    if (this.longPressTimer) {
      clearTimeout(this.longPressTimer);
      this.longPressTimer = null;
    }
  }

  _onPointerDown(e) {
    if (this.editor.isPlaying) return;
    e.preventDefault();
    try { this.canvas.setPointerCapture(e.pointerId); } catch (_) {}

    const pt = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      startX: e.clientX,
      startY: e.clientY,
      type: e.pointerType,
      button: e.button,
      time: performance.now()
    };
    this.activePointers.set(e.pointerId, pt);

    // マウス操作
    if (e.pointerType === 'mouse') {
      if (e.button === 1 || this.spacePressed) {
        this.mode = 'pan';
        this.drawPointerId = e.pointerId;
        return;
      }
      if (e.button === 2) {
        // 右クリックでスポイト
        const pos = this.editor.engine.screenToCanvas(e.clientX, e.clientY);
        this.editor.tools.pickColorAt(pos.x, pos.y, pos);
        this.mode = 'loupe';
        this.loupePointerId = e.pointerId;
        return;
      }
      if (e.button === 0) {
        this.mode = 'draw';
        this.drawPointerId = e.pointerId;
        const pos = this.editor.engine.screenToCanvas(e.clientX, e.clientY);
        this.editor.updateStatusBar(pos.x, pos.y);
        this.editor.tools.onPointerDown(pos.x, pos.y);
        return;
      }
    }

    // Apple Pencil (pen)
    if (e.pointerType === 'pen') {
      // ペン優先：タッチ操作中ならキャンセル
      this._clearLongPress();
      this.mode = 'draw';
      this.drawPointerId = e.pointerId;
      const pos = this.editor.engine.screenToCanvas(e.clientX, e.clientY);
      this.editor.updateStatusBar(pos.x, pos.y);
      this.editor.tools.onPointerDown(pos.x, pos.y);

      // 長押しスポイト（350ms動かさなければ起動）
      this._startLongPressTimer(e.pointerId, e.clientX, e.clientY);
      return;
    }

    // タッチ操作 (touch)
    if (e.pointerType === 'touch') {
      const touches = this._getTouchPointers();
      if (touches.length === 1) {
        this.maxTouchCount = 1;
        this.touchStartTime = performance.now();
        this.touchMovedFar = false;

        if (this.editor.settings.penOnlyMode) {
          // ペン専用モード：1本指はパン＆長押しスポイト
          this.mode = 'pan';
          this._startLongPressTimer(e.pointerId, e.clientX, e.clientY);
        } else {
          // 指描画許可モード：1本指で描画＆長押しスポイト
          this.mode = 'draw';
          this.drawPointerId = e.pointerId;
          const pos = this.editor.engine.screenToCanvas(e.clientX, e.clientY);
          this.editor.updateStatusBar(pos.x, pos.y);
          this.editor.tools.onPointerDown(pos.x, pos.y);
          this._startLongPressTimer(e.pointerId, e.clientX, e.clientY);
        }
      } else if (touches.length === 2) {
        this._clearLongPress();
        // 指描画中だった場合は即キャンセルして2本指ピンチ/パンへ移行
        if (this.mode === 'draw') {
          this.editor.tools.cancelStroke();
          this.drawPointerId = null;
        }
        if (this.mode === 'loupe') {
          this.editor.tools.hideLoupe();
        }
        this.maxTouchCount = Math.max(this.maxTouchCount, 2);
        this.mode = 'pinch';
        this._initPinch(touches[0], touches[1]);
      } else if (touches.length >= 3) {
        this._clearLongPress();
        this.maxTouchCount = Math.max(this.maxTouchCount, touches.length);
      }
    }
  }

  _onPointerMove(e) {
    const pt = this.activePointers.get(e.pointerId);
    const pos = this.editor.engine.screenToCanvas(e.clientX, e.clientY);
    this.editor.updateStatusBar(pos.x, pos.y);

    if (!pt) return;
    e.preventDefault();

    const prevX = pt.x;
    const prevY = pt.y;
    pt.x = e.clientX;
    pt.y = e.clientY;

    const distFromStart = Math.hypot(pt.x - pt.startX, pt.y - pt.startY);
    if (distFromStart > 6) {
      this._clearLongPress();
    }
    if (distFromStart > 12) {
      this.touchMovedFar = true;
    }

    if (this.mode === 'loupe' && e.pointerId === this.loupePointerId) {
      this.editor.tools.pickColorAt(pos.x, pos.y, pos);
      return;
    }

    if (this.mode === 'draw' && e.pointerId === this.drawPointerId) {
      this.editor.tools.onPointerMove(pos.x, pos.y);
      return;
    }

    if (this.mode === 'pan') {
      const dx = pt.x - prevX;
      const dy = pt.y - prevY;
      this.editor.engine.panBy(dx, dy);
      return;
    }

    if (this.mode === 'pinch') {
      const touches = this._getTouchPointers();
      if (touches.length >= 2) {
        this._updatePinch(touches[0], touches[1]);
      }
    }
  }

  _onPointerUp(e) {
    this._clearLongPress();
    const pt = this.activePointers.get(e.pointerId);
    if (!pt) return;
    this.activePointers.delete(e.pointerId);

    if (this.mode === 'loupe' && e.pointerId === this.loupePointerId) {
      this.editor.tools.hideLoupe();
      this.loupePointerId = null;
      this.mode = 'idle';
      return;
    }

    if (this.mode === 'draw' && e.pointerId === this.drawPointerId) {
      this.editor.tools.onPointerUp();
      this.drawPointerId = null;
      this.mode = 'idle';
      return;
    }

    // タッチがすべて離れたタイミングで2本指/3本指タップ判定
    if (pt.type === 'touch') {
      const remaining = this._getTouchPointers();
      if (remaining.length === 0) {
        const elapsed = performance.now() - this.touchStartTime;
        if (!this.touchMovedFar && elapsed < 320) {
          if (this.maxTouchCount === 2) {
            this.editor.undo();
          } else if (this.maxTouchCount === 3) {
            this.editor.redo();
          }
        }
        this.maxTouchCount = 0;
        this.mode = 'idle';
      } else if (remaining.length === 1 && this.mode === 'pinch') {
        this.mode = this.editor.settings.penOnlyMode ? 'pan' : 'idle';
      }
    } else if (this.mode === 'pan' && e.pointerId === this.drawPointerId) {
      this.drawPointerId = null;
      this.mode = 'idle';
    }
  }

  _startLongPressTimer(pointerId, clientX, clientY) {
    this._clearLongPress();
    this.longPressTimer = setTimeout(() => {
      const pt = this.activePointers.get(pointerId);
      if (!pt) return;
      if (Math.hypot(pt.x - pt.startX, pt.y - pt.startY) > 6) return;

      // 描画中なら直前の1ドットをキャンセルしてスポイトルーペに切り替え
      if (this.mode === 'draw') {
        this.editor.tools.cancelStroke();
        this.drawPointerId = null;
      }
      this.mode = 'loupe';
      this.loupePointerId = pointerId;
      const pos = this.editor.engine.screenToCanvas(pt.x, pt.y);
      this.editor.tools.pickColorAt(pos.x, pos.y, pos);
    }, 350);
  }

  _getTouchPointers() {
    const arr = [];
    for (const pt of this.activePointers.values()) {
      if (pt.type === 'touch') arr.push(pt);
    }
    return arr;
  }

  _initPinch(p1, p2) {
    this.prevPinchDist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const rect = this.canvas.getBoundingClientRect();
    this.prevPinchMid = {
      x: (p1.x + p2.x) / 2 - rect.left,
      y: (p1.y + p2.y) / 2 - rect.top
    };
  }

  _updatePinch(p1, p2) {
    const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const rect = this.canvas.getBoundingClientRect();
    const midX = (p1.x + p2.x) / 2 - rect.left;
    const midY = (p1.y + p2.y) / 2 - rect.top;

    // 2本指パン（回転は意図的に無視）
    const dx = midX - this.prevPinchMid.x;
    const dy = midY - this.prevPinchMid.y;
    this.editor.engine.panBy(dx, dy);

    // 2本指ピンチズーム（中点基準）
    if (this.prevPinchDist > 8 && dist > 8) {
      const factor = dist / this.prevPinchDist;
      this.editor.engine.zoomAt(factor, midX, midY);
      this.editor.updateStatusBar();
    }

    this.prevPinchDist = dist;
    this.prevPinchMid = { x: midX, y: midY };
  }
}
