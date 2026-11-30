import { useState, useEffect, useCallback, useRef } from 'react';
import { apiClient } from '@/api/client';
import { getServerStatus } from '@/lib/storage';
import { ensureThumbnailAutoDetected, subscribeThumbnailSettings } from '@/lib/thumbnail';
import { DirectoryNode, GalleryMode, ImageItem, NO_FOLDER_DIR } from '@/types';
import { Header } from '@/components/layout/Header';
import { MasonryGrid } from '@/components/gallery/MasonryGrid';
import { LightboxModal } from '@/components/lightbox/LightboxModal';
import { SettingsModal } from '@/components/ui/SettingsModal';
import { LockScreen } from '@/components/ui/LockScreen';
import { AlertCircle, Settings as SettingsIcon, ShieldAlert } from 'lucide-react';

import { BackdropResult } from '@/lib/color';

// 辅助探测当前 URL 是否处于专属游客路径或参数
function detectIsVisitorRoute(): boolean {
  if (typeof window === 'undefined') return false;
  const path = window.location.pathname.toLowerCase().replace(/\/+$/, '');
  const hash = window.location.hash.toLowerCase();
  const search = window.location.search.toLowerCase();
  return (
    path.endsWith('/public') ||
    hash.includes('/public') ||
    search.includes('mode=public') ||
    search.includes('public=1')
  );
}

