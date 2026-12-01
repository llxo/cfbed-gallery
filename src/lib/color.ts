/**
 * 色彩与流光背景处理工具库
 * 对齐 Afilmory 的 WCAG 主色对比度钳制与低频丝滑氛围流光生成体系
 */

export interface BackdropResult {
  backdropUrl: string;
  accentRgb: string; // "r, g, b" 格式，方便用于 rgba(...) 和 color-mix
  accentHex: string;
}

interface RGB {
  r: number;
  g: number;
  b: number;
}

const BG_RGB: RGB = { r: 28, g: 28, b: 30 }; // #1c1c1e

// 内存缓存，避免重复切换照片时频繁生成 Canvas
const backdropCache = new Map<string, BackdropResult>();

function getCacheKey(url: string): string {
  return url;
}

export function getCachedBackdrop(url?: string): BackdropResult | null {
  if (!url) return null;
  return backdropCache.get(getCacheKey(url)) || null;
}

// WCAG 相对亮度计算
function luminance({ r, g, b }: RGB): number {
  const toLinear = (v: number) => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(c1: RGB, c2: RGB): number {
  const l1 = luminance(c1);
  const l2 = luminance(c2);
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

function mixRgb(a: RGB, b: RGB, t: number): RGB {
  return {
    r: a.r + (b.r - a.r) * t,
    g: a.g + (b.g - a.g) * t,
    b: a.b + (b.b - a.b) * t,
  };
}

/**
 * 将主色相对于深色底 (#1c1c1e) 的对比度钳制在 2.2 ~ 4.5 之间：
 * 亮图向深底收敛避免刺眼，暗图适度提亮保持可见度
 */
function clampAccentContrast(accent: RGB, min = 2.2, max = 4.5): RGB {
  const cr = contrastRatio(accent, BG_RGB);
  if (cr >= min && cr <= max) return accent;

  if (cr > max) {
    for (let t = 0.05; t <= 1; t += 0.05) {
      const candidate = mixRgb(accent, BG_RGB, t);
      if (contrastRatio(candidate, BG_RGB) <= max) return candidate;
    }
    return mixRgb(accent, BG_RGB, 0.8);
  }

  const white: RGB = { r: 255, g: 255, b: 255 };
  for (let t = 0.05; t <= 1; t += 0.05) {
    const candidate = mixRgb(accent, white, t);
    if (contrastRatio(candidate, BG_RGB) >= min) return candidate;
  }
  return mixRgb(accent, white, 0.8);
}

function formatAccent(rgb: RGB): { accentRgb: string; accentHex: string } {
  const r = Math.max(0, Math.min(255, Math.round(rgb.r)));
  const g = Math.max(0, Math.min(255, Math.round(rgb.g)));
  const b = Math.max(0, Math.min(255, Math.round(rgb.b)));
  return {
    accentRgb: `${r}, ${g}, ${b}`,
    accentHex: `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`,
  };
}

function isCanvasReadableImg(img: HTMLImageElement): boolean {
  const src = img.currentSrc || img.src;
  if (!src) return false;
  if (src.startsWith('blob:') || src.startsWith('data:')) return true;
  if (img.crossOrigin) return true;
  if (typeof window !== 'undefined') {
    try {
      return new URL(src, window.location.href).origin === window.location.origin;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * 共享提取管线：
 * 1. 16x16 采样计算平均主色，并用 WCAG 2.2~4.5 钳制
 * 2. 两级平滑降采样 (16x16 -> 6x6 -> 48x48) 生成类似 ThumbHash 的极低频丝滑氛围图，
 *    滤除硬边缘与高频轮廓，并对极亮像素做温和亮度收敛防止白图背景刺眼
 */
function extractFromLoadedImage(img: HTMLImageElement): BackdropResult | null {
  const sampleCanvas = document.createElement('canvas');
  const sampleW = 16;
  const sampleH = 16;
  sampleCanvas.width = sampleW;
  sampleCanvas.height = sampleH;

  const sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });
  if (!sampleCtx) return null;

  sampleCtx.imageSmoothingEnabled = true;
  sampleCtx.imageSmoothingQuality = 'high';
  sampleCtx.drawImage(img, 0, 0, sampleW, sampleH);

  const imgData = sampleCtx.getImageData(0, 0, sampleW, sampleH).data;
  let r = 0;
  let g = 0;
  let b = 0;
  let count = 0;

  for (let i = 0; i < imgData.length; i += 4) {
    if (imgData[i + 3] > 40) {
      r += imgData[i];
      g += imgData[i + 1];
      b += imgData[i + 2];
      count++;
    }
  }

  if (count === 0) return null;

  const avgColor: RGB = {
    r: r / count,
    g: g / count,
    b: b / count,
  };
  const clampedAccent = clampAccentContrast(avgColor);
  const { accentRgb, accentHex } = formatAccent(clampedAccent);

  // 降采样到 6x6 模拟 ThumbHash 超低频色彩场，彻底抹除锐利轮廓
  const lowFreqCanvas = document.createElement('canvas');
  lowFreqCanvas.width = 6;
  lowFreqCanvas.height = 6;
  const lowFreqCtx = lowFreqCanvas.getContext('2d', { willReadFrequently: true });
  if (!lowFreqCtx) return null;

  lowFreqCtx.imageSmoothingEnabled = true;
  lowFreqCtx.imageSmoothingQuality = 'high';
  lowFreqCtx.drawImage(sampleCanvas, 0, 0, 6, 6);

  // 按整图平均亮度温和收敛过亮底色，保持深色灯箱沉浸感与前后层次
  const avgLuma = luminance(avgColor);
  if (avgLuma > 0.22) {
    const lowData = lowFreqCtx.getImageData(0, 0, 6, 6);
    const d = lowData.data;
    // 越亮的图片向深底压暗越明显，上限压低至约 0.56 倍，暗图几乎保持原貌
    const darkenFactor = Math.max(0.56, 1 - (avgLuma - 0.22) * 0.62);
    for (let i = 0; i < d.length; i += 4) {
      d[i] = Math.round(d[i] * darkenFactor + BG_RGB.r * (1 - darkenFactor) * 0.35);
      d[i + 1] = Math.round(d[i + 1] * darkenFactor + BG_RGB.g * (1 - darkenFactor) * 0.35);
      d[i + 2] = Math.round(d[i + 2] * darkenFactor + BG_RGB.b * (1 - darkenFactor) * 0.35);
    }
    lowFreqCtx.putImageData(lowData, 0, 0);
  }

  // 双线性平滑重建为 48x48 丝滑渐变图
  const outCanvas = document.createElement('canvas');
  outCanvas.width = 48;
  outCanvas.height = 48;
  const outCtx = outCanvas.getContext('2d');
  if (!outCtx) return null;

  outCtx.imageSmoothingEnabled = true;
  outCtx.imageSmoothingQuality = 'high';
  outCtx.drawImage(lowFreqCanvas, 0, 0, 48, 48);

  const backdropUrl = outCanvas.toDataURL('image/jpeg', 0.82);

  return {
    backdropUrl,
    accentRgb,
    accentHex,
  };
}

/**
 * 同步从 DOM 中已加载渲染的 <img> 元素直接提取流光背景图与主色调
 * 0 毫秒极速完成，无需任何二次网络请求，点击瞬间即获全色背景
 */
export function extractBackdropFromImageElement(
  img: HTMLImageElement,
  cacheKeyOverride?: string
): BackdropResult | null {
  try {
    if (!img.complete || img.naturalWidth === 0) return null;
    if (!isCanvasReadableImg(img)) return null;

    const cacheKey = getCacheKey(cacheKeyOverride || img.src);
    if (backdropCache.has(cacheKey)) {
      return backdropCache.get(cacheKey)!;
    }

    const result = extractFromLoadedImage(img);
    if (!result) return null;

    backdropCache.set(cacheKey, result);
    return result;
  } catch (err) {
    console.warn('[ColorExtract] Synchronous extraction failed, will use fallback:', err);
    return null;
  }
}

/**
 * 异步通过 URL 提取主色调与流光背景（支持传入本地 blobUrl 避免二次下载大图）
 */
export async function extractImageBackdrop(
  imgUrl: string,
  cacheKeyOverride?: string
): Promise<BackdropResult> {
  const cacheKey = getCacheKey(cacheKeyOverride || imgUrl);
  if (backdropCache.has(cacheKey)) {
    return backdropCache.get(cacheKey)!;
  }

  return new Promise((resolve) => {
    const fallbackResult: BackdropResult = {
      backdropUrl: '',
      accentRgb: '120, 120, 128',
      accentHex: '#787880',
    };

    const img = new Image();
    if (!imgUrl.startsWith('blob:') && !imgUrl.startsWith('data:')) {
      img.crossOrigin = 'anonymous';
    }

    img.onload = () => {
      try {
        const result = extractFromLoadedImage(img);
        if (!result) {
          resolve(fallbackResult);
          return;
        }
        backdropCache.set(cacheKey, result);
        resolve(result);
      } catch {
        resolve(fallbackResult);
      }
    };

    img.onerror = () => {
      resolve(fallbackResult);
    };

    img.src = imgUrl;
  });
}
