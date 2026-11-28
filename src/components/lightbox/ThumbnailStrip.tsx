import React, { memo, useRef, useEffect, useState, useMemo, useCallback } from 'react';
import { ImageItem } from '@/types';
import { extractBackdropFromImageElement } from '@/lib/color';
import { prefetchImageBlob } from '@/lib/imageLoader';
import { recordThumbnailFallback, recordThumbnailRequest } from '@/lib/thumbnail';

interface ThumbnailStripProps {
  items: ImageItem[];
  currentIndex: number;
  onSelectIndex: (index: number) => void;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  accentRgb?: string;
  accentHex?: string;
}

export const ThumbnailStrip: React.FC<ThumbnailStripProps> = memo(({
  items,
  currentIndex,
  onSelectIndex,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  accentRgb = '120, 120, 128',
  accentHex = '#787880',
}) => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [containerWidth, setContainerWidth] = useState(1200);
  const [isMobile, setIsMobile] = useState(false);
  const [failedThumbUrls, setFailedThumbUrls] = useState<Set<string>>(() => new Set());
  const recordedThumbUrlsRef = useRef<Set<string>>(new Set());
  const prefetchCancelRef = useRef<(() => void) | null>(null);

  // 视口尺寸监听
  useEffect(() => {
    const updateSize = () => {
      setIsMobile(window.innerWidth < 640);
      if (scrollRef.current) {
        setContainerWidth(scrollRef.current.clientWidth);
      }
    };
    updateSize();
    window.addEventListener('resize', updateSize);
    return () => window.removeEventListener('resize', updateSize);
  }, []);

  const thumbnailHeight = isMobile ? 48 : 64;

  // 1. 预计算每个缩略图项的宽度与累积横向偏移坐标（用于高性能虚拟滚动）
  const { offsets, widths, totalWidth } = useMemo(() => {
    const widths: number[] = [];
    const offsets: number[] = [];
    let currentLeft = 0;

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const ratio =
        item.width && item.height ? Number((item.width / item.height).toFixed(3)) : 1.33;
      // 限制最小与最大比例，防止极端长条影响轨道视觉
      const clampedRatio = Math.max(0.5, Math.min(2.5, ratio));
      const w = Math.round(thumbnailHeight * clampedRatio);
      widths.push(w);
      offsets.push(currentLeft);
      currentLeft += w;
    }

    return { offsets, widths, totalWidth: currentLeft };
  }, [items, thumbnailHeight]);

  // 2. 虚拟化可视窗口计算：二分查找 O(log N) 定位首尾可见索引，彻底避免长列表全量遍历
  const visibleItems = useMemo(() => {
    const len = items.length;
    if (len === 0) return [];

    const buffer = 350;
    const minX = scrollLeft - buffer;
    const maxX = scrollLeft + containerWidth + buffer;

    // 二分查找第一个 right >= minX 的元素
    let lo = 0;
    let hi = len - 1;
    let startIdx = len;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (offsets[mid] + widths[mid] >= minX) {
        startIdx = mid;
        hi = mid - 1;
      } else {
        lo = mid + 1;
      }
    }

    const visible: { index: number; item: ImageItem; left: number; width: number }[] = [];
    for (let i = startIdx; i < len; i++) {
      const left = offsets[i];
      if (left > maxX) break;
      visible.push({ index: i, item: items[i], left, width: widths[i] });
    }

    return visible;
  }, [items, offsets, widths, scrollLeft, containerWidth]);

  // 3. 监听滚动位置，使用 requestAnimationFrame 节流；临近底栏右端时自动续加载下一批
  const rAFRef = useRef<number | null>(null);
  const handleScroll = useCallback(() => {
    if (rAFRef.current) return;
    rAFRef.current = requestAnimationFrame(() => {
      if (scrollRef.current) {
        setScrollLeft(scrollRef.current.scrollLeft);
      }
      rAFRef.current = null;
    });
  }, []);

  useEffect(() => {
    if (
      hasMore &&
      !loadingMore &&
      totalWidth > 0 &&
      scrollLeft + containerWidth >= totalWidth - 600
    ) {
      onLoadMore?.();
    }
  }, [hasMore, loadingMore, scrollLeft, containerWidth, totalWidth, onLoadMore]);

  // 4. 当前选中照片变动时，用 rAF 合并滚动，跨屏距离大时直接跳转避免多轮 smooth 争抢
  const centerRafRef = useRef<number | null>(null);
  useEffect(() => {
    const container = scrollRef.current;
    if (!container || currentIndex < 0 || currentIndex >= items.length) return;

    if (centerRafRef.current) cancelAnimationFrame(centerRafRef.current);
    centerRafRef.current = requestAnimationFrame(() => {
      centerRafRef.current = null;
      const itemLeft = offsets[currentIndex];
      const itemWidth = widths[currentIndex];
      const targetLeft = Math.max(0, itemLeft + itemWidth / 2 - container.clientWidth / 2);
      const distance = Math.abs(targetLeft - container.scrollLeft);

      container.scrollTo({
        left: targetLeft,
        behavior: distance > container.clientWidth * 1.5 ? 'auto' : 'smooth',
      });
    });

    return () => {
      if (centerRafRef.current) {
        cancelAnimationFrame(centerRafRef.current);
        centerRafRef.current = null;
      }
    };
  }, [currentIndex, offsets, widths, items.length]);

  // 5. 鼠标滚轮转横向滚动（rAF 批量平滑提交，彻底消除卡顿与重绘风暴）
  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;

    let pendingDelta = 0;
    let scrollRaf: number | null = null;

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      const scrollAmount = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      pendingDelta += scrollAmount;

      if (!scrollRaf) {
        scrollRaf = requestAnimationFrame(() => {
          container.scrollLeft += pendingDelta;
          pendingDelta = 0;
          scrollRaf = null;
        });
      }
    };

    container.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      container.removeEventListener('wheel', handleWheel);
      if (scrollRaf) cancelAnimationFrame(scrollRaf);
    };
  }, []);

  if (!items || items.length === 0) return null;

  return (
    <div
      className="relative z-30 flex h-12 sm:h-16 w-full shrink-0 items-center border-t border-white/10 bg-black/30 backdrop-blur-xl select-none pointer-events-auto"
      style={{
        boxShadow: `0 -8px 32px rgba(${accentRgb}, 0.08), 0 -4px 16px rgba(${accentRgb}, 0.06), 0 -2px 8px rgba(0, 0, 0, 0.4)`,
      }}
    >
      {/* 顶部微光与主色内发光渐变层 */}
      <div
        className="pointer-events-none absolute inset-0 z-0 transition-opacity duration-700"
        style={{
          background: `linear-gradient(to top, rgba(${accentRgb}, 0.08), transparent)`,
        }}
      />

      {/* 高性能虚拟化横向滚动轨道 */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="relative z-10 h-full w-full overflow-x-auto overflow-y-hidden scrollbar-none transform-gpu"
        style={{ contain: 'paint layout' }}
      >
        {/* 全宽占位容器（撑开原生滚动条尺寸） */}
        <div
          style={{
            width: `${totalWidth}px`,
            height: '100%',
            position: 'relative',
          }}
        >
          {visibleItems.map(({ index: idx, item, left, width }) => {
            const isActive = idx === currentIndex;
            const useThumb = Boolean(item.thumbnailUrl && !failedThumbUrls.has(item.thumbnailUrl));
            const stripSrc = useThumb ? item.thumbnailUrl! : item.url;

            return (
              <div
                key={item.id}
                style={{
                  position: 'absolute',
                  left: `${left}px`,
                  top: 0,
                  width: `${width}px`,
                  height: '100%',
                }}
              >
                <button
                  type="button"
                  data-strip-photo-id={item.id}
                  onPointerEnter={(e) => {
                    const imgEl = e.currentTarget.querySelector('img');
                    if (imgEl) extractBackdropFromImageElement(imgEl, item.url);
                  }}
                  onPointerDown={(e) => {
                    if (e.button !== 0 || e.pointerType === 'touch') return;
                    const imgEl = e.currentTarget.querySelector('img');
                    if (imgEl) extractBackdropFromImageElement(imgEl, item.url);
                    prefetchCancelRef.current?.();
                    prefetchCancelRef.current = prefetchImageBlob(item.url);
                  }}
                  onPointerLeave={() => {
                    prefetchCancelRef.current?.();
                    prefetchCancelRef.current = null;
                  }}
                  onPointerCancel={() => {
                    prefetchCancelRef.current?.();
                    prefetchCancelRef.current = null;
                  }}
                  onClick={(e) => {
                    prefetchCancelRef.current = null;
                    const imgEl = e.currentTarget.querySelector('img');
                    if (imgEl) extractBackdropFromImageElement(imgEl, item.url);
                    onSelectIndex(idx);
                  }}
                  style={{
                    width: '100%',
                    height: '100%',
                    borderColor: isActive ? accentHex : undefined,
                    boxShadow: isActive ? `0 0 20px rgba(${accentRgb}, 0.35)` : undefined,
                  }}
                  title={item.fileName}
                  className={`group relative h-full w-full overflow-hidden transition-all duration-200 bg-white/[0.03] ${
                    isActive
                      ? 'z-10 scale-[1.03] opacity-100 border-y-2 border-x-2'
                      : 'opacity-85 hover:opacity-100 border-r border-white/10'
                  }`}
                >
                  <img
                    src={stripSrc}
                    alt={item.fileName}
                    loading="lazy"
                    draggable={false}
                    onLoad={() => {
                      if (useThumb && item.thumbnailUrl && !recordedThumbUrlsRef.current.has(item.thumbnailUrl)) {
                        recordedThumbUrlsRef.current.add(item.thumbnailUrl);
                        recordThumbnailRequest(item.id);
                      }
                    }}
                    onError={() => {
                      if (useThumb && item.thumbnailUrl) {
                        recordThumbnailFallback();
                        setFailedThumbUrls((prev) => {
                          const next = new Set(prev);
                          next.add(item.thumbnailUrl!);
                          return next;
                        });
                      }
                    }}
                    className="h-full w-full object-cover pointer-events-none select-none transition-transform duration-300 group-hover:scale-105"
                  />
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
});

ThumbnailStrip.displayName = 'ThumbnailStrip';
