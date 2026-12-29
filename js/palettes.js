// 内蔵パレット定義・カスタムパレット管理・色変換・減色リマップ

import { getAllCustomPalettes, saveCustomPalette, deleteCustomPalette, generateId } from './db.js';

export const BUILTIN_PALETTES = [
  {
    id: 'pico8',
    name: 'PICO-8 (16色)',
    builtin: true,
    maxColors: 16,
    labels: ['0','1','2','3','4','5','6','7','8','9','A','B','C','D','E','F'],
    colors: [
      '#000000', '#1D2B53', '#7E2553', '#008751',
      '#AB5236', '#5F574F', '#C2C3C7', '#FFF1E8',
      '#FF004D', '#FFA300', '#FFEC27', '#00E436',
      '#29ADFF', '#83769C', '#FF77A8', '#FFCCAA'
    ]
  },
  {
    id: 'pico8-ext',
    name: 'PICO-8 拡張 (32色)',
    builtin: true,
    maxColors: 32,
    labels: [
      '0','1','2','3','4','5','6','7','8','9','A','B','C','D','E','F',
      '128','129','130','131','132','133','134','135','136','137','138','139','140','141','142','143'
    ],
    colors: [
      '#000000', '#1D2B53', '#7E2553', '#008751',
      '#AB5236', '#5F574F', '#C2C3C7', '#FFF1E8',
      '#FF004D', '#FFA300', '#FFEC27', '#00E436',
      '#29ADFF', '#83769C', '#FF77A8', '#FFCCAA',
      '#291814', '#111D35', '#422136', '#125359',
      '#742F29', '#49333B', '#A28879', '#F3EF7D',
      '#BE1250', '#FF6C24', '#A8E72E', '#00B543',
      '#065AB5', '#754665', '#FF6E59', '#FF9D81'
    ]
  },
  {
    id: 'pyxel',
    name: 'Pyxel (16色)',
    builtin: true,
    maxColors: 16,
    labels: ['0','1','2','3','4','5','6','7','8','9','A','B','C','D','E','F'],
    colors: [
      '#000000', '#2B335F', '#7E2072', '#19959C',
      '#8B4852', '#395C98', '#A9C1FF', '#EEEEEE',
      '#D4186C', '#D38441', '#E9C35B', '#70C6A9',
      '#7696DE', '#A3A3A3', '#FF9798', '#EDC7B0'
    ]
  },
  {
    id: 'gb',
    name: 'Game Boy風 (4色)',
    builtin: true,
    maxColors: 4,
    labels: ['0','1','2','3'],
    colors: [
      '#0F380F', '#306230', '#8BAC0F', '#9BBC0F'
    ]
  },
  {
    id: 'nes',
    name: 'ファミコン風 (NES 16色)',
    builtin: true,
    maxColors: 16,
    labels: ['0','1','2','3','4','5','6','7','8','9','A','B','C','D','E','F'],
    colors: [
      '#000000', '#7C7C7C', '#BCBCBC', '#FCFCFC',
      '#A40000', '#F83800', '#FCA044', '#F8D878',
      '#007800', '#00B800', '#58D854', '#0058F8',
      '#3CBCFC', '#6844FC', '#D800CC', '#F878F8'
    ]
  },
  {
    id: 'free',
    name: '自由色モード',
    builtin: true,
    isFree: true,
    maxColors: 0,
    labels: [],
    colors: [
      '#000000', '#FFFFFF', '#FF004D', '#FFA300',
      '#FFEC27', '#00E436', '#29ADFF', '#83769C'
    ]
  }
];

let customPalettesCache = [];

export async function loadCustomPalettes() {
  customPalettesCache = await getAllCustomPalettes();
  return customPalettesCache;
}

export function getAllPalettes() {
  return [...BUILTIN_PALETTES, ...customPalettesCache];
}

export function getPaletteById(id) {
  return getAllPalettes().find((p) => p.id === id) || BUILTIN_PALETTES[0];
}

export async function createOrUpdateCustomPalette(palette) {
  const item = {
    id: palette.id || ('custom-' + generateId()),
    name: palette.name || 'カスタムパレット',
    builtin: false,
    maxColors: typeof palette.maxColors === 'number' ? palette.maxColors : 16,
    colors: (palette.colors || ['#000000', '#FFFFFF']).map((c) => normalizeHex(c))
  };
  await saveCustomPalette(item);
  await loadCustomPalettes();
  return item;
}

export async function removeCustomPalette(id) {
  await deleteCustomPalette(id);
  await loadCustomPalettes();
}

// ==================== 色変換ユーティリティ ====================

