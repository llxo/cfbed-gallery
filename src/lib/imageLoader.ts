import type { LoadingState } from '@/components/lightbox/LoadingIndicator';

export interface ImageProgressCallbacks {
  onStateUpdate?: (state: Partial<LoadingState>) => void;
}

export interface ImageProgressResult {
  blobSrc?: string;
  /** 当外部链接不允许 XHR CORS 读取时，降级为普通 <img> 直连渲染 */
  fallbackToDirect?: boolean;
}

const MAX_CACHE_SIZE = 15;
const blobUrlCache = new Map<string, string>();
const loadedUrlSet = new Set<string>();
const noCorsOrigins = new Set<string>();
const activeWarmUrls = new Set<string>();

function getUrlOrigin(url: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return new URL(url, window.location.href).origin;
  } catch {
    return null;
  }
}

export function isNoCorsOrigin(url?: string): boolean {
  if (!url) return false;
  const origin = getUrlOrigin(url);
  return Boolean(origin && noCorsOrigins.has(origin));
}

interface InFlightEntry {
  promise: Promise<ImageProgressResult>;
  latestState: Partial<LoadingState>;
  hasProgress: boolean;
  subscribers: Set<(state: Partial<LoadingState>) => void>;
  activeViewers: number;
  abortXhr: () => void;
  graceTimer: ReturnType<typeof setTimeout> | null;
}

const inFlightRequests = new Map<string, InFlightEntry>();

export function markImageUrlLoaded(url?: string): void {
  if (url) loadedUrlSet.add(url);
}

export function isImageUrlLoaded(url?: string): boolean {
  return Boolean(url && loadedUrlSet.has(url));
}

export function hasInFlightOrCachedImage(url?: string): boolean {
  if (!url) return false;
  return Boolean(blobUrlCache.has(url) || loadedUrlSet.has(url) || inFlightRequests.has(url));
}

export function getCachedBlobUrl(url?: string): string | undefined {
  if (!url) return undefined;
  const existing = blobUrlCache.get(url);
  if (!existing) return undefined;
  // 刷新 LRU 顺序
  blobUrlCache.delete(url);
  blobUrlCache.set(url, existing);
  return existing;
}

function setCachedBlobUrl(url: string, blobSrc: string): void {
  if (blobUrlCache.has(url)) {
    const prev = blobUrlCache.get(url)!;
    if (prev !== blobSrc) {
      URL.revokeObjectURL(prev);
    }
    blobUrlCache.delete(url);
  } else if (blobUrlCache.size >= MAX_CACHE_SIZE) {
    const oldestKey = blobUrlCache.keys().next().value;
    if (oldestKey !== undefined) {
      const oldestUrl = blobUrlCache.get(oldestKey);
      if (oldestUrl) URL.revokeObjectURL(oldestUrl);
      blobUrlCache.delete(oldestKey);
    }
  }
  blobUrlCache.set(url, blobSrc);
}

