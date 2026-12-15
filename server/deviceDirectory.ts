import { detectPlatformCompatibility } from '../src/lib/pwaUtils.js';

export interface DeviceDirectoryUser {
  id: string;
  full_name?: string | null;
  email?: string | null;
  role?: string | null;
  status?: string | null;
  last_login_at?: string | null;
}

export interface DeviceDirectorySessionRow {
  id: string;
  user_id: string;
  user_agent?: string | null;
  ip_address?: string | null;
  expires_at?: string | null;
  is_revoked?: boolean | null;
  created_at?: string | null;
  last_active_at?: string | null;
}

export interface DeviceDirectoryPushSubRow {
  id: string;
  user_id: string;
  endpoint?: string | null;
  user_agent?: string | null;
  device_name?: string | null;
  browser?: string | null;
  os?: string | null;
  is_active?: boolean | null;
  created_at?: string | null;
  updated_at?: string | null;
  last_used_at?: string | null;
}

export interface DeviceDirectoryInstalledRow {
  id: string;
  user_id: string;
  user_name?: string | null;
  user_email?: string | null;
  device_type?: string | null;
  browser?: string | null;
  os?: string | null;
  user_agent?: string | null;
  installation_status?: string | null;
  is_installed?: boolean | null;
  installed_at?: string | null;
  last_active_at?: string | null;
  push_permission?: string | null;
  push_subscription_status?: string | null;
  last_delivery_result?: string | null;
  portal_scope?: string | null;
  ip_address?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface UnifiedAdminDeviceRecord {
  id: string;
  user_id: string;
  user_name: string;
  user_email: string;
  device_type: 'mobile' | 'tablet' | 'desktop';
  browser: string;
  os: string;
  user_agent: string;
  installation_status: 'installed_pwa' | 'browser';
  is_installed: boolean;
  installed_at: string | null;
  last_active_at: string;
  push_permission: 'granted' | 'denied' | 'default' | string;
  push_subscription_status: 'active' | 'inactive' | 'none';
  last_delivery_result: 'delivered' | 'failed' | 'pending' | 'none';
  portal_scope: 'user' | 'myadmin' | 'mystaff';
  session_active: boolean;
  source: 'registered' | 'session' | 'push' | 'merged';
  ip_address: string | null;
  created_at: string;
}

export interface AdminDeviceFilters {
  search?: string;
  deviceType?: string;
  installedOnly?: boolean;
  installedStatus?: 'all' | 'installed' | 'browser';
  pushPermission?: string;
}

export function inferDeviceTypeFromUa(userAgent?: string | null, explicitType?: string | null): 'mobile' | 'tablet' | 'desktop' {
  const explicit = (explicitType || '').trim().toLowerCase();
  if (explicit === 'mobile' || explicit === 'tablet' || explicit === 'desktop') {
    return explicit;
  }
  const ua = (userAgent || '').toLowerCase();
  if (/ipad|tablet|playbook|silk/.test(ua) || (ua.includes('android') && !ua.includes('mobile'))) {
    return 'tablet';
  }
  if (/mobile|android|iphone|ipod|blackberry|opera mini|iemobile/.test(ua)) {
    return 'mobile';
  }
  return 'desktop';
}

export function parseDevicePlatform(userAgent?: string | null, fallbackBrowser?: string | null, fallbackOs?: string | null, fallbackType?: string | null): {
  device_type: 'mobile' | 'tablet' | 'desktop';
  browser: string;
  os: string;
} {
  const ua = (userAgent || '').trim();
  const compat = detectPlatformCompatibility(ua);
  const device_type = inferDeviceTypeFromUa(ua, fallbackType);

  let browser = (fallbackBrowser || '').trim();
  if (!browser || browser.toLowerCase() === 'unknown') {
    browser = ua ? compat.browserLabel : 'Web Client';
  }

  let os = (fallbackOs || '').trim();
  if (!os || os.toLowerCase() === 'unknown os' || os.toLowerCase() === 'unknown') {
    os = compat.osLabel !== 'Unknown OS' ? compat.osLabel : os || 'Unknown OS';
  }

  return { device_type, browser, os };
}

function toValidIso(value?: string | null, fallback?: string): string {
  if (value) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString();
    }
  }
  return fallback || new Date().toISOString();
}

