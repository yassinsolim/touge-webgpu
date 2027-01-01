import {
  CanvasTexture, DataTexture, LinearFilter, LinearMipmapLinearFilter, RGBAFormat, RepeatWrapping, SRGBColorSpace,
  UnsignedByteType, type Texture,
} from 'three';
import { clamp, rng } from '../math';

function tiling(data: Uint8Array<ArrayBuffer>, size: number): DataTexture {
  const t = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.minFilter = LinearMipmapLinearFilter;
  t.magFilter = LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

/** Tileable value noise, `cells` lattice cells across the texture. */
function lattice(size: number, cells: number, random: () => number): Float32Array {
  const grid = Float32Array.from({ length: cells * cells }, random);
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const fy = (y / size) * cells;
    const y0 = Math.floor(fy);
    const ty = fy - y0;
    const v = ty * ty * (3 - 2 * ty);
    for (let x = 0; x < size; x++) {
      const fx = (x / size) * cells;
      const x0 = Math.floor(fx);
      const tx = fx - x0;
      const u = tx * tx * (3 - 2 * tx);
      const at = (i: number, j: number): number => grid[(j % cells) * cells + (i % cells)]!;
      const a = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * u;
      const b = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * u;
      out[y * size + x] = a + (b - a) * v;
    }
  }
  return out;
}

/** Smooth tileable cloud noise; each channel is independent. */
function makeNoise(): DataTexture {
  const size = 256;
  const data = new Uint8Array(size * size * 4);
  for (let c = 0; c < 4; c++) {
    const random = rng(11 + c * 97);
    let weight = 0;
    const sum = new Float32Array(size * size);
    for (let o = 0; o < 5; o++) {
      const w = 0.5 ** o;
      const layer = lattice(size, 4 << o, random);
      for (let i = 0; i < sum.length; i++) sum[i]! += layer[i]! * w;
      weight += w;
    }
    for (let i = 0; i < sum.length; i++) data[i * 4 + c] = clamp(((sum[i]! / weight - 0.5) * 1.7 + 0.5) * 255, 0, 255);
  }
  return tiling(data, size);
}

/** Asphalt aggregate: normal in RG, stone brightness in B, height in A. */
function makeAsphalt(): DataTexture {
  const size = 512;
  const random = rng(5);
  const height = new Float32Array(size * size);
  for (let k = 0; k < 15000; k++) {
    const cx = random() * size;
    const cy = random() * size;
    const r = 1.6 + random() * 3.4;
    const top = 0.35 + random() * 0.65;
    for (let y = Math.floor(cy - r); y <= cy + r; y++) {
      for (let x = Math.floor(cx - r); x <= cx + r; x++) {
        const d = Math.hypot(x - cx, y - cy) / r;
        if (d >= 1) continue;
        const i = (((y % size) + size) % size) * size + (((x % size) + size) % size);
        height[i] = Math.max(height[i]!, top * Math.sqrt(1 - d * d));
      }
    }
  }
  const tint = lattice(size, 128, random);
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const dx = height[y * size + ((x + 1) % size)]! - height[y * size + ((x + size - 1) % size)]!;
      const dy = height[((y + 1) % size) * size + x]! - height[((y + size - 1) % size) * size + x]!;
      data[i * 4] = clamp(128 - dx * 110, 0, 255);
      data[i * 4 + 1] = clamp(128 - dy * 110, 0, 255);
      data[i * 4 + 2] = clamp((tint[i]! * 0.6 + height[i]! * 0.4) * 255, 0, 255);
      data[i * 4 + 3] = height[i]! * 255;
    }
  }
  return tiling(data, size);
}

export function canvasTexture(
  width: number, height: number, draw: (g: CanvasRenderingContext2D, w: number, h: number) => void,
): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  draw(canvas.getContext('2d')!, width, height);
  const t = new CanvasTexture(canvas);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** A conifer seen from the side, drawn branch by branch, with snow lying on the boughs in winter. */
function makePine(snow: boolean): CanvasTexture {
  return canvasTexture(256, 512, (g, w, h) => {
    const random = rng(23);
    g.strokeStyle = '#1c1611';
    g.lineWidth = 9;
    g.beginPath();
    g.moveTo(w / 2, h);
    g.lineTo(w / 2, 40);
    g.stroke();
    for (let y = 14; y < h - 34; y += 5) {
      const t = y / h;
      const tier = 0.78 + 0.22 * Math.sin(y * 0.16);
      const reach = (6 + t * 112) * tier;
      for (const side of [-1, 1]) {
        const length = reach * (0.7 + random() * 0.4);
        const drop = length * (0.22 + random() * 0.22);
        const shade = 26 + random() * 34;
        g.strokeStyle = `rgb(${shade * 0.55}, ${shade * 1.05}, ${shade * 0.72})`;
        g.lineWidth = 2;
        const x1 = w / 2 + side * length;
        for (let k = 0; k <= length; k += 3) {
          const f = k / length;
          const x = w / 2 + side * k;
          const yy = y + drop * f * f;
          const needle = (11 - 6 * f) * (0.7 + random() * 0.7) * clamp(length / 30, 0.15, 1);
          g.beginPath();
          g.moveTo(x, yy);
          g.lineTo(x + side * needle * 0.7, yy + needle);
          g.moveTo(x, yy);
          g.lineTo(x + side * needle * 0.9, yy - needle * 0.25);
          g.stroke();
        }
        g.beginPath();
        g.moveTo(w / 2, y);
        g.quadraticCurveTo(w / 2 + side * length * 0.5, y + drop * 0.2, x1, y + drop);
        g.stroke();
        if (!snow) continue;
        g.strokeStyle = `rgb(${205 + random() * 40}, ${214 + random() * 34}, 250)`;
        for (let k = length * 0.12; k <= length; k += 4) {
          const f = k / length;
          if (random() < 0.25) continue;
          g.lineWidth = 2 + random() * 3 * (1 - f * 0.5);
          g.beginPath();
          g.moveTo(w / 2 + side * k, y + drop * f * f - 2);
          g.lineTo(w / 2 + side * (k + 5), y + drop * f * f - 1);
          g.stroke();
        }
      }
    }
  });
}

interface Library {
  noise: Texture;
  asphalt: Texture;
  pine: Texture;
}
let library: Library | null = null;

/** Built once, on first use, and kept for the life of the page. */
export function textures(): Library {
  library ??= { noise: makeNoise(), asphalt: makeAsphalt(), pine: makePine(false) };
  return library;
}

let winterPine: Texture | null = null;

/** Only the snowy course needs this one, so it is drawn when that course first loads. */
export function snowyPine(): Texture {
  winterPine ??= makePine(true);
  return winterPine;
}

export const SIGN_FONT = '"Yu Gothic UI", "Hiragino Sans", "Noto Sans JP", "Noto Sans CJK JP", "Segoe UI", sans-serif';
