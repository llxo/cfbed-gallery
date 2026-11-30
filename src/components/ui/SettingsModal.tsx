import React, { useState, useEffect } from 'react';
import { getServerStatus, logoutSession, getPublicShareUrl } from '@/lib/storage';
import {
  getThumbnailSettings,
  saveThumbnailSettings,
  getThumbnailUsageStats,
  resetThumbnailUsage,
  subscribeThumbnailUsage,
  THUMBNAIL_WIDTH_OPTIONS,
  ThumbnailSettings,
  ThumbnailUsageStats,
  ThumbnailWidth,
} from '@/lib/thumbnail';
import { ServerStatus } from '@/types';
import { X, Check, Globe, Copy, LogOut, ExternalLink, Image as ImageIcon, RotateCcw } from 'lucide-react';

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSave?: () => void;
  onLockSession?: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  onClose,
  onLockSession,
}) => {
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [status, setStatus] = useState<ServerStatus | null>(null);
  const [thumbSettings, setThumbSettings] = useState<ThumbnailSettings>(() => getThumbnailSettings());
  const [usageStats, setUsageStats] = useState<ThumbnailUsageStats>(() => getThumbnailUsageStats());

  const publicUrl = getPublicShareUrl();

  useEffect(() => {
    if (!isOpen) return;
    setCopiedUrl(false);
    setThumbSettings(getThumbnailSettings());
    setUsageStats(getThumbnailUsageStats());
    getServerStatus().then((s) => setStatus(s));
    return subscribeThumbnailUsage((stats) => setUsageStats(stats));
  }, [isOpen]);

  if (!isOpen) return null;

  const handleToggleThumbnail = () => {
    const next = saveThumbnailSettings({
      ...thumbSettings,
      enabled: !thumbSettings.enabled,
      manual: true,
    });
    setThumbSettings(next);
  };

  const handleSelectWidth = (width: ThumbnailWidth) => {
    const next = saveThumbnailSettings({
      ...thumbSettings,
      width,
    });
    setThumbSettings(next);
  };

  const handleResetUsage = () => {
    setUsageStats(resetThumbnailUsage());
  };

  const usageRatio = Math.min(100, Math.round((usageStats.uniqueCount / usageStats.limit) * 100));
  const usageBarColor =
    usageRatio >= 95
      ? 'bg-red-400'
      : usageRatio >= 80
      ? 'bg-amber-400'
      : 'bg-emerald-400';

  const handleCopyPublicUrl = async () => {
    try {
      await navigator.clipboard.writeText(publicUrl);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      // ignore
    }
  };

  const handleLock = async () => {
    await logoutSession();
    onClose();
    if (onLockSession) {
      onLockSession();
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 selection:bg-white/20 select-none">
      {/* 遮罩 */}
      <div
        className="fixed inset-0 bg-black/60 backdrop-blur-sm transition-opacity"
        onClick={onClose}
      />

      {/* 弹窗主体：玻璃背景层与文本滚动层分离，避免合成层亚像素模糊 */}
      <div
        className="relative w-full max-w-[420px] rounded-3xl shadow-[0_30px_80px_-15px_rgba(0,0,0,0.9),0_0_0_1px_rgba(255,255,255,0.12)]"
      >
        {/* 独立毛玻璃背景层（与 DetailDrawer 统一黑曜石基底） */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-3xl border border-white/12 backdrop-blur-2xl"
          style={{
            backgroundImage:
              'linear-gradient(155deg, rgba(24, 24, 29, 0.90) 0%, rgba(12, 12, 16, 0.96) 100%)',
            boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.12)',
          }}
        />

        {/* 顶部微光 Inner Glow */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-3xl"
          style={{
            background:
              'linear-gradient(135deg, rgba(255, 255, 255, 0.06) 0%, rgba(255, 255, 255, 0.015) 35%, transparent 100%)',
          }}
        />

        {/* 清晰前景内容与滚动层 */}
        <div className="relative z-10 flex max-h-[90vh] flex-col overflow-hidden">
          {/* 顶部标题与关闭 */}
          <div className="flex h-14 shrink-0 items-center justify-between border-b border-white/10 px-5">
            <div className="flex items-center gap-2.5">
              <span className="size-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]" />
              <h2 className="text-[15px] leading-5 font-semibold tracking-tight text-white">设置</h2>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭设置"
              className="flex size-7 items-center justify-center rounded-lg text-white/60 transition-colors hover:bg-white/10 hover:text-white"
            >
              <X className="size-4" strokeWidth={1.5} />
            </button>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden p-4 sm:p-5 space-y-3.5">
          {/* 模块 1：公开链接 */}
          <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-[13px] leading-5 font-medium text-white/95">
                <ExternalLink className="size-3.5 text-zinc-400" />
                <span>公开访问链接</span>
              </div>
              <button
                type="button"
                onClick={handleCopyPublicUrl}
                className="flex h-7 items-center gap-1.5 rounded-lg border border-white/12 bg-white/10 px-2.5 text-xs leading-4 font-medium text-white hover:bg-white/20 transition-colors"
              >
                {copiedUrl ? (
                  <>
                    <Check className="size-3 text-emerald-400" />
                    <span className="text-emerald-400">已复制</span>
                  </>
                ) : (
                  <>
                    <Copy className="size-3" />
                    <span>复制</span>
                  </>
                )}
              </button>
            </div>
            <p className="rounded-xl border border-white/10 bg-black/45 px-3 py-2 font-mono text-xs leading-5 text-zinc-200 truncate select-all">
              {publicUrl}
            </p>
            <p className="text-xs leading-[18px] text-zinc-400">
              只读访问已开放的相册内容。
            </p>
          </div>

          {/* 模块 2：缩略图加载 */}
          <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-4 space-y-3">
            <div>
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-[13px] leading-5 font-medium text-white/95">
                  <ImageIcon className="size-3.5 text-zinc-400" />
                  <span>缩略图模式</span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={thumbSettings.enabled}
                  onClick={handleToggleThumbnail}
                  className={`relative inline-flex h-[22px] w-10 shrink-0 items-center rounded-full border transition-colors duration-200 ${
                    thumbSettings.enabled
                      ? 'border-emerald-400/40 bg-emerald-500/85'
                      : 'border-white/15 bg-white/10'
                  }`}
                >
                  <span
                    className={`inline-block size-4 rounded-full bg-white shadow-sm transition-transform duration-200 ${
                      thumbSettings.enabled ? 'translate-x-[19px]' : 'translate-x-[2px]'
                    }`}
                  />
                </button>
              </div>
              <p className="mt-1.5 text-xs leading-[18px] text-zinc-400">
                瀑布流与胶片条加载缩略图（≤0.8MB 或不大于目标宽度时直出原图），灯箱先显缩略图再加载原图。
              </p>
            </div>

            {thumbSettings.enabled && (
              <div className="flex items-center justify-between border-t border-white/8 pt-3 text-xs leading-5">
                <span className="text-zinc-300">目标宽度</span>
                <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-black/35 p-0.5">
                  {THUMBNAIL_WIDTH_OPTIONS.map((w) => {
                    const active = thumbSettings.width === w;
                    return (
                      <button
                        key={w}
                        type="button"
                        onClick={() => handleSelectWidth(w)}
                        className={`rounded-md px-2.5 py-0.5 font-mono text-xs leading-5 tabular-nums transition-colors ${
                          active
                            ? 'bg-white/20 text-white font-medium'
                            : 'text-zinc-400 hover:text-white'
                        }`}
                      >
                        {w}px
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 本月用量计数 */}
            <div className="border-t border-white/8 pt-3 space-y-2">
              <div className="flex items-center justify-between text-xs leading-5">
                <span className="text-zinc-300">
                  本月用量 <span className="font-mono tabular-nums text-zinc-400">({usageStats.month})</span>
                </span>
                <div className="flex items-center gap-2">
                  <span className="font-mono tabular-nums text-zinc-100">
                    {usageStats.uniqueCount} / {usageStats.limit}
                  </span>
                  <button
                    type="button"
                    onClick={handleResetUsage}
                    title="重置本月本地计数"
                    className="flex h-6 items-center gap-1 rounded-md border border-white/10 bg-white/[0.06] px-2 text-[11px] leading-4 text-zinc-300 hover:bg-white/15 hover:text-white transition-colors"
                  >
                    <RotateCcw className="size-3" />
                    <span>重置</span>
                  </button>
                </div>
              </div>

              <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${usageBarColor}`}
                  style={{ width: `${usageRatio}%` }}
                />
              </div>

              <div className="flex items-center justify-between text-xs leading-4 text-zinc-400">
                <span>
                  累计加载 <span className="font-mono tabular-nums text-zinc-200">{usageStats.totalRequests}</span> 次
                </span>
                {usageStats.fallbackCount > 0 && (
                  <span>
                    回退原图 <span className="font-mono tabular-nums text-zinc-200">{usageStats.fallbackCount}</span> 次
                  </span>
                )}
              </div>
              <p className="text-xs leading-[18px] text-zinc-400/85">
                仅记录当前浏览器本月去重缩略图请求数，供参考，实际以 Cloudflare 控制台为准。
              </p>
            </div>
          </div>

          {/* 模块 3：图床地址 */}
          <div className="rounded-2xl border border-white/10 bg-white/[0.04] px-4 py-3 text-xs leading-5">
            <div className="flex items-center justify-between gap-3">
              <span className="flex items-center gap-2 text-zinc-400 shrink-0">
                <Globe className="size-3.5" />
                <span>图床地址</span>
              </span>
              <span
                className="font-mono text-zinc-200 text-xs leading-5 truncate max-w-[210px]"
                title={status?.apiBase || '未配置'}
              >
                {status?.apiBase || '未配置'}
              </span>
            </div>
          </div>
          </div>

          {/* 底部操作 */}
          <div className="shrink-0 border-t border-white/10 px-5 py-3.5 flex items-center justify-between">
            <button
              type="button"
              onClick={handleLock}
              className="flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs leading-4 text-amber-400/90 hover:bg-amber-400/10 hover:text-amber-300 transition-colors font-medium"
            >
              <LogOut className="size-3.5" />
              <span>锁定</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-white/12 bg-white/10 px-4 py-1.5 text-xs leading-5 font-medium text-white hover:bg-white/20 transition-colors"
            >
              关闭
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