function getOrCreateInFlightRequest(url: string): InFlightEntry {
  const existing = inFlightRequests.get(url);
  if (existing) return existing;

  let xhr: XMLHttpRequest | null = null;
  let showTimer: ReturnType<typeof setTimeout> | null = null;
  let aborted = false;

  const subscribers = new Set<(state: Partial<LoadingState>) => void>();

  const clearTimers = () => {
    if (showTimer) {
      clearTimeout(showTimer);
      showTimer = null;
    }
  };

  const notifyAll = (state: Partial<LoadingState>) => {
    entry.latestState = state;
    subscribers.forEach((cb) => cb(state));
  };

  let entry!: InFlightEntry;

  const promise = new Promise<ImageProgressResult>((resolve, reject) => {
    let indicatorShown = false;

    // 延迟 150ms 才显示进度条，浏览器本地秒命中缓存时不闪烁
    showTimer = setTimeout(() => {
      if (!aborted) {
        indicatorShown = true;
        entry.hasProgress = true;
        notifyAll({
          isVisible: true,
          loadingProgress: 0,
          loadedBytes: 0,
          totalBytes: 0,
          isError: false,
        });
      }
    }, 150);

    xhr = new XMLHttpRequest();
    xhr.open('GET', url);
    xhr.responseType = 'blob';

    xhr.onprogress = (e) => {
      if (aborted) return;
      indicatorShown = true;
      entry.hasProgress = true;
      clearTimers();
      if (e.lengthComputable && e.total > 0) {
        notifyAll({
          isVisible: true,
          loadingProgress: (e.loaded / e.total) * 100,
          loadedBytes: e.loaded,
          totalBytes: e.total,
          isError: false,
        });
      } else {
        notifyAll({
          isVisible: true,
          loadedBytes: e.loaded,
          totalBytes: 0,
          isError: false,
        });
      }
    };

    xhr.onload = () => {
      clearTimers();
      if (entry.graceTimer) {
        clearTimeout(entry.graceTimer);
        entry.graceTimer = null;
      }
      inFlightRequests.delete(url);
      if (aborted) return;

      if (xhr && xhr.status >= 200 && xhr.status < 300) {
        const blob = xhr.response as Blob | null;
        if (!blob || blob.size === 0) {
          notifyAll({ isVisible: false });
          reject(new Error('Empty image response'));
          return;
        }

        const blobUrl = URL.createObjectURL(blob);
        setCachedBlobUrl(url, blobUrl);
        markImageUrlLoaded(url);
        notifyAll({ isVisible: false });
        resolve({ blobSrc: blobUrl });
        return;
      }

      const statusCode = xhr?.status ?? 0;
      if (indicatorShown) {
        notifyAll({
          isVisible: true,
          isError: true,
          errorMessage: `图片加载失败 (${statusCode})`,
        });
      } else {
        notifyAll({ isVisible: false });
      }
      reject(new Error(`HTTP ${statusCode}`));
    };

    xhr.onerror = () => {
      clearTimers();
      if (entry.graceTimer) {
        clearTimeout(entry.graceTimer);
        entry.graceTimer = null;
      }
      inFlightRequests.delete(url);
      if (aborted) return;
      const origin = getUrlOrigin(url);
      if (origin) {
        noCorsOrigins.add(origin);
      }
      // 可能是外部图床未开放 CORS，通知调用方降级为普通 <img> 直连
      notifyAll({ isVisible: false });
      resolve({ fallbackToDirect: true });
    };

    xhr.onabort = () => {
      clearTimers();
      if (entry.graceTimer) {
        clearTimeout(entry.graceTimer);
        entry.graceTimer = null;
      }
      inFlightRequests.delete(url);
    };

    xhr.send();
  });

  entry = {
    promise,
    latestState: { isVisible: false },
    hasProgress: false,
    subscribers,
    activeViewers: 0,
    graceTimer: null,
    abortXhr: () => {
      if (aborted) return;
      aborted = true;
      clearTimers();
      if (entry.graceTimer) {
        clearTimeout(entry.graceTimer);
        entry.graceTimer = null;
      }
      inFlightRequests.delete(url);
      if (xhr) {
        xhr.abort();
        xhr = null;
      }
    },
  };

  inFlightRequests.set(url, entry);
  return entry;
}

/**
 * 在按下卡片或底栏缩略图时提前发起原图预拉取；若用户拖拽取消点击且无灯箱接管，将自动中止避免浪费流量
 */
export function prefetchImageBlob(url?: string): () => void {
  if (!url) return () => {};
  if (getCachedBlobUrl(url) || isImageUrlLoaded(url)) return () => {};

  const entry = getOrCreateInFlightRequest(url);
  if (entry.activeViewers === 0 && !entry.graceTimer) {
    entry.graceTimer = setTimeout(() => {
      entry.graceTimer = null;
      if (entry.activeViewers === 0) {
        entry.abortXhr();
      }
    }, 1500);
  }

  return () => {
    if (entry.activeViewers === 0 && !entry.graceTimer) {
      // 保留 50ms 缓冲，避免 React StrictMode 双挂载或同图快速重连时误杀正在进行的 XHR 造成重复下载
      entry.graceTimer = setTimeout(() => {
        entry.graceTimer = null;
        if (entry.activeViewers === 0) {
          entry.abortXhr();
        }
      }, 50);
    }
  };
}

/**
 * 空闲期低优先级预热缩略图进浏览器缓存，不抢占当前主图带宽
 */
