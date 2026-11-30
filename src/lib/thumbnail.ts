import type { ImageItem } from '@/types';

export type ThumbnailWidth = 400 | 600 | 800;

export interface ThumbnailSettings {
  enabled: boolean;
  width: ThumbnailWidth;
  manual?: boolean;
  probedBase?: string;
}

export interface ThumbnailUsageStats {
  month: string;
  uniqueCount: number;
  totalRequests: number;
  fallbackCount: number;
  limit: number;
}

interface StoredUsageData {
  month: string;
  uniqueKeys: string[];
  totalRequests: number;
  fallbackCount: number;
}

export const THUMBNAIL_WIDTH_OPTIONS: ThumbnailWidth[] = [400, 600, 800];
export const DEFAULT_THUMBNAIL_WIDTH: ThumbnailWidth = 600;
export const CLOUDFLARE_FREE_MONTHLY_LIMIT = 5000;
export const MIN_THUMBNAIL_SIZE_MB = 0.8;

const STORAGE_KEY_SETTINGS = 'cfbed_thumbnail_settings_v1';
const STORAGE_KEY_USAGE = 'cfbed_thumbnail_usage_v1';
const SETTINGS_EVENT = 'cfbed:thumbnail-settings';
const USAGE_EVENT = 'cfbed:thumbnail-usage';
const PROBE_TIMEOUT_MS = 2000;
const PROBE_WIDTH_TOLERANCE_PX = 8;

function getCurrentMonthKey(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

function normalizeWidth(value: unknown): ThumbnailWidth {
  const num = Number(value);
  if (num === 400 || num === 600 || num === 800) {
    return num;
  }
  return DEFAULT_THUMBNAIL_WIDTH;
}

function isStaticRasterImage(id: string, fileType?: string): boolean {
  if (!id) return false;
  const lowerType = (fileType || '').toLowerCase();
  const lowerId = id.toLowerCase();
  return !(
    lowerType.includes('svg') ||
    lowerType.includes('gif') ||
    lowerType.includes('icon') ||
    lowerId.endsWith('.svg') ||
    lowerId.endsWith('.gif') ||
    lowerId.endsWith('.ico')
  );
}

function buildFileBasePath(baseUrl: string, id: string): string {
  const safeId = id.includes('/')
    ? id.split('/').map(encodeURIComponent).join('/')
    : encodeURIComponent(id);
  const normalizedBase = baseUrl ? baseUrl.replace(/\/+$/, '') : '';
  return normalizedBase ? `${normalizedBase}/file/${safeId}` : `/file/${safeId}`;
}

export function getThumbnailSettings(): ThumbnailSettings {
  if (typeof window === 'undefined') {
    return { enabled: false, width: DEFAULT_THUMBNAIL_WIDTH, manual: false, probedBase: '' };
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY_SETTINGS);
    if (!raw) {
      return { enabled: false, width: DEFAULT_THUMBNAIL_WIDTH, manual: false, probedBase: '' };
    }
    const parsed = JSON.parse(raw);
    return {
      enabled: parsed?.enabled === true,
      width: normalizeWidth(parsed?.width),
      manual: parsed?.manual === true,
      probedBase: typeof parsed?.probedBase === 'string' ? parsed.probedBase : '',
    };
  } catch {
    return { enabled: false, width: DEFAULT_THUMBNAIL_WIDTH, manual: false, probedBase: '' };
  }
}

export function saveThumbnailSettings(next: ThumbnailSettings): ThumbnailSettings {
  const normalized: ThumbnailSettings = {
    enabled: next.enabled === true,
    width: normalizeWidth(next.width),
    manual: next.manual === true,
    probedBase: typeof next.probedBase === 'string' ? next.probedBase : '',
  };
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(STORAGE_KEY_SETTINGS, JSON.stringify(normalized));
    } catch {
      // 忽略存储配额错误
    }
    window.dispatchEvent(new CustomEvent(SETTINGS_EVENT, { detail: normalized }));
  }
  return normalized;
}

export function subscribeThumbnailSettings(
  listener: (settings: ThumbnailSettings) => void
): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = () => listener(getThumbnailSettings());
  window.addEventListener(SETTINGS_EVENT, handler);
  window.addEventListener('storage', handler);
  return () => {
    window.removeEventListener(SETTINGS_EVENT, handler);
    window.removeEventListener('storage', handler);
  };
}

export interface BuildThumbnailOptions {
  fileType?: string;
  sizeMB?: number;
  sourceWidth?: number;
}

