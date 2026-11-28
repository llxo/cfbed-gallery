import { useCallback, useImperativeHandle, useState } from 'react';
import { AlertTriangle, Loader2 } from 'lucide-react';

export interface LoadingState {
  isVisible: boolean;
  loadingProgress: number;
  loadedBytes: number;
  totalBytes: number;
  isError?: boolean;
  errorMessage?: string;
}

export interface LoadingIndicatorRef {
  updateLoadingState: (state: Partial<LoadingState>) => void;
  resetLoadingState: () => void;
}

const initialLoadingState: LoadingState = {
  isVisible: false,
  loadingProgress: 0,
  loadedBytes: 0,
  totalBytes: 0,
  isError: false,
  errorMessage: undefined,
};

export const LoadingIndicator = ({
  ref,
}: {
  ref?: React.Ref<LoadingIndicatorRef | null>;
}) => {
  const [loadingState, setLoadingState] = useState<LoadingState>(initialLoadingState);

  useImperativeHandle(
    ref,
    useCallback(
      () => ({
        updateLoadingState: (partialState: Partial<LoadingState>) => {
          setLoadingState((prev) => {
            if (partialState.isVisible === false) {
              return initialLoadingState;
            }
            return { ...prev, ...partialState };
          });
        },
        resetLoadingState: () => {
          setLoadingState(initialLoadingState);
        },
      }),
      []
    )
  );

  if (!loadingState.isVisible) {
    return null;
  }

  const hasTotal = loadingState.totalBytes > 0;
  const progress = Math.min(100, Math.max(0, Math.round(loadingState.loadingProgress)));

  return (
    <div className="pointer-events-none absolute right-4 bottom-4 z-30 min-w-[148px] rounded-xl border border-white/10 bg-black/80 px-3 py-2 backdrop-blur-xl shadow-2xl">
      <div className="flex items-center gap-2.5 text-white">
        <div className="shrink-0">
          {loadingState.isError ? (
            <AlertTriangle className="size-4 text-red-400" strokeWidth={1.75} />
          ) : (
            <Loader2 className="size-4 animate-spin text-white/85" strokeWidth={1.75} />
          )}
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          {loadingState.isError ? (
            <>
              <p className="text-xs font-medium text-red-400">
                {loadingState.errorMessage || '图片加载失败'}
              </p>
              <p className="text-[11px] text-white/60">加载中</p>
            </>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-medium text-white">加载中</p>
                {hasTotal && (
                  <span className="text-xs text-white/60 tabular-nums font-mono">
                    {progress}%
                  </span>
                )}
              </div>

              {hasTotal ? (
                <>
                  <p className="text-[11px] text-white/70 tabular-nums font-mono">
                    {(loadingState.loadedBytes / 1024 / 1024).toFixed(1)}MB /{' '}
                    {(loadingState.totalBytes / 1024 / 1024).toFixed(1)}MB
                  </p>
                  <div className="mt-1 h-0.5 w-full overflow-hidden rounded-full bg-white/15">
                    <div
                      className="h-full rounded-full bg-white/85 transition-[width] duration-150 ease-out"
                      style={{ width: `${progress}%` }}
                    />
                  </div>
                </>
              ) : loadingState.loadedBytes > 0 ? (
                <p className="text-[11px] text-white/70 tabular-nums font-mono">
                  {(loadingState.loadedBytes / 1024 / 1024).toFixed(1)}MB
                </p>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