function maxIso(a?: string | null, b?: string | null): string {
  const tA = a ? new Date(a).getTime() : NaN;
  const tB = b ? new Date(b).getTime() : NaN;
  if (Number.isFinite(tA) && Number.isFinite(tB)) {
    return tA >= tB ? new Date(tA).toISOString() : new Date(tB).toISOString();
  }
  if (Number.isFinite(tA)) return new Date(tA).toISOString();
  if (Number.isFinite(tB)) return new Date(tB).toISOString();
  return new Date().toISOString();
}

function minIso(a?: string | null, b?: string | null): string {
  const tA = a ? new Date(a).getTime() : NaN;
  const tB = b ? new Date(b).getTime() : NaN;
  if (Number.isFinite(tA) && Number.isFinite(tB)) {
    return tA <= tB ? new Date(tA).toISOString() : new Date(tB).toISOString();
  }
  if (Number.isFinite(tA)) return new Date(tA).toISOString();
  if (Number.isFinite(tB)) return new Date(tB).toISOString();
  return new Date().toISOString();
}

function normalizeScope(scope?: string | null): 'user' | 'myadmin' | 'mystaff' {
  if (scope === 'myadmin' || scope === 'mystaff') return scope;
  return 'user';
}

function buildDeviceKey(userId: string, deviceType: string, browser: string, os: string): string {
  return `${userId.trim()}::${deviceType.toLowerCase()}::${browser.trim().toLowerCase()}::${os.trim().toLowerCase()}`;
}

/**
 * Merges explicitly registered installed devices, existing authenticated user_sessions,
 * and registered Web Push subscriptions into a deduplicated, user-enriched directory.
 */