/**
 * 构建 CloudFlare-ImgBed 缩略图 URL
 * 小体积（<= 0.8MB）、原图宽度已不超过目标宽度、以及 SVG/GIF/ICO 直接返回 undefined 走原图，节省转换额度
 */
export function buildThumbnailUrl(
  baseUrl: string,
  id: string,
  width: ThumbnailWidth,
  options?: string | BuildThumbnailOptions
): string | undefined {
  if (!id) return undefined;

  const opts: BuildThumbnailOptions =
    typeof options === 'string' ? { fileType: options } : options || {};
  const targetWidth = normalizeWidth(width);

  if (!isStaticRasterImage(id, opts.fileType)) {
    return undefined;
  }

  if (typeof opts.sizeMB === 'number' && opts.sizeMB > 0 && opts.sizeMB <= MIN_THUMBNAIL_SIZE_MB) {
    return undefined;
  }

  if (
    typeof opts.sourceWidth === 'number' &&
    opts.sourceWidth > 0 &&
    opts.sourceWidth <= targetWidth
  ) {
    return undefined;
  }

  const path = buildFileBasePath(baseUrl, id);
  return `${path}?width=${targetWidth}&fallback=original`;
}

const inFlightProbeMap = new Map<string, Promise<void>>();
const sessionTimeoutBases = new Set<string>();

function selectProbeCandidate(
  items: ImageItem[],
  baseUrl: string,
  targetWidth: ThumbnailWidth
): ImageItem | undefined {
  const candidates = items.filter((item) => isStaticRasterImage(item.id, item.fileType));
  if (candidates.length === 0) return undefined;

  const isNativeUrl = (item: ImageItem) => item.url.startsWith(`${baseUrl}/file/`);

  return (
    candidates.find((i) => isNativeUrl(i) && typeof i.width === 'number' && i.width > targetWidth) ||
    candidates.find((i) => isNativeUrl(i) && i.sizeMB > MIN_THUMBNAIL_SIZE_MB) ||
    candidates.find((i) => isNativeUrl(i)) ||
    candidates[0]
  );
}

function probeImageResize(
  url: string,
  targetWidth: ThumbnailWidth,
  originalWidth?: number
): Promise<'supported' | 'unsupported' | 'timeout'> {
  return new Promise((resolve) => {
    if (typeof Image === 'undefined') {
      resolve('timeout');
      return;
    }

    const img = new Image();
    let settled = false;

    const cleanup = () => {
      img.onload = null;
      img.onerror = null;
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      img.src = '';
      resolve('timeout');
    }, PROBE_TIMEOUT_MS);

    img.onload = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();

      const w = img.naturalWidth;
      if (w <= 0 || img.naturalHeight <= 0) {
        resolve('unsupported');
        return;
      }

      const resized =
        originalWidth && originalWidth > targetWidth
          ? w < originalWidth && w <= targetWidth + PROBE_WIDTH_TOLERANCE_PX
          : w <= targetWidth + PROBE_WIDTH_TOLERANCE_PX;

      resolve(resized ? 'supported' : 'unsupported');
    };

    img.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      resolve('unsupported');
    };

    img.decoding = 'async';
    img.src = url;
  });
}

/**
 * 首次为当前上游域名探测图像转换是否可用（结果持久化到 localStorage，同域名后续访问 0ms 跳过）
 */
export async function ensureThumbnailAutoDetected(
  baseUrl: string,
  items: ImageItem[]
): Promise<void> {
  const normalizedBase = baseUrl.trim().replace(/\/+$/, '');
  if (typeof window === 'undefined' || !normalizedBase) return;

  const current = getThumbnailSettings();
  if (current.manual || current.probedBase === normalizedBase || sessionTimeoutBases.has(normalizedBase)) {
    return;
  }

  const existing = inFlightProbeMap.get(normalizedBase);
  if (existing) {
    return existing;
  }

  const targetWidth = normalizeWidth(current.width);
  const candidate = selectProbeCandidate(items, normalizedBase, targetWidth);
  if (!candidate) return;

  const probeUrl = `${buildFileBasePath(normalizedBase, candidate.id)}?width=${targetWidth}`;
  const promise = probeImageResize(probeUrl, targetWidth, candidate.width)
    .then((result) => {
      if (result === 'timeout') {
        sessionTimeoutBases.add(normalizedBase);
        return;
      }
      const latest = getThumbnailSettings();
      if (!latest.manual) {
        saveThumbnailSettings({
          enabled: result === 'supported',
          width: latest.width,
          manual: false,
          probedBase: normalizedBase,
        });
      }
    })
    .finally(() => {
      inFlightProbeMap.delete(normalizedBase);
    });

  inFlightProbeMap.set(normalizedBase, promise);
  return promise;
}

