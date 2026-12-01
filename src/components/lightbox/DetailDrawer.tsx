import React, { memo, useMemo, useState } from 'react';
import { ImageItem } from '@/types';
import { formatFileSize, copyToClipboard } from '@/lib/utils';
import {
  PanelRightClose,
  Copy,
  Check,
  Info,
  ExternalLink,
  Download,
} from 'lucide-react';

interface DetailDrawerProps {
  item: ImageItem;
  isOpen: boolean;
  onClose: () => void;
  accentRgb?: string;
  accentHex?: string;
}

interface FlatSectionProps {
  title: React.ReactNode;
  action?: React.ReactNode;
  children: React.ReactNode;
}

const FlatSection: React.FC<FlatSectionProps> = ({ title, action, children }) => (
  <section className="flex flex-col gap-2">
    <div className="flex items-center justify-between gap-2">
      <h4 className="text-sm leading-5 font-medium text-white/80">{title}</h4>
      {action}
    </div>
    {children}
  </section>
);

interface InfoRowProps {
  label: string;
  value: React.ReactNode;
  title?: string;
  ellipsis?: boolean;
  mono?: boolean;
  onClick?: () => void;
}

const InfoRow: React.FC<InfoRowProps> = ({
  label,
  value,
  title,
  ellipsis = false,
  mono = false,
  onClick,
}) => (
  <div className="flex items-baseline justify-between gap-4 text-sm leading-5">
    <span className="shrink-0 text-white/55">{label}</span>
    <span
      title={title}
      onClick={onClick}
      className={`min-w-0 text-right text-white/92 tabular-nums ${
        ellipsis ? 'truncate' : ''
      } ${mono ? 'font-mono text-xs' : ''} ${
        onClick ? 'cursor-pointer transition-colors hover:text-white select-none' : ''
      }`}
    >
      {value}
    </span>
  </div>
);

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
        className={`fixed inset-0 z-40 bg-black/40 backdrop-blur-sm transition-opacity duration-300 md:hidden ${
          isOpen ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
        onClick={onClose}
      />

      {/* Afilmory 风格：扁平通透毛玻璃全高信息侧栏 */}
      <aside
        style={{
          boxShadow: isOpen
            ? `0 8px 32px rgba(${accentRgb}, 0.08), 0 4px 16px rgba(${accentRgb}, 0.06), 0 2px 8px rgba(0, 0, 0, 0.14)`
            : 'none',
        }}
        className={`
          fixed md:relative z-50 flex flex-col text-white select-text
          inset-y-0 right-0 h-full h-screen max-h-screen shrink-0
          transition-all duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]
          ${
            isOpen
              ? 'translate-x-0 w-80 min-w-[20rem] max-w-[88vw] md:max-w-none opacity-100'
              : 'translate-x-full md:translate-x-0 md:w-0 md:min-w-0 opacity-0 overflow-hidden pointer-events-none'
          }
        `}
      >
        {/* 独立通透毛玻璃基底：低不透明度让底层照片流光自然透出 */}
        {isOpen && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 backdrop-blur-2xl"
            style={{
              backgroundImage:
                'linear-gradient(to bottom right, rgba(24, 24, 28, 0.54), rgba(18, 18, 22, 0.66))',
            }}
          />
        )}

        {/* 内部固定宽度包装层（收起时不渲染内部重型 DOM） */}
        {isOpen && meta && (
          <div className="relative z-10 flex h-full w-full min-w-[20rem] flex-col overflow-hidden">
            {/* 极淡主题色内发光层，与 Afilmory InspectorPanel 保持一致 */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-0 transition-colors duration-700"
              style={{
                background: `linear-gradient(to bottom right, rgba(${accentRgb}, 0.06), transparent 48%, rgba(${accentRgb}, 0.05))`,
              }}
            />

            {/* 顶部极简无分割线控制行 */}
            <div className="relative z-10 mt-3.5 mb-2.5 flex shrink-0 items-center justify-between px-4 select-none">
              <div className="size-8" aria-hidden="true" />

              <div
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-[13px] font-medium text-white/95 backdrop-blur-2xl"
                style={{
                  borderColor: `rgba(${accentRgb}, 0.22)`,
                  backgroundColor: 'rgba(18, 18, 22, 0.45)',
                }}
              >
                <Info className="size-3.5 text-white/80" strokeWidth={1.75} />
                <span>信息</span>
              </div>

              <button
                type="button"
                onClick={onClose}
                title="收起详情 (I)"
                aria-label="收起详情"
                className="flex size-8 items-center justify-center rounded-full border border-white/10 bg-black/25 text-white/75 backdrop-blur-2xl transition-colors duration-200 hover:border-white/15 hover:bg-black/45 hover:text-white"
              >
                <PanelRightClose className="size-4" strokeWidth={1.5} />
              </button>
            </div>

            {/* 扁平通透滚动内容区：去卡片嵌套，纯垂直间距分组 */}
            <div className="flat-drawer-scroll relative z-10 flex-1 min-h-0 overflow-y-auto px-4 pt-1 pb-4">
              <div className="flex flex-col gap-5">
                {/* 1. 基本信息 */}
                <FlatSection
                  title="基本信息"
                  action={
                    item.channelName ? (
                      <span
                        className="rounded-full border px-2 py-0.5 font-mono text-[10px] leading-4 text-white/75"
                        style={{
                          borderColor: `rgba(${accentRgb}, 0.22)`,
                          backgroundColor: `rgba(${accentRgb}, 0.1)`,
                        }}
                      >
                        {item.channelName.toUpperCase()}
                      </span>
                    ) : null
                  }
                >
                  <div className="flex flex-col gap-1.5">
                    <InfoRow
                      label="文件名"
                      title={`${item.fileName}（点击复制）`}
                      ellipsis
                      onClick={() => handleCopy(item.fileName, 'fileName')}
                      value={
                        copiedKey === 'fileName' ? (
                          <span className="text-emerald-300">已复制文件名</span>
                        ) : (
                          item.fileName
                        )
                      }
                    />
                    <InfoRow label="格式" value={formatExt} />
                    {item.width && item.height && (
                      <InfoRow label="尺寸" value={`${item.width} × ${item.height}`} />
                    )}
                    {aspectRatioStr && <InfoRow label="比例" value={aspectRatioStr} />}
                    <InfoRow label="文件大小" value={formatFileSize(item.sizeMB)} />
                    {megaPixels && <InfoRow label="像素" value={megaPixels} />}
                    <InfoRow label="上传时间" value={fullDate} />
                    {item.directory && (
                      <InfoRow
                        label="所属目录"
                        value={item.directory}
                        title={item.directory}
                        ellipsis
                      />
                    )}
                  </div>
                </FlatSection>

                {/* 2. 标签 */}
                {item.tags && item.tags.length > 0 && (
                  <FlatSection title="标签">
                    <div className="flex flex-wrap gap-1.5">
                      {item.tags.map((tag) => (
                        <span
                          key={tag}
                          className="inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs leading-5 text-white/90 backdrop-blur-sm"
                          style={{
                            borderColor: `rgba(${accentRgb}, 0.22)`,
                            backgroundColor: `rgba(${accentRgb}, 0.1)`,
                          }}
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  </FlatSection>
                )}

                {/* 3. 图片直链与引用格式（扁平通透列表） */}
                <FlatSection
                  title="图片直链"
                  action={
                    <button
                      type="button"
                      onClick={() => handleCopy(fullUrl, 'url')}
                      className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-white/65 transition-colors duration-150 hover:bg-white/10 hover:text-white select-none"
                    >
                      {copiedKey === 'url' ? (
                        <>
                          <Check className="size-3 text-emerald-300" strokeWidth={1.75} />
                          <span className="text-emerald-300">已复制</span>
                        </>
                      ) : (
                        <>
                          <Copy className="size-3" strokeWidth={1.5} />
                          <span>复制</span>
                        </>
                      )}
                    </button>
                  }
                >
                  <div className="flex flex-col gap-2">
                    <button
                      type="button"
                      onClick={() => handleCopy(fullUrl, 'url')}
                      title="点击复制直链"
                      className="w-full cursor-pointer rounded-lg bg-white/[0.06] px-2.5 py-2 text-left transition-colors duration-150 hover:bg-white/[0.1] select-none"
                    >
                      <span className="block break-all font-mono text-xs leading-5 text-white/85">
                        {fullUrl}
                      </span>
                    </button>

                    <div className="flex flex-col gap-1 select-none">
                      {[
                        { key: 'md', label: 'Markdown', value: markdownLink },
                        { key: 'html', label: 'HTML', value: htmlLink },
                        { key: 'bb', label: 'BBCode', value: bbcodeLink },
                      ].map((fmt) => (
                        <button
                          key={fmt.key}
                          type="button"
                          onClick={() => handleCopy(fmt.value, fmt.key)}
                          title={`点击复制 ${fmt.label}`}
                          className="group flex w-full items-center justify-between gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors duration-150 hover:bg-white/[0.08]"
                        >
                          <span className="w-[4.5rem] shrink-0 text-sm text-white/55 group-hover:text-white/80 transition-colors">
                            {fmt.label}
                          </span>
                          <span className="min-w-0 flex-1 truncate font-mono text-xs text-white/65 group-hover:text-white/90 transition-colors">
                            {fmt.value}
                          </span>
                          <span className="flex shrink-0 items-center gap-1 text-xs text-white/50 group-hover:text-white transition-colors">
                            {copiedKey === fmt.key ? (
                              <>
                                <Check className="size-3.5 text-emerald-300" strokeWidth={1.75} />
                                <span className="text-emerald-300">已复制</span>
                              </>
                            ) : (
                              <Copy className="size-3.5" strokeWidth={1.5} />
                            )}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                </FlatSection>
              </div>
            </div>

            {/* 底部轻通透操作区（无硬分割线，视觉连贯） */}
            <div className="relative z-10 flex shrink-0 items-center justify-between gap-2 px-4 py-3 select-none">
              <button
                type="button"
                onClick={() => window.open(fullUrl, '_blank')}
                className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[13px] font-medium text-white/70 transition-colors duration-150 hover:bg-white/10 hover:text-white"
              >
                <ExternalLink className="size-3.5" strokeWidth={1.5} />
                <span>新标签打开</span>
              </button>

              <a
                href={fullUrl}
                download={item.fileName}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[13px] font-medium text-white/92 transition-colors duration-150 hover:bg-white/15 hover:text-white"
                style={{
                  borderColor: `rgba(${accentRgb}, 0.25)`,
                  backgroundColor: `rgba(${accentRgb}, 0.14)`,
                }}
              >
                <Download className="size-3.5" strokeWidth={1.5} />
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
