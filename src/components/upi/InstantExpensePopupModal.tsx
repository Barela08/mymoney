import React, { useState, useEffect, useRef } from 'react';
import { X, Check, AlertCircle, Bell } from 'lucide-react';
import { useUpiDetection } from '../../context/UpiDetectionContext';
import {
  UPI_EXPENSE_CATEGORIES,
  QUICK_REASON_PRESETS,
  QUICK_ADD_AUTO_SAVE_DELAY_MS,
  inferCategoryFromReason,
  type UpiExpenseCategoryId,
} from '../../lib/upiDetectionEngine';
import { formatINR } from '../../lib/dateUtils';

export const InstantExpensePopupModal: React.FC = () => {
  const {
    activePopupTransaction,
    pendingTransactions,
    settings,
    openPopupForDetected,
    closeActivePopup,
    quickAutoAddExpense,
    remindLaterDetectedTransaction,
  } = useUpiDetection();

  const [reason, setReason] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<UpiExpenseCategoryId>('Other');
  const [hasManualCategoryOverride, setHasManualCategoryOverride] = useState(false);
  const [showCategoryPicker, setShowCategoryPicker] = useState(false);
  const [autoAddPaused, setAutoAddPaused] = useState(false);
  const [countdownActive, setCountdownActive] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const savedForIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (activePopupTransaction) {
      const initialReason = activePopupTransaction.description || '';
      const initialCat =
        activePopupTransaction.selectedCategory ||
        inferCategoryFromReason(initialReason, activePopupTransaction.merchantName);
      setReason(initialReason);
      setSelectedCategory(initialCat);
      setHasManualCategoryOverride(Boolean(activePopupTransaction.selectedCategory));
      setShowCategoryPicker(false);
      setAutoAddPaused(false);
      setCountdownActive(false);
      setErrorMsg(null);
      setIsSaving(false);
      savedForIdRef.current = null;
      const focusTimer = setTimeout(() => {
        inputRef.current?.focus();
      }, 100);
      return () => clearTimeout(focusTimer);
    }
    return undefined;
  }, [activePopupTransaction]);

  // Live auto-inference of category from typed reason & merchant
  useEffect(() => {
    if (!activePopupTransaction || hasManualCategoryOverride) return;
    setSelectedCategory(inferCategoryFromReason(reason, activePopupTransaction.merchantName));
  }, [reason, activePopupTransaction, hasManualCategoryOverride]);

  // Automatically save transaction right after user finishes typing "Kis chiz ke liye?"
  useEffect(() => {
    if (!activePopupTransaction) return;
    if (!settings.autoSaveOnReason || autoAddPaused || isSaving) {
      setCountdownActive(false);
      return;
    }
    const clean = reason.trim();
    if (clean.length < 2) {
      setCountdownActive(false);
      return;
    }
    if (savedForIdRef.current === activePopupTransaction.id) return;

    setCountdownActive(true);
    const txSnapshot = activePopupTransaction;
    const catSnapshot = hasManualCategoryOverride
      ? selectedCategory
      : inferCategoryFromReason(clean, txSnapshot.merchantName);

    const timer = window.setTimeout(async () => {
      if (savedForIdRef.current === txSnapshot.id) return;
      savedForIdRef.current = txSnapshot.id;
      setCountdownActive(false);
      setIsSaving(true);
      try {
        await quickAutoAddExpense({
          detected: txSnapshot,
          reason: clean,
          category: catSnapshot,
          autoAdded: true,
        });
      } catch (err: any) {
        savedForIdRef.current = null;
        setErrorMsg(err?.message || 'Unable to save expense.');
      } finally {
        setIsSaving(false);
      }
    }, QUICK_ADD_AUTO_SAVE_DELAY_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    reason,
    selectedCategory,
    hasManualCategoryOverride,
    activePopupTransaction,
    settings.autoSaveOnReason,
    autoAddPaused,
    isSaving,
    quickAutoAddExpense,
  ]);

  if (!activePopupTransaction) {
    // Only show standalone bottom trigger if SideQuickExpenseDock is disabled
    if (pendingTransactions.length > 0 && !settings.sideDockEnabled) {
      return (
        <aside
          aria-label="Pending UPI Payments"
          className="fixed bottom-[calc(5.75rem+env(safe-area-inset-bottom,0px))] lg:bottom-6 right-3 sm:right-6 z-[70] pointer-events-auto"
        >
          <button
            type="button"
            onClick={() => openPopupForDetected(pendingTransactions[0])}
            className="flex items-center gap-2 min-h-[44px] px-4 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white shadow-lg text-xs font-semibold transition-colors cursor-pointer"
          >
            <Bell className="w-3.5 h-3.5" />
            <span className="tabular-nums">
              {pendingTransactions.length} Pending UPI{' '}
              {pendingTransactions.length === 1 ? 'Payment' : 'Payments'}
            </span>
          </button>
        </aside>
      );
    }
    return null;
  }

  const tx = activePopupTransaction;

  const handleSave = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const clean = reason.trim();
    if (!clean) {
      setErrorMsg('Type what you spent this amount on.');
      inputRef.current?.focus();
      return;
    }
    if (savedForIdRef.current === tx.id || isSaving) return;
    savedForIdRef.current = tx.id;
    setCountdownActive(false);

    try {
      setIsSaving(true);
      setErrorMsg(null);
      await quickAutoAddExpense({
        detected: tx,
        reason: clean,
        category: selectedCategory,
        autoAdded: false,
      });
    } catch (err: any) {
      savedForIdRef.current = null;
      setErrorMsg(err?.message || 'Unable to save expense.');
    } finally {
      setIsSaving(false);
    }
  };

  const handlePresetTap = async (preset: (typeof QUICK_REASON_PRESETS)[number]) => {
    if (isSaving || savedForIdRef.current === tx.id) return;
    savedForIdRef.current = tx.id;
    setReason(preset.reason);
    setSelectedCategory(preset.category);
    setHasManualCategoryOverride(true);
    setCountdownActive(false);
    setErrorMsg(null);
    setIsSaving(true);
    try {
      await quickAutoAddExpense({
        detected: tx,
        reason: preset.reason,
        category: preset.category,
        autoAdded: true,
      });
    } catch (err: any) {
      savedForIdRef.current = null;
      setErrorMsg(err?.message || 'Unable to save expense.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleDismiss = async () => {
    setCountdownActive(false);
    await remindLaterDetectedTransaction(tx.id);
  };

  const metadataParts = [
    tx.sourceApp,
    tx.merchantName,
    tx.utrNumber ? `Ref ${tx.utrNumber}` : tx.rrn ? `Ref ${tx.rrn}` : null,
  ].filter(Boolean);

  return (
    <aside
      aria-label="Automatic UPI Payment Quick Entry"
      data-testid="instant-expense-popup"
      className="fixed bottom-[calc(5.25rem+env(safe-area-inset-bottom,0px))] lg:bottom-6 right-3 sm:right-6 z-[82] w-[calc(100%-1.5rem)] sm:w-[390px] max-h-[78dvh] overflow-y-auto pointer-events-auto rounded-2xl shadow-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900"
    >
      {/* Clean Single-Row Header */}
      <div className="flex items-start justify-between gap-3 px-4 pt-4 pb-3 border-b border-slate-100 dark:border-slate-800">
        <div className="min-w-0 space-y-0.5">
          <p className="text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 tabular-nums">
            {formatINR(tx.amountRupees, tx.amountPaise % 100 !== 0)}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
            {metadataParts.join(' · ')}
          </p>
        </div>
        <button
          type="button"
          onClick={closeActivePopup}
          aria-label="Close popup"
          className="min-w-[40px] min-h-[40px] -mt-1 -mr-1.5 flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Single-Field Form: Only ask what it was spent for */}
      <form onSubmit={handleSave} className="p-4 space-y-3">
        <div className="space-y-1.5">
          <label
            htmlFor="upi-popup-reason"
            className="block text-xs font-semibold text-slate-900 dark:text-slate-100"
          >
            Kis chiz ke liye kharch kiya?
          </label>
          <input
            ref={inputRef}
            id="upi-popup-reason"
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

          {/* Quiet Unboxed Auto-Fill Summary Line */}
          <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400 pt-0.5">
            <span className="truncate">
              {countdownActive ? (
                <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                  Auto-saving as {selectedCategory}...
                </span>
              ) : (
                <>
                  Auto-fill: <strong className="font-medium text-slate-800 dark:text-slate-200">{selectedCategory}</strong> · UPI · Today
                </>
              )}
            </span>
            <div className="flex items-center gap-2 shrink-0">
              {settings.autoSaveOnReason && reason.trim().length >= 2 && (
                <button
                  type="button"
                  onClick={() => setAutoAddPaused((p) => !p)}
                  className="text-xs font-medium text-slate-600 dark:text-slate-300 hover:underline cursor-pointer"
                >
                  {autoAddPaused ? 'Resume' : 'Pause'}
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowCategoryPicker((v) => !v)}
                className="text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
              >
                {showCategoryPicker ? 'Hide' : 'Change'}
              </button>
            </div>
          </div>
        </div>

        {/* Hidden unless user explicitly taps "Change" */}
        {showCategoryPicker && (
          <select
            aria-label="Category"
            value={selectedCategory}
            onChange={(e) => {
              setSelectedCategory(e.target.value as UpiExpenseCategoryId);
              setHasManualCategoryOverride(true);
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

        {/* Compact Quick-Tap Options */}
        <div className="flex flex-wrap gap-1.5">
          {QUICK_REASON_PRESETS.slice(0, 4).map((preset) => (
            <button
              key={preset.label}
              type="button"
              disabled={isSaving}
              onClick={() => handlePresetTap(preset)}
              className="min-h-[36px] px-2.5 py-1 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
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

        <div className="pt-2 flex items-center justify-between gap-2 border-t border-slate-100 dark:border-slate-800">
          <button
            type="button"
            onClick={handleDismiss}
            disabled={isSaving}
            className="min-h-[40px] px-3.5 py-2 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            Later
          </button>

          <button
            type="submit"
            disabled={isSaving || !reason.trim()}
            className="min-h-[40px] flex-1 py-2 px-4 rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-semibold transition-colors cursor-pointer inline-flex items-center justify-center gap-1.5"
          >
            <Check className="w-3.5 h-3.5" />
            <span>{isSaving ? 'Saving...' : 'Save Expense'}</span>
          </button>
        </div>
      </form>
    </aside>
  );
};
