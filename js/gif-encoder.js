// 自前 GIF89a エンコーダ（外部ライブラリ不要・LZW圧縮・透過・無限ループ・ニアレストネイバー拡大対応）

import { hexToRgba } from './palettes.js';

/**
 * アニメーションGIFを生成して Uint8Array を返す
 * @param {Object} options
 * @param {number} options.width - 元キャンバス幅
 * @param {number} options.height - 元キャンバス高さ
 * @param {Uint8ClampedArray[]} options.frames - 各フレームの合成済みRGBA配列
 * @param {number[]} options.delaysMs - 各フレームのディレイ(ms)
 * @param {number} [options.scale=1] - 整数倍拡大率 (1, 4, 8, 16)
 * @param {boolean} [options.transparent=true] - 背景透過
 * @param {string} [options.bgHex='#000000'] - 背景非透過時の塗りつぶし色
 * @param {number} [options.loop=0] - ループ回数 (0 = 無限)
 * @returns {Uint8Array}
 */
export function encodeGIF({
  width,
  height,
  frames,
  delaysMs,
  scale = 1,
  transparent = true,
  bgHex = '#000000',
  loop = 0
}) {
  const outW = width * scale;
  const outH = height * scale;
  const bgRgba = hexToRgba(bgHex, 255);

  // 1. 全フレームから色パレットを構築（最大255色 + 透過1色 = 256色）
  const { palette, colorMap, transparentIndex } = buildGlobalPalette(frames, transparent, bgRgba);
  const colorTableSizePow = Math.max(1, Math.ceil(Math.log2(Math.max(2, palette.length))));
  const colorTableLength = 1 << colorTableSizePow; // 2, 4, 8, ..., 256

  const out = [];
  const writeByte = (b) => out.push(b & 0xFF);
  const writeShort = (v) => {
    out.push(v & 0xFF);
    out.push((v >> 8) & 0xFF);
  };
  const writeString = (s) => {
    for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i) & 0xFF);
  };

  // 2. GIF89a ヘッダ
  writeString('GIF89a');

  // 3. Logical Screen Descriptor
  writeShort(outW);
  writeShort(outH);
  // Global Color Table Flag (1) | Color Resolution (7) | Sort (0) | Size of GCT (colorTableSizePow - 1)
  const packed = 0x80 | 0x70 | ((colorTableSizePow - 1) & 0x07);
  writeByte(packed);
  writeByte(transparent ? transparentIndex : 0); // Background Color Index
  writeByte(0); // Pixel Aspect Ratio

  // 4. Global Color Table
  for (let i = 0; i < colorTableLength; i++) {
    if (i < palette.length) {
      writeByte(palette[i][0]);
      writeByte(palette[i][1]);
      writeByte(palette[i][2]);
    } else {
      writeByte(0);
      writeByte(0);
      writeByte(0);
    }
  }

  // 5. NETSCAPE2.0 Application Extension (ループ設定)
  if (frames.length > 1) {
    writeByte(0x21); // Extension Introducer
    writeByte(0xFF); // Application Extension Label
    writeByte(11);   // Block Size
    writeString('NETSCAPE2.0');
    writeByte(3);    // Sub-block size
    writeByte(1);    // Sub-block ID
    writeShort(loop); // 0 = 無限ループ
    writeByte(0);    // Block Terminator
  }

  // 6. 各フレームをエンコード
  const minCodeSize = Math.max(2, colorTableSizePow);
  const indexedBuf = new Uint8Array(outW * outH);

  for (let fi = 0; fi < frames.length; fi++) {
    const rgba = frames[fi];
    const delayCs = Math.max(2, Math.round((delaysMs[fi] || 125) / 10)); // 1/100秒単位

    // RGBA -> パレットインデックス配列（整数倍ニアレストネイバー拡大）
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 4;
        const a = rgba[idx + 3];
        let colorIdx;
        if (a < 128) {
          if (transparent) {
            colorIdx = transparentIndex;
          } else {
            colorIdx = lookupColorIndex(bgRgba[0], bgRgba[1], bgRgba[2], palette, colorMap, transparent ? transparentIndex : -1);
          }
        } else {
          let r = rgba[idx];
          let g = rgba[idx + 1];
          let b = rgba[idx + 2];
          if (!transparent && a < 255) {
            const af = a / 255;
            r = Math.round(r * af + bgRgba[0] * (1 - af));
            g = Math.round(g * af + bgRgba[1] * (1 - af));
            b = Math.round(b * af + bgRgba[2] * (1 - af));
          }
          colorIdx = lookupColorIndex(r, g, b, palette, colorMap, transparent ? transparentIndex : -1);
        }

        if (scale === 1) {
          indexedBuf[y * outW + x] = colorIdx;
        } else {
          const baseY = y * scale;
          const baseX = x * scale;
          for (let sy = 0; sy < scale; sy++) {
            const rowOff = (baseY + sy) * outW + baseX;
            for (let sx = 0; sx < scale; sx++) {
              indexedBuf[rowOff + sx] = colorIdx;
            }
          }
        }
      }
    }

    // Graphic Control Extension
    writeByte(0x21);
    writeByte(0xF9);
    writeByte(4);
    // Disposal Method = 2 (Restore to background color) -> 0x08, Transparent flag = 0x01
    writeByte(transparent ? 0x09 : 0x08);
    writeShort(delayCs);
    writeByte(transparent ? transparentIndex : 0);
    writeByte(0);

    // Image Descriptor
    writeByte(0x2C);
    writeShort(0);
    writeShort(0);
    writeShort(outW);
    writeShort(outH);
    writeByte(0); // Local Color Tableなし

    // LZW Image Data
    writeByte(minCodeSize);
    const lzwData = lzwEncode(indexedBuf, minCodeSize);
    let offset = 0;
    while (offset < lzwData.length) {
      const chunkSize = Math.min(255, lzwData.length - offset);
      writeByte(chunkSize);
      for (let i = 0; i < chunkSize; i++) {
        writeByte(lzwData[offset + i]);
      }
      offset += chunkSize;
    }
    writeByte(0); // Block Terminator
  }

  // 7. GIF Trailer
  writeByte(0x3B);

  return new Uint8Array(out);
}

