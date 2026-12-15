import React, { useState, useEffect, useRef } from 'react';
import {
  X,
  Plus,
  Check,
  ClipboardPaste,
  Settings,
  AlertCircle,
  GripVertical,
  CheckCircle2,
} from 'lucide-react';
import { useUpiDetection } from '../../context/UpiDetectionContext';
import {
  UPI_EXPENSE_CATEGORIES,
  QUICK_REASON_PRESETS,
  QUICK_ADD_AUTO_SAVE_DELAY_MS,
  inferCategoryFromReason,
  parseManualOrSmsPaymentText,
  type UpiExpenseCategoryId,
} from '../../lib/upiDetectionEngine';
import { formatINR } from '../../lib/dateUtils';

const DOCK_Y_STORAGE_KEY = 'mmm_side_dock_top_pct_v1';

interface SideQuickExpenseDockProps {
  visible: boolean;
  onOpenSettings?: () => void;
}

export const SideQuickExpenseDock: React.FC<SideQuickExpenseDockProps> = ({
  visible,
  onOpenSettings,
}) => {
  const {
    settings,
    pendingTransactions,
    activePopupTransaction,
    isSideDockOpen,
    openSideDock,
    closeSideDock,
    quickAutoAddExpense,
  } = useUpiDetection();

  const [topPct, setTopPct] = useState<number>(() => {
    if (typeof window === 'undefined') return 38;
    try {
      const saved = Number(localStorage.getItem(DOCK_Y_STORAGE_KEY));
      return Number.isFinite(saved) && saved >= 20 && saved <= 64 ? saved : 38;
    } catch {
      return 38;
    }
  });

  const [usePendingTx, setUsePendingTx] = useState(true);
  const [amountInput, setAmountInput] = useState('');
  const [reason, setReason] = useState('');
  const [pasteText, setPasteText] = useState('');
  const [showPasteBox, setShowPasteBox] = useState(false);
  const [showCategoryPicker, setShowCategoryPicker] = useState(false);
  const [parsedMerchant, setParsedMerchant] = useState<string | null>(null);
  const [parsedSourceApp, setParsedSourceApp] = useState<string>('Quick Side Add');
  const [parsedUtr, setParsedUtr] = useState<string | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<UpiExpenseCategoryId>('Other');
  const [hasManualCategory, setHasManualCategory] = useState(false);
  const [autoAddPaused, setAutoAddPaused] = useState(false);
  const [countdownActive, setCountdownActive] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastSavedSummary, setLastSavedSummary] = useState<string | null>(null);

  const amountRef = useRef<HTMLInputElement | null>(null);
  const reasonRef = useRef<HTMLInputElement | null>(null);
  const dragStartYRef = useRef<number | null>(null);
  const dragStartPctRef = useRef<number>(topPct);
  const didDragRef = useRef(false);
  const autoSavedKeyRef = useRef<string>('');

  const topPending = usePendingTx && pendingTransactions.length > 0 ? pendingTransactions[0] : null;

  useEffect(() => {
    if (!isSideDockOpen) {
      setCountdownActive(false);
      return;
    }
    setErrorMsg(null);
    setAutoAddPaused(false);
    setShowCategoryPicker(false);
    autoSavedKeyRef.current = '';
    const t = setTimeout(() => {
      if (topPending) {
        reasonRef.current?.focus();
      } else {
        amountRef.current?.focus();
      }
    }, 100);
    return () => clearTimeout(t);
  }, [isSideDockOpen, topPending]);

  // Auto-infer category cleanly from reason & detected merchant
  useEffect(() => {
    if (hasManualCategory) return;
    const merchant = topPending?.merchantName || parsedMerchant;
    setSelectedCategory(inferCategoryFromReason(reason, merchant));
  }, [reason, topPending, parsedMerchant, hasManualCategory]);

  // Parse pasted payment notification / SMS text and auto-fill Amount, Merchant, App, UTR, Category
  const handlePasteTextChange = (raw: string) => {
    setPasteText(raw);
    setErrorMsg(null);
    const parsed = parseManualOrSmsPaymentText(raw);
    if (parsed) {
      setAmountInput(String(parsed.amountRupees));
      setParsedMerchant(parsed.merchantName);
      setParsedSourceApp(parsed.sourceApp);
      setParsedUtr(parsed.utrNumber || parsed.rrn || parsed.upiTransactionId);
      if (!hasManualCategory) {
        setSelectedCategory(parsed.inferredCategory);
      }
      setShowPasteBox(false);
      setTimeout(() => reasonRef.current?.focus(), 60);
    }
  };

  // Auto-save right after user finishes typing what they spent it on
  useEffect(() => {
    if (!isSideDockOpen || !settings.autoSaveOnReason || autoAddPaused || isSaving) {
      setCountdownActive(false);
      return;
    }

    const cleanReason = reason.trim();
    const numericAmount = topPending ? topPending.amountRupees : Number(amountInput);
    if (cleanReason.length < 2 || !Number.isFinite(numericAmount) || numericAmount <= 0) {
      setCountdownActive(false);
      return;
    }

    const currentKey = `${topPending?.id || 'manual'}:${numericAmount}:${cleanReason}:${selectedCategory}`;
    if (autoSavedKeyRef.current === currentKey) return;

    setCountdownActive(true);
    const timer = window.setTimeout(async () => {
      if (autoSavedKeyRef.current === currentKey) return;
      autoSavedKeyRef.current = currentKey;
      setCountdownActive(false);
      setIsSaving(true);
      try {
        const res = await quickAutoAddExpense({
          detected: topPending,
          amount: numericAmount,
          reason: cleanReason,
          category: selectedCategory,
          sourceApp: topPending?.sourceApp || parsedSourceApp,
          merchantName: topPending?.merchantName || parsedMerchant,
          utrNumber: topPending?.utrNumber || parsedUtr,
          autoAdded: true,
        });
        if (res.success) {
          setLastSavedSummary(`₹${numericAmount.toLocaleString('en-IN')} (${res.category}) added`);
          setAmountInput('');
          setReason('');
          setPasteText('');
          setParsedMerchant(null);
          setParsedSourceApp('Quick Side Add');
          setParsedUtr(null);
          setHasManualCategory(false);
          setShowCategoryPicker(false);
          setTimeout(() => setLastSavedSummary(null), 3200);
        } else {
          autoSavedKeyRef.current = '';
          setErrorMsg(res.message || 'Unable to add transaction.');
        }
      } catch (err: any) {
        autoSavedKeyRef.current = '';
        setErrorMsg(err?.message || 'Unable to save expense.');
      } finally {
        setIsSaving(false);
      }
    }, QUICK_ADD_AUTO_SAVE_DELAY_MS);

    return () => window.clearTimeout(timer);
  }, [
    isSideDockOpen,
    settings.autoSaveOnReason,
    autoAddPaused,
    isSaving,
    reason,
    amountInput,
    topPending,
    selectedCategory,
    parsedSourceApp,
    parsedMerchant,
    parsedUtr,
    quickAutoAddExpense,
  ]);

  if (!visible || !settings.sideDockEnabled) {
    return null;
  }

  if (activePopupTransaction && !isSideDockOpen) {
    return null;
  }

  const handleManualSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const cleanReason = reason.trim();
    const numericAmount = topPending ? topPending.amountRupees : Number(amountInput);

    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      setErrorMsg('Enter amount paid.');
      amountRef.current?.focus();
      return;
    }
    if (!cleanReason) {
      setErrorMsg('Type what you spent this amount on.');
      reasonRef.current?.focus();
      return;
    }
    if (isSaving) return;

    const currentKey = `${topPending?.id || 'manual'}:${numericAmount}:${cleanReason}:${selectedCategory}`;
    autoSavedKeyRef.current = currentKey;
    setCountdownActive(false);
    setErrorMsg(null);
    setIsSaving(true);
    try {
      const res = await quickAutoAddExpense({
        detected: topPending,
        amount: numericAmount,
        reason: cleanReason,
        category: selectedCategory,
        sourceApp: topPending?.sourceApp || parsedSourceApp,
        merchantName: topPending?.merchantName || parsedMerchant,
        utrNumber: topPending?.utrNumber || parsedUtr,
        autoAdded: false,
      });
      if (res.success) {
        setLastSavedSummary(`₹${numericAmount.toLocaleString('en-IN')} (${res.category}) added`);
        setAmountInput('');
        setReason('');
        setPasteText('');
        setParsedMerchant(null);
        setParsedSourceApp('Quick Side Add');
        setParsedUtr(null);
        setHasManualCategory(false);
        setShowCategoryPicker(false);
        setTimeout(() => setLastSavedSummary(null), 3200);
      } else {
        autoSavedKeyRef.current = '';
        setErrorMsg(res.message || 'Unable to add transaction.');
      }
    } catch (err: any) {
      autoSavedKeyRef.current = '';
      setErrorMsg(err?.message || 'Unable to add transaction.');
    } finally {
      setIsSaving(false);
    }
  };

  const handlePresetClick = async (preset: (typeof QUICK_REASON_PRESETS)[number]) => {
    const numericAmount = topPending ? topPending.amountRupees : Number(amountInput);
    setReason(preset.reason);
    setSelectedCategory(preset.category);
    setHasManualCategory(true);
    setErrorMsg(null);

    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      setErrorMsg('Enter amount first.');
      amountRef.current?.focus();
      return;
    }
    if (isSaving) return;

    const currentKey = `${topPending?.id || 'manual'}:${numericAmount}:${preset.reason}:${preset.category}`;
    autoSavedKeyRef.current = currentKey;
    setCountdownActive(false);
    setIsSaving(true);
    try {
      const res = await quickAutoAddExpense({
        detected: topPending,
        amount: numericAmount,
        reason: preset.reason,
        category: preset.category,
        sourceApp: topPending?.sourceApp || parsedSourceApp,
        merchantName: topPending?.merchantName || parsedMerchant,
        utrNumber: topPending?.utrNumber || parsedUtr,
        autoAdded: true,
      });
      if (res.success) {
        setLastSavedSummary(`₹${numericAmount.toLocaleString('en-IN')} (${res.category}) added`);
        setAmountInput('');
        setReason('');
        setPasteText('');
        setParsedMerchant(null);
        setParsedSourceApp('Quick Side Add');
        setParsedUtr(null);
        setHasManualCategory(false);
        setTimeout(() => setLastSavedSummary(null), 3200);
      }
    } catch (err: any) {
      autoSavedKeyRef.current = '';
      setErrorMsg(err?.message || 'Unable to save expense.');
    } finally {
      setIsSaving(false);
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    dragStartYRef.current = e.clientY;
    dragStartPctRef.current = topPct;
    didDragRef.current = false;
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (dragStartYRef.current === null || typeof window === 'undefined') return;
    const dy = e.clientY - dragStartYRef.current;
    if (Math.abs(dy) > 6) {
      didDragRef.current = true;
      const deltaPct = (dy / window.innerHeight) * 100;
      const clamped = Math.min(64, Math.max(20, Math.round(dragStartPctRef.current + deltaPct)));
      setTopPct(clamped);
    }
  };

  const handlePointerUp = () => {
    if (didDragRef.current && typeof window !== 'undefined') {
      try {
        localStorage.setItem(DOCK_Y_STORAGE_KEY, String(topPct));
      } catch {}
    } else if (dragStartYRef.current !== null) {
      openSideDock();
    }
    dragStartYRef.current = null;
  };

  const autoFillParts = [
    selectedCategory,
    topPending || parsedUtr || parsedSourceApp !== 'Quick Side Add' ? 'UPI' : 'Expense',
    'Today',
  ];

  return (
    <>
      {/* Always-On Right-Edge Side Handle */}
      {!isSideDockOpen && (
        <aside
          aria-label="Always-On Side Quick Add Handle"
          style={{ top: `${topPct}%` }}
          className="fixed right-0 z-[72] -translate-y-1/2 pointer-events-auto select-none"
        >
          <button
            type="button"
            data-testid="side-quick-add-handle"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onClick={(e) => {
              if (e.detail === 0) openSideDock();
            }}
            aria-label="Open quick expense side popup"
            title="Quick Expense Add (drag vertically)"
            className="relative flex flex-col items-center justify-center gap-0.5 w-10 min-h-[52px] py-2 pl-1.5 pr-1 rounded-l-xl bg-emerald-700 hover:bg-emerald-800 text-white shadow-md border-y border-l border-emerald-600 transition-colors cursor-pointer touch-none"
          >
            <div className="flex items-center">
              <GripVertical className="w-3 h-3 text-emerald-200/80 -ml-0.5 hidden sm:block" />
              <span className="text-sm font-bold leading-none">₹</span>
            </div>
            <span className="text-[10px] font-semibold leading-none text-emerald-50 flex items-center gap-0.5">
              <Plus className="w-2.5 h-2.5" />
              Add
            </span>

            {pendingTransactions.length > 0 && (
              <span
                aria-label={`${pendingTransactions.length} pending payments`}
                className="absolute -top-1.5 -left-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-amber-500 text-slate-950 text-[10px] font-bold flex items-center justify-center shadow ring-2 ring-white dark:ring-slate-900 tabular-nums"
              >
                {pendingTransactions.length}
              </span>
            )}
          </button>
        </aside>
      )}

      {/* Compact Side Quick-Add Popup */}
      {isSideDockOpen && (
        <aside
          aria-label="Side Quick Expense Add Popup"
          data-testid="side-quick-add-panel"
          className="fixed right-2 sm:right-4 top-1/2 -translate-y-1/2 z-[84] w-[calc(100%-1rem)] max-w-[370px] max-h-[82dvh] overflow-y-auto pointer-events-auto rounded-2xl shadow-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900"
        >
          {/* Clean Hairline Header */}
          <div className="flex items-center justify-between gap-3 px-4 pt-3.5 pb-3 border-b border-slate-100 dark:border-slate-800">
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                {topPending
                  ? formatINR(topPending.amountRupees, topPending.amountPaise % 100 !== 0)
                  : 'Quick Expense Add'}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                {topPending
                  ? [topPending.sourceApp, topPending.merchantName].filter(Boolean).join(' · ')
                  : 'Sirf kis chiz ke liye kharch kiya likho — baki auto fill'}
              </p>
            </div>
            <button
              type="button"
              onClick={closeSideDock}
              aria-label="Close side quick add"
              className="min-w-[40px] min-h-[40px] -mr-1.5 flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <form onSubmit={handleManualSubmit} className="p-4 space-y-3 text-xs">
            {lastSavedSummary && (
              <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-400 font-semibold text-xs">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{lastSavedSummary}</span>
              </div>
            )}

            {pendingTransactions.length > 0 && (
              <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-100 dark:border-slate-800 text-xs">
                <span className="font-medium text-amber-700 dark:text-amber-300 truncate">
                  {pendingTransactions.length} detected UPI payment waiting
                </span>
                <button
                  type="button"
                  onClick={() => setUsePendingTx((p) => !p)}
                  className="font-semibold text-slate-700 dark:text-slate-200 underline cursor-pointer shrink-0"
                >
                  {usePendingTx ? 'Enter New' : 'Use Detected'}
                </button>
              </div>
            )}

            {/* If no detected payment selected, show Amount + SMS Paste auto-fill */}
            {!topPending && (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="side-dock-amount"
                    className="font-semibold text-slate-800 dark:text-slate-200"
                  >
                    Amount (₹)
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowPasteBox((v) => !v)}
                    className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
                  >
                    <ClipboardPaste className="w-3.5 h-3.5" />
                    <span>{showPasteBox ? 'Hide SMS' : 'Auto-fill from SMS'}</span>
                  </button>
                </div>

                {showPasteBox && (
                  <textarea
                    rows={2}
                    value={pasteText}
                    onChange={(e) => handlePasteTextChange(e.target.value)}
                    placeholder="Paste GPay / PhonePe / bank debit SMS to auto-fill amount & merchant"
                    className="w-full px-3 py-2 rounded-xl text-xs bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-emerald-600"
                  />
                )}

                <div className="relative">
                  <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-sm font-semibold text-slate-500">
                    ₹
                  </span>
                  <input
                    ref={amountRef}
                    id="side-dock-amount"
                    type="number"
                    inputMode="decimal"
                    min="1"
                    step="0.01"
                    value={amountInput}
                    onPaste={(e) => {
                      const pasted = e.clipboardData.getData('text');
                      if (pasted && /[a-zA-Z₹]/.test(pasted)) {
                        const parsed = parseManualOrSmsPaymentText(pasted);
                        if (parsed) {
                          e.preventDefault();
                          handlePasteTextChange(pasted);
                        }
                      }
                    }}
                    onChange={(e) => {
                      setAmountInput(e.target.value);
                      setErrorMsg(null);
                    }}
                    placeholder="0"
                    className="w-full pl-8 pr-3 py-2 rounded-xl text-base font-bold tabular-nums bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-600"
                  />
                </div>

                {(parsedMerchant || parsedUtr) && (
                  <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                    {[parsedSourceApp, parsedMerchant, parsedUtr ? `Ref ${parsedUtr}` : null]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                )}
              </div>
            )}

            {/* Primary Reason Field */}
            <div className="space-y-1.5">
              <label
                htmlFor="side-dock-reason"
                className="block font-semibold text-slate-900 dark:text-slate-100"
              >
                Kis chiz ke liye kharch kiya?
              </label>
              <input
                ref={reasonRef}
                id="side-dock-reason"
                type="text"
                maxLength={120}
                value={reason}
                onChange={(e) => {
                  setReason(e.target.value);
                  setErrorMsg(null);
                }}
                placeholder="e.g. Chai, Petrol, Sabzi, Dawai..."
                className="w-full px-3.5 py-2.5 rounded-xl text-sm bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
              />

              {/* Unboxed Auto-Fill Status Row */}
              <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span className="truncate">
                  {countdownActive ? (
                    <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                      Auto-saving as {selectedCategory}...
                    </span>
                  ) : (
                    <>
                      Auto-fill: <strong className="font-medium text-slate-800 dark:text-slate-200">{autoFillParts.join(' · ')}</strong>
                    </>
                  )}
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  {settings.autoSaveOnReason &&
                    reason.trim().length >= 2 &&
                    (topPending || Number(amountInput) > 0) && (
                      <button
                        type="button"
                        onClick={() => setAutoAddPaused((p) => !p)}
                        className="font-medium text-slate-600 dark:text-slate-300 hover:underline cursor-pointer"
                      >
                        {autoAddPaused ? 'Resume' : 'Pause'}
                      </button>
                    )}
                  <button
                    type="button"
                    onClick={() => setShowCategoryPicker((v) => !v)}
                    className="font-medium text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
                  >
                    {showCategoryPicker ? 'Hide' : 'Change'}
                  </button>
                </div>
              </div>
            </div>

            {showCategoryPicker && (
              <select
                aria-label="Category"
                value={selectedCategory}
                onChange={(e) => {
                  setSelectedCategory(e.target.value as UpiExpenseCategoryId);
                  setHasManualCategory(true);
                  setShowCategoryPicker(false);
                }}
                className="w-full px-3 py-2 rounded-lg text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 font-medium cursor-pointer"
              >
                {UPI_EXPENSE_CATEGORIES.map((cat) => (
                  <option key={cat.id} value={cat.id}>
                    {cat.label} ({cat.mappedCategory})
                  </option>
                ))}
              </select>
            )}

            {/* Quick 1-Tap Reason Buttons */}
            <div className="flex flex-wrap gap-1.5">
              {QUICK_REASON_PRESETS.slice(0, 4).map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  disabled={isSaving}
                  onClick={() => handlePresetClick(preset)}
                  className="min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
                >
                  {preset.label}
                </button>
              ))}
            </div>

            {errorMsg && (
              <div className="flex items-center gap-1.5 text-xs font-medium text-rose-600 dark:text-rose-400">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={isSaving || !reason.trim()}
              className="min-h-[42px] w-full py-2.5 px-4 rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white text-xs font-semibold transition-colors cursor-pointer flex items-center justify-center gap-1.5"
            >
              <Check className="w-3.5 h-3.5" />
              <span>{isSaving ? 'Saving...' : 'Save Expense'}</span>
            </button>

            {onOpenSettings && (
              <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end">
                <button
                  type="button"
                  onClick={() => {
                    closeSideDock();
                    onOpenSettings();
                  }}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-emerald-700 dark:hover:text-emerald-400 cursor-pointer"
                >
                  <Settings className="w-3.5 h-3.5" />
                  <span>Out-of-App Setup</span>
                </button>
              </div>
            )}
          </form>
        </aside>
      )}
    </>
  );
};
