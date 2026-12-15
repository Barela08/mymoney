import React, { useEffect, useState } from 'react';
import { useExpense } from '../../context/ExpenseContext';
import { StaleDataBanner } from './states/StaleDataBanner';
import { getNetworkStatus, subscribeNetworkStatus } from '../../lib/networkResilience';

/**
 * Offline, Slow-Network & Cloud Sync Status
 * Shows persistent non-intrusive banner when offline, during reconnection,
 * when unsynced records are queued, or when very slow 2G/Save-Data is detected.
 */
export const OfflineBanner: React.FC = () => {
  const {
    isOffline,
    isReconnecting,
    lastSyncedAt,
    pendingSyncCount,
    refreshTransactions,
    isSyncing,
  } = useExpense();

  const [isSlowNetwork, setIsSlowNetwork] = useState(() => getNetworkStatus().quality === 'very-slow');

  useEffect(() => {
    return subscribeNetworkStatus((status) => {
      setIsSlowNetwork(status.quality === 'very-slow');
    });
  }, []);

  return (
    <StaleDataBanner
      isOffline={isOffline}
      isReconnecting={isReconnecting}
      isSlowNetwork={isSlowNetwork}
      lastSyncedAt={lastSyncedAt}
      pendingSyncCount={pendingSyncCount}
      isRefreshing={isSyncing}
      onRefresh={refreshTransactions}
    />
  );
};
