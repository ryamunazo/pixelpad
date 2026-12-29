// IndexedDB ラッパー (PixelPadDB) & プロジェクトシリアライズ

const DB_NAME = 'PixelPadDB';
const DB_VERSION = 1;

export const DEFAULT_SETTINGS = {
  penOnlyMode: true,
  theme: 'dark',
  accentColor: '#29ADFF',
  workspaceBg: '',
  toolbarSide: 'left', // 'left' | 'right'
  symmetryMode: 'none', // 'none' | 'x' | 'y' | 'xy'
  tonePattern: 'solid', // 'solid' | '75' | '50' | '25'
  snapToGrid: false,
  showGrid1px: true,
  tileGridSize: 0, // 0, 8, 16, 24, 32
  checkerStyle: 'dark', // 'dark' | 'light' | 'white' | 'black'
  showPip: false,
  pipScale: 2,
  pipTiled: false,
  showPaletteIndex: true,
  pixelPerfect: true,
  restoreLastSession: true,
  lastProjectId: null,
  lastFrameIndex: 0,
  gistToken: '',
  gistId: '',
  onionEnabled: false,
  onionRange: 'both1', // 'prev1' | 'both1' | 'both2'
  onionOpacity: 30,
  onionTint: 'tint', // 'tint' | 'normal'
  onionPosition: 'back', // 'back' | 'front'
  recentColors: ['#FFF1E8', '#FF004D', '#29ADFF', '#00E436'],
  favoriteColors: ['#FF004D', '#FFA300', '#FFEC27', '#00E436', '#29ADFF', '#FFF1E8', '#000000', '#FFFFFF']
};

