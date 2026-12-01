import React, { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react';
import { ImageItem } from '@/types';
import {
  extractImageBackdrop,
  extractBackdropFromImageElement,
  getCachedBackdrop,
  BackdropResult,
} from '@/lib/color';
import { getKnownAspectRatio } from '@/lib/dimension';
import {
  getCachedBlobUrl,
  hasInFlightOrCachedImage,
  isImageUrlLoaded,
  isNoCorsOrigin,
  LightboxImageLoader,
  markImageUrlLoaded,
  warmImageBlobInBackground,
  warmThumbnailInBackground,
} from '@/lib/imageLoader';
import { recordThumbnailFallback, recordThumbnailRequest } from '@/lib/thumbnail';
import { DetailDrawer } from './DetailDrawer';
import { LoadingIndicator, LoadingIndicatorRef } from './LoadingIndicator';
import { ThumbnailStrip } from './ThumbnailStrip';
import {
  X,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  PanelRight,
  ZoomIn,
  ZoomOut,
  RotateCcw,
} from 'lucide-react';

interface ContainedFrame {
  width: number;
  height: number;
  left: number;
  top: number;
  aspectRatio: number;
}

function computeContainedFrame(
  item: ImageItem | undefined,
  originMetrics?: { naturalWidth: number; naturalHeight: number } | null,
  originRect?: DOMRect | null,
  isFirstOpenedImage = false
): ContainedFrame {
  const stageWidth = typeof window !== 'undefined' ? window.innerWidth : 1200;
  const stripHeight = stageWidth < 640 ? 48 : 64;
  const stageHeight = Math.max(1, (typeof window !== 'undefined' ? window.innerHeight : 800) - stripHeight);

  let imgNaturalW = item?.width || 0;
  let imgNaturalH = item?.height || 0;

  if (isFirstOpenedImage && originMetrics?.naturalWidth && originMetrics?.naturalHeight) {
    imgNaturalW = originMetrics.naturalWidth;
    imgNaturalH = originMetrics.naturalHeight;
  }

  let aspectRatio = 1.33;
  const knownRatio = getKnownAspectRatio(item?.id, item?.url);

  if (imgNaturalW > 0 && imgNaturalH > 0) {
    aspectRatio = imgNaturalW / imgNaturalH;
  } else if (item?.aspectRatio) {
    aspectRatio = item.aspectRatio;
  } else if (knownRatio) {
    aspectRatio = knownRatio;
  } else if (isFirstOpenedImage && originRect && originRect.width > 0 && originRect.height > 0) {
    aspectRatio = originRect.width / originRect.height;
  }

  const stageRatio = stageWidth / stageHeight;
  let width = stageWidth;
  let height = stageWidth / aspectRatio;

  if (aspectRatio < stageRatio) {
    height = stageHeight;
    width = stageHeight * aspectRatio;
  }

  return {
    width,
    height,
    left: (stageWidth - width) / 2,
    top: (stageHeight - height) / 2,
    aspectRatio,
  };
}

function computeFlipDelta(rect: DOMRect, frameWidth: number) {
  const stageWidth = window.innerWidth;
  const stripHeight = stageWidth < 640 ? 48 : 64;
  const stageHeight = Math.max(1, window.innerHeight - stripHeight);

  const fullCenterX = stageWidth / 2;
  const fullCenterY = stageHeight / 2;
  const cardCenterX = rect.left + rect.width / 2;
  const cardCenterY = rect.top + rect.height / 2;

  return {
    scale: rect.width / frameWidth,
    deltaX: cardCenterX - fullCenterX,
    deltaY: cardCenterY - fullCenterY,
  };
}

interface LightboxSlideImageProps {
  item: ImageItem;
  isCurrent: boolean;
  loadingIndicatorRef: React.RefObject<LoadingIndicatorRef | null>;
  onHighResReady?: (photoId: string, originalUrl: string, readableSrc: string) => void;
  onCurrentHighResLoaded?: (photoId: string) => void;
  frameRef?: React.Ref<HTMLDivElement>;
  style?: React.CSSProperties;
  onDoubleClick?: React.MouseEventHandler<HTMLDivElement>;
  onClick?: React.MouseEventHandler<HTMLDivElement>;
}

const LightboxSlideImage: React.FC<LightboxSlideImageProps> = React.memo(
  ({
    item,
    isCurrent,
    loadingIndicatorRef,
    onHighResReady,
    onCurrentHighResLoaded,
    frameRef,
    style,
    onDoubleClick,
    onClick,
  }) => {
    const [previewFailed, setPreviewFailed] = useState(false);
    const hasThumbnail = Boolean(item.thumbnailUrl && !previewFailed);

    // 同步命中已有 Blob 缓存或已解码浏览器缓存，彻底杜绝首帧与切图黑屏闪烁
    const resolveInitialHighRes = useCallback(() => {
      const cachedBlob = getCachedBlobUrl(item.url);
      if (cachedBlob) return cachedBlob;
      if (!hasThumbnail && isImageUrlLoaded(item.url)) return item.url;
      return null;
    }, [item.url, hasThumbnail]);

    const [resolvedHighResSrc, setResolvedHighResSrc] = useState<string | null>(resolveInitialHighRes);
    const [highResLoaded, setHighResLoaded] = useState<boolean>(() => Boolean(resolveInitialHighRes()));
    const [highResError, setHighResError] = useState(false);

    const recordedPreviewRef = useRef<string | null>(null);
    const highResImgRef = useRef<HTMLImageElement | null>(null);
    const currentKeyRef = useRef<string>(`${item.id}|${item.url}|${item.thumbnailUrl || ''}`);

    // 仅当照片本身或 URL 变更时重置局部状态
    useEffect(() => {
      const nextKey = `${item.id}|${item.url}|${item.thumbnailUrl || ''}`;
      if (currentKeyRef.current === nextKey) return;
      currentKeyRef.current = nextKey;

      setPreviewFailed(false);
      recordedPreviewRef.current = null;
      setHighResError(false);

      const immediate = resolveInitialHighRes();
      setResolvedHighResSrc(immediate);
      setHighResLoaded(Boolean(immediate));
    }, [item.id, item.url, item.thumbnailUrl, resolveInitialHighRes]);

    // 当前张若尚未就绪高清图，则启用带进度的流式 XHR 加载器
    useEffect(() => {
      if (!isCurrent) return;

      setHighResError(false);

      const cachedBlob = getCachedBlobUrl(item.url);
      if (cachedBlob) {
        setResolvedHighResSrc(cachedBlob);
        setHighResLoaded(true);
        loadingIndicatorRef.current?.resetLoadingState();
        if (!getCachedBackdrop(item.url)) {
          onHighResReady?.(item.id, item.url, cachedBlob);
        }
        return;
      }

      const alreadyLoadedDirect = !hasThumbnail && isImageUrlLoaded(item.url);
      if (alreadyLoadedDirect) {
        setResolvedHighResSrc(item.url);
        setHighResLoaded(true);
        loadingIndicatorRef.current?.resetLoadingState();
        // 若已有流光缓存或该源不支持 CORS，直接结束；否则在后台静默拉取 blob 仅用于提取流光背景与主色
        if (getCachedBackdrop(item.url) || isNoCorsOrigin(item.url)) {
          return;
        }
      }

      let cancelled = false;
      let loader: LightboxImageLoader | null = null;
      let settleTimer: ReturnType<typeof setTimeout> | null = null;

      const startLoad = () => {
        if (cancelled) return;
        loader = new LightboxImageLoader();
        loader
          .load(item.url, {
            onStateUpdate: alreadyLoadedDirect
              ? undefined
              : (state) => {
                  if (!cancelled) {
                    loadingIndicatorRef.current?.updateLoadingState(state);
                  }
                },
          })
          .then((res) => {
            if (cancelled) return;
            if (res.blobSrc) {
              setHighResError(false);
              if (alreadyLoadedDirect) {
                // 大图已显示时不替换 <img> src 避免重解码闪烁，直接用 blobSrc 提取流光
                onHighResReady?.(item.id, item.url, res.blobSrc);
              } else {
                setResolvedHighResSrc(res.blobSrc);
              }
            } else if (res.fallbackToDirect && !alreadyLoadedDirect) {
              setHighResError(false);
              setResolvedHighResSrc(item.url);
            }
          })
          .catch(() => {
            if (!cancelled && !alreadyLoadedDirect) {
              // XHR 加载异常时降级直连原图，避免灯箱黑屏
              setHighResError(false);
              setResolvedHighResSrc(item.url);
            }
          });
      };

      // 开启缩略图时已有清晰底图：若由外部卡片/底栏按下已提前预拉取，则直接衔接；仅快速按键连切时防抖 150ms 避免中间张无效下载
      if ((hasThumbnail || alreadyLoadedDirect) && !hasInFlightOrCachedImage(item.url)) {
        settleTimer = setTimeout(startLoad, 150);
      } else {
        startLoad();
      }

      return () => {
        cancelled = true;
        if (settleTimer) clearTimeout(settleTimer);
        loader?.abort();
        loadingIndicatorRef.current?.resetLoadingState();
      };
    }, [isCurrent, item.id, item.url, hasThumbnail, loadingIndicatorRef, onHighResReady]);

    // 当前张高清图已就绪（含命中缓存或刚解码完成）时通知灯箱，触发空闲期邻近预热
    useEffect(() => {
      if (isCurrent && highResLoaded) {
        onCurrentHighResLoaded?.(item.id);
      }
    }, [isCurrent, highResLoaded, item.id, onCurrentHighResLoaded]);

    const immediateUrl =
      getCachedBlobUrl(item.url) || (!hasThumbnail && isImageUrlLoaded(item.url) ? item.url : null);

    const highResSrc = isCurrent
      ? resolvedHighResSrc || immediateUrl
      : !hasThumbnail
      ? getCachedBlobUrl(item.url) || item.url
      : null;

    return (
      <div
        ref={frameRef}
        onDoubleClick={onDoubleClick}
        onClick={onClick}
        className="relative h-full w-full select-none pointer-events-auto transform-gpu"
        style={style}
      >
        {/* 缩略图预览层（当前主图 high 优先抢占带宽，两侧非当前滑块 low 让路） */}
        {hasThumbnail && (
          <img
            src={item.thumbnailUrl}
            alt={item.fileName}
            draggable={false}
            fetchPriority={isCurrent ? 'high' : 'low'}
            onLoad={() => {
              markImageUrlLoaded(item.thumbnailUrl);
              if (item.thumbnailUrl && recordedPreviewRef.current !== item.thumbnailUrl) {
                recordedPreviewRef.current = item.thumbnailUrl;
                recordThumbnailRequest(item.id);
              }
            }}
            onError={() => {
              recordThumbnailFallback();
              setPreviewFailed(true);
            }}
            className="h-full w-full object-contain select-none block pointer-events-none"
          />
        )}

        {/* 原图高清层 */}
        {highResSrc && !highResError && (
          <img
            ref={(el) => {
              highResImgRef.current = el;
              if (el && el.complete && el.naturalWidth > 0 && !highResLoaded) {
                markImageUrlLoaded(item.url);
                setHighResLoaded(true);
                if (isCurrent && highResSrc.startsWith('blob:')) {
                  onHighResReady?.(item.id, item.url, highResSrc);
                }
              }
            }}
            src={highResSrc}
            alt={item.fileName}
            draggable={false}
            fetchPriority={isCurrent ? 'high' : 'low'}
            onLoad={() => {
              markImageUrlLoaded(item.url);
              setHighResLoaded(true);
              if (isCurrent && highResSrc.startsWith('blob:')) {
                onHighResReady?.(item.id, item.url, highResSrc);
              }
            }}
            onError={() => {
              // 若缓存的 blob URL 已失效，自动降级为原图直连，避免灯箱黑屏
              if (highResSrc.startsWith('blob:') && item.url) {
                setResolvedHighResSrc(item.url);
                return;
              }
              setHighResError(true);
            }}
            className={`${
              hasThumbnail
                ? `absolute inset-0 transition-opacity duration-200 ${highResLoaded ? 'opacity-100' : 'opacity-0'}`
                : ''
            } h-full w-full object-contain select-none block pointer-events-none`}
          />
        )}
      </div>
    );
  }
);

LightboxSlideImage.displayName = 'LightboxSlideImage';

interface LightboxModalProps {
  items: ImageItem[];
  currentIndex: number;
  isOpen: boolean;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  originRect?: DOMRect | null;
  originMetrics?: { naturalWidth: number; naturalHeight: number } | null;
  initialBackdrop?: BackdropResult | null;
  onClose: () => void;
  onIndexChange: (index: number) => void;
}

/**
 * 外层挂载守卫：关闭时彻底卸载内部状态，杜绝残留 backdrop、FLIP 阶段与定时器污染下次打开
 */
export const LightboxModal: React.FC<LightboxModalProps> = (props) => {
  if (!props.isOpen || !props.items[props.currentIndex]) {
    return null;
  }
  return <LightboxModalContent {...props} />;
};

const LightboxModalContent: React.FC<LightboxModalProps> = ({
  items,
  currentIndex,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  originRect,
  originMetrics,
  initialBackdrop,
  onClose,
  onIndexChange,
}) => {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [readyHighResPhotoId, setReadyHighResPhotoId] = useState<string | null>(null);

  // 双缓冲流光交叉溶解背景状态 (Buffer A / Buffer B)
  const [bufferA, setBufferA] = useState<string | null>(initialBackdrop?.backdropUrl || null);
  const [bufferB, setBufferB] = useState<string | null>(null);
  const [activeBuffer, setActiveBuffer] = useState<'A' | 'B'>('A');
  const [accentRgb, setAccentRgb] = useState<string>(initialBackdrop?.accentRgb || '120, 120, 128');
  const [accentHex, setAccentHex] = useState<string>(initialBackdrop?.accentHex || '#787880');

  // 缩放与手势状态
  const [scale, setScale] = useState(1);
  const [position, setPosition] = useState({ x: 0, y: 0 });
  const [swipeOffset, setSwipeOffset] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [isWheelZooming, setIsWheelZooming] = useState(false);

  const scaleRef = useRef(1);
  scaleRef.current = scale;
  const positionRef = useRef({ x: 0, y: 0 });
  positionRef.current = position;
  const isDraggingRef = useRef(false);
  const hasDraggedRef = useRef(false);
  const dragStartRef = useRef({ x: 0, y: 0, time: 0 });
  const posStartRef = useRef({ x: 0, y: 0 });
  const wheelTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isClosingRef = useRef(false);

  const stageRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLDivElement>(null);
  const loadingIndicatorRef = useRef<LoadingIndicatorRef>(null);

  const currentItem = items[currentIndex];
  const initialOpenIndexRef = useRef<number>(currentIndex);

  // 计算初始开屏容器矩形（仅用于首次打开的 FLIP，不随切图重触发）
  const initialFrameRef = useRef<ContainedFrame | null>(null);
  if (initialFrameRef.current === null) {
    initialFrameRef.current = computeContainedFrame(currentItem, originMetrics, originRect, true);
  }

  // 单次开屏 FLIP 状态机：'opening' -> 'open' -> 'closing'
  // 切图时绝不再触碰 transitionPhase，彻底消除工具栏闪烁与图片回弹闪跳
  const hasOriginFlip = Boolean(originRect && initialFrameRef.current.width > 0);
  const [transitionPhase, setTransitionPhase] = useState<'opening' | 'open' | 'closing'>(
    hasOriginFlip ? 'opening' : 'open'
  );
  const [motionTransform, setMotionTransform] = useState<string>(() => {
    if (!hasOriginFlip || !originRect || !initialFrameRef.current) {
      return 'translate3d(0px, 0px, 0) scale(1)';
    }
    const { scale: initScale, deltaX, deltaY } = computeFlipDelta(
      originRect,
      initialFrameRef.current.width
    );
    return `translate3d(${deltaX}px, ${deltaY}px, 0) scale(${initScale})`;
  });
  const [motionTransition, setMotionTransition] = useState<string>('none');
  const [motionBorderRadius, setMotionBorderRadius] = useState<number>(hasOriginFlip ? 4 : 0);
  const [motionOpacity, setMotionOpacity] = useState<number>(1);

  // 仅在首次挂载时运行一次入场 FLIP 展开，用双 rAF 确保首帧已在起点就位
  useLayoutEffect(() => {
    if (!hasOriginFlip) return;

    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        setMotionTransition(
          'transform 260ms cubic-bezier(0.16, 1, 0.3, 1), border-radius 260ms ease-out'
        );
        setMotionTransform('translate3d(0px, 0px, 0) scale(1)');
        setMotionBorderRadius(0);
      });
    });

    const timer = setTimeout(() => {
      setTransitionPhase('open');
      setMotionTransition('none');
    }, 260);

    return () => {
      cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
      clearTimeout(timer);
    };
    // 严格只运行一次，绝不随 currentIndex 重跑
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    return () => {
      if (wheelTimerRef.current) clearTimeout(wheelTimerRef.current);
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    };
  }, []);

  const swipeOffsetRef = useRef({ x: 0, y: 0 });
  swipeOffsetRef.current = swipeOffset;

  const handleResetZoom = useCallback(() => {
    if (
      scaleRef.current === 1 &&
      positionRef.current.x === 0 &&
      positionRef.current.y === 0 &&
      swipeOffsetRef.current.x === 0 &&
      swipeOffsetRef.current.y === 0 &&
      !isDraggingRef.current
    ) {
      return;
    }
    scaleRef.current = 1;
    positionRef.current = { x: 0, y: 0 };
    swipeOffsetRef.current = { x: 0, y: 0 };
    setScale(1);
    setPosition({ x: 0, y: 0 });
    setSwipeOffset({ x: 0, y: 0 });
    setIsDragging(false);
    setIsWheelZooming(false);
  }, []);

  const handleRequestClose = useCallback(() => {
    if (isClosingRef.current) return;
    isClosingRef.current = true;
    setTransitionPhase('closing');

    const closeFrame = computeContainedFrame(
      currentItem,
      originMetrics,
      originRect,
      initialOpenIndexRef.current === currentIndex
    );

    const targetCard = document.querySelector(`[data-photo-id="${currentItem?.id}"]`);
    const targetImg = targetCard?.querySelector('img') || targetCard;
    const targetRect = targetImg?.getBoundingClientRect();

    if (targetRect && targetRect.width > 0 && closeFrame.width > 0) {
      const { scale: endScale, deltaX, deltaY } = computeFlipDelta(
        targetRect,
        closeFrame.width
      );
      setMotionTransition(
        'transform 220ms cubic-bezier(0.16, 1, 0.3, 1), border-radius 220ms ease-out'
      );
      setMotionTransform(`translate3d(${deltaX}px, ${deltaY}px, 0) scale(${endScale})`);
      setMotionBorderRadius(4);
    } else {
      setMotionTransition('transform 200ms ease-out, opacity 200ms ease-out');
      setMotionTransform('translate3d(0, 0, 0) scale(0.85)');
      setMotionOpacity(0);
    }

    closeTimerRef.current = setTimeout(() => {
      onClose();
    }, 220);
  }, [currentItem, originMetrics, originRect, currentIndex, onClose]);

  const handleZoomIn = useCallback(() => {
    setScale((prev) => Math.min(Number((prev * 1.25).toFixed(2)), 6));
  }, []);

  const handleZoomOut = useCallback(() => {
    setScale((prev) => {
      const next = Math.max(Number((prev / 1.25).toFixed(2)), 1);
      if (next <= 1.05) {
        setPosition({ x: 0, y: 0 });
        return 1;
      }
      return next;
    });
  }, []);

  // 切换照片时复位缩放
  useEffect(() => {
    handleResetZoom();
  }, [currentIndex, handleResetZoom]);

  // 双缓冲流光背景更新：优先读内存缓存/缩略图直出，高清低频流光就绪后允许平滑升级覆盖直出 fallback
  const backdropBufferStateRef = useRef<{ photoId: string | null; isGenerated: boolean }>({
    photoId: initialBackdrop?.backdropUrl ? currentItem.id : null,
    isGenerated: Boolean(initialBackdrop?.backdropUrl?.startsWith('data:')),
  });
  const finalAccentPhotoIdRef = useRef<string | null>(null);
  const currentPhotoIdRef = useRef<string>(currentItem.id);
  currentPhotoIdRef.current = currentItem.id;
  const activeBufferRef = useRef<'A' | 'B'>('A');
  activeBufferRef.current = activeBuffer;
  const isFirstBackdropRef = useRef<boolean>(!initialBackdrop?.backdropUrl);

  const pushBackdropToBuffer = useCallback((photoId: string, backdropUrl: string) => {
    if (!backdropUrl || currentPhotoIdRef.current !== photoId) return;
    const isGenerated = backdropUrl.startsWith('data:');
    const prev = backdropBufferStateRef.current;
    if (prev.photoId === photoId && (prev.isGenerated || !isGenerated)) return;
    backdropBufferStateRef.current = { photoId, isGenerated };

    if (isFirstBackdropRef.current) {
      setBufferA(backdropUrl);
      setActiveBuffer('A');
      activeBufferRef.current = 'A';
      isFirstBackdropRef.current = false;
    } else {
      const nextBuffer = activeBufferRef.current === 'A' ? 'B' : 'A';
      if (nextBuffer === 'B') {
        setBufferB(backdropUrl);
      } else {
        setBufferA(backdropUrl);
      }
      setActiveBuffer(nextBuffer);
      activeBufferRef.current = nextBuffer;
    }
  }, []);

  const applyBackdropResult = useCallback(
    (photoId: string, res: BackdropResult) => {
      if (currentPhotoIdRef.current !== photoId) return;
      finalAccentPhotoIdRef.current = photoId;
      setAccentRgb(res.accentRgb);
      setAccentHex(res.accentHex);
      if (res.backdropUrl) {
        pushBackdropToBuffer(photoId, res.backdropUrl);
      }
    },
    [pushBackdropToBuffer]
  );

  useEffect(() => {
    if (!currentItem) return;
    if (finalAccentPhotoIdRef.current === currentItem.id) return;

    // 1. 优先命中内存缓存 (0ms)
    const cached = getCachedBackdrop(currentItem.url);
    if (cached) {
      applyBackdropResult(currentItem.id, cached);
      return;
    }

    // 2. 尝试从画廊卡片或底栏缩略图 DOM 中同步提取
    const targetCard = document.querySelector(`[data-photo-id="${currentItem.id}"]`);
    const stripBtn = document.querySelector(`[data-strip-photo-id="${currentItem.id}"]`);
    const cardImg = (targetCard?.querySelector('img') || stripBtn?.querySelector('img')) as HTMLImageElement | null;
    const syncBackdrop = cardImg
      ? extractBackdropFromImageElement(cardImg, currentItem.url)
      : null;

    if (syncBackdrop) {
      applyBackdropResult(currentItem.id, syncBackdrop);
      return;
    }

    // 3. 缩略图模式下，立即以已缓存的缩略图直出流光背景，绝不等 6MB 原图
    if (currentItem.thumbnailUrl) {
      pushBackdropToBuffer(currentItem.id, currentItem.thumbnailUrl);
    }
  }, [currentItem?.id, currentItem?.url, currentItem?.thumbnailUrl, applyBackdropResult, pushBackdropToBuffer]);

  const handleHighResReady = useCallback(
    (photoId: string, originalUrl: string, readableSrc: string) => {
      if (finalAccentPhotoIdRef.current === photoId) return;
      extractImageBackdrop(readableSrc, originalUrl).then((res) => {
        applyBackdropResult(photoId, res);
      });
    },
    [applyBackdropResult]
  );

  const handlePrevious = useCallback(() => {
    if (currentIndex > 0) {
      onIndexChange(currentIndex - 1);
    }
  }, [currentIndex, onIndexChange]);

  const handleNext = useCallback(() => {
    if (currentIndex < items.length - 1) {
      onIndexChange(currentIndex + 1);
    }
  }, [currentIndex, items.length, onIndexChange]);

  // 灯箱翻页临近末尾时自动续加载下一批，避免在灯箱内卡死在当前批次末尾
  useEffect(() => {
    if (hasMore && !loadingMore && items.length > 0 && currentIndex >= items.length - 15) {
      onLoadMore?.();
    }
  }, [currentIndex, items.length, hasMore, loadingMore, onLoadMore]);

  // 空闲期邻近预热：当前张高清图就绪后，低优先级静默预取 ±1 原图进内存 Blob，以及 ±4 缩略图进浏览器缓存
  const handleCurrentHighResLoaded = useCallback((photoId: string) => {
    setReadyHighResPhotoId(photoId);
  }, []);

  useEffect(() => {
    if (!currentItem || readyHighResPhotoId !== currentItem.id) return;

    const cancels: Array<() => void> = [];
    let idleId: number | null = null;
    let timerId: ReturnType<typeof setTimeout> | null = null;

    const startWarmup = () => {
      // 1. 优先低优先级预取下一页、上一页原图进内存 Blob 缓存
      const neighborOffsets = [1, -1];
      for (const offset of neighborOffsets) {
        const target = items[currentIndex + offset];
        if (target?.url) {
          cancels.push(warmImageBlobInBackground(target.url));
        }
      }

      // 2. 静默低优先级预热 ±4 张缩略图（仅在开启缩略图时执行，避免额外下载远端多张大原图）
      const thumbOffsets = [1, -1, 2, -2, 3, -3, 4, -4];
      for (const offset of thumbOffsets) {
        const target = items[currentIndex + offset];
        if (target?.thumbnailUrl) {
          cancels.push(warmThumbnailInBackground(target.thumbnailUrl));
        }
      }
    };

    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };

    if (typeof win.requestIdleCallback === 'function') {
      idleId = win.requestIdleCallback(startWarmup, { timeout: 600 });
    } else {
      timerId = setTimeout(startWarmup, 180);
    }

    return () => {
      if (idleId !== null && typeof win.cancelIdleCallback === 'function') {
        win.cancelIdleCallback(idleId);
      }
      if (timerId !== null) {
        clearTimeout(timerId);
      }
      for (const cancel of cancels) {
        cancel();
      }
    };
  }, [currentIndex, currentItem, items, readyHighResPhotoId]);

  const handleRequestCloseRef = useRef(handleRequestClose);
  handleRequestCloseRef.current = handleRequestClose;

  // 鼠标滚轮以光标所指像素为中心精准缩放
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();

      const img = imageRef.current;
      if (!img) return;

      setIsWheelZooming(true);
      if (wheelTimerRef.current) clearTimeout(wheelTimerRef.current);
      wheelTimerRef.current = setTimeout(() => {
        setIsWheelZooming(false);
      }, 120);

      const imgRect = img.getBoundingClientRect();
      const imgCenterX = imgRect.left + imgRect.width / 2;
      const imgCenterY = imgRect.top + imgRect.height / 2;
      const mouseOffsetX = e.clientX - imgCenterX;
      const mouseOffsetY = e.clientY - imgCenterY;

      const currentScale = scaleRef.current;
      const currentPosition = positionRef.current;

      const zoomFactor = e.deltaY < 0 ? 1.18 : 0.84;
      let nextScale = Math.min(Math.max(Number((currentScale * zoomFactor).toFixed(3)), 1), 6);

      if (nextScale <= 1.02) {
        scaleRef.current = 1;
        positionRef.current = { x: 0, y: 0 };
        setScale(1);
        setPosition({ x: 0, y: 0 });
        return;
      }

      const ratio = nextScale / currentScale;
      const nextX = currentPosition.x + mouseOffsetX * (1 - ratio);
      const nextY = currentPosition.y + mouseOffsetY * (1 - ratio);

      scaleRef.current = nextScale;
      positionRef.current = { x: nextX, y: nextY };
      setScale(nextScale);
      setPosition({ x: nextX, y: nextY });
    };

    stage.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      stage.removeEventListener('wheel', handleWheel);
    };
  }, []);

  // 左键按下开始拖拽
  const handleStagePointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button, a, input, [role="button"]')) {
      return;
    }

    isDraggingRef.current = true;
    hasDraggedRef.current = false;
    dragStartRef.current = { x: e.clientX, y: e.clientY, time: Date.now() };
    posStartRef.current = { ...positionRef.current };
    setIsDragging(true);
  };

  // 全局监听拖拽与松开
  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => {
      if (!isDraggingRef.current) return;

      const deltaX = e.clientX - dragStartRef.current.x;
      const deltaY = e.clientY - dragStartRef.current.y;

      if (Math.abs(deltaX) > 3 || Math.abs(deltaY) > 3) {
        hasDraggedRef.current = true;
      }

      if (scaleRef.current > 1) {
        setPosition({
          x: posStartRef.current.x + deltaX,
          y: posStartRef.current.y + deltaY,
        });
      } else if (Math.abs(deltaX) >= Math.abs(deltaY)) {
        setSwipeOffset({ x: deltaX, y: 0 });
      } else if (deltaY > 0) {
        setSwipeOffset({ x: 0, y: deltaY });
      }
    };

    const handlePointerUp = (e: PointerEvent) => {
      if (!isDraggingRef.current) return;
      isDraggingRef.current = false;
      setIsDragging(false);

      const deltaX = e.clientX - dragStartRef.current.x;
      const deltaY = e.clientY - dragStartRef.current.y;
      const deltaTime = Date.now() - dragStartRef.current.time;
      const velocityX = deltaX / (deltaTime || 1);
      const velocityY = deltaY / (deltaTime || 1);

      if (scaleRef.current <= 1 && hasDraggedRef.current) {
        if (deltaX < -70 || (deltaX < -30 && velocityX < -0.35)) {
          if (currentIndex < items.length - 1) {
            handleNext();
          }
        } else if (deltaX > 70 || (deltaX > 30 && velocityX > 0.35)) {
          if (currentIndex > 0) {
            handlePrevious();
          }
        } else if (deltaY > 100 || (deltaY > 50 && velocityY > 0.4)) {
          handleRequestCloseRef.current();
        }
        setSwipeOffset({ x: 0, y: 0 });
      }

      if (hasDraggedRef.current) {
        setTimeout(() => {
          hasDraggedRef.current = false;
        }, 80);
      }
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);

    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [currentIndex, items.length, handleNext, handlePrevious]);

  // 双击缩放 / 还原
  const handleDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (scale > 1) {
      handleResetZoom();
    } else {
      const img = imageRef.current;
      if (!img) return;
      const imgRect = img.getBoundingClientRect();
      const imgCenterX = imgRect.left + imgRect.width / 2;
      const imgCenterY = imgRect.top + imgRect.height / 2;
      const mouseOffsetX = e.clientX - imgCenterX;
      const mouseOffsetY = e.clientY - imgCenterY;

      const targetScale = 2.5;
      const nextX = mouseOffsetX * (1 - targetScale);
      const nextY = mouseOffsetY * (1 - targetScale);

      scaleRef.current = targetScale;
      positionRef.current = { x: nextX, y: nextY };
      setScale(targetScale);
      setPosition({ x: nextX, y: nextY });
    }
  };

  // 键盘快捷键监听
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (scale > 1) {
          handleResetZoom();
        } else if (drawerOpen && window.innerWidth < 768) {
          setDrawerOpen(false);
        } else {
          handleRequestCloseRef.current();
        }
      } else if (e.key === 'ArrowLeft') {
        if (scale <= 1) handlePrevious();
      } else if (e.key === 'ArrowRight') {
        if (scale <= 1) handleNext();
      } else if (e.key === '0') {
        handleResetZoom();
      } else if (e.key === '+' || e.key === '=') {
        handleZoomIn();
      } else if (e.key === '-' || e.key === '_') {
        handleZoomOut();
      } else if (e.key === 'i' || e.key === 'I') {
        setDrawerOpen((prev) => !prev);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handlePrevious, handleNext, drawerOpen, scale, handleResetZoom, handleZoomIn, handleZoomOut]);

  if (!currentItem) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex h-full w-full overflow-hidden bg-[#1c1c1e] select-none transition-opacity duration-220"
      style={{
        opacity: transitionPhase === 'closing' ? 0 : 1,
      }}
    >
      {/* 双缓冲低频流光背景（对齐 Afilmory Thumbhash 全幅铺底 + 柔和暗角压制） */}
      <div
        className="pointer-events-none absolute inset-0 z-0 overflow-hidden select-none bg-[#1c1c1e] transition-opacity duration-260"
        style={{
          opacity: transitionPhase === 'closing' ? 0 : 1,
          contain: 'strict',
        }}
      >
        {bufferA && (
          <div
            className="absolute inset-0 transition-opacity duration-700 ease-in-out will-change-[opacity]"
            style={{ opacity: activeBuffer === 'A' ? 1 : 0 }}
          >
            <img
              src={bufferA}
              alt=""
              className={
                bufferA.startsWith('data:')
                  ? 'h-full w-full scale-110 blur-xl brightness-[0.86] saturate-[1.08] transform-gpu'
                  : 'h-full w-full object-cover scale-125 blur-3xl brightness-[0.68] saturate-110 transform-gpu'
              }
            />
          </div>
        )}

        {bufferB && (
          <div
            className="absolute inset-0 transition-opacity duration-700 ease-in-out will-change-[opacity]"
            style={{ opacity: activeBuffer === 'B' ? 1 : 0 }}
          >
            <img
              src={bufferB}
              alt=""
              className={
                bufferB.startsWith('data:')
                  ? 'h-full w-full scale-110 blur-xl brightness-[0.86] saturate-[1.08] transform-gpu'
                  : 'h-full w-full object-cover scale-125 blur-3xl brightness-[0.68] saturate-110 transform-gpu'
              }
            />
          </div>
        )}

        {/* 柔和径向暗角，收敛边缘高光，让中间照片成为视觉唯一光源 */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              'radial-gradient(ellipse at center, rgba(12, 12, 14, 0.08) 0%, rgba(12, 12, 14, 0.34) 100%)',
          }}
        />
      </div>

      {/* 主展示区与大图舞台 */}
      <div className="relative z-10 flex flex-1 flex-col h-full w-full min-h-0 min-w-0 overflow-hidden transition-[padding] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]">
        {/* 右上角浮动控制栏（对齐 Afilmory 极简 ActionButton 质感） */}
        <div
          className="absolute top-4 right-4 z-40 flex items-center gap-2 pointer-events-auto transition-all duration-200"
          style={{
            opacity: transitionPhase === 'open' ? 1 : 0,
            transform: transitionPhase === 'open' ? 'translateY(0)' : 'translateY(-10px)',
          }}
        >
          <div className="flex h-8 items-center px-3 rounded-full bg-black/35 backdrop-blur-2xl border border-white/10 text-[11px] font-mono text-white/80 tabular-nums">
            {currentIndex + 1} / {items.length}
          </div>

          <div className="hidden sm:flex items-center rounded-full bg-black/35 backdrop-blur-2xl border border-white/10 p-0.5">
            <button
              type="button"
              onClick={handleZoomOut}
              disabled={scale <= 1}
              title="缩小 (-)"
              className="flex size-7 items-center justify-center rounded-full text-white/75 transition-colors duration-200 hover:bg-white/10 hover:text-white disabled:opacity-30 disabled:hover:bg-transparent"
            >
              <ZoomOut className="size-3.5" strokeWidth={1.5} />
            </button>
            <button
              type="button"
              onClick={handleResetZoom}
              title="重置缩放 (0)"
              className="px-1.5 text-[11px] font-mono text-white/80 hover:text-white transition-colors tabular-nums"
            >
              {Math.round(scale * 100)}%
            </button>
            <button
              type="button"
              onClick={handleZoomIn}
              disabled={scale >= 6}
              title="放大 (+)"
              className="flex size-7 items-center justify-center rounded-full text-white/75 transition-colors duration-200 hover:bg-white/10 hover:text-white disabled:opacity-30 disabled:hover:bg-transparent"
            >
              <ZoomIn className="size-3.5" strokeWidth={1.5} />
            </button>
          </div>

          <button
            type="button"
            onClick={() => setDrawerOpen((prev) => !prev)}
            title={drawerOpen ? '收起详情 (I)' : '查看详情 (I)'}
            aria-label={drawerOpen ? '收起详情' : '查看详情'}
            className={`flex size-8 items-center justify-center rounded-full border backdrop-blur-2xl transition-colors duration-200 ${
              drawerOpen
                ? 'md:hidden border-white/20 bg-white/15 text-white'
                : 'border-white/10 bg-black/35 text-white/80 hover:border-white/15 hover:bg-black/55 hover:text-white'
            }`}
          >
            <PanelRight className="size-4" strokeWidth={1.5} />
          </button>

          <button
            type="button"
            onClick={() => window.open(currentItem.url, '_blank')}
            title="在新标签页打开原图"
            aria-label="在新标签页打开原图"
            className="flex size-8 items-center justify-center rounded-full border border-white/10 bg-black/35 text-white/80 backdrop-blur-2xl transition-colors duration-200 hover:border-white/15 hover:bg-black/55 hover:text-white"
          >
            <ExternalLink className="size-3.5" strokeWidth={1.5} />
          </button>

          <button
            type="button"
            onClick={handleRequestClose}
            title="关闭 (Esc)"
            aria-label="关闭"
            className="flex size-8 items-center justify-center rounded-full border border-white/10 bg-black/35 text-white/80 backdrop-blur-2xl transition-colors duration-200 hover:border-white/15 hover:bg-black/55 hover:text-white"
          >
            <X className="size-4" strokeWidth={1.5} />
          </button>
        </div>

        {/* 中间大图舞台 */}
        <div
          ref={stageRef}
          onPointerDown={handleStagePointerDown}
          className={`group/photo-viewer relative z-10 flex flex-1 min-h-0 min-w-0 w-full items-center justify-center p-0 overflow-hidden select-none ${
            isDragging
              ? 'cursor-grabbing'
              : scale > 1
              ? 'cursor-grab'
              : 'cursor-grab sm:cursor-default'
          }`}
          onClick={() => {
            if (hasDraggedRef.current) return;
            if (scale > 1) {
              handleResetZoom();
            } else if (drawerOpen && window.innerWidth < 768) {
              setDrawerOpen(false);
            }
          }}
        >
          {currentIndex > 0 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handlePrevious();
              }}
              title="上一张 (←)"
              aria-label="上一张"
              className="absolute left-3 sm:left-4 top-1/2 -translate-y-1/2 z-30 flex size-8 sm:size-9 items-center justify-center rounded-full border border-white/10 bg-black/35 text-white/85 backdrop-blur-2xl transition-all duration-200 hover:border-white/15 hover:bg-black/55 hover:text-white sm:opacity-0 sm:group-hover/photo-viewer:opacity-100 focus-visible:opacity-100"
            >
              <ChevronLeft className="size-5" strokeWidth={1.5} />
            </button>
          )}

          {/* 水平滑动主导轨 */}
          <div
            className="relative flex h-full w-full items-center transform-gpu"
            style={{
              width: '100%',
              height: '100%',
              transform: `translate3d(calc(-${currentIndex * 100}% + ${scale === 1 ? swipeOffset.x : 0}px), ${scale === 1 ? swipeOffset.y : 0}px, 0)`,
              transition:
                isDragging || isWheelZooming
                  ? 'none'
                  : 'transform 300ms cubic-bezier(0.16, 1, 0.3, 1)',
            }}
          >
            {(() => {
              // O(1) 滑动窗口：仅挂载当前 ±2 张（最多 5 个 DOM 节点），彻底避免大列表全量 Diff
              const startIdx = Math.max(0, currentIndex - 2);
              const endIdx = Math.min(items.length - 1, currentIndex + 2);
              const windowSlides: React.ReactNode[] = [];

              for (let idx = startIdx; idx <= endIdx; idx++) {
                const item = items[idx];
                const isCurrent = idx === currentIndex;

                windowSlides.push(
                  <div
                    key={item.id}
                    style={{
                      position: 'absolute',
                      left: `${idx * 100}%`,
                      top: 0,
                      width: '100%',
                      height: '100%',
                    }}
                    className="flex h-full w-full items-center justify-center p-0 overflow-hidden"
                  >
                    <LightboxSlideImage
                      item={item}
                      isCurrent={isCurrent}
                      loadingIndicatorRef={loadingIndicatorRef}
                      onHighResReady={handleHighResReady}
                      onCurrentHighResLoaded={isCurrent ? handleCurrentHighResLoaded : undefined}
                      frameRef={isCurrent ? imageRef : undefined}
                      onDoubleClick={isCurrent ? handleDoubleClick : undefined}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (hasDraggedRef.current) return;
                      }}
                      style={
                        isCurrent
                          ? {
                              transform:
                                scale > 1
                                  ? `translate3d(${position.x}px, ${position.y}px, 0px) scale(${scale})`
                                  : transitionPhase !== 'open'
                                  ? motionTransform
                                  : undefined,
                              transition:
                                scale > 1
                                  ? isDragging || isWheelZooming
                                    ? 'none'
                                    : 'transform 180ms ease-out'
                                  : transitionPhase !== 'open'
                                  ? motionTransition
                                  : undefined,
                              transformOrigin: 'center center',
                              borderRadius:
                                transitionPhase !== 'open' ? `${motionBorderRadius}px` : undefined,
                              opacity:
                                transitionPhase !== 'open'
                                  ? motionOpacity
                                  : scale === 1
                                  ? 1 - Math.min(Math.abs(swipeOffset.y) / 450, 0.5)
                                  : 1,
                            }
                          : undefined
                      }
                    />
                  </div>
                );
              }

              return windowSlides;
            })()}
          </div>

          {currentIndex < items.length - 1 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handleNext();
              }}
              title="下一张 (→)"
              aria-label="下一张"
              className="absolute right-3 sm:right-4 top-1/2 -translate-y-1/2 z-30 flex size-8 sm:size-9 items-center justify-center rounded-full border border-white/10 bg-black/35 text-white/85 backdrop-blur-2xl transition-all duration-200 hover:border-white/15 hover:bg-black/55 hover:text-white sm:opacity-0 sm:group-hover/photo-viewer:opacity-100 focus-visible:opacity-100"
            >
              <ChevronRight className="size-5" strokeWidth={1.5} />
            </button>
          )}

          {/* 右下角流式加载进度指示器 */}
          <LoadingIndicator ref={loadingIndicatorRef} />

          {/* 底部悬浮快捷复位徽标 */}
          {scale > 1 && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="absolute bottom-4 z-30 flex items-center gap-1.5 rounded-full border border-white/15 bg-black/60 px-3 py-1 text-xs text-white/90 backdrop-blur-md shadow-2xl animate-in fade-in slide-in-from-bottom-2 duration-150"
            >
              <span className="font-mono text-[11px]">{Math.round(scale * 100)}%</span>
              <span className="text-white/30">·</span>
              <button
                type="button"
                onClick={handleResetZoom}
                className="flex items-center gap-1 text-[11px] text-white/70 hover:text-white transition-colors"
                title="重置缩放 (双击或按 0)"
              >
                <RotateCcw className="size-3" />
                <span>复位</span>
              </button>
            </div>
          )}
        </div>

        {/* 底部缩略图导轨 */}
        <div
          className="w-full shrink-0 transition-all duration-200"
          style={{
            opacity: transitionPhase === 'open' ? 1 : 0,
            transform: transitionPhase === 'open' ? 'translateY(0)' : 'translateY(16px)',
          }}
        >
          <ThumbnailStrip
            items={items}
            currentIndex={currentIndex}
            onSelectIndex={onIndexChange}
            hasMore={hasMore}
            loadingMore={loadingMore}
            onLoadMore={onLoadMore}
            accentRgb={accentRgb}
            accentHex={accentHex}
          />
        </div>
      </div>

      {/* 右侧元数据抽屉 */}
      <DetailDrawer
        item={currentItem}
        isOpen={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        accentRgb={accentRgb}
        accentHex={accentHex}
      />
    </div>
  );
};
