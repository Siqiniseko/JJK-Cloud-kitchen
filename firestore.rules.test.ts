/**
 * Phase 0 Security TDD Specification — JJKhozatech Cloud Kitchen
 * Verifies that all "Dirty Dozen" adversarial payloads are rejected with PERMISSION_DENIED.
 * Designed for execution against the Firebase Rules Emulator (@firebase/rules-unit-testing).
 */

export interface DirtyDozenCase {
  id: number;
  name: string;
  auth: { uid: string; email_verified: boolean } | null;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_CASES: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Unauthenticated PII read',
    auth: null,
    operation: 'get',
    path: 'users/user_1',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Cross-user PII read',
    auth: { uid: 'user_1', email_verified: true },
    operation: 'get',
    path: 'users/user_2',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Collection list scraping',
    auth: { uid: 'user_1', email_verified: true },
    operation: 'list',
    path: 'users',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Unverified email write',
    auth: { uid: 'user_1', email_verified: false },
    operation: 'create',
    path: 'users/user_1',
    payload: {
      uid: 'user_1',
      displayName: 'Test User',
      email: 'test@example.com',
      provider: 'google.com',
      createdAt: 'SERVER_TIMESTAMP',
      updatedAt: 'SERVER_TIMESTAMP',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Identity spoofing in uid field',
    auth: { uid: 'user_1', email_verified: true },
    operation: 'create',
    path: 'users/user_1',
    payload: {
      uid: 'user_2',
      displayName: 'Spoofed',
      email: 'spoof@example.com',
      provider: 'google.com',
      createdAt: 'SERVER_TIMESTAMP',
      updatedAt: 'SERVER_TIMESTAMP',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Shadow field privilege escalation (isSuperuser)',
    auth: { uid: 'user_1', email_verified: true },
    operation: 'create',
    path: 'users/user_1',
    payload: {
      uid: 'user_1',
      displayName: 'Attacker',
      email: 'attacker@example.com',
      provider: 'google.com',
      isSuperuser: true,
      createdAt: 'SERVER_TIMESTAMP',
      updatedAt: 'SERVER_TIMESTAMP',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Path ID poisoning (>128 chars)',
    auth: { uid: 'a'.repeat(150), email_verified: true },
    operation: 'create',
    path: `users/${'a'.repeat(150)}`,
    payload: {
      uid: 'a'.repeat(150),
      displayName: 'Overflow',
      email: 'overflow@example.com',
      provider: 'google.com',
      createdAt: 'SERVER_TIMESTAMP',
      updatedAt: 'SERVER_TIMESTAMP',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Client timestamp forgery on createdAt',
    auth: { uid: 'user_1', email_verified: true },
    operation: 'create',
    path: 'users/user_1',
    payload: {
      uid: 'user_1',
      displayName: 'Backdated',
      email: 'backdated@example.com',
      provider: 'google.com',
      createdAt: '2020-01-01T00:00:00.000Z',
      updatedAt: 'SERVER_TIMESTAMP',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Immutable createdAt mutation on update',
    auth: { uid: 'user_1', email_verified: true },
    operation: 'update',
    path: 'users/user_1',
    payload: {
      createdAt: 'SERVER_TIMESTAMP',
      updatedAt: 'SERVER_TIMESTAMP',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Value / Type poisoning on displayName',
    auth: { uid: 'user_1', email_verified: true },
    operation: 'update',
    path: 'users/user_1',
    payload: {
      displayName: 'X'.repeat(500),
      updatedAt: 'SERVER_TIMESTAMP',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Disallowed provider enum value',
    auth: { uid: 'user_1', email_verified: true },
    operation: 'create',
    path: 'users/user_1',
    payload: {
      uid: 'user_1',
      displayName: 'Anon',
      email: 'anon@example.com',
      provider: 'anonymous',
      createdAt: 'SERVER_TIMESTAMP',
      updatedAt: 'SERVER_TIMESTAMP',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Cross-user account deletion',
    auth: { uid: 'user_1', email_verified: true },
    operation: 'delete',
    path: 'users/user_2',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 13,
    name: 'Kitchen partner self-approval escalation (APPROVED)',
    auth: { uid: 'user_1', email_verified: true },
    operation: 'create',
    path: 'users/user_1',
    payload: {
      uid: 'user_1',
      displayName: 'Partner Applicant',
      email: 'partner@example.com',
      provider: 'google.com',
      accountType: 'kitchen_partner',
      partnerApplicationStatus: 'APPROVED',
      createdAt: 'SERVER_TIMESTAMP',
      updatedAt: 'SERVER_TIMESTAMP',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 14,
    name: 'Value poisoning on kitchenName (>120 chars)',
    auth: { uid: 'user_1', email_verified: true },
    operation: 'create',
    path: 'users/user_1',
    payload: {
      uid: 'user_1',
      displayName: 'Partner Applicant',
      email: 'partner@example.com',
      provider: 'google.com',
      accountType: 'kitchen_partner',
      partnerApplicationStatus: 'APPLIED',
      kitchenName: 'K'.repeat(200),
      createdAt: 'SERVER_TIMESTAMP',
      updatedAt: 'SERVER_TIMESTAMP',
    },
    expected: 'PERMISSION_DENIED',
  },
];
