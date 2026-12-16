import React from 'react';
import { Wrench, Shield, LogOut, Clock, RefreshCw, Phone, Mail } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useExpense } from '../../context/ExpenseContext';
import { MaintenanceSettings } from '../../types';
import { SUPPORT_CONTACT } from '../../config/contact';

interface MaintenanceScreenProps {
  settings: MaintenanceSettings;
  onRefresh?: () => void;
}

function formatRemainingCountdown(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const days = Math.floor(safe / 86400);
  const hours = Math.floor((safe % 86400) / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  const hms = `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  return days > 0 ? `${days}d ${hms}` : hms;
}

export const MaintenanceScreen: React.FC<MaintenanceScreenProps> = ({ settings, onRefresh }) => {
  const { user, logout } = useAuth();
  const { appBranding, siteConfig } = useExpense();
  const supportEmail = siteConfig?.footer?.supportEmail || SUPPORT_CONTACT.email;
  const supportPhone = siteConfig?.footer?.supportPhone || SUPPORT_CONTACT.displayPhone;
  const companyName = siteConfig?.footer?.companyName || SUPPORT_CONTACT.companyName;
  const telHref = `tel:${supportPhone.replace(/[^\d+]/g, '')}`;

  const [nowMs, setNowMs] = React.useState<number>(() => Date.now());
  const autoRefreshedForTargetRef = React.useRef<string | null>(null);

  const autoDisableAtMs = React.useMemo(() => {
    if (!settings.isEnabled || !settings.autoDisableAt) return null;
    const parsed = Date.parse(settings.autoDisableAt);
    return Number.isFinite(parsed) ? parsed : null;
  }, [settings.isEnabled, settings.autoDisableAt]);

  React.useEffect(() => {
    if (!autoDisableAtMs) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [autoDisableAtMs]);

  const remainingSeconds = autoDisableAtMs !== null ? Math.max(0, Math.ceil((autoDisableAtMs - nowMs) / 1000)) : null;

  React.useEffect(() => {
    if (
      autoDisableAtMs !== null &&
      remainingSeconds === 0 &&
      settings.autoDisableAt &&
      autoRefreshedForTargetRef.current !== settings.autoDisableAt
    ) {
      autoRefreshedForTargetRef.current = settings.autoDisableAt;
      onRefresh?.();
    }
  }, [autoDisableAtMs, remainingSeconds, settings.autoDisableAt, onRefresh]);

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-900 via-slate-950 to-slate-900 text-slate-100 flex flex-col justify-between p-6 sm:p-12 relative overflow-hidden select-none">
      {/* Decorative background glows */}
      <div className="absolute top-1/4 left-1/2 -translate-x-1/2 w-96 h-96 bg-amber-500/10 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute bottom-1/4 right-1/4 w-80 h-80 bg-emerald-500/10 rounded-full blur-3xl pointer-events-none" />

      {/* Top Header */}
      <header className="flex items-center justify-between z-10 max-w-4xl w-full mx-auto">
        <div className="flex items-center gap-3">
          <img
            src={siteConfig?.branding?.user_app?.logoUrl || appBranding?.logoUrl || '/logo.jpg'}
            alt={`${siteConfig?.branding?.user_app?.appName || appBranding?.appName || 'My Money Manager'} ${appBranding?.subTitle || 'by HackifyPro'}`}
            onError={(e) => { (e.currentTarget as HTMLImageElement).src = '/logo.jpg'; }}
            className="w-12 h-12 rounded-2xl object-cover shadow-xl border border-emerald-500/40"
          />
          <div>
            <h1 className="text-lg font-black tracking-tight text-white">
              {siteConfig?.branding?.user_app?.appName || appBranding?.appName || 'My Money Manager'}
            </h1>
            <p className="text-xs font-semibold text-emerald-400">
              {siteConfig?.branding?.user_app?.tagline || appBranding?.subTitle || 'by HackifyPro'}
            </p>
          </div>
        </div>

        {user && (
          <button
            onClick={logout}
            className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-800/80 hover:bg-slate-700 text-slate-300 text-xs font-semibold transition-all border border-slate-700 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        )}
      </header>

      {/* Main Content Card */}
      <main className="z-10 max-w-xl w-full mx-auto my-12 text-center">
        <div className="w-20 h-20 rounded-3xl bg-amber-500/10 border border-amber-500/30 text-amber-400 flex items-center justify-center mx-auto mb-6 shadow-2xl shadow-amber-500/20 animate-pulse">
          <Wrench className="w-10 h-10" />
        </div>

        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30 mb-4 uppercase tracking-wider">
          <span className="w-2 h-2 rounded-full bg-amber-400 animate-ping" />
          Scheduled Maintenance Mode Active
        </span>

        <h2 className="text-2xl sm:text-3xl font-black text-white mb-4 tracking-tight">
          {settings.title || 'My Money Manager is Under Scheduled Maintenance'}
        </h2>

        <p className="text-sm text-slate-400 leading-relaxed mb-8">
          {settings.message ||
            'We are improving the application to provide a better, faster, and more secure financial management experience. All your personal data and transactions are completely secure and preserved.'}
        </p>

        {/* Live Countdown & Expected Restoration Box */}
        {(remainingSeconds !== null || settings.expectedRestoration) && (
          <div className="p-4 rounded-2xl bg-slate-800/60 border border-slate-700/80 max-w-sm mx-auto mb-8 space-y-2 text-xs text-slate-300">
            {remainingSeconds !== null && (
              <div className="flex items-center justify-center gap-2 text-emerald-300 font-bold">
                <Clock className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>
                  {remainingSeconds > 0
                    ? 'Auto-resuming in '
                    : 'Resuming service now…'}
                  {remainingSeconds > 0 && (
                    <strong className="text-white font-mono text-sm tracking-wider">
                      {formatRemainingCountdown(remainingSeconds)}
                    </strong>
                  )}
                </span>
              </div>
            )}
            {settings.expectedRestoration && (
              <div className="flex items-center justify-center gap-2 text-slate-300">
                <Clock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <span>
                  Expected Return:{' '}
                  <strong className="text-white font-mono">{settings.expectedRestoration}</strong>
                </span>
              </div>
            )}
          </div>
        )}

        <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
          {onRefresh && (
            <button
              onClick={onRefresh}
              className="w-full sm:w-auto px-6 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-lg shadow-emerald-600/30 transition-all flex items-center justify-center gap-2 cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" />
              <span>Check Status / Refresh</span>
            </button>
          )}
        </div>
      </main>

      {/* Footer */}
      <footer className="z-10 text-center text-xs text-slate-500 max-w-md mx-auto space-y-2">
        <p className="font-semibold text-slate-400">
          Thank you for your patience and understanding.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-3 text-[11px] text-slate-400">
          <a
            href={telHref}
            className="hover:text-emerald-400 transition-colors inline-flex items-center gap-1 font-medium"
          >
            <Phone className="w-3 h-3 text-emerald-400" />
            <span>{supportPhone}</span>
          </a>
          <span className="text-slate-600">•</span>
          <a
            href={`mailto:${supportEmail}`}
            className="hover:text-emerald-400 transition-colors inline-flex items-center gap-1 font-medium"
          >
            <Mail className="w-3 h-3 text-emerald-400" />
            <span>{supportEmail}</span>
          </a>
        </div>
        <p className="text-[11px] flex items-center justify-center gap-1.5 text-slate-500 pt-1">
          <Shield className="w-3.5 h-3.5 text-emerald-500" />
          <span>Enterprise Defense-in-Depth Architecture · {companyName}</span>
        </p>
      </footer>
    </div>
  );
};
