import React, { useState, useEffect } from 'react';
import { X, CheckCircle2, AlertCircle, Loader2 } from 'lucide-react';
import { formatINR } from '../../lib/dateUtils';
import { ModalPortal } from '../common/ModalPortal';

interface SettleUdharModalProps {
  isOpen: boolean;
  onClose: () => void;
  personName: string;
  balance?: number;
  outstandingBalance?: number;
  isLoading?: boolean;
  onConfirm?: (notes?: string) => void | Promise<void>;
  onSuccess?: () => void | Promise<void>;
}

export const SettleUdharModal: React.FC<SettleUdharModalProps> = ({
  isOpen,
  onClose,
  personName,
  balance,
  outstandingBalance,
  isLoading = false,
  onConfirm,
  onSuccess,
}) => {
  const [notes, setNotes] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    setNotes('');
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isLoading) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isLoading, onClose]);

  if (!isOpen) return null;

  const effectiveBal = balance !== undefined ? balance : (outstandingBalance ?? 0);
  const isPositive = effectiveBal > 0;
  const absBal = Math.abs(effectiveBal);

  const handleConfirmAction = async () => {
    const cleanNotes = notes.trim() || undefined;
    if (onConfirm) {
      await onConfirm(cleanNotes);
    } else if (onSuccess) {
      await onSuccess();
    }
  };

  return (
    <ModalPortal>
      <div
        className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-950/60 backdrop-blur-sm overscroll-contain animate-fade-in"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settle-udhar-title"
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
                Confirm Settlement
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {personName}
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
        <div className="p-5 pb-[max(1.25rem,env(safe-area-inset-bottom,0px))] space-y-4 text-xs overflow-y-auto flex-1 min-h-0">
          <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 text-center space-y-1">
            <p className="text-slate-500 dark:text-slate-400 font-medium">Exact Settlement Amount</p>
            <p className={`text-2xl font-black ${isPositive ? 'text-emerald-600' : 'text-rose-600'}`}>
              {formatINR(absBal)}
            </p>
            <p className="text-[11px] font-semibold text-slate-500">
              {isPositive ? `You will receive ${formatINR(absBal)}` : `Outstanding balance ${formatINR(absBal)}`}
            </p>
          </div>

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
              placeholder="e.g. Received in full via UPI"
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-medium text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
            />
          </div>

          <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 flex items-start gap-2.5 text-amber-800 dark:text-amber-200">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <p className="leading-relaxed text-[11px]">
              Settling will mark this Udhar entry as settled (₹0 remaining) and preserve the full transaction &amp; settlement audit history for both participants.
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
              type="button"
              onClick={handleConfirmAction}
              disabled={isLoading}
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
                  <span>Confirm Settlement</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
    </ModalPortal>
  );
};
