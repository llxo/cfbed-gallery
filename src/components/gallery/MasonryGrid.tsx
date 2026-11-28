import React, { memo, useMemo, useEffect, useState, useRef } from 'react';
import { ImageItem } from '@/types';
import { PhotoCard } from './PhotoCard';
import { Image as ImageIcon, Copy, Check, ExternalLink } from 'lucide-react';
import { getKnownAspectRatio } from '@/lib/dimension';
import { copyToClipboard, formatFileSize, formatTimestamp } from '@/lib/utils';

import { BackdropResult, extractBackdropFromImageElement } from '@/lib/color';

interface MasonryGridProps {
  items: ImageItem[];
  viewMode?: 'masonry' | 'list';
  loading?: boolean;
  loadingMore?: boolean;
  hasMore?: boolean;
  onLoadMore?: () => void;
  onPreview?: (
    item: ImageItem,
    sourceRect?: DOMRect,
    metrics?: { naturalWidth: number; naturalHeight: number },
    initialBackdrop?: BackdropResult | null
  ) => void;
}

export const MasonryGrid: React.FC<MasonryGridProps> = memo(({
  items,
  viewMode = 'masonry',
  loading = false,
  loadingMore = false,
  hasMore = false,
  onLoadMore,
  onPreview,
}) => {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  // 底部无限滚动哨兵元素引用
  const sentinelRef = useRef<HTMLDivElement>(null);

  // 根据视口宽度计算 Afilmory 风格的最佳列数（列宽约 240~280px）
  const [columnCount, setColumnCount] = useState<number>(5);

  useEffect(() => {
    const updateColumns = () => {
      const width = window.innerWidth;
      if (width < 540) {
        setColumnCount(2); // 小屏手机 2 列
      } else if (width < 840) {
        setColumnCount(3); // 平板 3 列
      } else if (width < 1200) {
        setColumnCount(4); // 笔记本 4 列
      } else if (width < 1600) {
        setColumnCount(5); // 桌面 5 列
      } else if (width < 2100) {
        setColumnCount(6); // 宽屏 6 列
      } else if (width < 2600) {
        setColumnCount(7); // 超宽 7 列
      } else {
        setColumnCount(8); // 4K 8 列
      }
    };

    updateColumns();
    window.addEventListener('resize', updateColumns);
    return () => window.removeEventListener('resize', updateColumns);
  }, []);

  // IntersectionObserver 实现自动触底无限滚动
  useEffect(() => {
    if (!hasMore || loadingMore || loading) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) {
          onLoadMore?.();
        }
      },
      {
        rootMargin: '1600px', // 提前 1600px（约 1.5 屏）静默预加载下一批次，消除触底停顿割裂感
        threshold: 0,
      }
    );

    const currentSentinel = sentinelRef.current;
    if (currentSentinel) {
      observer.observe(currentSentinel);
    }

    return () => {
      if (currentSentinel) {
        observer.unobserve(currentSentinel);
      }
    };
  }, [hasMore, loadingMore, loading, onLoadMore]);

  // 列高度累加平衡分发
  const columns = useMemo(() => {
    const cols: ImageItem[][] = Array.from({ length: columnCount }, () => []);
    const colHeights: number[] = Array(columnCount).fill(0);

    items.forEach((item) => {
      let minColIndex = 0;
      let minHeight = colHeights[0];
      for (let i = 1; i < columnCount; i++) {
        if (colHeights[i] < minHeight) {
          minHeight = colHeights[i];
          minColIndex = i;
        }
      }

      cols[minColIndex].push(item);
      // 优先使用后端宽高比，缺失时读取客户端全局尺寸记忆池，最后才以 1.33 兜底，实现精准无偏列排版
      const ratio = item.aspectRatio || getKnownAspectRatio(item.id, item.url) || 1.33;
      colHeights[minColIndex] += 1 / ratio;
    });

    return cols;
  }, [items, columnCount]);

  // 初次加载骨架屏（严格 4px 间距）
  if (loading && items.length === 0) {
    return (
      <div className="flex w-full gap-[4px]">
        {Array.from({ length: columnCount }).map((_, cIdx) => (
          <div key={cIdx} className="flex flex-1 flex-col gap-[4px]">
            {Array.from({ length: 4 }).map((_, rIdx) => {
              const heights = ['aspect-[3/4]', 'aspect-[4/3]', 'aspect-[1/1]', 'aspect-[16/9]'];
              const hClass = heights[(cIdx + rIdx) % heights.length];
              return (
                <div
                  key={rIdx}
                  className={`w-full ${hClass} animate-pulse rounded-[2px] bg-white/[0.04]`}
                />
              );
            })}
          </div>
        ))}
      </div>
    );
  }

  // 空状态
  if (!loading && items.length === 0) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center p-8 text-center select-none">
        <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-white/[0.05] text-white/40">
          <ImageIcon className="h-6 w-6" />
        </div>
        <h3 className="mt-3 text-sm font-medium text-white/70">当前目录下暂无照片</h3>
        <p className="mt-1 text-xs text-white/30">请切换文件夹或检查网络</p>
      </div>
    );
  }

  const handleCopyListUrl = async (e: React.MouseEvent, item: ImageItem) => {
    e.stopPropagation();
    const ok = await copyToClipboard(item.url);
    if (ok) {
      setCopiedId(item.id);
      setTimeout(() => setCopiedId((prev) => (prev === item.id ? null : prev)), 1800);
    }
  };

  return (
    <div className="w-full">
      {viewMode === 'list' ? (
        <div className="mx-auto max-w-5xl pt-12 px-1 sm:px-2 space-y-1.5">
          {items.map((item) => {
            const thumbSrc = item.thumbnailUrl || item.url;
            const ext = (item.fileType?.split('/')[1] || item.fileName.split('.').pop() || 'IMG').toUpperCase();
            return (
              <div
                key={item.id}
                data-photo-id={item.id}
                onClick={(e) => {
                  const imgEl = e.currentTarget.querySelector('img');
                  const rect = (imgEl || e.currentTarget).getBoundingClientRect();
                  const backdrop = imgEl ? extractBackdropFromImageElement(imgEl, item.url) : null;
                  onPreview?.(
                    item,
                    rect,
                    {
                      naturalWidth: imgEl?.naturalWidth || item.width || 0,
                      naturalHeight: imgEl?.naturalHeight || item.height || 0,
                    },
                    backdrop
                  );
                }}
                className="group flex items-center gap-3 rounded-xl border border-white/[0.07] bg-white/[0.025] p-2 cursor-pointer transition-colors hover:border-white/15 hover:bg-white/[0.06]"
              >
                <div className="relative size-12 sm:size-14 shrink-0 overflow-hidden rounded-lg bg-[#141416] border border-white/10">
                  <img
                    src={thumbSrc}
                    alt={item.fileName}
                    loading="lazy"
                    decoding="async"
                    className="h-full w-full object-cover"
                  />
                </div>

                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs sm:text-sm font-medium text-white/90">
                    {item.fileName}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-white/45 font-mono">
                    <span>{ext}</span>
                    {item.width && item.height && (
                      <>
                        <span>·</span>
                        <span>{item.width}×{item.height}</span>
                      </>
                    )}
                    <span>·</span>
                    <span>{formatFileSize(item.sizeMB)}</span>
                    {item.timestamp > 0 && (
                      <>
                        <span className="hidden sm:inline">·</span>
                        <span className="hidden sm:inline font-sans">{formatTimestamp(item.timestamp)}</span>
                      </>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0 opacity-80 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
                  <button
                    type="button"
                    onClick={(e) => handleCopyListUrl(e, item)}
                    title={copiedId === item.id ? '已复制直链' : '复制直链'}
                    className="flex size-8 items-center justify-center rounded-lg border border-white/10 bg-white/[0.05] text-white/70 hover:bg-white/15 hover:text-white transition-colors"
                  >
                    {copiedId === item.id ? <Check className="size-3.5 text-emerald-400" /> : <Copy className="size-3.5" />}
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      window.open(item.url, '_blank');
                    }}
                    title="新标签页打开原图"
                    className="flex size-8 items-center justify-center rounded-lg border border-white/10 bg-white/[0.05] text-white/70 hover:bg-white/15 hover:text-white transition-colors"
                  >
                    <ExternalLink className="size-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        /* 严格等宽 4px 像素级等距瀑布流画卷 */
        <div className="flex w-full items-start gap-[4px]">
          {columns.map((colItems, colIdx) => (
            <div key={colIdx} className="flex flex-1 flex-col gap-[4px]">
              {colItems.map((item) => (
                <PhotoCard key={item.id} item={item} onPreview={onPreview} />
              ))}
            </div>
          ))}
        </div>
      )}

      {/* Afilmory 风格极简底注：后台静默全量汇流，无需任何打断性的“加载中”割裂提示 */}
      <div
        ref={sentinelRef}
        className="flex w-full justify-center py-12 select-none"
      >
        {!hasMore && items.length > 0 && (
          <div className="text-[11px] font-mono tracking-wider text-white/25">
            {items.length} PHOTOS
          </div>
        )}
      </div>
    </div>
  );
});

MasonryGrid.displayName = 'MasonryGrid';
