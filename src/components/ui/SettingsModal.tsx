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
import { X, Check, Globe, Key, Shield, Copy, LogOut, ExternalLink, Cpu, Image as ImageIcon, RotateCcw } from 'lucide-react';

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

      {/* 弹窗主体：Afilmory 高透光微光玻璃架构 */}
      <div
        style={{
          isolation: 'isolate',
          WebkitFontSmoothing: 'antialiased',
          MozOsxFontSmoothing: 'grayscale',
          textRendering: 'optimizeLegibility',
          backgroundImage:
            'linear-gradient(155deg, rgba(32, 32, 38, 0.88) 0%, rgba(16, 16, 20, 0.94) 100%)',
          boxShadow:
            '0 30px 80px -15px rgba(0, 0, 0, 0.9), 0 0 0 1px rgba(255, 255, 255, 0.12), inset 0 1px 0 rgba(255, 255, 255, 0.18)',
        }}
        className="relative w-full max-w-sm max-h-[90vh] overflow-y-auto overflow-x-hidden rounded-3xl border border-white/15 p-6 backdrop-blur-2xl"
      >
        {/* 顶部微光 Inner Glow */}
        <div
          className="pointer-events-none absolute inset-0 z-0"
          style={{
            background:
              'linear-gradient(135deg, rgba(255, 255, 255, 0.1) 0%, rgba(255, 255, 255, 0.02) 35%, transparent 100%)',
          }}
        />

        {/* 顶部标题与关闭 */}
        <div className="relative z-10 flex items-center justify-between border-b border-white/10 pb-4">
          <div className="flex items-center gap-2">
            <span className="size-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]" />
            <h2 className="text-sm font-semibold tracking-tight text-white">设置</h2>
          </div>
          <button
            onClick={onClose}
            className="flex size-7 items-center justify-center rounded-lg text-white/50 transition-colors hover:bg-white/10 hover:text-white"
          >
            <X className="size-4" strokeWidth={1.5} />
          </button>
        </div>

        {/* 模块 1：公开链接 */}
        <div className="relative z-10 mt-4 rounded-2xl border border-white/10 bg-white/[0.04] p-3.5 space-y-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-xs font-medium text-white/90">
              <ExternalLink className="size-3.5 text-white/50" />
              <span>公开访问链接</span>
            </div>
            <button
              type="button"
              onClick={handleCopyPublicUrl}
              className="flex items-center gap-1 rounded-lg border border-white/10 bg-white/10 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-white/20 transition-colors"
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
          <p className="rounded-xl border border-white/8 bg-black/40 px-3 py-2 font-mono text-[11px] text-zinc-300 truncate select-all">
            {publicUrl}
          </p>
          <span className="block text-[11px] text-zinc-400">
            只读访问已开放的相册内容。
          </span>
        </div>

        {/* 模块 2：缩略图加载 */}
        <div className="relative z-10 mt-3.5 rounded-2xl border border-white/10 bg-white/[0.04] p-3.5 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-medium text-white/90">
                <ImageIcon className="size-3.5 text-white/50" />
                <span>缩略图模式</span>
              </div>
              <p className="mt-0.5 text-[11px] text-zinc-400 leading-relaxed">
                瀑布流与胶片条加载缩略图，灯箱先显缩略图再加载原图。
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={thumbSettings.enabled}
              onClick={handleToggleThumbnail}
              className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors duration-200 ${
                thumbSettings.enabled
                  ? 'border-emerald-400/40 bg-emerald-500/80'
                  : 'border-white/15 bg-white/10'
              }`}
            >
              <span
                className={`inline-block size-3.5 rounded-full bg-white shadow-sm transition-transform duration-200 ${
                  thumbSettings.enabled ? 'translate-x-4.5' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>

          {thumbSettings.enabled && (
            <div className="flex items-center justify-between border-t border-white/8 pt-2.5 text-xs">
              <span className="text-zinc-400">目标宽度</span>
              <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-black/30 p-0.5">
                {THUMBNAIL_WIDTH_OPTIONS.map((w) => {
                  const active = thumbSettings.width === w;
                  return (
                    <button
                      key={w}
                      type="button"
                      onClick={() => handleSelectWidth(w)}
                      className={`rounded-md px-2 py-0.5 font-mono text-[11px] transition-colors ${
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
          <div className="border-t border-white/8 pt-2.5 space-y-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-zinc-400">
                本月用量 ({usageStats.month})
              </span>
              <div className="flex items-center gap-2">
                <span className="font-mono text-zinc-200">
                  {usageStats.uniqueCount} / {usageStats.limit}
                </span>
                <button
                  type="button"
                  onClick={handleResetUsage}
                  title="重置本月本地计数"
                  className="flex items-center gap-0.5 rounded-md border border-white/10 bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-zinc-300 hover:bg-white/15 hover:text-white transition-colors"
                >
                  <RotateCcw className="size-2.5" />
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

            <div className="flex items-center justify-between text-[10px] text-zinc-400 font-mono">
              <span>累计加载 {usageStats.totalRequests} 次</span>
              {usageStats.fallbackCount > 0 && (
                <span>回退原图 {usageStats.fallbackCount} 次</span>
              )}
            </div>
            <p className="text-[10px] text-zinc-500 leading-relaxed">
              仅记录当前浏览器本月去重缩略图请求数，供参考，实际以 Cloudflare 控制台为准。
            </p>
          </div>
        </div>

        {/* 模块 3：运行状态 */}
        <div className="relative z-10 mt-3.5 space-y-2.5 rounded-2xl border border-white/10 bg-white/[0.04] p-3.5 text-xs">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-zinc-400">
              <Globe className="size-3.5" />
              <span>图床地址</span>
            </span>
            <span
              className="font-mono text-zinc-200 text-xs truncate max-w-[170px]"
              title={status?.apiBase || '未配置'}
            >
              {status?.apiBase || '未配置'}
            </span>
          </div>

          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-zinc-400">
              <Cpu className="size-3.5" />
              <span>图片链路</span>
            </span>
            <span className="font-mono text-emerald-400 text-xs">原生直连（零中转）</span>
          </div>

          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-zinc-400">
              <Key className="size-3.5" />
              <span>API Token</span>
            </span>
            <span className="font-mono text-emerald-400 text-xs">服务端托管</span>
          </div>

          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-zinc-400">
              <Shield className="size-3.5" />
              <span>安全鉴权</span>
            </span>
            <span className="font-mono text-emerald-400 text-xs">HttpOnly Cookie</span>
          </div>
        </div>

        {/* 底部操作 */}
        <div className="relative z-10 mt-4.5 pt-3.5 border-t border-white/10 flex items-center justify-between">
          <button
            type="button"
            onClick={handleLock}
            className="flex items-center gap-1.5 text-xs text-amber-400/90 hover:text-amber-300 transition-colors font-medium"
          >
            <LogOut className="size-3.5" />
            <span>锁定</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-white/10 bg-white/10 px-4 py-1.5 text-xs font-medium text-white hover:bg-white/20 transition-colors"
          >
            关闭
          </button>
        </div>
      </div>
    </div>
  );
};
