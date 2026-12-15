import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildUnifiedAdminDevices,
  filterAdminDevices,
  enrichActiveAdminSessions,
  inferDeviceTypeFromUa,
} from './deviceDirectory';

const NOW_MS = new Date('2026-12-15T20:00:00.000Z').getTime();

test('inferDeviceTypeFromUa classifies mobile, tablet, and desktop accurately', () => {
  assert.equal(
    inferDeviceTypeFromUa('Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36'),
    'mobile'
  );
  assert.equal(
    inferDeviceTypeFromUa('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15'),
    'tablet'
  );
  assert.equal(
    inferDeviceTypeFromUa('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36'),
    'desktop'
  );
});

test('buildUnifiedAdminDevices surfaces existing user_sessions and push_subscriptions even when installed_devices is empty', () => {
  const users = [
    { id: 'u1', full_name: 'Nilesh Barela', email: 'nilesh@example.com' },
    { id: 'u2', full_name: 'Rahul Verma', email: 'rahul@example.com' },
  ];

  const sessionRows = [
    {
      id: 's1',
      user_id: 'u1',
      user_agent: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/122.0.0.0 Mobile Safari/537.36',
      ip_address: '103.21.1.5',
      expires_at: '2026-12-22T20:00:00.000Z',
      is_revoked: false,
      created_at: '2026-12-14T10:00:00.000Z',
      last_active_at: '2026-12-15T19:00:00.000Z',
    },
  ];

  const pushRows = [
    {
      id: 'p1',
      user_id: 'u1',
      user_agent: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/122.0.0.0 Mobile Safari/537.36',
      created_at: '2026-12-15T19:05:00.000Z',
      updated_at: '2026-12-15T19:10:00.000Z',
    },
    {
      id: 'p2',
      user_id: 'u2',
      user_agent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/122.0.0.0 Safari/537.36',
      created_at: '2026-12-15T18:00:00.000Z',
      updated_at: '2026-12-15T18:00:00.000Z',
    },
  ];

  const devices = buildUnifiedAdminDevices({
    installedRows: [],
    sessionRows,
    pushRows,
    users,
    nowMs: NOW_MS,
  });

  // u1 session + push on Android Chrome merge into 1 rich device; u2 push adds 1 Windows desktop device
  assert.equal(devices.length, 2);
  assert.equal(devices[0].user_name, 'Nilesh Barela');
  assert.equal(devices[0].user_email, 'nilesh@example.com');
  assert.equal(devices[0].device_type, 'mobile');
  assert.equal(devices[0].browser, 'Chrome');
  assert.equal(devices[0].os, 'Android');
  assert.equal(devices[0].push_subscription_status, 'active');
  assert.equal(devices[0].push_permission, 'granted');
  assert.equal(devices[0].session_active, true);
  assert.equal(devices[0].source, 'merged');

  assert.equal(devices[1].user_name, 'Rahul Verma');
  assert.equal(devices[1].device_type, 'desktop');
  assert.equal(devices[1].os, 'Windows');
  assert.equal(devices[1].push_subscription_status, 'active');
});

test('buildUnifiedAdminDevices preserves confirmed PWA install status and filterAdminDevices filters browser vs installed', () => {
  const users = [{ id: 'u1', full_name: 'Aman', email: 'aman@example.com' }];
  const devices = buildUnifiedAdminDevices({
    installedRows: [
      {
        id: 'reg1',
        user_id: 'u1',
        device_type: 'mobile',
        browser: 'Chrome',
        os: 'Android',
        is_installed: true,
        installation_status: 'installed_pwa',
        installed_at: '2026-12-10T10:00:00.000Z',
        last_active_at: '2026-12-15T15:00:00.000Z',
        push_permission: 'granted',
        push_subscription_status: 'active',
      },
    ],
    sessionRows: [
      {
        id: 's2',
        user_id: 'u1',
        user_agent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/122.0.0.0 Safari/537.36',
        expires_at: '2026-12-22T20:00:00.000Z',
        is_revoked: false,
        created_at: '2026-12-15T12:00:00.000Z',
        last_active_at: '2026-12-15T16:00:00.000Z',
      },
    ],
    users,
    nowMs: NOW_MS,
  });

  assert.equal(devices.length, 2);
  const installedOnly = filterAdminDevices(devices, { installedStatus: 'installed' });
  assert.equal(installedOnly.length, 1);
  assert.equal(installedOnly[0].is_installed, true);

  const browserOnly = filterAdminDevices(devices, { installedStatus: 'browser' });
  assert.equal(browserOnly.length, 1);
  assert.equal(browserOnly[0].is_installed, false);
  assert.equal(browserOnly[0].device_type, 'desktop');

  const mobileGranted = filterAdminDevices(devices, { deviceType: 'mobile', pushPermission: 'granted' });
  assert.equal(mobileGranted.length, 1);
  assert.equal(mobileGranted[0].os, 'Android');
});

test('enrichActiveAdminSessions filters revoked/expired sessions and attaches user identity', () => {
  const enriched = enrichActiveAdminSessions({
    users: [{ id: 'u1', full_name: 'Nilesh', email: 'nilesh@example.com' }],
    sessionRows: [
      {
        id: 'active1',
        user_id: 'u1',
        user_agent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0',
        expires_at: '2026-12-22T00:00:00.000Z',
        is_revoked: false,
        created_at: '2026-12-15T10:00:00.000Z',
        last_active_at: null,
      },
      {
        id: 'expired1',
        user_id: 'u1',
        user_agent: 'Mozilla/5.0',
        expires_at: '2026-12-01T00:00:00.000Z',
        is_revoked: false,
        created_at: '2026-11-20T10:00:00.000Z',
      },
      {
        id: 'revoked1',
        user_id: 'u1',
        user_agent: 'Mozilla/5.0',
        expires_at: '2026-12-22T00:00:00.000Z',
        is_revoked: true,
        created_at: '2026-12-14T10:00:00.000Z',
      },
    ],
    nowMs: NOW_MS,
  });

  assert.equal(enriched.length, 1);
  assert.equal(enriched[0].id, 'active1');
  assert.equal(enriched[0].user_name, 'Nilesh');
  assert.equal(enriched[0].user_email, 'nilesh@example.com');
  assert.equal(enriched[0].last_active_at, '2026-12-15T10:00:00.000Z');
});
