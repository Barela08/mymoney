import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
} from 'react';
import { useAuth } from './AuthContext';
import { getStoredSessionToken } from '../lib/authApi';
import { useExpense } from './ExpenseContext';
import { useToast } from './ToastContext';
import {
  getDefaultDetectionSettings,
  parseUpiNotification,
  deduplicateDetectedTransaction,
  mapUpiCategoryToExpensePayload,
  inferCategoryFromReason,
  parseManualOrSmsPaymentText,
  PARSER_VERSION,
  computeNotificationHash,
  type DetectedTransaction,
  type DetectionRuntimePlatform,
  type ExpenseDetectionSettings,
  type NotificationAccessStatus,
  type RawNotificationInput,
  type UpiExpenseCategoryId,
} from '../lib/upiDetectionEngine';
import {
  detectRuntimePlatform,
  verifyNotificationAccessStatus,
  openAndroidNotificationSettings,
  verifyOverlayPermissionStatus,
  openAndroidOverlaySettings,
  syncConfigToNativeBridge,
  drainNativePendingQueue,
  acknowledgeNativeQueueItem,
  subscribeToAppResume,
} from '../lib/upiNativeBridge';
import {
  upiDetectionApi,
  loadOfflineNotificationQueue,
  saveOfflineNotificationQueue,
  enqueueOfflineNotification,
} from '../lib/upiDetectionApi';

const SETTINGS_CACHE_PREFIX = 'mmm_upi_settings_v1_';
const DETECTED_CACHE_PREFIX = 'mmm_upi_detected_v1_';
const ONBOARDING_DISMISSED_PREFIX = 'mmm_upi_onboarding_seen_v1_';

export interface QuickAutoAddParams {
  detected?: DetectedTransaction | null;
  amount?: number;
  reason: string;
  category?: UpiExpenseCategoryId;
  sourceApp?: string;
  merchantName?: string | null;
  upiId?: string | null;
  utrNumber?: string | null;
  rrn?: string | null;
  upiTransactionId?: string | null;
  autoAdded?: boolean;
}

interface UpiDetectionContextValue {
  platform: DetectionRuntimePlatform;
  permissionStatus: NotificationAccessStatus;
  overlayPermissionStatus: 'granted' | 'not_granted' | 'not_supported';
  serviceStatus: 'running' | 'paused' | 'stopped' | 'unavailable';
  settings: ExpenseDetectionSettings;
  pendingTransactions: DetectedTransaction[];
  categorizedTransactions: DetectedTransaction[];
  dismissedTransactions: DetectedTransaction[];
  activePopupTransaction: DetectedTransaction | null;
  isSideDockOpen: boolean;
  openSideDock: () => void;
  closeSideDock: () => void;
  toggleSideDockOpen: () => void;
  offlineQueueCount: number;
  isLoading: boolean;
  isOnboardingOpen: boolean;
  openOnboarding: () => void;
  closeOnboarding: (markCompleted?: boolean) => Promise<void>;
  refreshPermissionStatus: () => NotificationAccessStatus;
  openNotificationSettings: () => { opened: boolean; reason?: string };
  openOverlaySettings: () => { opened: boolean; reason?: string };
  updateSettings: (patch: Partial<ExpenseDetectionSettings>) => Promise<void>;
  toggleDetectionEnabled: (enabled: boolean) => Promise<void>;
  toggleSupportedApp: (appId: string, enabled: boolean) => Promise<void>;
  toggleAutoPopup: (enabled: boolean) => Promise<void>;
  toggleSideDockEnabled: (enabled: boolean) => Promise<void>;
  toggleAutoSaveOnReason: (enabled: boolean) => Promise<void>;
  toggleOverlayBubbleEnabled: (enabled: boolean) => Promise<void>;
  ingestNotification: (input: RawNotificationInput) => Promise<{
    accepted: boolean;
    deduplicated: boolean;
    rejectionReason?: string | null;
    transaction?: DetectedTransaction | null;
  }>;
  runSanitizedParserTest: (sample: RawNotificationInput) => Promise<{
    accepted: boolean;
    deduplicated: boolean;
    rejectionReason?: string | null;
    transaction?: DetectedTransaction | null;
  }>;
  openPopupForDetected: (tx: DetectedTransaction) => void;
  closeActivePopup: () => void;
  saveCategorizedExpense: (
    detected: DetectedTransaction,
    category: UpiExpenseCategoryId,
    description?: string
  ) => Promise<boolean>;
  quickAutoAddExpense: (params: QuickAutoAddParams) => Promise<{
    success: boolean;
    category: UpiExpenseCategoryId;
    message?: string;
  }>;
  dismissDetectedTransaction: (detectedId: string) => Promise<void>;
  remindLaterDetectedTransaction: (detectedId: string) => Promise<void>;
  editDetectedTransaction: (
    detected: DetectedTransaction,
    category: UpiExpenseCategoryId,
    description: string
  ) => Promise<boolean>;
  resetDetectionConfiguration: (clearHistory?: boolean) => Promise<void>;
  flushOfflineQueue: () => Promise<number>;
}