// 内存态用量缓存，避免高频滚动时反复解析 JSON
let usageMonth = '';
let usageUniqueSet = new Set<string>();
let usageTotalRequests = 0;
let usageFallbackCount = 0;
let usageLoaded = false;
let persistTimer: ReturnType<typeof setTimeout> | null = null;
let pagehideBound = false;

function ensureUsageLoaded(): void {
  const currentMonth = getCurrentMonthKey();

  if (usageLoaded && usageMonth === currentMonth) {
    return;
  }

  usageMonth = currentMonth;
  usageUniqueSet = new Set<string>();
  usageTotalRequests = 0;
  usageFallbackCount = 0;
  usageLoaded = true;

  if (typeof window === 'undefined') return;

  try {
    const raw = localStorage.getItem(STORAGE_KEY_USAGE);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<StoredUsageData>;
      if (parsed?.month === currentMonth) {
        if (Array.isArray(parsed.uniqueKeys)) {
          for (const key of parsed.uniqueKeys) {
            if (typeof key === 'string' && key) {
              usageUniqueSet.add(key);
            }
          }
        }
        if (typeof parsed.totalRequests === 'number' && parsed.totalRequests >= 0) {
          usageTotalRequests = parsed.totalRequests;
        }
        if (typeof parsed.fallbackCount === 'number' && parsed.fallbackCount >= 0) {
          usageFallbackCount = parsed.fallbackCount;
        }
      }
    }
  } catch {
    // 忽略损坏的本地统计记录
  }

  if (!pagehideBound) {
    pagehideBound = true;
    window.addEventListener('pagehide', flushUsageToStorage);
  }
}

function flushUsageToStorage(): void {
  if (typeof window === 'undefined' || !usageLoaded) return;
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  try {
    const payload: StoredUsageData = {
      month: usageMonth,
      uniqueKeys: Array.from(usageUniqueSet),
      totalRequests: usageTotalRequests,
      fallbackCount: usageFallbackCount,
    };
    localStorage.setItem(STORAGE_KEY_USAGE, JSON.stringify(payload));
  } catch {
    // 忽略存储满异常
  }
}

function schedulePersistUsage(): void {
  if (typeof window === 'undefined') return;
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    flushUsageToStorage();
  }, 300);
  window.dispatchEvent(new CustomEvent(USAGE_EVENT));
}

export function getThumbnailUsageStats(): ThumbnailUsageStats {
  ensureUsageLoaded();
  return {
    month: usageMonth,
    uniqueCount: usageUniqueSet.size,
    totalRequests: usageTotalRequests,
    fallbackCount: usageFallbackCount,
    limit: CLOUDFLARE_FREE_MONTHLY_LIMIT,
  };
}

/**
 * 记录一次缩略图请求（按 月份 + 宽度:图片ID 去重，贴合 Cloudflare 独特转换计数逻辑）
 */
export function recordThumbnailRequest(itemId: string, width?: number): void {
  if (!itemId || typeof window === 'undefined') return;
  ensureUsageLoaded();
  const effectiveWidth = normalizeWidth(width ?? getThumbnailSettings().width);
  const key = `${effectiveWidth}:${itemId}`;
  usageUniqueSet.add(key);
  usageTotalRequests += 1;
  schedulePersistUsage();
}

/**
 * 记录缩略图加载失败并回退原图的次数
 */
export function recordThumbnailFallback(): void {
  if (typeof window === 'undefined') return;
  ensureUsageLoaded();
  usageFallbackCount += 1;
  schedulePersistUsage();
}

/**
 * 重置本月本地缩略图用量统计
 */
export function resetThumbnailUsage(): ThumbnailUsageStats {
  usageMonth = getCurrentMonthKey();
  usageUniqueSet = new Set<string>();
  usageTotalRequests = 0;
  usageFallbackCount = 0;
  usageLoaded = true;
  flushUsageToStorage();
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(USAGE_EVENT));
  }
  return getThumbnailUsageStats();
}

export function subscribeThumbnailUsage(
  listener: (stats: ThumbnailUsageStats) => void
): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = () => listener(getThumbnailUsageStats());
  window.addEventListener(USAGE_EVENT, handler);
  window.addEventListener('storage', handler);
  return () => {
    window.removeEventListener(USAGE_EVENT, handler);
    window.removeEventListener('storage', handler);
  };
}
