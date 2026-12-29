// PC ⇔ タブレット自動データ同期クライアント（自宅Wi-Fiローカルサーバー & 非公開GitHub Gist 両対応）

import { getAllProjects, saveProject, getAllCustomPalettes, saveCustomPalette, getSettings, saveSettings } from './db.js';

const GIST_FILENAME = 'pixelpad-sync-data.json';

class SyncClient {
  constructor() {
    this.mode = 'none'; // 'none' | 'local' | 'gist'
    this.available = false;
    this.lastSyncedAt = null;
    this.onStatusChange = null;
    this._gistToken = '';
    this._gistId = '';
    this._pushTimer = null;
  }

  configureGist(token, gistId) {
    this._gistToken = (token || '').trim();
    this._gistId = (gistId || '').trim();
  }

  async checkAvailability() {
    // 1. まずローカル同期サーバー (sync-server.py) を確認
    try {
      const res = await fetch('./api/sync/status', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        if (data.ok) {
          this.mode = 'local';
          this.available = true;
          this._notify();
          return true;
        }
      }
    } catch (_) {}

    // 2. 次に GitHub Gist 設定を確認
    if (this._gistToken) {
      this.mode = 'gist';
      this.available = true;
      this._notify();
      return true;
    }

    this.mode = 'none';
    this.available = false;
    this._notify();
    return false;
  }

  async syncAll() {
    if (!this.available) {
      const ok = await this.checkAvailability();
      if (!ok) return { synced: false };
    }

    if (this.mode === 'local') {
      return this._syncLocal();
    }
    if (this.mode === 'gist') {
      return this._syncGist();
    }
    return { synced: false };
  }

  // ==================== ローカルサーバー同期 ====================