export default function App() {
  // 检查是否在专属游客路径 (/public)，并动态监听浏览器历史与 Hash 变更
  const [isVisitorRoute, setIsVisitorRoute] = useState<boolean>(detectIsVisitorRoute);

  useEffect(() => {
    const handleLocationChange = () => {
      setIsVisitorRoute(detectIsVisitorRoute());
    };

    window.addEventListener('popstate', handleLocationChange);
    window.addEventListener('hashchange', handleLocationChange);
    return () => {
      window.removeEventListener('popstate', handleLocationChange);
      window.removeEventListener('hashchange', handleLocationChange);
    };
  }, []);

  // 管理会话解锁状态（初始化通过服务端 HttpOnly Cookie 异步探测）
  const [isUnlocked, setIsUnlocked] = useState<boolean>(false);
  const [isCheckingAuth, setIsCheckingAuth] = useState<boolean>(true);
  const [unlockModalOpen, setUnlockModalOpen] = useState<boolean>(false);

  // 决定当前生效的画廊模式：
  // 访问专属公开路径 (/public) 时强制为真实访客模式，确保所见即访客所得，绝不泄露管理相册；
  // 访问主站时，校验管理凭证（已解锁为 admin，未解锁由锁屏门禁阻断）。
  const mode: GalleryMode = isVisitorRoute ? 'visitor' : (isUnlocked ? 'admin' : 'visitor');

  const [items, setItems] = useState<ImageItem[]>([]);
  const [directories, setDirectories] = useState<string[]>([]);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [hasMore, setHasMore] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // 筛选状态
  const [currentDir, setCurrentDir] = useState<string>('');
  const [search, setSearch] = useState<string>('');
  const [recursive, setRecursive] = useState<boolean>(true);
  const [viewMode, setViewMode] = useState<'masonry' | 'list'>('masonry');

  // 弹窗与查看器
  const [activePhotoIndex, setActivePhotoIndex] = useState<number | null>(null);
  const [transitionOriginRect, setTransitionOriginRect] = useState<DOMRect | null>(null);
  const [transitionMetrics, setTransitionMetrics] = useState<{ naturalWidth: number; naturalHeight: number } | null>(null);
  const [initialBackdrop, setInitialBackdrop] = useState<BackdropResult | null>(null);
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);

  // 单页分页批次：100 张；后台静默预拉取最多 10 页（超出部分触底按需加载，防止大库击穿 BFF）
  const PAGE_SIZE = 100;
  const MAX_BACKGROUND_PAGES = 10;

  // 后台自驱动数据汇流控制器（Afilmory 级无感长卷核心）
  const ingestionAbortRef = useRef<AbortController | null>(null);
  const isBackgroundIngestingRef = useRef<boolean>(false);

  useEffect(() => {
    return () => {
      ingestionAbortRef.current?.abort();
    };
  }, []);

  // 初始化：向服务端发起安全会话探测并同步图床真实基地址
  useEffect(() => {
    let mounted = true;
    getServerStatus().then((status) => {
      if (!mounted) return;
      if (status.apiBase) {
        apiClient.setServerApiBase(status.apiBase);
        setItems((prev) => (prev.length > 0 ? apiClient.applyThumbnailSettings(prev) : prev));
      }
      setIsUnlocked(status.authenticated);
      setIsCheckingAuth(false);
    });
    return () => {
      mounted = false;
    };
  }, []);

  // 监听缩略图配置变更，即时同步已加载图片列表的 thumbnailUrl
  useEffect(() => {
    return subscribeThumbnailSettings(() => {
      setItems((prev) => (prev.length > 0 ? apiClient.applyThumbnailSettings(prev) : prev));
    });
  }, []);

  // 后台自驱动静默全量汇流管道（首屏秒开后，自动连续拉齐当前目录下所有照片元数据，彻底杜绝翻页停顿与割裂感）
  const startBackgroundIngestion = useCallback(
    async (
      initialOffset: number,
      targetDir: string,
      targetSearch: string,
      targetRecursive: boolean,
      signal: AbortSignal
    ) => {
      let offset = initialOffset;
      let pagesFetched = 0;
      isBackgroundIngestingRef.current = true;

      try {
        while (!signal.aborted && pagesFetched < MAX_BACKGROUND_PAGES) {
          try {
            const isNoFolder = targetDir === NO_FOLDER_DIR;
            const queryDir = isNoFolder ? '' : targetDir;
            const queryRecursive = isNoFolder ? false : targetRecursive;

            const res = await apiClient.fetchImages({
              start: offset,
              count: PAGE_SIZE,
              filters: {
                dir: queryDir,
                search: targetSearch.trim(),
                recursive: queryRecursive,
              },
              mode,
              signal,
            });

            if (signal.aborted) break;

            pagesFetched += 1;

            let fetchedItems = res.items;
            if (isNoFolder) {
              fetchedItems = fetchedItems.filter(
                (item) => !item.directory || item.directory === '' || item.directory === '/'
              );
            }

            if (res.items.length === 0) break;

            if (fetchedItems.length > 0) {
              setItems((prev) => {
                const existing = new Set(prev.map((i) => i.id));
                const fresh = fetchedItems.filter((i) => !existing.has(i.id));
                return fresh.length > 0 ? [...prev, ...fresh] : prev;
              });
            }

            setTotalCount(res.totalCount);
            setHasMore(res.hasMore);
            offset += res.items.length;

            if (!res.hasMore) {
              break;
            }

            // 保持极小安全间隔（60ms），平滑吞吐，避免瞬时占满单域名网络管道
            await new Promise((resolve) => setTimeout(resolve, 60));
          } catch {
            // 静默吞吐中断（如切换目录或网络抖动），退出管道，由前台安全保底
            break;
          }
        }
      } finally {
        isBackgroundIngestingRef.current = false;
      }
    },
    [mode]
  );

  // 加载图片数据
  const loadImages = useCallback(
    async (isInitial = true, offset = 0, targetDir = currentDir) => {
      let currentSignal: AbortSignal | null = null;

      if (isInitial) {
        if (ingestionAbortRef.current) {
          ingestionAbortRef.current.abort();
        }
        const controller = new AbortController();
        ingestionAbortRef.current = controller;
        currentSignal = controller.signal;

        setLoading(true);
        setError(null);
      } else {
        setLoadingMore(true);
      }

      try {
        const isNoFolder = targetDir === NO_FOLDER_DIR;
        const queryDir = isNoFolder ? '' : targetDir;
        const queryRecursive = isNoFolder ? false : recursive;

        const res = await apiClient.fetchImages({
          start: offset,
          count: PAGE_SIZE,
          filters: {
            dir: queryDir,
            search: search.trim(),
            recursive: queryRecursive,
          },
          mode,
          signal: currentSignal ?? undefined,
        });

        if (currentSignal?.aborted) return;

        let fetchedItems = res.items;
        if (isNoFolder) {
          // 额外保底：仅保留根目录下直属未归类（无文件夹）的图片
          fetchedItems = fetchedItems.filter(
            (item) => !item.directory || item.directory === '' || item.directory === '/'
          );
        }

        if (isInitial) {
          const upstreamBase = apiClient.getUpstreamBaseUrl();
          const probeCandidates = fetchedItems.length > 0 ? fetchedItems : res.items;
          if (upstreamBase && probeCandidates.length > 0) {
            await ensureThumbnailAutoDetected(upstreamBase, probeCandidates);
            if (currentSignal?.aborted) return;
            fetchedItems = apiClient.applyThumbnailSettings(fetchedItems);
          }
          setItems(fetchedItems);
        } else {
          setItems((prev) => {
            const existing = new Set(prev.map((i) => i.id));
            const fresh = fetchedItems.filter((i) => !existing.has(i.id));
            return fresh.length > 0 ? [...prev, ...fresh] : prev;
          });
        }

        // 维护增量全集目录列表，确保进入具体文件夹后顶部下拉框中的其他文件夹绝不丢失
        setDirectories((prev) => {
          const set = new Set(prev);
          (res.directories || []).forEach((d) => set.add(d.endsWith('/') ? d : `${d}/`));
          if (res.allowedDirs) {
            res.allowedDirs.forEach((d) => {
              if (d !== '*' && d !== '') {
                set.add(d.endsWith('/') ? d : `${d}/`);
              }
            });
          }
          if (targetDir && targetDir !== NO_FOLDER_DIR) {
            set.add(targetDir.endsWith('/') ? targetDir : `${targetDir}/`);
          }
          return Array.from(set).sort();
        });

        setTotalCount(res.totalCount);
        setHasMore(res.hasMore);

        // 首屏秒出后，自启动后台静默汇流管道：在用户刚浏览前几张时，后台自动把全集照片元数据拉齐
        if (isInitial && res.hasMore && currentSignal) {
          startBackgroundIngestion(
            res.items.length,
            targetDir,
            search,
            recursive,
            currentSignal
          );
        }

        // 访客模式白名单目录自动容错：
        // 若请求根目录时为空且后端限定了开放子目录，自动平滑切入首个可用开放目录
        if (
          mode === 'visitor' &&
          targetDir === '' &&
          res.items.length === 0 &&
          res.allowedDirs &&
          res.allowedDirs.length > 0 &&
          res.allowedDirs[0] !== '*' &&
          res.allowedDirs[0] !== ''
        ) {
          const firstAllowed = res.allowedDirs[0].endsWith('/')
            ? res.allowedDirs[0]
            : `${res.allowedDirs[0]}/`;
          setCurrentDir(firstAllowed);
        }
      } catch (err: any) {
        if (err?.name === 'AbortError' || currentSignal?.aborted) {
          return;
        }
        console.error('加载画廊失败:', err);

        // 401 会话失效：重新拉起锁屏门禁
        if (err.code === 'UNAUTHORIZED') {
          setIsUnlocked(false);
          setError('会话已过期，请重新解锁');
          return;
        }

        // 访客模式下目录权限 403 容错
        if (err.code === 'DIRECTORY_NOT_ALLOWED' && mode === 'visitor') {
          if (targetDir !== '') {
            setError('当前目录未公开');
          } else {
            setError('根目录未公开');
          }
        } else if (err.code === 'PUBLIC_BROWSE_DISABLED' && mode === 'visitor') {
          setError('公开浏览未开启');
        } else {
          setError(err?.message || '加载失败');
        }
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [currentDir, search, recursive, mode, startBackgroundIngestion]
  );

  // 管理员解锁后预取目录树
  useEffect(() => {
    if (isUnlocked && mode === 'admin') {
      apiClient
        .fetchDirectoryTree()
        .then((tree) => {
          if (Array.isArray(tree) && tree.length > 0) {
            const extractPaths = (nodes: DirectoryNode[]): string[] => {
              let paths: string[] = [];
              for (const node of nodes) {
                if (node.path) paths.push(node.path.endsWith('/') ? node.path : `${node.path}/`);
                if (node.children && node.children.length > 0) {
                  paths = paths.concat(extractPaths(node.children));
                }
              }
              return paths;
            };
            const treePaths = extractPaths(tree);
            if (treePaths.length > 0) {
              setDirectories((prev) => Array.from(new Set([...prev, ...treePaths])).sort());
            }
          }
        })
        .catch(() => {
          // 降级使用相册列表返回的 directories 增量维护
        });
    }
  }, [isUnlocked, mode]);

  // 当目录、搜索、递归或权限模式变动时重新拉取
  useEffect(() => {
    // 探测进行中或私密主站尚未解锁时，不拉取数据
    if (isCheckingAuth || (!isVisitorRoute && !isUnlocked)) {
      return;
    }
    loadImages(true, 0);
  }, [loadImages, isCheckingAuth, isVisitorRoute, isUnlocked]);

  // 加载更多（触底或灯箱/底栏临近末尾时自动无限滚动）
  const handleLoadMore = useCallback(() => {
    if (!loading && !loadingMore && hasMore && !isBackgroundIngestingRef.current) {
      loadImages(false, items.length);
    }
  }, [loading, loadingMore, hasMore, loadImages, items.length]);

  // 解锁回调：同步已认证状态下的服务端 apiBase，再切入主站管理态
  const handleUnlock = async () => {
    const status = await getServerStatus();
    if (status.apiBase) {
      apiClient.setServerApiBase(status.apiBase);
    }
    setIsUnlocked(true);
    setUnlockModalOpen(false);
    // 若在 /public 路径下完成解锁，平滑切入主站管理态
    if (isVisitorRoute && typeof window !== 'undefined') {
      window.history.pushState({}, '', '/');
      setIsVisitorRoute(false);
    }
  };

  // 触发解锁（已登录时从 /public 直接切回主站，未登录时拉起密码弹窗）
  const handleOpenUnlock = useCallback(() => {
    if (isUnlocked) {
      if (typeof window !== 'undefined') {
        window.history.pushState({}, '', '/');
        setIsVisitorRoute(false);
      }
    } else {
      setUnlockModalOpen(true);
    }
  }, [isUnlocked]);

  // 锁定退出回调
  const handleLockSession = useCallback(() => {
    setIsUnlocked(false);
    setSettingsOpen(false);
    setItems([]);
  }, []);

  const itemsRef = useRef<ImageItem[]>(items);
  itemsRef.current = items;

  const handleRefresh = useCallback(() => {
    loadImages(true, 0);
  }, [loadImages]);

  const handleOpenSettings = useCallback(() => {
    setSettingsOpen(true);
  }, []);

  const handlePreview = useCallback(
    (
      item: ImageItem,
      sourceRect?: DOMRect,
      metrics?: { naturalWidth: number; naturalHeight: number },
      backdrop?: BackdropResult | null
    ) => {
      const index = itemsRef.current.findIndex((i) => i.id === item.id);
      setActivePhotoIndex(index !== -1 ? index : 0);
      setTransitionOriginRect(sourceRect || null);
      setTransitionMetrics(metrics || null);
      setInitialBackdrop(backdrop || null);
    },
    []
  );

  const handleCloseLightbox = useCallback(() => {
    setActivePhotoIndex(null);
    setTransitionOriginRect(null);
    setTransitionMetrics(null);
    setInitialBackdrop(null);
  }, []);

  const handleLightboxIndexChange = useCallback((newIndex: number) => {
    setActivePhotoIndex(newIndex);
  }, []);

  // 0. 初始化探测会话时的极简暗黑占位屏（防白闪烁）
  if (isCheckingAuth) {
    return <div className="min-h-screen bg-[#09090b]" />;
  }

  // 1. 若访问主站且尚未解锁：方案 B 呈现全屏私密锁屏门禁（完全不暴露游客入口）
  if (!isVisitorRoute && !isUnlocked) {
    return <LockScreen onUnlock={handleUnlock} />;
  }

  return (
    <div className="min-h-screen bg-[#09090b] text-[#f4f4f5]">
      {/* 沉浸式固定顶栏 */}
      <Header
        currentDir={currentDir}
        directories={directories}
        totalCount={totalCount}
        loading={loading}
        search={search}
        recursive={recursive}
        viewMode={viewMode}
        mode={mode}
        onSelectDir={setCurrentDir}
        onToggleRecursive={setRecursive}
        onViewModeChange={setViewMode}
        onSearchChange={setSearch}
        onRefresh={handleRefresh}
        onOpenSettings={handleOpenSettings}
        onOpenUnlock={handleOpenUnlock}
      />

      {/* 主体画廊（满幅全屏，四周严格 4px 对称等距） */}
      <main className="w-full p-[4px]">
        {/* 错误提示 */}
        {error && (
          <div className="mt-13 mb-2 mx-1 flex items-center justify-between rounded-xl border border-red-500/20 bg-red-950/30 p-3 text-xs text-red-200 backdrop-blur-md">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 text-red-400 shrink-0" />
              <span>{error}</span>
            </div>
            {mode === 'admin' ? (
              <button
                onClick={() => setSettingsOpen(true)}
                className="flex items-center gap-1 underline underline-offset-2 hover:text-white"
              >
                <SettingsIcon className="h-3 w-3" />
                <span>检查连接设置</span>
              </button>
            ) : (
              <button
                onClick={() => setUnlockModalOpen(true)}
                className="flex items-center gap-1 underline underline-offset-2 hover:text-white"
              >
                <ShieldAlert className="h-3 w-3" />
                <span>管理员解锁</span>
              </button>
            )}
          </div>
        )}

        {/* 紧密 4px 瀑布流画卷 / 紧凑列表视图 */}
        <MasonryGrid
          items={items}
          viewMode={viewMode}
          loading={loading}
          loadingMore={loadingMore}
          hasMore={hasMore}
          onLoadMore={handleLoadMore}
          onPreview={handlePreview}
        />
      </main>

      {/* 沉浸式大图全屏查看器（支持 Shared Element 飞入与缩回动效） */}
      <LightboxModal
        items={items}
        currentIndex={activePhotoIndex ?? 0}
        isOpen={activePhotoIndex !== null}
        hasMore={hasMore}
        loadingMore={loadingMore}
        onLoadMore={handleLoadMore}
        originRect={transitionOriginRect}
        originMetrics={transitionMetrics}
        initialBackdrop={initialBackdrop}
        onClose={handleCloseLightbox}
        onIndexChange={handleLightboxIndexChange}
      />

      {/* 管理设置弹窗 */}
      <SettingsModal
        isOpen={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onLockSession={handleLockSession}
        onSave={() => {
          loadImages(true, 0);
        }}
      />

      {/* 游客路径下的管理员解锁弹窗 */}
      {unlockModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-black/70 backdrop-blur-md"
            onClick={() => setUnlockModalOpen(false)}
          />
          <div className="relative z-10 w-full max-w-sm">
            <LockScreen onUnlock={handleUnlock} />
          </div>
        </div>
      )}
    </div>
  );
}
