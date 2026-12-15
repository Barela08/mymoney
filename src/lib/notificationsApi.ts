/**
 * My Money Manager — Notifications API Client
 * Secure communication with backend notification & push services
 */

import { getStoredSessionToken } from './authApi';
import { resilientFetch } from './networkResilience';

export interface UserNotification {
  id: string;
  user_id: string;
  title: string;
  message: string;
  category:
    | 'general'
    | 'income'
    | 'expense'
    | 'budget'
    | 'bill'
    | 'anomaly'
    | 'low_balance'
    | 'savings'
    | 'receipt'
    | 'udhar'
    | 'repay'
    | 'settlement'
    | 'feedback'
    | 'complaint'
    | 'support'
    | 'announcement'
    | 'offer'
    | 'security'
    | 'system';
  type: 'info' | 'success' | 'warning' | 'error' | 'announcement' | 'offer' | 'reminder';
  related_entity_type?: string;
  related_entity_id?: string;
  deep_link?: string;
  is_read: boolean;
  read_at?: string;
  metadata?: Record<string, any>;
  created_at: string;
}

export interface NotificationPreferences {
  in_app_enabled: boolean;
  push_enabled: boolean;
  email_enabled: boolean;
  sound_enabled?: boolean;
  notify_income: boolean;
  notify_expense: boolean;
  notify_udhar: boolean;
  notify_support: boolean;
  notify_announcements: boolean;
  notify_offers: boolean;
  quiet_hours_enabled: boolean;
  quiet_hours_start: string;
  quiet_hours_end: string;
  privacy_hide_amounts: boolean;
}

export interface NotificationsListResponse {
  success: boolean;
  notifications: UserNotification[];
  unreadCount: number;
  total: number;
  page: number;
  totalPages: number;
}

function getNotificationHeaders(json: boolean = false): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (json) {
    headers['Content-Type'] = 'application/json';
  }
  const token = getStoredSessionToken();
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return headers;
}

