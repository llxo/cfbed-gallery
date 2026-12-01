import React, { memo, useRef, useEffect, useState, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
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

interface HoverPreviewState {
  item: ImageItem;
  src: string;
  left: number;
  bottomY: number;
  aspectRatio: number;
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
  const [hoverPreview, setHoverPreview] = useState<HoverPreviewState | null>(null);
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
      const clampedRatio = Math.max(0.5, Math.min(2.5, ratio));
      const w = Math.round(thumbnailHeight * clampedRatio);
      widths.push(w);
      offsets.push(currentLeft);
      currentLeft += w;
    }

    return { offsets, widths, totalWidth: currentLeft };
  }, [items, thumbnailHeight]);

  // 2. 虚拟化可视窗口计算：二分查找 O(log N) 定位首尾可见索引
  const visibleItems = useMemo(() => {
    const len = items.length;
    if (len === 0) return [];

    const buffer = 350;
    const minX = scrollLeft - buffer;
    const maxX = scrollLeft + containerWidth + buffer;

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
    setHoverPreview(null);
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

  // 5. 鼠标滚轮转横向滚动（rAF 批量平滑提交）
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

  const previewWidth = 260;

  return (
    <div
      onPointerLeave={() => setHoverPreview(null)}
      className="relative z-30 flex h-12 sm:h-16 w-full shrink-0 items-center backdrop-blur-2xl select-none pointer-events-auto"
      style={{
        backgroundImage:
          'linear-gradient(to top, rgba(20, 20, 24, 0.56), rgba(24, 24, 28, 0.44))',
        boxShadow: `0 -8px 32px rgba(${accentRgb}, 0.08), 0 -4px 16px rgba(${accentRgb}, 0.06), 0 -2px 8px rgba(0, 0, 0, 0.14)`,
      }}
    >
      {/* 向上主色微光层 */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-0 transition-opacity duration-700"
        style={{
          background: `linear-gradient(to top, rgba(${accentRgb}, 0.06), transparent)`,
        }}
      />

      {/* 桌面端悬停高清预览小窗（Portal 到 body 顶层，彻底脱离 transform / backdrop-filter 层叠上下文） */}
      {!isMobile &&
        hoverPreview &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            aria-hidden="true"
            className="pointer-events-none fixed z-[60] overflow-hidden bg-[#18181b]"
            style={{
              left: `${hoverPreview.left}px`,
              bottom: `${hoverPreview.bottomY}px`,
              width: `${previewWidth}px`,
              boxShadow: `0 -6px 28px rgba(${accentRgb}, 0.28), 0 8px 24px rgba(0, 0, 0, 0.45)`,
            }}
          >
            <div
              className="relative w-full overflow-hidden"
              style={{
                aspectRatio: String(Math.max(0.65, Math.min(2.1, hoverPreview.aspectRatio))),
                maxHeight: '220px',
              }}
            >
              <img
                src={hoverPreview.src}
                alt=""
                className="h-full w-full object-cover"
              />
              <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 via-black/30 to-transparent px-3 pt-6 pb-2.5">
                <div className="truncate text-xs font-medium text-white">
                  {hoverPreview.item.fileName}
                </div>
                {hoverPreview.item.timestamp ? (
                  <div className="mt-0.5 text-[11px] text-white/75 tabular-nums">
                    {new Date(hoverPreview.item.timestamp).toLocaleDateString('zh-CN')}
                  </div>
                ) : null}
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* 高性能虚拟化横向滚动轨道 */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="relative z-10 h-full w-full overflow-x-auto overflow-y-hidden scrollbar-none transform-gpu"
        style={{ contain: 'paint layout' }}
      >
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
            const itemAspectRatio =
              item.width && item.height ? item.width / item.height : 1.33;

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
                    if (!isMobile && e.pointerType === 'mouse') {
                      const rect = e.currentTarget.getBoundingClientRect();
                      const trackRect = scrollRef.current?.getBoundingClientRect();
                      const minLeft = (trackRect?.left ?? 0) + 12;
                      const maxLeft = (trackRect?.right ?? window.innerWidth) - previewWidth - 12;
                      const clampedLeft = Math.max(
                        minLeft,
                        Math.min(rect.left + rect.width / 2 - previewWidth / 2, maxLeft)
                      );
                      setHoverPreview({
                        item,
                        src: stripSrc,
                        left: clampedLeft,
                        bottomY: window.innerHeight - rect.top,
                        aspectRatio: itemAspectRatio,
                      });
                    }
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
                    setHoverPreview(null);
                  }}
                  onClick={(e) => {
                    prefetchCancelRef.current = null;
                    setHoverPreview(null);
                    const imgEl = e.currentTarget.querySelector('img');
                    if (imgEl) extractBackdropFromImageElement(imgEl, item.url);
                    onSelectIndex(idx);
                  }}
                  style={{
                    width: '100%',
                    height: '100%',
                    boxShadow: isActive
                      ? `0 0 20px rgba(${accentRgb}, 0.28), inset 0 0 0 1.5px ${accentHex}`
                      : undefined,
                  }}
                  title={item.fileName}
                  className={`group relative h-full w-full overflow-hidden bg-white/[0.03] transition-all duration-200 ${
                    isActive
                      ? 'z-10 scale-[1.08] opacity-100'
                      : 'opacity-80 hover:opacity-100'
                  }`}
                >
                  <img
                    src={stripSrc}
                    alt={item.fileName}
                    loading="lazy"
                    decoding="async"
                    fetchPriority={isActive ? undefined : 'low'}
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
                    className="h-full w-full object-cover pointer-events-none select-none"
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