  async _syncLocal() {
    try {
      const res = await fetch('./api/sync/data', { cache: 'no-store' });
      if (!res.ok) {
        this.available = false;
        this._notify();
        return { synced: false };
      }
      const remote = await res.json();
      const { mergedProjects, mergedPalettes, pulledCount, pushedCount, palChanged } = await this._mergeWithLocal(remote);

      if (pushedCount > 0 || palChanged) {
        await fetch('./api/sync/data', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ projects: mergedProjects, palettes: mergedPalettes })
        });
      }

      this.lastSyncedAt = Date.now();
      this._notify();
      return { synced: true, mode: 'local', pulledCount, pushedCount };
    } catch (err) {
      console.warn('Local sync failed:', err);
      this.available = false;
      this._notify();
      return { synced: false };
    }
  }

  // ==================== 非公開 GitHub Gist 同期 ====================

  async _syncGist() {
    if (!this._gistToken) return { synced: false };
    const headers = {
      'Authorization': `Bearer ${this._gistToken}`,
      'Accept': 'application/vnd.github+json',
      'Content-Type': 'application/json'
    };

    try {
      let remote = { projects: [], palettes: [] };

      // gistId未設定なら既存PixelPad同期Gistを自動探索
      if (!this._gistId) {
        const listRes = await fetch('https://api.github.com/gists?per_page=50', { headers });
        if (!listRes.ok) throw new Error(`GitHub API ${listRes.status}`);
        const gists = await listRes.json();
        const found = gists.find((g) => g.files && g.files[GIST_FILENAME]);
        if (found) {
          this._gistId = found.id;
          const s = await getSettings();
          s.gistId = found.id;
          await saveSettings(s);
        }
      }

      if (this._gistId) {
        const getRes = await fetch(`https://api.github.com/gists/${this._gistId}`, { headers });
        if (getRes.ok) {
          const gist = await getRes.json();
          const fileObj = gist.files?.[GIST_FILENAME];
          if (fileObj) {
            let content = fileObj.content;
            if (fileObj.truncated && fileObj.raw_url) {
              const rawRes = await fetch(fileObj.raw_url);
              content = await rawRes.text();
            }
            if (content) remote = JSON.parse(content);
          }
        }
      }

      const { mergedProjects, mergedPalettes, pulledCount, pushedCount, palChanged } = await this._mergeWithLocal(remote);

      if (!this._gistId || pushedCount > 0 || palChanged) {
        const body = JSON.stringify({
          description: 'PixelPad Auto Sync Data (Private)',
          public: false,
          files: {
            [GIST_FILENAME]: {
              content: JSON.stringify({ projects: mergedProjects, palettes: mergedPalettes })
            }
          }
        });
        const url = this._gistId
          ? `https://api.github.com/gists/${this._gistId}`
          : 'https://api.github.com/gists';
        const method = this._gistId ? 'PATCH' : 'POST';
        const saveRes = await fetch(url, { method, headers, body });
        if (!saveRes.ok) throw new Error(`GitHub Gist save error ${saveRes.status}`);
        const savedGist = await saveRes.json();
        if (!this._gistId && savedGist.id) {
          this._gistId = savedGist.id;
          const s = await getSettings();
          s.gistId = savedGist.id;
          await saveSettings(s);
        }
      }

      this.lastSyncedAt = Date.now();
      this._notify();
      return { synced: true, mode: 'gist', pulledCount, pushedCount };
    } catch (err) {
      console.warn('Gist sync failed:', err);
      return { synced: false, error: err.message };
    }
  }

  async _mergeWithLocal(remote) {
    const localProjects = await getAllProjects();
    const localPalettes = await getAllCustomPalettes();

    const mergedProjMap = new Map();
    for (const p of remote.projects || []) mergedProjMap.set(p.id, p);

    let pulledCount = 0;
    let pushedCount = 0;

    for (const lp of localProjects) {
      const rp = mergedProjMap.get(lp.id);
      if (!rp || (lp.updatedAt || 0) > (rp.updatedAt || 0)) {
        mergedProjMap.set(lp.id, lp);
        pushedCount++;
      }
    }

    const localProjMap = new Map(localProjects.map((p) => [p.id, p]));
    for (const [id, mp] of mergedProjMap.entries()) {
      const lp = localProjMap.get(id);
      if (!lp || (mp.updatedAt || 0) > (lp.updatedAt || 0)) {
        await saveProject(mp);
        pulledCount++;
      }
    }

    const mergedPalMap = new Map();
    for (const pal of remote.palettes || []) mergedPalMap.set(pal.id, pal);
    for (const pal of localPalettes) mergedPalMap.set(pal.id, pal);
    const localPalIds = new Set(localPalettes.map((p) => p.id));
    for (const [id, pal] of mergedPalMap.entries()) {
      if (!localPalIds.has(id)) await saveCustomPalette(pal);
    }

    const mergedProjects = Array.from(mergedProjMap.values());
    const mergedPalettes = Array.from(mergedPalMap.values());
    const palChanged = mergedPalettes.length !== (remote.palettes || []).length;

    return { mergedProjects, mergedPalettes, pulledCount, pushedCount, palChanged };
  }

  /**
   * 単体プロジェクト保存時のプッシュ（Gist時はレート制限配慮で2秒デバウンス）
   */
  async pushProject(serializedProject) {
    if (!this.available) return false;
    if (this.mode === 'local') {
      try {
        const res = await fetch('./api/sync/project', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(serializedProject)
        });
        if (res.ok) {
          this.lastSyncedAt = Date.now();
          this._notify();
          return true;
        }
      } catch (_) {}
      return false;
    }
    if (this.mode === 'gist') {
      if (this._pushTimer) clearTimeout(this._pushTimer);
      this._pushTimer = setTimeout(() => {
        this._syncGist();
      }, 2000);
      return true;
    }
    return false;
  }

  async deleteRemoteProject(id) {
    if (!this.available) return false;
    if (this.mode === 'local') {
      try {
        await fetch(`./api/sync/project?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
        return true;
      } catch (_) {
        return false;
      }
    }
    if (this.mode === 'gist') {
      return this._pushCurrentLocalStateToGist();
    }
    return false;
  }

  async _pushCurrentLocalStateToGist() {
    if (!this._gistToken || !this._gistId) return false;
    try {
      const projects = await getAllProjects();
      const palettes = await getAllCustomPalettes();
      await fetch(`https://api.github.com/gists/${this._gistId}`, {
        method: 'PATCH',
        headers: {
          'Authorization': `Bearer ${this._gistToken}`,
          'Accept': 'application/vnd.github+json',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          files: {
            [GIST_FILENAME]: {
              content: JSON.stringify({ projects, palettes })
            }
          }
        })
      });
      this.lastSyncedAt = Date.now();
      this._notify();
      return true;
    } catch (_) {
      return false;
    }
  }

  _notify() {
    if (this.onStatusChange) this.onStatusChange(this.available, this.mode, this.lastSyncedAt);
  }
}

export const syncClient = new SyncClient();
