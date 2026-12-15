import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractPendingConnectionRequestsFromNotifications,
  parseConnectionRequestKey,
  canAcceptUdhar,
  canRejectUdhar,
  canSenderCancelUdhar,
  resolveUniqueContactName,
  isValidUuid,
} from '../src/lib/sharedUdharEngine.js';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const USER_C = '33333333-3333-4333-8333-333333333333';
const NOTIF_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NOTIF_2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const NOTIF_3 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const REQ_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

test('parseConnectionRequestKey parses UUID, composite requester:target, and rejects invalid keys', () => {
  const uuidRes = parseConnectionRequestKey(REQ_ID);
  assert.equal(uuidRes.valid, true);
  assert.equal(uuidRes.kind, 'uuid');
  assert.equal(uuidRes.uuid, REQ_ID);

  const compRes = parseConnectionRequestKey(`${USER_A}:${USER_B}`);
  assert.equal(compRes.valid, true);
  assert.equal(compRes.kind, 'composite');
  assert.equal(compRes.requesterUserId, USER_A);
  assert.equal(compRes.targetUserId, USER_B);

  const badRes = parseConnectionRequestKey('conn_invalid_key');
  assert.equal(badRes.valid, false);
  assert.equal(badRes.kind, 'invalid');
  assert.equal(isValidUuid('conn_invalid_key'), false);
});

test('extractPendingConnectionRequestsFromNotifications reads type=info with metadata.actionType=udhar_connection_request', () => {
  const extracted = extractPendingConnectionRequestsFromNotifications([
    {
      id: NOTIF_1,
      user_id: USER_B,
      type: 'info',
      category: 'udhar',
      related_entity_type: 'user_connection',
      related_entity_id: `${USER_A}:${USER_B}`,
      is_deleted: false,
      created_at: '2026-12-04T08:00:00.000Z',
      metadata: {
        actionType: 'udhar_connection_request',
        requestStatus: 'pending',
        requesterUserId: USER_A,
        receiverId: USER_B,
        requesterName: 'Aarav Patel',
        relationshipType: 'Friend',
      },
    },
    // Already accepted notification should be excluded
    {
      id: NOTIF_2,
      user_id: USER_C,
      type: 'info',
      related_entity_type: 'user_connection',
      related_entity_id: `${USER_A}:${USER_C}`,
      is_deleted: false,
      metadata: {
        actionType: 'udhar_connection_request',
        requestStatus: 'accepted',
        requesterId: USER_A,
        receiverId: USER_C,
      },
    },
    // Soft-deleted pending notification should be excluded
    {
      id: NOTIF_3,
      user_id: USER_C,
      type: 'udhar_connection_request',
      is_deleted: true,
      metadata: {
        requestStatus: 'pending',
        requesterId: USER_A,
        receiverId: USER_C,
      },
    },
  ]);

  assert.equal(extracted.length, 1);
  assert.equal(extracted[0].user_a_id, USER_A);
  assert.equal(extracted[0].user_b_id, USER_B);
  assert.equal(extracted[0].notificationId, NOTIF_1);
  assert.equal(extracted[0].requesterName, 'Aarav Patel');
  assert.equal(extracted[0].relationship_type, 'Friend');
});

test('extractPendingConnectionRequestsFromNotifications omits pairs already connected', () => {
  const connectedSet = new Set([USER_A, USER_B]);
  const extracted = extractPendingConnectionRequestsFromNotifications(
    [
      {
        id: NOTIF_1,
        user_id: USER_B,
        type: 'info',
        related_entity_type: 'user_connection',
        related_entity_id: `${USER_A}:${USER_B}`,
        is_deleted: false,
        metadata: {
          actionType: 'udhar_connection_request',
          requestStatus: 'pending',
          requesterId: USER_A,
          receiverId: USER_B,
        },
      },
    ],
    connectedSet
  );
  assert.equal(extracted.length, 0);
});

test('Udhar accept/reject/cancel guards enforce recipient vs initiator and reject stale transitions with 409', () => {
  const pendingRecipientRow = {
    user_id: USER_B,
    is_initiator: false,
    status: 'pending_confirmation',
    notes: '',
  };
  assert.equal(canAcceptUdhar(pendingRecipientRow, USER_B).allowed, true);
  assert.equal(canRejectUdhar(pendingRecipientRow, USER_B).allowed, true);
  assert.equal(canSenderCancelUdhar(pendingRecipientRow, USER_B).httpStatus, 403);

  const pendingSenderRow = {
    user_id: USER_A,
    is_initiator: true,
    status: 'pending_confirmation',
    notes: '',
  };
  assert.equal(canAcceptUdhar(pendingSenderRow, USER_A).httpStatus, 403);
  assert.equal(canRejectUdhar(pendingSenderRow, USER_A).httpStatus, 403);
  assert.equal(canSenderCancelUdhar(pendingSenderRow, USER_A).allowed, true);

  const confirmedRow = {
    user_id: USER_B,
    is_initiator: false,
    status: 'active',
    notes: '',
  };
  const alreadyConfirmed = canAcceptUdhar(confirmedRow, USER_B);
  assert.equal(alreadyConfirmed.allowed, false);
  assert.equal(alreadyConfirmed.httpStatus, 409);
  assert.equal(alreadyConfirmed.code, 'ALREADY_CONFIRMED');

  const cancelledRow = {
    user_id: USER_B,
    is_initiator: false,
    status: 'cancelled',
    notes: '',
  };
  assert.equal(canAcceptUdhar(cancelledRow, USER_B).code, 'ALREADY_CANCELLED');
});

test('resolveUniqueContactName preserves same-linked contact, merges unlinked match, and disambiguates duplicate names', () => {
  const contacts = [
    { id: 'c1', name: 'Rahul Sharma', linked_user_id: USER_A },
    { id: 'c2', name: 'Local Contact', linked_user_id: null },
  ];

  // Existing linked user updates in place
  const sameLinked = resolveUniqueContactName('Rahul Sharma', contacts, USER_A);
  assert.equal(sameLinked.matchedContactId, 'c1');
  assert.equal(sameLinked.resolvedName, 'Rahul Sharma');

  // Same name as unlinked contact merges safely
  const mergeUnlinked = resolveUniqueContactName('Local Contact', contacts, USER_B);
  assert.equal(mergeUnlinked.matchedContactId, 'c2');
  assert.equal(mergeUnlinked.resolvedName, 'Local Contact');

  // Different linked user with colliding display name gets disambiguated suffix instead of overwriting c1
  const collidingLinked = resolveUniqueContactName('Rahul Sharma', contacts, USER_C);
  assert.equal(collidingLinked.matchedContactId, null);
  assert.equal(collidingLinked.resolvedName, 'Rahul Sharma (2)');
});
