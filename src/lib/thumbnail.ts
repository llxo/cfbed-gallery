export type ThumbnailWidth = 400 | 600 | 800;

export interface ThumbnailSettings {
  enabled: boolean;
  width: ThumbnailWidth;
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

const STORAGE_KEY_SETTINGS = 'cfbed_thumbnail_settings_v1';
const STORAGE_KEY_USAGE = 'cfbed_thumbnail_usage_v1';
const SETTINGS_EVENT = 'cfbed:thumbnail-settings';
const USAGE_EVENT = 'cfbed:thumbnail-usage';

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

export function getThumbnailSettings(): ThumbnailSettings {
  if (typeof window === 'undefined') {
    return { enabled: false, width: DEFAULT_THUMBNAIL_WIDTH };
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY_SETTINGS);
    if (!raw) {
      return { enabled: false, width: DEFAULT_THUMBNAIL_WIDTH };
    }
    const parsed = JSON.parse(raw);
    return {
      enabled: parsed?.enabled === true,
      width: normalizeWidth(parsed?.width),
    };
  } catch {
    return { enabled: false, width: DEFAULT_THUMBNAIL_WIDTH };
  }
}

export function saveThumbnailSettings(next: ThumbnailSettings): ThumbnailSettings {
  const normalized: ThumbnailSettings = {
    enabled: next.enabled === true,
    width: normalizeWidth(next.width),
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

/**
 * 构建 CloudFlare-ImgBed 缩略图 URL
 * 矢量 SVG 无需缩放，其余图片统一拼接 ?width=...&fallback=original
 */
export function buildThumbnailUrl(
  baseUrl: string,
  id: string,
  width: ThumbnailWidth,
  fileType?: string
): string | undefined {
  if (!id) return undefined;
  const lowerType = (fileType || '').toLowerCase();
  const lowerId = id.toLowerCase();
  if (lowerType.includes('svg') || lowerId.endsWith('.svg')) {
    return undefined;
  }

  const safeId = id.includes('/')
    ? id.split('/').map(encodeURIComponent).join('/')
    : encodeURIComponent(id);

  const normalizedBase = baseUrl ? baseUrl.replace(/\/+$/, '') : '';
  const path = normalizedBase ? `${normalizedBase}/file/${safeId}` : `/file/${safeId}`;
  return `${path}?width=${normalizeWidth(width)}&fallback=original`;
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