const UpiDetectionContext = createContext<UpiDetectionContextValue | undefined>(undefined);

function loadCachedJson<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function saveCachedJson(key: string, value: unknown): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage quota errors
  }
}

export const UpiDetectionProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user } = useAuth();
  const { addTransaction, editTransaction, refreshTransactions, transactions } = useExpense();
  const toast = useToast();

  const [platform] = useState<DetectionRuntimePlatform>(() => detectRuntimePlatform());
  const [settings, setSettings] = useState<ExpenseDetectionSettings>(() =>
    getDefaultDetectionSettings()
  );
  const [permissionStatus, setPermissionStatus] = useState<NotificationAccessStatus>(() =>
    verifyNotificationAccessStatus(false)
  );
  const [overlayPermissionStatus, setOverlayPermissionStatus] = useState<'granted' | 'not_granted' | 'not_supported'>(() =>
    verifyOverlayPermissionStatus()
  );
  const [detectedList, setDetectedList] = useState<DetectedTransaction[]>([]);
  const [activePopupTransaction, setActivePopupTransaction] = useState<DetectedTransaction | null>(
    null
  );
  const [isSideDockOpen, setIsSideDockOpen] = useState(false);
  const [offlineQueueCount, setOfflineQueueCount] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [isOnboardingOpen, setIsOnboardingOpen] = useState(false);

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const detectedRef = useRef(detectedList);
  detectedRef.current = detectedList;
  const prevPermissionRef = useRef<NotificationAccessStatus>(permissionStatus);

  const userId = user?.id || '';

  const refreshPermissionStatus = useCallback((): NotificationAccessStatus => {
    const next = verifyNotificationAccessStatus(settingsRef.current.enabled);
    const prev = prevPermissionRef.current;
    prevPermissionRef.current = next;
    setPermissionStatus(next);
    setOverlayPermissionStatus(verifyOverlayPermissionStatus());

    // If Android user revoked Notification Access in system settings, reflect immediately
    if (prev === 'granted' && (next === 'not_granted' || next === 'restricted')) {
      toast.warning(
        'Notification Access Revoked',
        'Automatic UPI detection paused because Android Notification Access was disabled in system settings.'
      );
    }
    return next;
  }, [toast]);

  // Persist local cache whenever detectedList changes
  useEffect(() => {
    if (!userId) return;
    saveCachedJson(`${DETECTED_CACHE_PREFIX}${userId}`, detectedList.slice(0, 150));
  }, [userId, detectedList]);

  const upsertLocalDetected = useCallback((tx: DetectedTransaction) => {
    setDetectedList((prev) => {
      const idx = prev.findIndex((item) => item.id === tx.id);
      if (idx >= 0) {
        const clone = [...prev];
        clone[idx] = tx;
        return clone;
      }
      return [tx, ...prev];
    });
  }, []);

  const ingestNotification = useCallback(
    async (input: RawNotificationInput) => {
      if (!userId) {
        return { accepted: false, deduplicated: false, rejectionReason: 'not_authenticated', transaction: null };
      }

      // Local parser validation first for instant UX & offline resilience
      const localParsed = parseUpiNotification(
        input,
        input.isTestSample ? undefined : settingsRef.current.supportedApps
      );

      if (!localParsed.accepted || !localParsed.transaction) {
        // Still attempt backend audit log when online (best-effort)
        if (typeof navigator === 'undefined' || navigator.onLine) {
          upiDetectionApi.ingestNotification(input).catch(() => {});
        }
        return {
          accepted: false,
          deduplicated: false,
          rejectionReason: localParsed.rejectionReason,
          transaction: null,
        };
      }

      // Try server ingestion when online; fall back cleanly to offline queue on network failure
      if (typeof navigator === 'undefined' || navigator.onLine) {
        try {
          const res = await upiDetectionApi.ingestNotification(input);
          if (res.accepted && res.transaction) {
            upsertLocalDetected(res.transaction);
            setSettings((prev) => ({
              ...prev,
              lastDetectionAt: new Date().toISOString(),
            }));
            if (res.shouldShowPopup) {
              setActivePopupTransaction(res.transaction);
            }
            return {
              accepted: true,
              deduplicated: Boolean(res.deduplicated),
              rejectionReason: null,
              transaction: res.transaction,
            };
          }
          return {
            accepted: false,
            deduplicated: false,
            rejectionReason: res.rejectionReason || res.reason || 'rejected',
            transaction: null,
          };
        } catch {
          // Network or server unavailable -> preserve locally + enqueue for retry
          const queued = enqueueOfflineNotification(userId, input);
          setOfflineQueueCount(queued.length);
        }
      } else {
        const queued = enqueueOfflineNotification(userId, input);
        setOfflineQueueCount(queued.length);
      }

      // Offline local deduplication & immediate popup so user never loses a detected UPI payment
      const dedup = deduplicateDetectedTransaction(localParsed.transaction, detectedRef.current);
      upsertLocalDetected(dedup.mergedRecord);
      setSettings((prev) => ({
        ...prev,
        lastDetectionAt: new Date().toISOString(),
      }));

      if (!dedup.isDuplicate && (input.isTestSample || settingsRef.current.autoPopupEnabled)) {
        setActivePopupTransaction(dedup.mergedRecord);
      }

      return {
        accepted: true,
        deduplicated: dedup.isDuplicate,
        rejectionReason: null,
        transaction: dedup.mergedRecord,
      };
    },
    [userId, upsertLocalDetected]
  );

  const flushOfflineQueue = useCallback(async (): Promise<number> => {
    if (!userId || (typeof navigator !== 'undefined' && !navigator.onLine)) return 0;
    const queue = loadOfflineNotificationQueue(userId);
    if (queue.length === 0) {
      setOfflineQueueCount(0);
      return 0;
    }

    const remaining = [];
    let syncedCount = 0;

    for (const item of queue) {
      try {
        const res = await upiDetectionApi.ingestNotification(item.input);
        if (res.accepted && res.transaction) {
          upsertLocalDetected(res.transaction);
        }
        syncedCount += 1;
      } catch {
        remaining.push({ ...item, attempts: item.attempts + 1 });
      }
    }

    saveOfflineNotificationQueue(userId, remaining);
    setOfflineQueueCount(remaining.length);
    return syncedCount;
  }, [userId, upsertLocalDetected]);

  // Initial load for authenticated user
  useEffect(() => {
    if (!userId) {
      setDetectedList([]);
      setActivePopupTransaction(null);
      setIsOnboardingOpen(false);
      return;
    }

    const cachedSettings = loadCachedJson<ExpenseDetectionSettings>(
      `${SETTINGS_CACHE_PREFIX}${userId}`,
      getDefaultDetectionSettings()
    );
    const cachedDetected = loadCachedJson<DetectedTransaction[]>(
      `${DETECTED_CACHE_PREFIX}${userId}`,
      []
    );
    setSettings(cachedSettings);
    setDetectedList(cachedDetected);
    setOfflineQueueCount(loadOfflineNotificationQueue(userId).length);

    const status = verifyNotificationAccessStatus(cachedSettings.enabled);
    prevPermissionRef.current = status;
    setPermissionStatus(status);
    syncConfigToNativeBridge(cachedSettings);

    // Skip UPI detection backend calls on dedicated Admin / Staff portals or when no active session token is stored
    const isAdminOrStaffPortal =
      typeof window !== 'undefined' &&
      (window.location.pathname.startsWith('/myadmin') ||
        window.location.pathname.startsWith('/mystaff') ||
        window.location.pathname.startsWith('/admin') ||
        window.location.hostname.toLowerCase().startsWith('admin.'));

    if (isAdminOrStaffPortal || !getStoredSessionToken()) {
      return;
    }

    let cancelled = false;
    setIsLoading(true);

    Promise.all([
      upiDetectionApi.getSettings().catch(() => cachedSettings),
      upiDetectionApi.listPending().catch(() => null),
    ])
      .then(([remoteSettings, remoteLists]) => {
        if (cancelled) return;
        const safeSettings: ExpenseDetectionSettings =
          remoteSettings && typeof remoteSettings === 'object'
            ? { ...getDefaultDetectionSettings(), ...remoteSettings }
            : cachedSettings;
        setSettings(safeSettings);
        saveCachedJson(`${SETTINGS_CACHE_PREFIX}${userId}`, safeSettings);
        syncConfigToNativeBridge(safeSettings);

        const nextStatus = verifyNotificationAccessStatus(Boolean(safeSettings.enabled));
        prevPermissionRef.current = nextStatus;
        setPermissionStatus(nextStatus);

        if (remoteLists && typeof remoteLists === 'object') {
          const merged = [
            ...(Array.isArray(remoteLists.pending) ? remoteLists.pending : []),
            ...(Array.isArray(remoteLists.categorized) ? remoteLists.categorized : []),
            ...(Array.isArray(remoteLists.dismissed) ? remoteLists.dismissed : []),
          ];
          if (merged.length > 0 || cachedDetected.length === 0) {
            setDetectedList(merged);
          }
        }

        // Show first-launch Automatic Expense Detection onboarding once per user if not completed
        const seenLocal =
          typeof window !== 'undefined' &&
          localStorage.getItem(`${ONBOARDING_DISMISSED_PREFIX}${userId}`) === '1';
        if (!safeSettings.onboardingCompleted && !seenLocal && platform === 'android_native_bridge') {
          setIsOnboardingOpen(true);
        }

        // Drain any native Android offline detections accumulated while app was closed
        const nativeItems = drainNativePendingQueue();
        for (const item of nativeItems) {
          ingestNotification(item).then(() => {
            if (item.id) acknowledgeNativeQueueItem(item.id);
          });
        }
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [userId, platform, ingestNotification]);

  // Listen to native Android live broadcast events & app resume / network reconnect
  useEffect(() => {
    if (!userId || typeof window === 'undefined') return;

    const handleNativeEvent = (ev: Event) => {
      const detail = (ev as CustomEvent)?.detail;
      if (!detail || typeof detail !== 'object') return;
      const raw: RawNotificationInput = {
        packageName: String(detail.sourcePackage || detail.packageName || ''),
        title: String(detail.title || `Paid ₹${detail.amountRupees || (Number(detail.amountPaise || 0) / 100)}`),
        text: String(
          detail.text ||
            [
              `Paid ₹${detail.amountRupees || (Number(detail.amountPaise || 0) / 100)}`,
              detail.merchantName ? `to ${detail.merchantName}` : '',
              detail.utrNumber ? `UTR: ${detail.utrNumber}` : '',
              detail.upiTransactionId ? `Txn ID: ${detail.upiTransactionId}` : '',
              detail.rrn ? `RRN: ${detail.rrn}` : '',
            ]
              .filter(Boolean)
              .join(' ')
        ),
        notificationTimestamp: detail.notificationTimestamp || Date.now(),
      };
      ingestNotification(raw).then(() => {
        if (detail.id) acknowledgeNativeQueueItem(String(detail.id));
      });
    };

    const handleOnline = () => {
      flushOfflineQueue();
    };

    window.addEventListener('hackifypro:upi-detected', handleNativeEvent);
    window.addEventListener('online', handleOnline);
    const unsubResume = subscribeToAppResume(() => {
      refreshPermissionStatus();
      flushOfflineQueue();
    });

    return () => {
      window.removeEventListener('hackifypro:upi-detected', handleNativeEvent);
      window.removeEventListener('online', handleOnline);
      unsubResume();
    };
  }, [userId, ingestNotification, flushOfflineQueue, refreshPermissionStatus]);

  // Handle PWA share_target (?upi_share=1&title=...&text=...), deep-links (?quick_add=1), and Service Worker quick-reply messages
  useEffect(() => {
    if (!userId || typeof window === 'undefined') return;

    const handleQuickShareOrDeepLink = () => {
      try {
        const params = new URLSearchParams(window.location.search);
        const isShareTarget = params.get('upi_share') === '1';
        const isQuickAdd = params.get('quick_add') === '1';
        if (!isShareTarget && !isQuickAdd) return;

        const title = params.get('title') || '';
        const text = params.get('text') || '';
        const url = params.get('url') || '';
        const explicitAmount = params.get('amount');
        const explicitReason = params.get('reason') || '';
        const explicitMerchant = params.get('merchant') || '';
        const explicitApp = params.get('app') || 'UPI';

        const cleanUrl = `${window.location.pathname}${window.location.hash || ''}`;
        window.history.replaceState({}, '', cleanUrl);

        if (isShareTarget) {
          const combined = [title, text, url].filter(Boolean).join(' ').trim();
          const parsed = parseManualOrSmsPaymentText(combined);
          if (parsed) {
            const syntheticTx: DetectedTransaction = {
              id: `upi_share_${computeNotificationHash({ packageName: 'pwa.share', title, text }).slice(0, 12)}_${Date.now().toString(36)}`,
              userId,
              amountPaise: parsed.amountPaise,
              amountRupees: parsed.amountRupees,
              currency: 'INR',
              sourceApp: parsed.sourceApp,
              sourceAppId: 'generic_upi',
              sourcePackage: 'com.hackifypro.mymoney.pwa_share',
              transactionDirection: 'outgoing',
              merchantName: parsed.merchantName,
              upiId: parsed.upiId,
              upiTransactionId: parsed.upiTransactionId,
              utrNumber: parsed.utrNumber,
              rrn: parsed.rrn,
              transactionTimestamp: new Date().toISOString(),
              notificationTimestamp: new Date().toISOString(),
              paymentStatus: 'completed',
              rawDataHash: computeNotificationHash({ packageName: 'pwa.share', title, text }),
              detectionConfidence: 0.9,
              verificationStatus: parsed.utrNumber || parsed.rrn ? 'verified' : 'partial',
              categorizationStatus: 'pending',
              parserVersion: PARSER_VERSION,
              parserUsed: 'PwaShareTargetParser',
              linkedExpenseId: null,
              selectedCategory: parsed.inferredCategory,
              description: null,
              isTestSample: false,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            };
            upsertLocalDetected(syntheticTx);
            setActivePopupTransaction(syntheticTx);
            return;
          }
          setIsSideDockOpen(true);
          return;
        }

        if (isQuickAdd) {
          const amt = Number(explicitAmount);
          if (Number.isFinite(amt) && amt > 0) {
            const syntheticTx: DetectedTransaction = {
              id: `upi_link_${Date.now().toString(36)}`,
              userId,
              amountPaise: Math.round(amt * 100),
              amountRupees: Math.round(amt * 100) / 100,
              currency: 'INR',
              sourceApp: explicitApp,
              sourceAppId: 'generic_upi',
              sourcePackage: 'com.hackifypro.mymoney.deeplink',
              transactionDirection: 'outgoing',
              merchantName: explicitMerchant || null,
              upiId: null,
              upiTransactionId: null,
              utrNumber: null,
              rrn: null,
              transactionTimestamp: new Date().toISOString(),
              notificationTimestamp: new Date().toISOString(),
              paymentStatus: 'completed',
              rawDataHash: computeNotificationHash({ packageName: 'deeplink', title: explicitReason, text: `${amt}` }),
              detectionConfidence: 1,
              verificationStatus: 'partial',
              categorizationStatus: 'pending',
              parserVersion: PARSER_VERSION,
              parserUsed: 'DeepLinkQuickAdd',
              linkedExpenseId: null,
              selectedCategory: explicitReason ? inferCategoryFromReason(explicitReason, explicitMerchant) : null,
              description: explicitReason || null,
              isTestSample: false,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            };
            setActivePopupTransaction(syntheticTx);
          } else {
            setIsSideDockOpen(true);
          }
        }
      } catch {
        // ignore malformed query strings
      }
    };

    handleQuickShareOrDeepLink();

    const handleSwMessage = (event: MessageEvent) => {
      const data = event?.data;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'OPEN_SIDE_QUICK_ADD') {
        setIsSideDockOpen(true);
      } else if (data.type === 'UPI_NOTIFICATION_QUICK_ADD' && data.payload) {
        const p = data.payload;
        if (p.reason && Number(p.amount) > 0) {
          void upiDetectionApi
            .quickAutoAdd({
              detectedId: p.detectedId,
              amount: Number(p.amount),
              reason: String(p.reason),
              merchantName: p.merchantName || null,
              sourceApp: p.sourceApp || 'UPI',
              autoAdded: true,
            })
            .then(() => {
              void refreshTransactions();
              toast.success('Expense Auto-Added', `₹${p.amount} saved for ${p.reason}`);
            })
            .catch(() => {});
        } else {
          setIsSideDockOpen(true);
        }
      }
    };

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', handleSwMessage);
    }

    return () => {
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', handleSwMessage);
      }
    };
  }, [userId, upsertLocalDetected, refreshTransactions, toast]);

  const updateSettings = useCallback(
    async (patch: Partial<ExpenseDetectionSettings>) => {
      const optimistic: ExpenseDetectionSettings = {
        ...settingsRef.current,
        ...patch,
        supportedApps: patch.supportedApps
          ? { ...settingsRef.current.supportedApps, ...patch.supportedApps }
          : settingsRef.current.supportedApps,
        updatedAt: new Date().toISOString(),
      };
      setSettings(optimistic);
      if (userId) saveCachedJson(`${SETTINGS_CACHE_PREFIX}${userId}`, optimistic);
      syncConfigToNativeBridge(optimistic);

      const nextStatus = verifyNotificationAccessStatus(optimistic.enabled);
      prevPermissionRef.current = nextStatus;
      setPermissionStatus(nextStatus);
      setOverlayPermissionStatus(verifyOverlayPermissionStatus());

      try {
        const saved = await upiDetectionApi.updateSettings(optimistic);
        setSettings(saved);
        if (userId) saveCachedJson(`${SETTINGS_CACHE_PREFIX}${userId}`, saved);
      } catch {
        // Keep optimistic local preference synced when offline
      }
    },
    [userId]
  );

  const toggleDetectionEnabled = useCallback(
    async (enabled: boolean) => {
      await updateSettings({ enabled });
      toast.info(
        enabled ? 'Automatic Detection Enabled' : 'Automatic Detection Disabled',
        enabled
          ? platform === 'android_native_bridge'
            ? 'Outgoing UPI payment notifications will be processed according to your app preferences.'
            : 'Preference saved. Live capture runs automatically on Android devices with Notification Access granted.'
          : 'Background UPI notification processing is stopped.'
      );
    },
    [updateSettings, toast, platform]
  );

  const toggleSupportedApp = useCallback(
    async (appId: string, enabled: boolean) => {
      await updateSettings({
        supportedApps: {
          ...settingsRef.current.supportedApps,
          [appId]: enabled,
        },
      });
    },
    [updateSettings]
  );

  const toggleAutoPopup = useCallback(
    async (enabled: boolean) => {
      await updateSettings({ autoPopupEnabled: enabled });
    },
    [updateSettings]
  );

  const toggleSideDockEnabled = useCallback(
    async (enabled: boolean) => {
      await updateSettings({ sideDockEnabled: enabled });
      if (!enabled) setIsSideDockOpen(false);
    },
    [updateSettings]
  );

  const toggleAutoSaveOnReason = useCallback(
    async (enabled: boolean) => {
      await updateSettings({ autoSaveOnReason: enabled });
    },
    [updateSettings]
  );

  const toggleOverlayBubbleEnabled = useCallback(
    async (enabled: boolean) => {
      await updateSettings({ overlayBubbleEnabled: enabled });
    },
    [updateSettings]
  );

  const closeOnboarding = useCallback(
    async (markCompleted = true) => {
      setIsOnboardingOpen(false);
      if (markCompleted && userId) {
        if (typeof window !== 'undefined') {
          localStorage.setItem(`${ONBOARDING_DISMISSED_PREFIX}${userId}`, '1');
        }
        await updateSettings({ onboardingCompleted: true });
      }
    },
    [userId, updateSettings]
  );

  const runSanitizedParserTest = useCallback(
    async (sample: RawNotificationInput) => {
      return ingestNotification({
        ...sample,
        notificationTimestamp: new Date().toISOString(),
        isTestSample: true,
      });
    },
    [ingestNotification]
  );

  const saveCategorizedExpense = useCallback(
    async (
      detected: DetectedTransaction,
      category: UpiExpenseCategoryId,
      description?: string
    ): Promise<boolean> => {
      // Prevent duplicate ledger expenses if already categorized
      const alreadyLinked = transactions.find(
        (t) => t.metadata?.detected_transaction_id === detected.id
      );
      if (alreadyLinked || detected.categorizationStatus === 'categorized') {
        toast.info('Already Saved', 'This detected UPI payment is already recorded in your ledger.');
        setActivePopupTransaction((curr) => (curr?.id === detected.id ? null : curr));
        return true;
      }

      const payload = mapUpiCategoryToExpensePayload(detected, category, description);
      await addTransaction(payload);

      // Find the freshly inserted transaction ID if available, else deterministic link reference
      const linkedExpenseId = `upi_exp_${detected.id}`;
      const updatedLocal: DetectedTransaction = {
        ...detected,
        categorizationStatus: 'categorized',
        selectedCategory: category,
        description: (description || '').trim() || null,
        linkedExpenseId,
        updatedAt: new Date().toISOString(),
      };
      upsertLocalDetected(updatedLocal);
      setActivePopupTransaction((curr) => (curr?.id === detected.id ? null : curr));

      upiDetectionApi
        .categorize(detected.id, {
          category,
          description: (description || '').trim(),
          linkedExpenseId,
        })
        .catch(() => {});

      toast.success(
        'Expense Saved',
        `₹${detected.amountRupees.toLocaleString('en-IN')} (${category}) added to your ledger.`
      );
      return true;
    },
    [transactions, addTransaction, upsertLocalDetected, toast]
  );

  const quickAutoAddExpense = useCallback(
    async (
      params: QuickAutoAddParams
    ): Promise<{ success: boolean; category: UpiExpenseCategoryId; message?: string }> => {
      const cleanReason = String(params.reason || '').trim();
      if (!cleanReason) {
        return {
          success: false,
          category: 'Other',
          message: 'Please enter what you spent this amount on.',
        };
      }

      const detected = params.detected || null;
      const amount = detected ? detected.amountRupees : Number(params.amount);
      if (!Number.isFinite(amount) || amount <= 0) {
        return {
          success: false,
          category: 'Other',
          message: 'Please enter a valid amount.',
        };
      }

      const merchantName = detected?.merchantName || params.merchantName || null;
      const resolvedCategory =
        params.category || inferCategoryFromReason(cleanReason, merchantName);

      if (detected) {
        const alreadyLinked = transactions.find(
          (t) => t.metadata?.detected_transaction_id === detected.id
        );
        if (alreadyLinked || detected.categorizationStatus === 'categorized') {
          setActivePopupTransaction((curr) => (curr?.id === detected.id ? null : curr));
          return {
            success: true,
            category: detected.selectedCategory || resolvedCategory,
            message: 'Already saved to ledger.',
          };
        }
      }

      try {
        if (typeof navigator === 'undefined' || navigator.onLine) {
          const isPersistedDetected =
            detected &&
            !detected.id.startsWith('upi_share_') &&
            !detected.id.startsWith('upi_link_');

          const res = await upiDetectionApi.quickAutoAdd({
            detectedId: isPersistedDetected ? detected.id : undefined,
            amount,
            reason: cleanReason,
            category: resolvedCategory,
            sourceApp: detected?.sourceApp || params.sourceApp || 'UPI Quick Add',
            sourceAppId: detected?.sourceAppId,
            sourcePackage: detected?.sourcePackage,
            merchantName,
            upiId: detected?.upiId || params.upiId || null,
            utrNumber: detected?.utrNumber || params.utrNumber || null,
            rrn: detected?.rrn || params.rrn || null,
            upiTransactionId: detected?.upiTransactionId || params.upiTransactionId || null,
            autoAdded: params.autoAdded ?? true,
          });

          if (res.success) {
            if (detected) {
              const updatedLocal: DetectedTransaction = res.detected || {
                ...detected,
                categorizationStatus: 'categorized',
                selectedCategory: res.inferredCategory || resolvedCategory,
                description: cleanReason,
                linkedExpenseId: res.transaction?.id ? String(res.transaction.id) : `exp_${detected.id}`,
                updatedAt: new Date().toISOString(),
              };
              upsertLocalDetected(updatedLocal);
              setActivePopupTransaction((curr) => (curr?.id === detected.id ? null : curr));
            }
            await refreshTransactions().catch(() => {});
            const finalCat = res.inferredCategory || resolvedCategory;
            toast.success(
              'Expense Added Automatically',
              `₹${amount.toLocaleString('en-IN')} (${finalCat}) · ${cleanReason}`
            );
            return { success: true, category: finalCat };
          }
        }
      } catch {
        // Fallback to local/offline addTransaction below so the user never loses a transaction
      }

      // Offline / fallback write path via ExpenseContext
      const syntheticDetected: DetectedTransaction = detected || {
        id: `upi_quick_${Date.now().toString(36)}`,
        userId,
        amountPaise: Math.round(amount * 100),
        amountRupees: Math.round(amount * 100) / 100,
        currency: 'INR',
        sourceApp: params.sourceApp || 'UPI Quick Add',
        sourceAppId: 'generic_upi',
        sourcePackage: 'com.hackifypro.mymoney.quickadd',
        transactionDirection: 'outgoing',
        merchantName,
        upiId: params.upiId || null,
        upiTransactionId: params.upiTransactionId || null,
        utrNumber: params.utrNumber || null,
        rrn: params.rrn || null,
        transactionTimestamp: new Date().toISOString(),
        notificationTimestamp: new Date().toISOString(),
        paymentStatus: 'completed',
        rawDataHash: computeNotificationHash({
          packageName: 'quickadd',
          title: cleanReason,
          text: `${amount}`,
        }),
        detectionConfidence: 1,
        verificationStatus: 'partial',
        categorizationStatus: 'categorized',
        parserVersion: PARSER_VERSION,
        parserUsed: 'QuickAddAutoCategorizer',
        linkedExpenseId: null,
        selectedCategory: resolvedCategory,
        description: cleanReason,
        isTestSample: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      const payload = mapUpiCategoryToExpensePayload(
        syntheticDetected,
        resolvedCategory,
        cleanReason
      );
      payload.title = merchantName ? `${cleanReason} (${merchantName})`.slice(0, 120) : cleanReason.slice(0, 120);
      await addTransaction(payload);

      if (detected) {
        const linkedId = `upi_exp_${detected.id}`;
        upsertLocalDetected({
          ...detected,
          categorizationStatus: 'categorized',
          selectedCategory: resolvedCategory,
          description: cleanReason,
          linkedExpenseId: linkedId,
          updatedAt: new Date().toISOString(),
        });
        setActivePopupTransaction((curr) => (curr?.id === detected.id ? null : curr));
        upiDetectionApi
          .categorize(detected.id, {
            category: resolvedCategory,
            description: cleanReason,
            linkedExpenseId: linkedId,
          })
          .catch(() => {});
      }

      toast.success(
        'Expense Added Automatically',
        `₹${amount.toLocaleString('en-IN')} (${resolvedCategory}) · ${cleanReason}`
      );
      return { success: true, category: resolvedCategory };
    },
    [transactions, userId, upsertLocalDetected, refreshTransactions, addTransaction, toast]
  );

  const dismissDetectedTransaction = useCallback(
    async (detectedId: string) => {
      const target = detectedRef.current.find((d) => d.id === detectedId);
      if (target) {
        upsertLocalDetected({
          ...target,
          categorizationStatus: 'dismissed',
          updatedAt: new Date().toISOString(),
        });
      }
      setActivePopupTransaction((curr) => (curr?.id === detectedId ? null : curr));
      upiDetectionApi.dismiss(detectedId).catch(() => {});
    },
    [upsertLocalDetected]
  );

  const remindLaterDetectedTransaction = useCallback(
    async (detectedId: string) => {
      const target = detectedRef.current.find((d) => d.id === detectedId);
      if (target) {
        upsertLocalDetected({
          ...target,
          categorizationStatus: 'remind_later',
          updatedAt: new Date().toISOString(),
        });
      }
      setActivePopupTransaction((curr) => (curr?.id === detectedId ? null : curr));
      upiDetectionApi.remindLater(detectedId).catch(() => {});
      toast.info(
        'Saved to Pending Expenses',
        'You can categorize this UPI payment later from Dashboard or Settings.'
      );
    },
    [upsertLocalDetected, toast]
  );

  const editDetectedTransaction = useCallback(
    async (
      detected: DetectedTransaction,
      category: UpiExpenseCategoryId,
      description: string
    ): Promise<boolean> => {
      const updatedLocal: DetectedTransaction = {
        ...detected,
        selectedCategory: category,
        description: description.trim() || null,
        updatedAt: new Date().toISOString(),
      };
      upsertLocalDetected(updatedLocal);

      // Update linked expense in ExpenseContext while preserving original UPI payment metadata
      const linkedTx = transactions.find(
        (t) => t.metadata?.detected_transaction_id === detected.id
      );
      if (linkedTx) {
        const mapped = mapUpiCategoryToExpensePayload(detected, category, description);
        await editTransaction(linkedTx.id, {
          category: mapped.category,
          subcategory: mapped.subcategory,
          description: mapped.description,
          metadata: {
            ...(linkedTx.metadata || {}),
            ...(mapped.metadata || {}),
            upi_popup_category: category,
          },
        });
      }

      upiDetectionApi
        .editDetected(detected.id, { category, description: description.trim() })
        .catch(() => {});
      toast.success('Expense Updated', 'Category and description updated while preserving payment metadata.');
      return true;
    },
    [transactions, editTransaction, upsertLocalDetected, toast]
  );

  const resetDetectionConfiguration = useCallback(
    async (clearHistory = true) => {
      const defaults = getDefaultDetectionSettings();
      setSettings(defaults);
      if (clearHistory) {
        setDetectedList([]);
        setActivePopupTransaction(null);
      }
      if (userId && typeof window !== 'undefined') {
        localStorage.removeItem(`${ONBOARDING_DISMISSED_PREFIX}${userId}`);
        saveCachedJson(`${SETTINGS_CACHE_PREFIX}${userId}`, defaults);
        if (clearHistory) {
          saveCachedJson(`${DETECTED_CACHE_PREFIX}${userId}`, []);
          saveOfflineNotificationQueue(userId, []);
          setOfflineQueueCount(0);
        }
      }
      syncConfigToNativeBridge(defaults);
      const nextStatus = verifyNotificationAccessStatus(false);
      prevPermissionRef.current = nextStatus;
      setPermissionStatus(nextStatus);

      upiDetectionApi.resetConfiguration(clearHistory).catch(() => {});
      toast.success(
        'Detection Configuration Reset',
        clearHistory
          ? 'Automatic UPI detection preferences and pending detection history were cleared.'
          : 'Automatic UPI detection preferences were restored to defaults.'
      );
    },
    [userId, toast]
  );

  const pendingTransactions = detectedList.filter(
    (tx) => tx.categorizationStatus === 'pending' || tx.categorizationStatus === 'remind_later'
  );
  const categorizedTransactions = detectedList.filter(
    (tx) => tx.categorizationStatus === 'categorized'
  );
  const dismissedTransactions = detectedList.filter(
    (tx) => tx.categorizationStatus === 'dismissed'
  );

  const serviceStatus: 'running' | 'paused' | 'stopped' | 'unavailable' =
    platform !== 'android_native_bridge'
      ? 'unavailable'
      : !settings.enabled
        ? 'stopped'
        : permissionStatus === 'granted'
          ? 'running'
          : 'paused';

  return (
    <UpiDetectionContext.Provider
      value={{
        platform,
        permissionStatus,
        overlayPermissionStatus,
        serviceStatus,
        settings,
        pendingTransactions,
        categorizedTransactions,
        dismissedTransactions,
        activePopupTransaction,
        isSideDockOpen,
        openSideDock: () => setIsSideDockOpen(true),
        closeSideDock: () => setIsSideDockOpen(false),
        toggleSideDockOpen: () => setIsSideDockOpen((prev) => !prev),
        offlineQueueCount,
        isLoading,
        isOnboardingOpen,
        openOnboarding: () => setIsOnboardingOpen(true),
        closeOnboarding,
        refreshPermissionStatus,
        openNotificationSettings: openAndroidNotificationSettings,
        openOverlaySettings: openAndroidOverlaySettings,
        updateSettings,
        toggleDetectionEnabled,
        toggleSupportedApp,
        toggleAutoPopup,
        toggleSideDockEnabled,
        toggleAutoSaveOnReason,
        toggleOverlayBubbleEnabled,
        ingestNotification,
        runSanitizedParserTest,
        openPopupForDetected: (tx) => setActivePopupTransaction(tx),
        closeActivePopup: () => setActivePopupTransaction(null),
        saveCategorizedExpense,
        quickAutoAddExpense,
        dismissDetectedTransaction,
        remindLaterDetectedTransaction,
        editDetectedTransaction,
        resetDetectionConfiguration,
        flushOfflineQueue,
      }}
    >
      {children}
    </UpiDetectionContext.Provider>
  );
};

export function useUpiDetection(): UpiDetectionContextValue {
  const ctx = useContext(UpiDetectionContext);
  if (!ctx) {
    throw new Error('useUpiDetection must be used inside UpiDetectionProvider');
  }
  return ctx;
}
