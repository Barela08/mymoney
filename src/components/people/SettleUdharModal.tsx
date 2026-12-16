import React, { useState, useEffect, useRef } from 'react';
import { X, CheckCircle2, AlertCircle, Loader2 } from 'lucide-react';
import { formatINR } from '../../lib/dateUtils';
import { computePartialSettlement, roundMoney } from '../../lib/sharedUdharEngine';
import { ModalPortal } from '../common/ModalPortal';

interface SettleUdharModalProps {
  isOpen: boolean;
  onClose: () => void;
  personName: string;
  balance?: number;
  outstandingBalance?: number;
  subtitle?: string;
  isLoading?: boolean;
  onConfirm?: (notes?: string, amount?: number) => void | Promise<void>;
  onSuccess?: () => void | Promise<void>;
}

export const SettleUdharModal: React.FC<SettleUdharModalProps> = ({
  isOpen,
  onClose,
  personName,
  balance,
  outstandingBalance,
  subtitle,
  isLoading = false,
  onConfirm,
  onSuccess,
}) => {
  const effectiveBal = balance !== undefined ? balance : (outstandingBalance ?? 0);
  const isPositive = effectiveBal > 0;
  const absBal = roundMoney(Math.abs(effectiveBal));

  const [amountInput, setAmountInput] = useState<string>(absBal > 0 ? String(absBal) : '');
  const [notes, setNotes] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const wasOpenRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false;
      return;
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      setAmountInput(absBal > 0 ? String(absBal) : '');
      setNotes('');
      setErrorMsg(null);
    }
  }, [isOpen, absBal]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isLoading) {
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isLoading]);

  if (!isOpen) return null;

  const previewCalc = computePartialSettlement({
    originalAmount: absBal,
    currentBalance: absBal,
    alreadyPaid: 0,
    requestedAmount: amountInput.trim() === '' ? NaN : Number(amountInput),
  });

  const handleQuickFraction = (fraction: number) => {
    const val = fraction >= 1 ? absBal : roundMoney(Math.max(1, absBal * fraction));
    setAmountInput(String(Math.min(absBal, val)));
    setErrorMsg(null);
  };

  const handleConfirmAction = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!previewCalc.valid) {
      setErrorMsg(previewCalc.error || 'Please enter a valid settlement amount.');
      return;
    }
    setErrorMsg(null);
    const cleanNotes = notes.trim() || undefined;
    if (onConfirm) {
      await onConfirm(cleanNotes, previewCalc.settledAmount);
    } else if (onSuccess) {
      await onSuccess();
    }
  };

  return (
    <ModalPortal>
      <div
        className="fixed inset-0 z-[105] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-950/60 backdrop-blur-sm overscroll-contain animate-fade-in"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settle-udhar-title"
        data-testid="settle-udhar-modal"
        onClick={() => !isLoading && onClose()}
      >
        <div
          onClick={(e) => e.stopPropagation()}
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-t-3xl sm:rounded-3xl w-full max-w-md shadow-2xl overflow-hidden flex flex-col max-h-[92dvh] sm:max-h-[90dvh]"
        >
          {/* Header */}
          <div className="p-5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between bg-slate-50/50 dark:bg-slate-800/40">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-emerald-500/10 text-emerald-600 flex items-center justify-center">
                <CheckCircle2 className="w-5 h-5" />
              </div>
              <div>
                <h3 id="settle-udhar-title" className="text-base font-extrabold text-slate-900 dark:text-slate-100">
                  Settle Udhar (Full or Partial)
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {personName}{subtitle ? ` · ${subtitle}` : ''}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              disabled={isLoading}
              aria-label="Close modal"
              className="p-2 rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer disabled:opacity-50"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Content */}
          <form
            onSubmit={handleConfirmAction}
            className="p-5 pb-[max(1.25rem,env(safe-area-inset-bottom,0px))] space-y-4 text-xs overflow-y-auto flex-1 min-h-0"
          >
            {/* Current Remaining Summary */}
            <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex items-center justify-between">
              <div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 font-semibold">
                  Pending Balance
                </p>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  {isPositive ? 'You will receive' : 'Outstanding amount'}
                </p>
              </div>
              <p className={`text-xl font-black tabular-nums ${isPositive ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                {formatINR(absBal)}
              </p>
            </div>

            {/* Editable Settlement Amount (Supports Partial e.g. ₹50 of ₹100) */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label htmlFor="settle-amount-input" className="text-[11px] font-bold text-slate-700 dark:text-slate-200">
                  Amount to Settle (₹)
                </label>
                <span className="text-[10px] font-semibold text-slate-400">
                  Max {formatINR(absBal)}
                </span>
              </div>

              <div className="relative">
                <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-lg font-black text-slate-400">
                  ₹
                </span>
                <input
                  id="settle-amount-input"
                  data-testid="settle-amount-input"
                  type="number"
                  step="any"
                  min="0.01"
                  max={absBal}
                  required
                  disabled={isLoading}
                  value={amountInput}
                  onChange={(e) => {
                    setAmountInput(e.target.value);
                    setErrorMsg(null);
                  }}
                  placeholder={String(absBal)}
                  className="w-full pl-9 pr-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-lg font-black tabular-nums text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                />
              </div>

              {/* Quick Partial / Full Presets */}
              <div className="grid grid-cols-4 gap-1.5">
                {[
                  { label: '25%', frac: 0.25 },
                  { label: '50%', frac: 0.5 },
                  { label: '75%', frac: 0.75 },
                  { label: 'Full', frac: 1 },
                ].map((opt) => (
                  <button
                    key={opt.label}
                    type="button"
                    disabled={isLoading}
                    data-testid={`settle-preset-${opt.label.toLowerCase().replace('%', 'pct')}`}
                    onClick={() => handleQuickFraction(opt.frac)}
                    className="py-1.5 px-2 rounded-xl text-[11px] font-bold border border-slate-200 dark:border-slate-700 bg-slate-50 hover:bg-emerald-50 dark:bg-slate-800 dark:hover:bg-emerald-950/40 text-slate-700 dark:text-slate-200 hover:border-emerald-400 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Live Partial vs Full Settlement Preview */}
            {previewCalc.valid ? (
              <div
                data-testid="settle-preview-box"
                className={`p-3 rounded-xl border flex items-center justify-between text-xs font-semibold ${
                  previewCalc.isFullSettlement
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800/70 text-emerald-800 dark:text-emerald-200'
                    : 'bg-sky-50 dark:bg-sky-950/40 border-sky-200 dark:border-sky-800/70 text-sky-800 dark:text-sky-200'
                }`}
              >
                <span>
                  {previewCalc.isFullSettlement ? 'Full Settlement' : 'Partial Settlement'}
                </span>
                <span className="font-mono font-bold">
                  Remaining: {formatINR(previewCalc.nextRemainingBalance)}
                </span>
              </div>
            ) : (
              <div
                role="alert"
                className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 flex items-start gap-2 text-[11px] font-semibold"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{errorMsg || previewCalc.error}</span>
              </div>
            )}

            <div className="space-y-1.5">
              <label htmlFor="settle-note" className="block text-[11px] font-bold text-slate-600 dark:text-slate-300">
                Settlement Note (Optional)
              </label>
              <input
                id="settle-note"
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                disabled={isLoading}
                maxLength={180}
                placeholder={
                  previewCalc.valid && !previewCalc.isFullSettlement
                    ? `e.g. Received ${formatINR(previewCalc.settledAmount)} via UPI/Cash`
                    : 'e.g. Received in full via UPI'
                }
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-medium text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
              />
            </div>

            <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 flex items-start gap-2.5 text-amber-800 dark:text-amber-200">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <p className="leading-relaxed text-[11px]">
                {previewCalc.valid && !previewCalc.isFullSettlement
                  ? `Settling ${formatINR(previewCalc.settledAmount)} will update this Udhar to Partially Settled with ${formatINR(previewCalc.nextRemainingBalance)} remaining on both accounts.`
                  : 'Settling the full amount will mark this Udhar as settled (₹0 remaining) and preserve the full audit history for both participants.'}
              </p>
            </div>

            <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={onClose}
                disabled={isLoading}
                className="px-4 py-2 rounded-xl text-slate-600 dark:text-slate-300 font-bold hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isLoading || !previewCalc.valid}
                data-testid="settle-confirm-submit-btn"
                className="flex items-center gap-2 px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl shadow-md shadow-emerald-600/20 cursor-pointer disabled:opacity-50"
              >
                {isLoading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Settling...</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="w-4 h-4" />
                    <span>
                      {previewCalc.valid
                        ? previewCalc.isFullSettlement
                          ? `Settle Full (${formatINR(previewCalc.settledAmount)})`
                          : `Settle ${formatINR(previewCalc.settledAmount)}`
                        : 'Confirm Settlement'}
                    </span>
                  </>
                )}
              </button>
            </div>
          </form>
        </div>
      </div>
    </ModalPortal>
  );
};