export function normalizeHex(hex) {
  if (!hex) return '#000000';
  let s = hex.trim().toUpperCase();
  if (!s.startsWith('#')) s = '#' + s;
  if (/^#[0-9A-F]{3}$/.test(s)) {
    s = '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
  }
  if (!/^#[0-9A-F]{6}$/.test(s)) return '#000000';
  return s;
}

export function hexToRgba(hex, alpha = 255) {
  const h = normalizeHex(hex);
  return [
    parseInt(h.slice(1, 3), 16),
    parseInt(h.slice(3, 5), 16),
    parseInt(h.slice(5, 7), 16),
    alpha
  ];
}

export function rgbaToHex(r, g, b) {
  const toHex = (n) => Math.max(0, Math.min(255, n | 0)).toString(16).padStart(2, '0').toUpperCase();
  return '#' + toHex(r) + toHex(g) + toHex(b);
}

export function getColorLabel(palette, index) {
  if (palette.labels && palette.labels[index] !== undefined) {
    return palette.labels[index];
  }
  return index < 16 ? index.toString(16).toUpperCase() : String(index);
}

export function findNearestPaletteColor(r, g, b, colors) {
  if (!colors || colors.length === 0) return '#000000';
  let bestHex = colors[0];
  let bestDist = Infinity;
  for (const hex of colors) {
    const [pr, pg, pb] = hexToRgba(hex);
    const dr = r - pr;
    const dg = g - pg;
    const db = b - pb;
    // 人間の視覚特性に寄せた重み付きユークリッド距離
    const dist = dr * dr * 0.299 + dg * dg * 0.587 + db * db * 0.114;
    if (dist < bestDist) {
      bestDist = dist;
      bestHex = hex;
      if (dist === 0) break;
    }
  }
  return bestHex;
}

export function remapProjectToPalette(project, palette) {
  if (!palette || !palette.colors || palette.colors.length === 0) return;
  const palRgba = palette.colors.map((c) => hexToRgba(c));
  const cache = new Map();

  for (const frame of project.frames) {
    for (const layer of frame.layers) {
      const px = layer.pixels;
      for (let i = 0; i < px.length; i += 4) {
        if (px[i + 3] === 0) continue;
        const key = (px[i] << 16) | (px[i + 1] << 8) | px[i + 2];
        let matched = cache.get(key);
        if (!matched) {
          let bestIdx = 0;
          let bestDist = Infinity;
          const r = px[i], g = px[i + 1], b = px[i + 2];
          for (let j = 0; j < palRgba.length; j++) {
            const dr = r - palRgba[j][0];
            const dg = g - palRgba[j][1];
            const db = b - palRgba[j][2];
            const dist = dr * dr * 0.299 + dg * dg * 0.587 + db * db * 0.114;
            if (dist < bestDist) {
              bestDist = dist;
              bestIdx = j;
              if (dist === 0) break;
            }
          }
          matched = palRgba[bestIdx];
          cache.set(key, matched);
        }
        px[i] = matched[0];
        px[i + 1] = matched[1];
        px[i + 2] = matched[2];
      }
    }
  }
}

export function getBgRgba(bgMode, palette) {
  if (bgMode === 'black') return [0, 0, 0, 255];
  if (bgMode === 'white') return [255, 255, 255, 255];
  if (bgMode === 'palette0' && palette && palette.colors && palette.colors.length > 0) {
    return hexToRgba(palette.colors[0], 255);
  }
  return [0, 0, 0, 0];
}

// ==================== HSV変換 & 近い色・明暗ランプ自動生成 ====================

export function rgbToHsv(r, g, b) {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === rn) h = 60 * (((gn - bn) / d) % 6);
    else if (max === gn) h = 60 * ((bn - rn) / d + 2);
    else h = 60 * ((rn - gn) / d + 4);
  }
  if (h < 0) h += 360;
  const s = max === 0 ? 0 : d / max;
  const v = max;
  return { h, s, v };
}

export function hsvToRgb(h, s, v) {
  const hh = ((h % 360) + 360) % 360;
  const ss = Math.max(0, Math.min(1, s));
  const vv = Math.max(0, Math.min(1, v));
  const c = vv * ss;
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
  const m = vv - c;
  let r = 0, g = 0, b = 0;
  if (hh < 60) [r, g, b] = [c, x, 0];
  else if (hh < 120) [r, g, b] = [x, c, 0];
  else if (hh < 180) [r, g, b] = [0, c, x];
  else if (hh < 240) [r, g, b] = [0, x, c];
  else if (hh < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [
    Math.round((r + m) * 255),
    Math.round((g + m) * 255),
    Math.round((b + m) * 255)
  ];
}

export function hexToHsv(hex) {
  const [r, g, b] = hexToRgba(hex);
  return rgbToHsv(r, g, b);
}

export function hsvToHex(h, s, v) {
  const [r, g, b] = hsvToRgb(h, s, v);
  return rgbaToHex(r, g, b);
}

/**
 * 選択中の色から、ドット絵で馴染みやすい「近い色・明暗ランプ（ヒューシフト影/ハイライト）」を7色自動生成
 */
export function generateRelatedColors(hex) {
  const base = hexToHsv(hex);
  // 影は青紫寄り(240°)、ハイライトは黄寄り(60°)へわずかに色相を寄せる
  const shiftHueToward = (h, target, amount) => {
    let diff = ((target - h + 540) % 360) - 180;
    return (h + diff * amount + 360) % 360;
  };
  const clamp01 = (n) => Math.max(0.02, Math.min(1, n));

  const steps = [
    { dv: -0.34, ds: +0.14, hueTarget: 245, hueAmt: 0.22 }, // 濃い影
    { dv: -0.20, ds: +0.08, hueTarget: 245, hueAmt: 0.14 }, // 影
    { dv: -0.09, ds: +0.03, hueTarget: 245, hueAmt: 0.06 }, // やや暗
    { dv: 0, ds: 0, hueTarget: base.h, hueAmt: 0 },         // 現在色
    { dv: +0.10, ds: -0.06, hueTarget: 55, hueAmt: 0.06 },  // やや明
    { dv: +0.22, ds: -0.15, hueTarget: 55, hueAmt: 0.14 },  // ハイライト
    { dv: +0.36, ds: -0.28, hueTarget: 55, hueAmt: 0.22 }   // 強いハイライト
  ];

  return steps.map((st, idx) => {
    if (idx === 3) return normalizeHex(hex);
    const nh = base.s < 0.05 ? base.h : shiftHueToward(base.h, st.hueTarget, st.hueAmt);
    const ns = base.s < 0.05 ? base.s : clamp01(base.s + st.ds);
    const nv = clamp01(base.v + st.dv);
    return hsvToHex(nh, ns, nv);
  });
}