export function warmThumbnailInBackground(url?: string): () => void {
  if (!url || typeof Image === 'undefined') return () => {};
  if (isImageUrlLoaded(url) || activeWarmUrls.has(url)) return () => {};

  activeWarmUrls.add(url);
  const img = new Image();
  img.decoding = 'async';
  img.fetchPriority = 'low';

  let cancelled = false;
  const cleanup = () => {
    activeWarmUrls.delete(url);
    img.onload = null;
    img.onerror = null;
  };

  img.onload = () => {
    cleanup();
    if (!cancelled) {
      markImageUrlLoaded(url);
    }
  };

  img.onerror = () => {
    cleanup();
  };

  img.src = url;

  return () => {
    if (cancelled) return;
    cancelled = true;
    cleanup();
  };
}

/**
 * 空闲期低优先级预热邻近原图进内存 Blob 缓存（使用 fetch priority: 'low' 避免阻塞当前主图）
 */
export function warmImageBlobInBackground(url?: string): () => void {
  if (!url || typeof window === 'undefined') return () => {};
  if (blobUrlCache.has(url) || inFlightRequests.has(url) || activeWarmUrls.has(url)) {
    return () => {};
  }

  // 若该域名已知不支持 CORS，静默降级为低优先级 <img> 预热浏览器缓存
  if (isNoCorsOrigin(url)) {
    return warmThumbnailInBackground(url);
  }

  activeWarmUrls.add(url);
  const controller = new AbortController();
  let cancelled = false;
  let fallbackCancel: (() => void) | null = null;

  const init: RequestInit & { priority?: 'low' | 'high' | 'auto' } = {
    signal: controller.signal,
    priority: 'low',
    mode: 'cors',
  };

  fetch(url, init)
    .then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.blob();
    })
    .then((blob) => {
      activeWarmUrls.delete(url);
      if (cancelled || !blob || blob.size === 0) return;
      if (!blobUrlCache.has(url)) {
        const blobUrl = URL.createObjectURL(blob);
        setCachedBlobUrl(url, blobUrl);
      }
      markImageUrlLoaded(url);
    })
    .catch((err) => {
      activeWarmUrls.delete(url);
      if (cancelled || err?.name === 'AbortError') return;
      // 跨域未开放 CORS 时记录并降级为低优先级 Image 预热
      const origin = getUrlOrigin(url);
      if (origin) {
        noCorsOrigins.add(origin);
      }
      fallbackCancel = warmThumbnailInBackground(url);
    });

  return () => {
    if (cancelled) return;
    cancelled = true;
    activeWarmUrls.delete(url);
    controller.abort();
    fallbackCancel?.();
  };
}

/**
 * 基于 XHR 的图片流式进度加载器（对齐 Afilmory ImageLoaderManager）
 * 支持实时进度回调、进行中预拉取复用、LRU Blob 缓存、切图自动取消以及无 CORS 外链安全降级
 */
export class LightboxImageLoader {
  private currentEntry: InFlightEntry | null = null;
  private subscriber: ((state: Partial<LoadingState>) => void) | null = null;

  load(url: string, callbacks: ImageProgressCallbacks = {}): Promise<ImageProgressResult> {
    const { onStateUpdate } = callbacks;
    this.abort();

    const cached = getCachedBlobUrl(url);
    if (cached) {
      onStateUpdate?.({ isVisible: false });
      return Promise.resolve({ blobSrc: cached });
    }

    const entry = getOrCreateInFlightRequest(url);
    this.currentEntry = entry;
    entry.activeViewers += 1;

    if (entry.graceTimer) {
      clearTimeout(entry.graceTimer);
      entry.graceTimer = null;
    }

    if (onStateUpdate) {
      this.subscriber = onStateUpdate;
      entry.subscribers.add(onStateUpdate);
      if (entry.hasProgress) {
        onStateUpdate(entry.latestState);
      }
    }

    return entry.promise;
  }

  abort(): void {
    const entry = this.currentEntry;
    if (!entry) return;

    if (this.subscriber) {
      entry.subscribers.delete(this.subscriber);
      this.subscriber = null;
    }
    entry.activeViewers = Math.max(0, entry.activeViewers - 1);
    this.currentEntry = null;

    if (entry.activeViewers === 0 && !entry.graceTimer) {
      // 保留 50ms 缓冲，避免 React StrictMode 双挂载或同图快速重连时误杀正在进行的 XHR 造成重复下载
      entry.graceTimer = setTimeout(() => {
        entry.graceTimer = null;
        if (entry.activeViewers === 0) {
          entry.abortXhr();
        }
      }, 50);
    }
  }
}