export function buildUnifiedAdminDevices(params: {
  installedRows?: DeviceDirectoryInstalledRow[];
  sessionRows?: DeviceDirectorySessionRow[];
  pushRows?: DeviceDirectoryPushSubRow[];
  users?: DeviceDirectoryUser[];
  nowMs?: number;
}): UnifiedAdminDeviceRecord[] {
  const nowMs = params.nowMs ?? Date.now();
  const userMap = new Map<string, DeviceDirectoryUser>();
  for (const u of params.users || []) {
    if (u?.id) {
      userMap.set(String(u.id), u);
    }
  }

  const resolveUserMeta = (userId: string, fallbackName?: string | null, fallbackEmail?: string | null) => {
    const u = userMap.get(userId);
    const email = (u?.email || fallbackEmail || '').trim();
    const fullName = (u?.full_name || fallbackName || '').trim();
    const user_name =
      fullName && fullName !== 'Anonymous User'
        ? fullName
        : email
        ? email.split('@')[0]
        : 'Registered User';
    return { user_name, user_email: email };
  };

  const merged = new Map<string, UnifiedAdminDeviceRecord>();

  // 1. Explicit installed_devices records (highest fidelity for confirmed PWA status)
  for (const row of params.installedRows || []) {
    if (!row?.user_id) continue;
    const userId = String(row.user_id);
    const platform = parseDevicePlatform(row.user_agent, row.browser, row.os, row.device_type);
    const key = buildDeviceKey(userId, platform.device_type, platform.browser, platform.os);
    const { user_name, user_email } = resolveUserMeta(userId, row.user_name, row.user_email);
    const isInstalled = Boolean(row.is_installed || row.installation_status === 'installed_pwa');
    const createdAt = toValidIso(row.created_at || row.last_active_at);
    const lastActiveAt = toValidIso(row.last_active_at || row.updated_at || row.created_at, createdAt);
    const installedAt = isInstalled ? toValidIso(row.installed_at || createdAt, createdAt) : null;
    const pushSubStatus: 'active' | 'inactive' | 'none' =
      row.push_subscription_status === 'active'
        ? 'active'
        : row.push_subscription_status === 'inactive'
        ? 'inactive'
        : 'none';
    const pushPermission =
      row.push_permission === 'granted' || pushSubStatus === 'active'
        ? 'granted'
        : row.push_permission || 'default';

    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, {
        id: String(row.id || `reg_${userId}_${platform.device_type}`),
        user_id: userId,
        user_name,
        user_email,
        device_type: platform.device_type,
        browser: platform.browser,
        os: platform.os,
        user_agent: (row.user_agent || '').trim(),
        installation_status: isInstalled ? 'installed_pwa' : 'browser',
        is_installed: isInstalled,
        installed_at: installedAt,
        last_active_at: lastActiveAt,
        push_permission: pushPermission,
        push_subscription_status: pushSubStatus,
        last_delivery_result:
          row.last_delivery_result === 'delivered' ||
          row.last_delivery_result === 'failed' ||
          row.last_delivery_result === 'pending'
            ? row.last_delivery_result
            : 'none',
        portal_scope: normalizeScope(row.portal_scope),
        session_active: false,
        source: 'registered',
        ip_address: row.ip_address ? String(row.ip_address) : null,
        created_at: createdAt,
      });
    } else {
      existing.is_installed = existing.is_installed || isInstalled;
      existing.installation_status = existing.is_installed ? 'installed_pwa' : 'browser';
      if (existing.is_installed) {
        existing.installed_at = existing.installed_at
          ? minIso(existing.installed_at, installedAt)
          : installedAt;
      }
      existing.last_active_at = maxIso(existing.last_active_at, lastActiveAt);
      existing.created_at = minIso(existing.created_at, createdAt);
      if (pushSubStatus === 'active') {
        existing.push_subscription_status = 'active';
        existing.push_permission = 'granted';
      } else if (existing.push_permission === 'default' && pushPermission !== 'default') {
        existing.push_permission = pushPermission;
      }
      if (!existing.user_agent && row.user_agent) existing.user_agent = String(row.user_agent);
      if (!existing.ip_address && row.ip_address) existing.ip_address = String(row.ip_address);
    }
  }

  // 2. Existing user_sessions (backfills already-logged-in devices)
  for (const sess of params.sessionRows || []) {
    if (!sess?.user_id) continue;
    const userId = String(sess.user_id);
    const platform = parseDevicePlatform(sess.user_agent);
    const key = buildDeviceKey(userId, platform.device_type, platform.browser, platform.os);
    const { user_name, user_email } = resolveUserMeta(userId);
    const createdAt = toValidIso(sess.created_at || sess.last_active_at);
    const lastActiveAt = toValidIso(sess.last_active_at || sess.created_at, createdAt);
    const isSessionActive =
      !sess.is_revoked &&
      Boolean(sess.expires_at && new Date(sess.expires_at).getTime() > nowMs);

    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, {
        id: `sess_${String(sess.id)}`,
        user_id: userId,
        user_name,
        user_email,
        device_type: platform.device_type,
        browser: platform.browser,
        os: platform.os,
        user_agent: (sess.user_agent || '').trim(),
        installation_status: 'browser',
        is_installed: false,
        installed_at: null,
        last_active_at: lastActiveAt,
        push_permission: 'default',
        push_subscription_status: 'none',
        last_delivery_result: 'none',
        portal_scope: 'user',
        session_active: isSessionActive,
        source: 'session',
        ip_address: sess.ip_address ? String(sess.ip_address) : null,
        created_at: createdAt,
      });
    } else {
      existing.last_active_at = maxIso(existing.last_active_at, lastActiveAt);
      existing.created_at = minIso(existing.created_at, createdAt);
      existing.session_active = existing.session_active || isSessionActive;
      if (!existing.ip_address && sess.ip_address) existing.ip_address = String(sess.ip_address);
      if (!existing.user_agent && sess.user_agent) existing.user_agent = String(sess.user_agent);
      if (existing.source !== 'registered' && existing.source !== 'session') {
        existing.source = 'merged';
      }
    }
  }

  // 3. Existing push_subscriptions (enriches existing devices with Active Push Token & adds push-only devices)
  for (const sub of params.pushRows || []) {
    if (!sub?.user_id) continue;
    if (sub.is_active === false) continue;
    const userId = String(sub.user_id);
    const platform = parseDevicePlatform(sub.user_agent, sub.browser, sub.os);
    const key = buildDeviceKey(userId, platform.device_type, platform.browser, platform.os);
    const { user_name, user_email } = resolveUserMeta(userId);
    const createdAt = toValidIso(sub.created_at || sub.updated_at);
    const lastActiveAt = toValidIso(sub.last_used_at || sub.updated_at || sub.created_at, createdAt);

    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, {
        id: `push_${String(sub.id)}`,
        user_id: userId,
        user_name,
        user_email,
        device_type: platform.device_type,
        browser: platform.browser,
        os: platform.os,
        user_agent: (sub.user_agent || '').trim(),
        installation_status: 'browser',
        is_installed: false,
        installed_at: null,
        last_active_at: lastActiveAt,
        push_permission: 'granted',
        push_subscription_status: 'active',
        last_delivery_result: 'none',
        portal_scope: 'user',
        session_active: false,
        source: 'push',
        ip_address: null,
        created_at: createdAt,
      });
    } else {
      existing.push_permission = 'granted';
      existing.push_subscription_status = 'active';
      existing.last_active_at = maxIso(existing.last_active_at, lastActiveAt);
      existing.created_at = minIso(existing.created_at, createdAt);
      if (!existing.user_agent && sub.user_agent) existing.user_agent = String(sub.user_agent);
      if (existing.source !== 'registered') {
        existing.source = 'merged';
      }
    }
  }

  return Array.from(merged.values()).sort(
    (a, b) => new Date(b.last_active_at).getTime() - new Date(a.last_active_at).getTime()
  );
}

