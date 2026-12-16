import { useEffect } from 'react';
import { getSupabaseClient } from './supabase';
import { apiSwrCache } from './networkResilience';

export interface AdminRealtimeEventDetail {
  table: string;
  eventType: string;
  payload?: any;
}

const ADMIN_REALTIME_EVENT = 'mymoney:admin-realtime';

export function dispatchAdminRealtimeEvent(detail: AdminRealtimeEventDetail): void {
  if (typeof window === 'undefined') return;
  apiSwrCache.invalidatePrefix('admin:');
  window.dispatchEvent(new CustomEvent<AdminRealtimeEventDetail>(ADMIN_REALTIME_EVENT, { detail }));
}

export function subscribeAdminRealtimeEvent(
  handler: (detail: AdminRealtimeEventDetail) => void
): () => void {
  if (typeof window === 'undefined') return () => {};
  const listener = (ev: Event) => {
    const custom = ev as CustomEvent<AdminRealtimeEventDetail>;
    handler(custom.detail || { table: 'all', eventType: 'UPDATE' });
  };
  window.addEventListener(ADMIN_REALTIME_EVENT, listener);
  return () => window.removeEventListener(ADMIN_REALTIME_EVENT, listener);
}

/**
 * Subscribes to Supabase Realtime inserts/updates across Admin tables
 * plus window focus/online/site-config events and fans them out via
 * window 'mymoney:admin-realtime' so multiple admin devices stay in sync.
 */
export function useAdminRealtime(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;

    const handleSiteConfigUpdated = () => {
      dispatchAdminRealtimeEvent({ table: 'app_settings', eventType: 'UPDATE' });
    };

    let lastFocusRefresh = Date.now();
    const handleFocusOrOnline = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (Date.now() - lastFocusRefresh < 4_000) return;
      lastFocusRefresh = Date.now();
      dispatchAdminRealtimeEvent({ table: 'all', eventType: 'SYNC' });
    };

    window.addEventListener('mymoney:site-config-updated', handleSiteConfigUpdated);
    window.addEventListener('focus', handleFocusOrOnline);
    window.addEventListener('online', handleFocusOrOnline);
    document.addEventListener('visibilitychange', handleFocusOrOnline);

    const supabase = getSupabaseClient();
    const channel = supabase ? supabase.channel('mm-admin-live-events') : null;
    if (channel) {
      const tables = [
        'admin_notifications',
        'app_settings',
        'app_users',
        'feedbacks',
        'support_tickets',
        'support_ticket_replies',
        'security_incidents',
        'feature_flags',
        'legal_policies',
        'admin_roles',
        'email_templates',
        'sections',
        'staff_tasks',
        'broadcast_notifications',
      ];

      for (const table of tables) {
        channel.on(
          'postgres_changes',
          { event: '*', schema: 'public', table },
          (payload) => {
            dispatchAdminRealtimeEvent({
              table,
              eventType: payload.eventType,
              payload,
            });
          }
        );
      }

      channel.subscribe();
    }

    return () => {
      window.removeEventListener('mymoney:site-config-updated', handleSiteConfigUpdated);
      window.removeEventListener('focus', handleFocusOrOnline);
      window.removeEventListener('online', handleFocusOrOnline);
      document.removeEventListener('visibilitychange', handleFocusOrOnline);
      if (supabase && channel) {
        try {
          supabase.removeChannel(channel);
        } catch {
          // Ignore cleanup errors
        }
      }
    };
  }, [enabled]);
}