export function generateId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('projects')) {
        db.createObjectStore('projects', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('palettes')) {
        db.createObjectStore('palettes', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('settings')) {
        db.createObjectStore('settings', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function runTx(storeName, mode, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    const req = fn(store);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// ==================== Pixels <-> PNG DataURL ====================

export function pixelsToDataURL(pixels, width, height) {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d');
  const imgData = new ImageData(new Uint8ClampedArray(pixels), width, height);
  ctx.putImageData(imgData, 0, 0);
  return c.toDataURL('image/png');
}

export function dataURLToPixels(dataURL, width, height) {
  return new Promise((resolve) => {
    if (!dataURL) {
      resolve(new Uint8ClampedArray(width * height * 4));
      return;
    }
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = width;
      c.height = height;
      const ctx = c.getContext('2d');
      ctx.imageSmoothingEnabled = false;
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
      resolve(new Uint8ClampedArray(ctx.getImageData(0, 0, width, height).data));
    };
    img.onerror = () => {
      resolve(new Uint8ClampedArray(width * height * 4));
    };
    img.src = dataURL;
  });
}

export function compositeFramePixels(frame, width, height, bgRgba = null) {
  const len = width * height * 4;
  const out = new Uint8ClampedArray(len);

  if (bgRgba && bgRgba[3] > 0) {
    for (let i = 0; i < len; i += 4) {
      out[i] = bgRgba[0];
      out[i + 1] = bgRgba[1];
      out[i + 2] = bgRgba[2];
      out[i + 3] = bgRgba[3];
    }
  }

  for (const layer of frame.layers) {
    if (!layer.visible || layer.opacity <= 0) continue;
    const src = layer.pixels;
    const layerOpacity = layer.opacity / 100;

    for (let i = 0; i < len; i += 4) {
      const saRaw = src[i + 3];
      if (saRaw === 0) continue;

      const sa = (saRaw / 255) * layerOpacity;
      if (sa >= 1) {
        out[i] = src[i];
        out[i + 1] = src[i + 1];
        out[i + 2] = src[i + 2];
        out[i + 3] = 255;
        continue;
      }

      const da = out[i + 3] / 255;
      const outA = sa + da * (1 - sa);
      if (outA <= 0) continue;

      out[i] = Math.round((src[i] * sa + out[i] * da * (1 - sa)) / outA);
      out[i + 1] = Math.round((src[i + 1] * sa + out[i + 1] * da * (1 - sa)) / outA);
      out[i + 2] = Math.round((src[i + 2] * sa + out[i + 2] * da * (1 - sa)) / outA);
      out[i + 3] = Math.round(outA * 255);
    }
  }
  return out;
}

export function generateThumbnailDataURL(project) {
  if (!project.frames || project.frames.length === 0) return '';
  const pixels = compositeFramePixels(project.frames[0], project.width, project.height, null);
  return pixelsToDataURL(pixels, project.width, project.height);
}

export function serializeProject(project) {
  const serializedFrames = project.frames.map((frame) => ({
    id: frame.id,
    delay: frame.delay ?? null,
    layers: frame.layers.map((layer) => ({
      id: layer.id,
      name: layer.name,
      visible: layer.visible,
      opacity: layer.opacity,
      alphaLock: !!layer.alphaLock,
      data: layer.pixels
        ? pixelsToDataURL(layer.pixels, project.width, project.height)
        : (layer.data || '')
    }))
  }));

  const thumbnail = project.frames[0]?.layers[0]?.pixels
    ? generateThumbnailDataURL(project)
    : (project.thumbnail || '');

  return {
    id: project.id,
    title: project.title,
    width: project.width,
    height: project.height,
    paletteId: project.paletteId,
    paletteLocked: !!project.paletteLocked,
    bgMode: project.bgMode || 'transparent',
    fps: project.fps || 8,
    playMode: project.playMode || 'loop',
    frames: serializedFrames,
    thumbnail,
    createdAt: project.createdAt || Date.now(),
    updatedAt: Date.now()
  };
}

export async function deserializeProject(raw) {
  const width = raw.width;
  const height = raw.height;
  const frames = [];
  for (const f of raw.frames || []) {
    const layers = [];
    for (const l of f.layers || []) {
      const pixels = l.pixels instanceof Uint8ClampedArray
        ? new Uint8ClampedArray(l.pixels)
        : await dataURLToPixels(l.data, width, height);
      layers.push({
        id: l.id || generateId(),
        name: l.name || 'レイヤー',
        visible: l.visible !== false,
        opacity: typeof l.opacity === 'number' ? l.opacity : 100,
        alphaLock: !!l.alphaLock,
        pixels
      });
    }
    if (layers.length === 0) {
      layers.push({
        id: generateId(),
        name: 'レイヤー 1',
        visible: true,
        opacity: 100,
        alphaLock: false,
        pixels: new Uint8ClampedArray(width * height * 4)
      });
    }
    frames.push({
      id: f.id || generateId(),
      delay: f.delay ?? null,
      layers
    });
  }
  if (frames.length === 0) {
    frames.push({
      id: generateId(),
      delay: null,
      layers: [{
        id: generateId(),
        name: 'レイヤー 1',
        visible: true,
        opacity: 100,
        alphaLock: false,
        pixels: new Uint8ClampedArray(width * height * 4)
      }]
    });
  }
  return {
    id: raw.id || generateId(),
    title: raw.title || '無題',
    width,
    height,
    paletteId: raw.paletteId || 'pico8',
    paletteLocked: raw.paletteLocked !== false,
    bgMode: raw.bgMode || 'transparent',
    fps: raw.fps || 8,
    playMode: raw.playMode || 'loop',
    frames,
    thumbnail: raw.thumbnail || '',
    createdAt: raw.createdAt || Date.now(),
    updatedAt: raw.updatedAt || Date.now()
  };
}

// ==================== Projects CRUD ====================

export async function getAllProjects() {
  const list = await runTx('projects', 'readonly', (s) => s.getAll());
  return list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

export async function getProject(id) {
  return runTx('projects', 'readonly', (s) => s.get(id));
}

export async function saveProject(project) {
  const data = project.frames?.[0]?.layers?.[0]?.pixels
    ? serializeProject(project)
    : { ...project, updatedAt: Date.now() };
  await runTx('projects', 'readwrite', (s) => s.put(data));
  return data;
}

export async function deleteProject(id) {
  return runTx('projects', 'readwrite', (s) => s.delete(id));
}

// ==================== Palettes CRUD ====================

export async function getAllCustomPalettes() {
  return runTx('palettes', 'readonly', (s) => s.getAll());
}

export async function saveCustomPalette(palette) {
  return runTx('palettes', 'readwrite', (s) => s.put(palette));
}

export async function deleteCustomPalette(id) {
  return runTx('palettes', 'readwrite', (s) => s.delete(id));
}

// ==================== Settings CRUD ====================

export async function getSettings() {
  const rec = await runTx('settings', 'readonly', (s) => s.get('app_settings'));
  return { ...DEFAULT_SETTINGS, ...(rec?.value || {}) };
}

export async function saveSettings(settings) {
  return runTx('settings', 'readwrite', (s) => s.put({ key: 'app_settings', value: settings }));
}