export const notificationsApi = {
  /**
   * Fetch paginated user notifications
   */
  async getNotifications(params?: {
    page?: number;
    limit?: number;
    category?: string;
    unread_only?: boolean;
  }): Promise<NotificationsListResponse> {
    const searchParams = new URLSearchParams();
    if (params?.page) searchParams.set('page', String(params.page));
    if (params?.limit) searchParams.set('limit', String(params.limit));
    if (params?.category && params.category !== 'all') searchParams.set('category', params.category);
    if (params?.unread_only) searchParams.set('unread_only', 'true');

    const res = await resilientFetch(`/api/notifications?${searchParams.toString()}`, {
      method: 'GET',
      credentials: 'include',
      headers: getNotificationHeaders(false),
      baseTimeoutMs: 12000,
      maxRetries: 2,
    });

    if (!res.ok) {
      throw new Error(`Failed to fetch notifications: HTTP ${res.status}`);
    }
    return res.json();
  },

  /**
   * Mark a single notification as read
   */
  async markAsRead(id: string): Promise<UserNotification> {
    const res = await fetch(`/api/notifications/${encodeURIComponent(id)}/read`, {
      method: 'PATCH',
      credentials: 'include',
      headers: getNotificationHeaders(false),
    });
    if (!res.ok) throw new Error('Failed to mark notification as read');
    const data = await res.json();
    return data.notification;
  },

  /**
   * Mark all unread notifications as read
   */
  async markAllAsRead(): Promise<boolean> {
    const res = await fetch('/api/notifications/mark-all-read', {
      method: 'POST',
      credentials: 'include',
      headers: getNotificationHeaders(false),
    });
    return res.ok;
  },

  /**
   * Delete a notification (soft delete)
   */
  async deleteNotification(id: string): Promise<boolean> {
    const res = await fetch(`/api/notifications/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      credentials: 'include',
      headers: getNotificationHeaders(false),
    });
    return res.ok;
  },

  /**
   * Clear all user notifications
   */
  async clearAll(): Promise<boolean> {
    const res = await fetch('/api/notifications/clear-all', {
      method: 'POST',
      credentials: 'include',
      headers: getNotificationHeaders(false),
    });
    return res.ok;
  },

  /**
   * Accept or reject a pending Udhaar People connection request directly from a notification
   */
  async respondToConnectionNotification(
    notificationId: string,
    action: 'accept' | 'reject'
  ): Promise<{
    success: boolean;
    action?: 'accept' | 'reject';
    status?: string;
    requestStatus?: string;
    message?: string;
    code?: string;
  }> {
    const res = await fetch(`/api/notifications/${encodeURIComponent(notificationId)}/connection-action`, {
      method: 'POST',
      credentials: 'include',
      headers: getNotificationHeaders(true),
      body: JSON.stringify({ action }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data?.message || `Action failed (HTTP ${res.status})`);
      (err as any).status = res.status;
      (err as any).code = data?.code;
      throw err;
    }
    return data;
  },

  /**
   * Fetch user notification preferences
   */
  async getPreferences(): Promise<NotificationPreferences> {
    const res = await resilientFetch('/api/notifications/preferences', {
      method: 'GET',
      credentials: 'include',
      headers: getNotificationHeaders(false),
      baseTimeoutMs: 12000,
      maxRetries: 2,
    });
    if (!res.ok) throw new Error('Failed to fetch preferences');
    const data = await res.json();
    return data.preferences;
  },

  /**
   * Update user notification preferences
   */
  async updatePreferences(prefs: Partial<NotificationPreferences>): Promise<NotificationPreferences> {
    const res = await fetch('/api/notifications/preferences', {
      method: 'PUT',
      credentials: 'include',
      headers: getNotificationHeaders(true),
      body: JSON.stringify(prefs),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.message || `Failed to update preferences (HTTP ${res.status})`);
    }
    return data.preferences;
  },

  /**
   * Get server VAPID public key
   */
  async getVapidPublicKey(): Promise<string> {
    const res = await resilientFetch('/api/notifications/push/vapid-public-key', {
      method: 'GET',
      credentials: 'include',
      headers: getNotificationHeaders(false),
      baseTimeoutMs: 12000,
      maxRetries: 2,
    });
    if (!res.ok) throw new Error('Failed to fetch VAPID key');
    const data = await res.json();
    return data.publicKey;
  },

  /**
   * Register push subscription with server
   */
  async subscribePush(subscription: PushSubscription): Promise<boolean> {
    const subJson = subscription.toJSON();
    const res = await fetch('/api/notifications/push/subscribe', {
      method: 'POST',
      credentials: 'include',
      headers: getNotificationHeaders(true),
      body: JSON.stringify({
        endpoint: subJson.endpoint,
        keys: subJson.keys,
      }),
    });
    return res.ok;
  },

  /**
   * Unregister push subscription
   */
  async unsubscribePush(endpoint: string): Promise<boolean> {
    const res = await fetch('/api/notifications/push/unsubscribe', {
      method: 'POST',
      credentials: 'include',
      headers: getNotificationHeaders(true),
      body: JSON.stringify({ endpoint }),
    });
    return res.ok;
  },

  /**
   * Dispatch a test push notification
   */
  async sendTestPush(): Promise<boolean> {
    const res = await fetch('/api/notifications/push/test', {
      method: 'POST',
      credentials: 'include',
      headers: getNotificationHeaders(false),
    });
    return res.ok;
  },

  /**
   * Inform backend that a transaction was created to trigger automated in-app/push alert
   */
  async triggerTransactionNotification(tx: {
    id: string;
    title: string;
    amount: number;
    type: string;
    category?: string;
    section?: string;
  }): Promise<void> {
    try {
      await fetch('/api/notifications/events/transaction-created', {
        method: 'POST',
        credentials: 'include',
        headers: getNotificationHeaders(true),
        body: JSON.stringify(tx),
      });
    } catch {
      // Non-blocking
    }
  },
};
