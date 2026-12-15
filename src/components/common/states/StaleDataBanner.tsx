import React, { useState } from 'react';
import { WifiOff, RefreshCw, CloudOff, Gauge, X } from 'lucide-react';

export interface StaleDataBannerProps {
  isOffline: boolean;
  isReconnecting?: boolean;
  isSlowNetwork?: boolean;
  lastSyncedAt?: string;
  onRefresh: () => void;
  isRefreshing?: boolean;
  pendingSyncCount?: number;
}

export const StaleDataBanner: React.FC<StaleDataBannerProps> = ({
  isOffline,
  isReconnecting = false,
  isSlowNetwork = false,
  lastSyncedAt,
  onRefresh,
  isRefreshing = false,
  pendingSyncCount = 0,
}) => {
  const [slowDismissed, setSlowDismissed] = useState(false);

  const showSlowOnly =
    !isOffline && !isReconnecting && pendingSyncCount === 0 && isSlowNetwork && !slowDismissed;

  if (!isOffline && !isReconnecting && pendingSyncCount === 0 && !showSlowOnly) return null;

  if (showSlowOnly) {
    return (
      <aside
        aria-label="Slow network optimization notice"
        className="sticky top-0 z-40 px-4 py-1.5 bg-slate-900 text-amber-200 dark:bg-slate-800 font-medium text-xs shadow-sm flex items-center justify-between border-b border-slate-700"
      >
        <div className="flex items-center gap-2 max-w-7xl mx-auto w-full">
          <Gauge className="w-3.5 h-3.5 shrink-0 text-amber-400" />
          <span className="truncate">
            Slow internet detected — Low-Data Mode active for faster loading.
          </span>
          <div className="ml-auto flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onRefresh}
              disabled={isRefreshing}
              className="px-2.5 py-0.5 bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-bold text-[11px] rounded-md transition-colors flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className={`w-3 h-3 ${isRefreshing ? 'animate-spin' : ''}`} />
              <span>{isRefreshing ? 'Syncing...' : 'Sync'}</span>
            </button>
            <button
              type="button"
              aria-label="Dismiss slow network notice"
              onClick={() => setSlowDismissed(true)}
              className="p-1 text-slate-300 hover:text-white rounded cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </aside>
    );
  }

  return (
    <aside
      aria-label="Network status and synchronization"
      className="sticky top-0 z-40 px-4 py-2 bg-gradient-to-r from-amber-500 via-orange-500 to-amber-600 text-slate-950 font-bold text-xs shadow-md flex items-center justify-between border-b border-amber-600/50 animate-fade-in"
    >
      <div className="flex items-center gap-2 max-w-7xl mx-auto w-full">
        {isOffline ? (
          <WifiOff className="w-4 h-4 shrink-0 text-slate-950" />
        ) : isReconnecting ? (
          <RefreshCw className="w-4 h-4 shrink-0 text-slate-950 animate-spin" />
        ) : (
          <CloudOff className="w-4 h-4 shrink-0 text-slate-950" />
        )}

        <div className="flex items-center gap-2 flex-wrap">
          <span>
            {isOffline
              ? 'Offline Mode: Displaying saved local cache.'
              : isReconnecting
              ? 'Network Reconnecting: Retrying connection to cloud...'
              : 'Pending Cloud Sync:'}
          </span>

          {pendingSyncCount > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-slate-950 text-amber-300 font-extrabold text-[10px]">
              {pendingSyncCount} record{pendingSyncCount > 1 ? 's' : ''} queued
            </span>
          )}

          {lastSyncedAt && (
            <span className="hidden sm:inline font-normal opacity-90">
              (Last synced at {lastSyncedAt})
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={onRefresh}
          disabled={isRefreshing}
          className="ml-auto px-3 py-1 bg-slate-950 hover:bg-slate-900 active:scale-95 disabled:opacity-50 text-white font-bold text-[11px] rounded-lg shadow-sm transition-all flex items-center gap-1.5 shrink-0 cursor-pointer"
        >
          <RefreshCw className={`w-3 h-3 ${isRefreshing ? 'animate-spin' : ''}`} />
          <span>{isRefreshing ? 'Connecting...' : 'Reconnect Now'}</span>
        </button>
      </div>
    </aside>
  );
};
