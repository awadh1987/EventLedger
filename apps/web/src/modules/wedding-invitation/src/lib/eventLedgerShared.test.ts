import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EVENTLEDGER_DEFAULT_BASE_URL,
  EVENTLEDGER_SCHEMA_VERSION,
  buildEventLedgerEndpoint,
  buildEventLedgerEnvelope,
  isAllowedEventLedgerOrigin,
  isAllowedEventLedgerUrl,
  parseEventLedgerContextFromSearch,
  sanitizeIdentifier,
} from './eventLedgerShared.ts';

test('isAllowedEventLedgerUrl accepts events-ye.services and HTTPS subdomains only', () => {
  assert.equal(isAllowedEventLedgerUrl('https://events-ye.services'), true);
  assert.equal(isAllowedEventLedgerUrl('https://events-ye.services/api/v1/invitations/rsvp'), true);
  assert.equal(isAllowedEventLedgerUrl('https://venue-a.events-ye.services'), true);
  assert.equal(isAllowedEventLedgerUrl('https://portal.tenant1.events-ye.services/hooks'), true);

  // Reject non-HTTPS, spoofing domains, credentials, and private/metadata hosts
  assert.equal(isAllowedEventLedgerUrl('http://events-ye.services'), false);
  assert.equal(isAllowedEventLedgerUrl('https://events-ye.services.evil.com'), false);
  assert.equal(isAllowedEventLedgerUrl('https://not-events-ye.services'), false);
  assert.equal(isAllowedEventLedgerUrl('https://user:pass@events-ye.services'), false);
  assert.equal(isAllowedEventLedgerUrl('https://127.0.0.1/api'), false);
  assert.equal(isAllowedEventLedgerUrl('https://localhost:3000/api'), false);
  assert.equal(isAllowedEventLedgerUrl('https://169.254.169.254/latest/meta-data'), false);
  assert.equal(isAllowedEventLedgerUrl('javascript:alert(1)'), false);
});

test('isAllowedEventLedgerOrigin strictly validates embed postMessage origins', () => {
  assert.equal(isAllowedEventLedgerOrigin('https://events-ye.services'), true);
  assert.equal(isAllowedEventLedgerOrigin('https://palazzo.events-ye.services'), true);
  assert.equal(isAllowedEventLedgerOrigin('null'), false);
  assert.equal(isAllowedEventLedgerOrigin('https://attacker.example'), false);
});

test('buildEventLedgerEndpoint joins safe paths and rejects traversal or invalid hosts', () => {
  const url = buildEventLedgerEndpoint(
    EVENTLEDGER_DEFAULT_BASE_URL,
    '/api/v1/invitations/rsvp',
    { tenant: 'tenuta-san-lorenzo', eventId: 'evt_2027_09', inviteToken: 'inv-42' }
  );
  assert.equal(
    url,
    'https://events-ye.services/api/v1/invitations/rsvp?tenant=tenuta-san-lorenzo&eventId=evt_2027_09&invite=inv-42'
  );

  assert.equal(buildEventLedgerEndpoint('https://evil.example', '/api/v1/rsvp'), null);
  assert.equal(buildEventLedgerEndpoint(EVENTLEDGER_DEFAULT_BASE_URL, '//evil.example/rsvp'), null);
  assert.equal(buildEventLedgerEndpoint(EVENTLEDGER_DEFAULT_BASE_URL, '/../secret'), null);
});

test('sanitizeIdentifier rejects unsafe characters and overlong values', () => {
  assert.equal(sanitizeIdentifier('tenant_01-amalfi.2027'), 'tenant_01-amalfi.2027');
  assert.equal(sanitizeIdentifier('../etc/passwd'), '');
  assert.equal(sanitizeIdentifier('bad value with spaces'), '');
  assert.equal(sanitizeIdentifier('a'.repeat(100)), '');
});

test('parseEventLedgerContextFromSearch extracts and sanitizes guest link parameters', () => {
  const ctx = parseEventLedgerContextFromSearch(
    '?tenant=scala-hall&eventId=wed_2027&invite=tok_88a&guest=Sofia%20Conti&email=sofia%40example.com'
  );
  assert.deepEqual(ctx, {
    tenant: 'scala-hall',
    eventId: 'wed_2027',
    inviteToken: 'tok_88a',
    guestName: 'Sofia Conti',
    guestEmail: 'sofia@example.com',
  });
});

test('buildEventLedgerEnvelope wraps payloads with versioned EventLedger schema metadata', () => {
  const env = buildEventLedgerEnvelope(
    'rsvp.submitted',
    { name: 'Sofia Conti', choice: 'accept' },
    { tenant: 'scala-hall', eventId: 'wed_2027', inviteToken: 'tok_88a' }
  );
  assert.equal(env.schemaVersion, EVENTLEDGER_SCHEMA_VERSION);
  assert.equal(env.source, 'wedding-invitation');
  assert.equal(env.eventType, 'rsvp.submitted');
  assert.equal(env.tenant, 'scala-hall');
  assert.equal(env.eventId, 'wed_2027');
  assert.equal(env.inviteToken, 'tok_88a');
  assert.ok(env.submittedAt.includes('T'));
  assert.deepEqual(env.data, { name: 'Sofia Conti', choice: 'accept' });
});
