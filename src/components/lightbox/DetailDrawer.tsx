import React, { memo, useMemo, useState } from 'react';
import { ImageItem } from '@/types';
import { formatFileSize, copyToClipboard } from '@/lib/utils';
import {
  PanelRightClose,
  Copy,
  Check,
  Tag,
  Info,
  ExternalLink,
  Download,
  Layers,
  Link2,
} from 'lucide-react';

interface DetailDrawerProps {
  item: ImageItem;
  isOpen: boolean;
  onClose: () => void;
  accentRgb?: string;
  accentHex?: string;
}

export const DetailDrawer: React.FC<DetailDrawerProps> = memo(({
  item,
  isOpen,
  onClose,
  accentRgb = '120, 120, 128',
}) => {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // 快捷复制处理
  const handleCopy = async (text: string, key: string) => {
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 2000);
    }
  };

  // 仅在抽屉展开时计算耗时的日期本地化与公约数，收起状态切图零开销
  const meta = useMemo(() => {
    if (!isOpen) return null;
    const formatExt = (item.fileType?.split('/')[1] || item.fileName.split('.').pop() || 'JPEG').toUpperCase();
    const fullDate = item.timestamp ? new Date(item.timestamp).toLocaleString('zh-CN', { hour12: false }) : '未知';
    const megaPixels = item.width && item.height ? `${((item.width * item.height) / 1000000).toFixed(1)} MP` : null;

    let aspectRatioStr: string | null = null;
    if (item.width && item.height) {
      const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
      const divisor = gcd(item.width, item.height);
      const aspectW = item.width / divisor;
      const aspectH = item.height / divisor;
      aspectRatioStr = aspectW <= 21 && aspectH <= 21 ? `${aspectW}:${aspectH}` : `${(item.width / item.height).toFixed(2)}:1`;
    }

    const fullUrl = item.url;
    return {
      formatExt,
      fullDate,
      megaPixels,
      aspectRatioStr,
      fullUrl,
      markdownLink: `![${item.fileName}](${fullUrl})`,
      htmlLink: `<img src="${fullUrl}" alt="${item.fileName}" />`,
      bbcodeLink: `[img]${fullUrl}[/img]`,
    };
  }, [isOpen, item]);

  const formatExt = meta?.formatExt || '';
  const fullDate = meta?.fullDate || '';
  const megaPixels = meta?.megaPixels || null;
  const aspectRatioStr = meta?.aspectRatioStr || null;
  const fullUrl = meta?.fullUrl || item.url;
  const markdownLink = meta?.markdownLink || '';
  const htmlLink = meta?.htmlLink || '';
  const bbcodeLink = meta?.bbcodeLink || '';

  return (
    <>
      {/* 小屏遮罩层：点击半透明暗黑背景直接收起 */}
      <div
        className={`fixed inset-0 z-40 bg-black/50 backdrop-blur-xs transition-opacity duration-300 md:hidden ${
          isOpen ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
        onClick={onClose}
      />

      {/* 统一黑曜石毛玻璃全高侧边栏 */}
      <aside
        style={{
          boxShadow:
            '-16px 0 48px rgba(0, 0, 0, 0.65), inset 1px 0 0 rgba(255, 255, 255, 0.08)',
        }}
        className={`
          fixed md:relative z-50 flex flex-col text-[#f4f4f5] select-text
          inset-y-0 right-0 h-full h-screen max-h-screen shrink-0
          border-l border-white/12
          transition-all duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]
          ${
            isOpen
              ? 'translate-x-0 w-84 min-w-[21rem] max-w-[88vw] md:max-w-none opacity-100'
              : 'translate-x-full md:translate-x-0 md:w-0 md:min-w-0 opacity-0 md:border-l-0 overflow-hidden pointer-events-none'
          }
        `}
      >
        {/* 独立毛玻璃背景层：与 SettingsModal 保持一致的沉稳黑曜石基底 */}
        {isOpen && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 backdrop-blur-2xl"
            style={{
              backgroundImage:
                'linear-gradient(155deg, rgba(24, 24, 29, 0.88) 0%, rgba(12, 12, 16, 0.94) 100%)',
            }}
          />
        )}

        {/* 内部固定宽度包装层（收起时不渲染内部重型 DOM） */}
        {isOpen && meta && (
        <div className="relative z-10 flex flex-col h-full w-full min-w-[21rem] overflow-hidden">
          {/* 低饱和主题高光层（克制渲染，不掩盖文字对比度） */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 z-0"
            style={{
              background: `linear-gradient(135deg, rgba(255, 255, 255, 0.06) 0%, rgba(${accentRgb}, 0.06) 32%, transparent 70%)`,
            }}
          />

          {/* 柔和环境光晕 */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -top-20 -right-20 size-56 rounded-full blur-3xl opacity-[0.14] transition-colors duration-700 ease-out"
            style={{
              background: `radial-gradient(circle, rgb(${accentRgb}) 0%, transparent 70%)`,
            }}
          />

          {/* 顶部标题与控制栏（与设置弹窗对齐） */}
          <div className="relative z-10 flex h-14 shrink-0 items-center justify-between border-b border-white/10 px-5 select-none">
            <div className="flex items-center gap-2.5">
              <span
                className="size-2 rounded-full transition-colors duration-500"
                style={{
                  backgroundColor: `rgb(${accentRgb})`,
                  boxShadow: `0 0 8px rgba(${accentRgb}, 0.75)`,
                }}
              />
              <h2 className="text-[15px] leading-5 font-semibold tracking-tight text-white">
                照片详情
              </h2>
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => window.open(fullUrl, '_blank')}
                title="在新标签页打开原图"
                className="flex size-7 items-center justify-center rounded-lg text-white/60 transition-colors hover:bg-white/10 hover:text-white"
              >
                <ExternalLink className="size-4" strokeWidth={1.5} />
              </button>

              <button
                type="button"
                onClick={onClose}
                title="收起详情 (I)"
                aria-label="收起详情"
                className="flex size-7 items-center justify-center rounded-lg text-white/60 transition-colors hover:bg-white/10 hover:text-white"
              >
                <PanelRightClose className="size-4" strokeWidth={1.5} />
              </button>
            </div>
          </div>

          {/* 抽屉核心滚动内容区 */}
          <div className="relative z-10 flex-1 min-h-0 overflow-y-auto p-4 space-y-3.5 text-xs leading-5">
            {/* 1. 基本参数卡片 */}
            <section className="rounded-2xl border border-white/10 bg-white/[0.04] p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[13px] leading-5 font-medium text-white/95">
                  <Info className="size-3.5 text-zinc-400" />
                  <span>基本信息</span>
                </div>
                {item.channelName && (
                  <span className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.06] px-2 py-0.5 text-[11px] leading-4 font-mono text-zinc-300">
                    <Layers className="size-3 text-zinc-400" />
                    {item.channelName.toUpperCase()}
                  </span>
                )}
              </div>

              <div className="space-y-2.5 border-t border-white/8 pt-3 text-xs leading-5">
                {/* 文件名 */}
                <div className="flex justify-between items-center gap-3">
                  <span className="text-zinc-400 shrink-0">文件名</span>
                  <span
                    className="truncate font-mono text-zinc-100 text-right hover:text-white cursor-pointer select-all"
                    title={item.fileName}
                    onClick={() => handleCopy(item.fileName, 'fileName')}
                  >
                    {copiedKey === 'fileName' ? (
                      <span className="text-emerald-400">已复制文件名</span>
                    ) : (
                      item.fileName
                    )}
                  </span>
                </div>

                {/* 格式 */}
                <div className="flex justify-between items-center gap-3">
                  <span className="text-zinc-400 shrink-0">格式</span>
                  <span className="font-mono text-zinc-100 text-right">
                    {formatExt}
                  </span>
                </div>

                {/* 尺寸分辨率 */}
                {item.width && item.height && (
                  <div className="flex justify-between items-center gap-3">
                    <span className="text-zinc-400 shrink-0">分辨率</span>
                    <span className="font-mono text-zinc-100 text-right tabular-nums">
                      {item.width} × {item.height}
                    </span>
                  </div>
                )}

                {/* 画面比例 */}
                {aspectRatioStr && (
                  <div className="flex justify-between items-center gap-3">
                    <span className="text-zinc-400 shrink-0">比例</span>
                    <span className="font-mono text-zinc-100 text-right tabular-nums">
                      {aspectRatioStr}
                    </span>
                  </div>
                )}

                {/* 像素 */}
                {megaPixels && (
                  <div className="flex justify-between items-center gap-3">
                    <span className="text-zinc-400 shrink-0">像素</span>
                    <span className="font-mono text-zinc-100 text-right tabular-nums">
                      {megaPixels}
                    </span>
                  </div>
                )}

                {/* 文件大小 */}
                <div className="flex justify-between items-center gap-3">
                  <span className="text-zinc-400 shrink-0">大小</span>
                  <span className="font-mono text-zinc-100 text-right tabular-nums">
                    {formatFileSize(item.sizeMB)}
                  </span>
                </div>

                {/* 上传时间 */}
                <div className="flex justify-between items-center gap-3">
                  <span className="text-zinc-400 shrink-0">上传时间</span>
                  <span className="font-mono text-zinc-100 text-right tabular-nums">
                    {fullDate}
                  </span>
                </div>

                {/* 存储目录 */}
                {item.directory && (
                  <div className="flex justify-between items-center gap-3">
                    <span className="text-zinc-400 shrink-0">所属目录</span>
                    <span className="font-mono text-zinc-100 text-right truncate max-w-[12rem]" title={item.directory}>
                      {item.directory}
                    </span>
                  </div>
                )}
              </div>
            </section>

            {/* 2. 标签卡片 */}
            {item.tags && item.tags.length > 0 && (
              <section className="rounded-2xl border border-white/10 bg-white/[0.04] p-4 space-y-3">
                <div className="flex items-center gap-2 text-[13px] leading-5 font-medium text-white/95">
                  <Tag className="size-3.5 text-zinc-400" />
                  <span>标签</span>
                </div>
                <div className="flex flex-wrap gap-1.5 border-t border-white/8 pt-3">
                  {item.tags.map((tag) => (
                    <span
                      key={tag}
                      className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.06] px-2.5 py-1 text-xs leading-4 text-zinc-200"
                    >
                      <span>{tag}</span>
                    </span>
                  ))}
                </div>
              </section>
            )}

            {/* 3. 外链与引用格式卡片 */}
            <section className="rounded-2xl border border-white/10 bg-white/[0.04] p-4 space-y-3 select-none">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[13px] leading-5 font-medium text-white/95">
                  <Link2 className="size-3.5 text-zinc-400" />
                  <span>图片直链</span>
                </div>
                <button
                  type="button"
                  onClick={() => handleCopy(fullUrl, 'url')}
                  className="flex h-7 items-center gap-1.5 rounded-lg border border-white/12 bg-white/10 px-2.5 text-xs leading-4 font-medium text-white hover:bg-white/20 transition-colors"
                >
                  {copiedKey === 'url' ? (
                    <>
                      <Check className="size-3 text-emerald-400" strokeWidth={1.5} />
                      <span className="text-emerald-400">已复制</span>
                    </>
                  ) : (
                    <>
                      <Copy className="size-3" strokeWidth={1.5} />
                      <span>复制</span>
                    </>
                  )}
                </button>
              </div>

              <div className="rounded-xl border border-white/10 bg-black/45 px-3 py-2">
                <span className="block break-all font-mono text-xs leading-5 text-zinc-200 select-all">
                  {fullUrl}
                </span>
              </div>

              {/* 常用引用格式单行一键复制 */}
              <div className="border-t border-white/8 pt-3 space-y-2">
                {[
                  { key: 'md', label: 'Markdown', value: markdownLink },
                  { key: 'html', label: 'HTML', value: htmlLink },
                  { key: 'bb', label: 'BBCode', value: bbcodeLink },
                ].map((fmt) => (
                  <div
                    key={fmt.key}
                    className="flex items-center justify-between gap-2.5 rounded-xl border border-white/8 bg-black/35 px-3 py-2"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="w-[62px] shrink-0 text-xs leading-4 font-medium text-zinc-300">
                        {fmt.label}
                      </span>
                      <span
                        className="truncate font-mono text-[11px] leading-4 text-zinc-400 select-all"
                        title={fmt.value}
                      >
                        {fmt.value}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleCopy(fmt.value, fmt.key)}
                      className="flex h-6 shrink-0 items-center gap-1 rounded-md border border-white/10 bg-white/[0.08] px-2 text-[11px] leading-4 font-medium text-zinc-200 hover:bg-white/18 hover:text-white transition-colors"
                    >
                      {copiedKey === fmt.key ? (
                        <>
                          <Check className="size-3 text-emerald-400" strokeWidth={1.5} />
                          <span className="text-emerald-400">已复制</span>
                        </>
                      ) : (
                        <>
                          <Copy className="size-3" strokeWidth={1.5} />
                          <span>复制</span>
                        </>
                      )}
                    </button>
                  </div>
                ))}
              </div>
            </section>
          </div>

          {/* 底部操作栏（与设置弹窗对齐） */}
          <div className="relative z-10 shrink-0 border-t border-white/10 px-5 py-3.5 flex items-center justify-between select-none">
            <button
              type="button"
              onClick={() => window.open(fullUrl, '_blank')}
              className="flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs leading-4 text-zinc-300 hover:bg-white/10 hover:text-white transition-colors font-medium"
            >
              <ExternalLink className="size-3.5" />
              <span>新标签打开</span>
            </button>

            <a
              href={fullUrl}
              download={item.fileName}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1.5 rounded-xl border border-white/12 bg-white/10 px-4 py-1.5 text-xs leading-5 font-medium text-white hover:bg-white/20 transition-colors"
            >
              <Download className="size-3.5" />
              <span>下载原图</span>
            </a>
          </div>
        </div>
        )}
      </aside>
    </>
  );
});

DetailDrawer.displayName = 'DetailDrawer';