/**
 * Applies Admin Installed Devices filters uniformly across all storage backends.
 */
export function filterAdminDevices(
  devices: UnifiedAdminDeviceRecord[],
  filters?: AdminDeviceFilters
): UnifiedAdminDeviceRecord[] {
  let list = devices;

  if (filters?.installedStatus === 'installed' || filters?.installedOnly) {
    list = list.filter((d) => d.is_installed);
  } else if (filters?.installedStatus === 'browser') {
    list = list.filter((d) => !d.is_installed);
  }

  if (filters?.deviceType && filters.deviceType !== 'all') {
    const dt = filters.deviceType.trim().toLowerCase();
    list = list.filter((d) => d.device_type.toLowerCase() === dt);
  }

  if (filters?.pushPermission && filters.pushPermission !== 'all') {
    const perm = filters.pushPermission.trim().toLowerCase();
    list = list.filter((d) => String(d.push_permission || 'default').toLowerCase() === perm);
  }

  if (filters?.search && filters.search.trim()) {
    const q = filters.search.trim().toLowerCase();
    list = list.filter(
      (d) =>
        d.user_name.toLowerCase().includes(q) ||
        d.user_email.toLowerCase().includes(q) ||
        d.user_id.toLowerCase().includes(q) ||
        d.browser.toLowerCase().includes(q) ||
        d.os.toLowerCase().includes(q) ||
        d.device_type.toLowerCase().includes(q)
    );
  }

  return list;
}

/**
 * Enriches active user_sessions rows with user names/emails and removes expired/revoked entries.
 */
export function enrichActiveAdminSessions(params: {
  sessionRows: DeviceDirectorySessionRow[];
  users: DeviceDirectoryUser[];
  nowMs?: number;
}): Array<
  DeviceDirectorySessionRow & {
    user_name: string;
    user_email: string;
    device_type: 'mobile' | 'tablet' | 'desktop';
    browser: string;
    os: string;
    last_active_at: string;
  }
> {
  const nowMs = params.nowMs ?? Date.now();
  const userMap = new Map<string, DeviceDirectoryUser>();
  for (const u of params.users || []) {
    if (u?.id) userMap.set(String(u.id), u);
  }

  return (params.sessionRows || [])
    .filter((s) => {
      if (!s || s.is_revoked) return false;
      if (!s.expires_at) return false;
      const exp = new Date(s.expires_at).getTime();
      return Number.isFinite(exp) && exp > nowMs;
    })
    .map((s) => {
      const user = userMap.get(String(s.user_id));
      const platform = parseDevicePlatform(s.user_agent);
      const userEmail = (user?.email || '').trim();
      const userName = (user?.full_name || '').trim() || (userEmail ? userEmail.split('@')[0] : 'Registered User');
      return {
        ...s,
        user_name: userName,
        user_email: userEmail,
        device_type: platform.device_type,
        browser: platform.browser,
        os: platform.os,
        last_active_at: toValidIso(s.last_active_at || s.created_at),
      };
    })
    .sort((a, b) => new Date(b.last_active_at).getTime() - new Date(a.last_active_at).getTime());
}