function buildGlobalPalette(frames, transparent, bgRgba) {
  const maxOpaque = transparent ? 255 : 256;
  const freq = new Map();

  if (!transparent) {
    const bgKey = (bgRgba[0] << 16) | (bgRgba[1] << 8) | bgRgba[2];
    freq.set(bgKey, 1);
  }

  for (const rgba of frames) {
    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i + 3] < 128) continue;
      const key = (rgba[i] << 16) | (rgba[i + 1] << 8) | rgba[i + 2];
      freq.set(key, (freq.get(key) || 0) + 1);
    }
  }

  const palette = [];
  const colorMap = new Map();

  if (freq.size <= maxOpaque) {
    for (const key of freq.keys()) {
      const r = (key >> 16) & 0xFF;
      const g = (key >> 8) & 0xFF;
      const b = key & 0xFF;
      colorMap.set(key, palette.length);
      palette.push([r, g, b]);
    }
  } else {
    // 256色を超える場合: 頻度上位 maxOpaque 色を選択
    const sorted = Array.from(freq.entries()).sort((a, b) => b[1] - a[1]);
    for (let i = 0; i < maxOpaque && i < sorted.length; i++) {
      const key = sorted[i][0];
      const r = (key >> 16) & 0xFF;
      const g = (key >> 8) & 0xFF;
      const b = key & 0xFF;
      colorMap.set(key, palette.length);
      palette.push([r, g, b]);
    }
  }

  if (palette.length === 0) {
    palette.push([0, 0, 0]);
    colorMap.set(0, 0);
  }

  let transparentIndex = 0;
  if (transparent) {
    transparentIndex = palette.length;
    palette.push([0, 0, 0]);
  }

  return { palette, colorMap, transparentIndex };
}

function lookupColorIndex(r, g, b, palette, colorMap, skipIdx) {
  const key = (r << 16) | (g << 8) | b;
  const exact = colorMap.get(key);
  if (exact !== undefined) return exact;

  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < palette.length; i++) {
    if (i === skipIdx) continue;
    const dr = r - palette[i][0];
    const dg = g - palette[i][1];
    const db = b - palette[i][2];
    const d = dr * dr + dg * dg + db * db;
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  colorMap.set(key, bestIdx);
  return bestIdx;
}

function lzwEncode(indices, minCodeSize) {
  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;
  let codeSize = minCodeSize + 1;
  let nextCode = eoiCode + 1;

  // Trieを配列で表現（高速＆GC負荷低減）: Mapより高速に prefix*256 + k を引く
  let dict = new Map();

  const bytes = [];
  let bitBuf = 0;
  let bitCount = 0;

  const emit = (code) => {
    bitBuf |= (code << bitCount);
    bitCount += codeSize;
    while (bitCount >= 8) {
      bytes.push(bitBuf & 0xFF);
      bitBuf >>= 8;
      bitCount -= 8;
    }
  };

  emit(clearCode);

  if (indices.length > 0) {
    let prefix = indices[0];
    for (let i = 1; i < indices.length; i++) {
      const k = indices[i];
      const key = (prefix << 8) | k;
      const found = dict.get(key);
      if (found !== undefined) {
        prefix = found;
      } else {
        emit(prefix);
        if (nextCode < 4096) {
          dict.set(key, nextCode++);
          if (nextCode > (1 << codeSize) && codeSize < 12) {
            codeSize++;
          }
        } else {
          emit(clearCode);
          dict = new Map();
          codeSize = minCodeSize + 1;
          nextCode = eoiCode + 1;
        }
        prefix = k;
      }
    }
    emit(prefix);
  }

  emit(eoiCode);
  if (bitCount > 0) {
    bytes.push(bitBuf & 0xFF);
  }
  return bytes;
}
