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

export function markImageUrlLoaded(url?: string): void {
  if (url) loadedUrlSet.add(url);
}

export function isImageUrlLoaded(url?: string): boolean {
  return Boolean(url && loadedUrlSet.has(url));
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

/**
 * 基于 XHR 的图片流式进度加载器（对齐 Afilmory ImageLoaderManager）
 * 支持实时进度回调、LRU Blob 缓存、切图自动取消以及无 CORS 外链安全降级
 */
export class LightboxImageLoader {
  private xhr: XMLHttpRequest | null = null;
  private showTimer: ReturnType<typeof setTimeout> | null = null;
  private aborted = false;

  load(url: string, callbacks: ImageProgressCallbacks = {}): Promise<ImageProgressResult> {
    const { onStateUpdate } = callbacks;
    this.aborted = false;

    const cached = getCachedBlobUrl(url);
    if (cached) {
      onStateUpdate?.({ isVisible: false });
      return Promise.resolve({ blobSrc: cached });
    }

    return new Promise((resolve, reject) => {
      let indicatorShown = false;

      // 延迟 150ms 才显示进度条，浏览器本地秒命中缓存时不闪烁
      this.showTimer = setTimeout(() => {
        if (!this.aborted) {
          indicatorShown = true;
          onStateUpdate?.({
            isVisible: true,
            loadingProgress: 0,
            loadedBytes: 0,
            totalBytes: 0,
            isError: false,
          });
        }
      }, 150);

      const xhr = new XMLHttpRequest();
      this.xhr = xhr;
      xhr.open('GET', url);
      xhr.responseType = 'blob';

      const clearShowTimer = () => {
        if (this.showTimer) {
          clearTimeout(this.showTimer);
          this.showTimer = null;
        }
      };

      xhr.onprogress = (e) => {
        if (this.aborted) return;
        indicatorShown = true;
        clearShowTimer();
        if (e.lengthComputable && e.total > 0) {
          onStateUpdate?.({
            isVisible: true,
            loadingProgress: (e.loaded / e.total) * 100,
            loadedBytes: e.loaded,
            totalBytes: e.total,
            isError: false,
          });
        } else {
          onStateUpdate?.({
            isVisible: true,
            loadedBytes: e.loaded,
            totalBytes: 0,
            isError: false,
          });
        }
      };

      xhr.onload = () => {
        clearShowTimer();
        if (this.aborted) return;

        if (xhr.status >= 200 && xhr.status < 300) {
          const blob = xhr.response as Blob | null;
          if (!blob || blob.size === 0) {
            onStateUpdate?.({ isVisible: false });
            reject(new Error('Empty image response'));
            return;
          }

          const blobUrl = URL.createObjectURL(blob);
          setCachedBlobUrl(url, blobUrl);
          markImageUrlLoaded(url);
          onStateUpdate?.({ isVisible: false });
          resolve({ blobSrc: blobUrl });
          return;
        }

        if (indicatorShown) {
          onStateUpdate?.({
            isVisible: true,
            isError: true,
            errorMessage: `图片加载失败 (${xhr.status})`,
          });
        } else {
          onStateUpdate?.({ isVisible: false });
        }
        reject(new Error(`HTTP ${xhr.status}`));
      };

      xhr.onerror = () => {
        clearShowTimer();
        if (this.aborted) return;
        // 可能是外部图床未开放 CORS，通知调用方降级为普通 <img> 直连
        onStateUpdate?.({ isVisible: false });
        resolve({ fallbackToDirect: true });
      };

      xhr.onabort = () => {
        clearShowTimer();
      };

      xhr.send();
    });
  }

  abort(): void {
    this.aborted = true;
    if (this.showTimer) {
      clearTimeout(this.showTimer);
      this.showTimer = null;
    }
    if (this.xhr) {
      this.xhr.abort();
      this.xhr = null;
    }
  }
}
