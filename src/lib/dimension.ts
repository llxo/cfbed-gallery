/**
 * 客户端全局尺寸记忆系统 (Client Dimension Cache)
 * 作用：
 * 1. 深度兼容并利用图床 API 返回的各版本 Width / Height 元数据
 * 2. 对 API 缺失宽高的历史图片，客户端首次加载解码后立即跨会话持久化记忆
 * 3. 彻底杜绝长列表滚动、翻页与二次渲染时的 CLS 布局跳动与大图拉伸
 */

interface DimensionRecord {
  w: number;
  h: number;
  r: number; // aspectRatio (保留 4 位精度)
}

const STORAGE_KEY = 'cfbed_dimension_cache_v1';
const memoryCache = new Map<string, DimensionRecord>();

let isLoadedFromStorage = false;

function loadFromStorage(): void {
  if (isLoadedFromStorage || typeof window === 'undefined') return;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (typeof parsed === 'object' && parsed !== null) {
        Object.entries(parsed).forEach(([key, val]: [string, any]) => {
          if (val && typeof val.r === 'number' && val.r > 0) {
            memoryCache.set(key, val);
          }
        });
      }
    }
  } catch {
    // 忽略异常，降级使用内存 Map
  }
  isLoadedFromStorage = true;
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;

function persistToStorage(): void {
  if (typeof window === 'undefined') return;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      const obj: Record<string, DimensionRecord> = {};
      // 控制上限最多 2500 条记录，保证 localStorage 占用低于 150KB
      let count = 0;
      for (const [k, v] of memoryCache.entries()) {
        obj[k] = v;
        count++;
        if (count >= 2500) break;
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(obj));
    } catch {
      // 存储满容错
    }
  }, 1000);
}

/**
 * 从记忆池获取已知宽高比
 */
export function getKnownAspectRatio(id?: string, url?: string): number | undefined {
  loadFromStorage();
  if (id && memoryCache.has(id)) return memoryCache.get(id)!.r;
  if (url && memoryCache.has(url)) return memoryCache.get(url)!.r;
  return undefined;
}

/**
 * 记录图片真实解码尺寸并持久化
 */
export function saveKnownDimensions(
  id: string,
  url: string,
  width: number,
  height: number
): number {
  loadFromStorage();
  if (width <= 0 || height <= 0) return 1.33;
  const ratio = Number((width / height).toFixed(4));
  const record: DimensionRecord = { w: width, h: height, r: ratio };

  if (id) memoryCache.set(id, record);
  if (url) memoryCache.set(url, record);

  persistToStorage();
  return ratio;
}
