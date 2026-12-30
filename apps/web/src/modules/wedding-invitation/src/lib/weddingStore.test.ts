import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INITIAL_GIFTS,
  INITIAL_GUESTBOOK_ENTRIES,
  INITIAL_RSVP_ROSTER,
  WEDDING_CONFIG,
} from '../data/weddingData.ts';
import {
  addGuestbookEntry,
  buildCateringCsv,
  buildRsvpRecord,
  deleteGuestbookEntry,
  escapeHtml,
  filterGifts,
  filterRsvpRoster,
  formatEntryDate,
  formatTravelSummary,
  generatePassQrSvg,
  generateWeddingIcs,
  getCateringStats,
  getRegistryStats,
  getWelcomeShuttleHint,
  hasTravelDetails,
  mergeStoredRegistry,
  releaseGift,
  reserveGift,
  toggleGuestCheckIn,
  upsertRsvpInRoster,
  validateGuestbookInput,
  validateRsvpForm,
} from './weddingStore.ts';
import { resolveInitialLanguage } from './i18n.ts';

test('RSVP validation rejects missing name, invalid email, or missing attendance choice', () => {
  assert.equal(
    validateRsvpForm({
      name: '',
      email: 'guest@example.com',
      choice: 'accept',
      guests: '2',
      events: [],
      menu: WEDDING_CONFIG.menuOptions[0],
      note: '',
    }).ok,
    false
  );

  assert.equal(
    validateRsvpForm({
      name: 'طارق باوزير',
      email: 'not-an-email',
      choice: 'accept',
      guests: '2',
      events: [],
      menu: WEDDING_CONFIG.menuOptions[0],
      note: '',
    }).ok,
    false
  );

  assert.equal(
    validateRsvpForm({
      name: 'طارق باوزير',
      email: 'tariq@example.com',
      choice: null,
      guests: '2',
      events: [],
      menu: WEDDING_CONFIG.menuOptions[0],
      note: '',
    }).ok,
    false
  );
});

test('RSVP allows submitting without optional travel coordination details', () => {
  const valid = validateRsvpForm({
    name: 'ياسمين باحميد',
    email: 'yasmin@example.com',
    choice: 'accept',
    guests: '1',
    events: ['ceremony-banquet'],
    menu: WEDDING_CONFIG.menuOptions[0],
    note: '',
  });
  assert.equal(valid.ok, true);

  const rec = buildRsvpRecord(
    {
      name: 'ياسمين باحميد',
      email: 'yasmin@example.com',
      choice: 'accept',
      guests: '1',
      events: ['ceremony-banquet'],
      menu: WEDDING_CONFIG.menuOptions[0],
      note: '',
    },
    '2026-12-18T12:00:00Z'
  );
  assert.equal(hasTravelDetails(rec.travel), false);
  assert.match(formatTravelSummary(rec.travel), /No travel details submitted/);
});

test('RSVP preserves and formats Yemeni travel coordination fields and hospitality convoy hint', () => {
  const rec = buildRsvpRecord(
    {
      name: 'خالد المقطري',
      email: 'khaled@example.com',
      choice: 'accept',
      guests: '2',
      events: ['henna-samrah', 'ceremony-banquet'],
      menu: WEDDING_CONFIG.menuOptions[1],
      note: 'No tree nuts',
      travel: {
        arrivalDate: 'Friday, Sept 17',
        arrivalTime: '13:45',
        arrivalHub: "Sana'a International Airport (SAH)",
        flightNumber: 'iy 601',
        hotel: "Dar Al-Sa'ada Heritage Suites (Hadda)",
        needsShuttle: true,
      },
    },
    '2026-12-18T12:00:00Z'
  );

  assert.equal(hasTravelDetails(rec.travel), true);
  assert.equal(rec.travel.flightNumber, 'IY 601');
  const summary = formatTravelSummary(rec.travel);
  assert.match(summary, /Arriving Friday, Sept 17 at 13:45/);
  assert.match(summary, /IY 601/);
  assert.match(summary, /Dar Al-Sa'ada Heritage Suites/);
  assert.match(summary, /Hospitality convoy requested/);

  const hintEn = getWelcomeShuttleHint(rec.travel, 'en');
  assert.ok(hintEn && hintEn.includes('14:00 Hadda transfer'));

  const hintAr = getWelcomeShuttleHint(rec.travel, 'ar');
  assert.ok(hintAr && hintAr.includes('١٤:٠٠'));
});

test('Gift registry reserves available Yemeni gifts, rejects duplicates, releases, and filters cleanly', () => {
  const initialStats = getRegistryStats(INITIAL_GIFTS);
  assert.equal(initialStats.total, INITIAL_GIFTS.length);
  assert.equal(initialStats.reserved, 1);

  const emptyName = reserveGift(INITIAL_GIFTS, 'gift-sanaa-dallah', '   ');
  assert.equal(emptyName.ok, false);

  const reserved = reserveGift(
    INITIAL_GIFTS,
    'gift-sanaa-dallah',
    'سلمى وعمر الإرياني',
    'بارك الله لكما!',
    '2026-12-18'
  );
  assert.equal(reserved.ok, true);
  const item = reserved.gifts.find((g) => g.id === 'gift-sanaa-dallah');
  assert.equal(item?.reservedBy, 'سلمى وعمر الإرياني');
  assert.equal(item?.reservedNote, 'بارك الله لكما!');
  assert.equal(getRegistryStats(reserved.gifts).reserved, 2);

  const duplicate = reserveGift(reserved.gifts, 'gift-sanaa-dallah', 'Other Guest');
  assert.equal(duplicate.ok, false);

  const released = releaseGift(reserved.gifts, 'gift-sanaa-dallah');
  assert.equal(released.find((g) => g.id === 'gift-sanaa-dallah')?.reservedBy, null);
  assert.equal(getRegistryStats(released).reserved, 1);

  const kitchen = filterGifts(INITIAL_GIFTS, 'Kitchen');
  assert.ok(kitchen.length > 0 && kitchen.every((g) => g.category === 'Kitchen'));
});

test('mergeStoredRegistry preserves Yemeni catalog metadata while hydrating reservation status', () => {
  const merged = mergeStoredRegistry(INITIAL_GIFTS, [
    { id: 'gift-harad-cookware', reservedBy: 'نورة الهمداني', reservedAt: '2026-12-18' },
  ]);
  const harad = merged.find((g) => g.id === 'gift-harad-cookware');
  assert.equal(harad?.reservedBy, 'نورة الهمداني');
  assert.equal(harad?.maker, "Sa'ada & Hajjah Stone Guild");
});

test('Guestbook validates input, prepends new notes, and deletes notes cleanly', () => {
  assert.equal(
    validateGuestbookInput({ name: '', relation: 'ضيف كريم', message: 'ألف مبروك!', seal: 'olive' }).ok,
    false
  );
  assert.equal(
    validateGuestbookInput({ name: 'أحمد', relation: 'ضيف كريم', message: '   ', seal: 'olive' }).ok,
    false
  );

  const addedRes = addGuestbookEntry(
    INITIAL_GUESTBOOK_ENTRIES,
    {
      name: 'أحمد وسارة الصنعاني',
      relation: 'أصدقاء صنعاء وعدن',
      message: 'بارك الله لكما وجمع بينكما في خير في قصر بستان السعادة!',
      seal: 'lemon',
    },
    new Date('2026-12-18T10:00:00Z')
  );

  assert.equal(addedRes.ok, true);
  assert.equal(addedRes.entries.length, INITIAL_GUESTBOOK_ENTRIES.length + 1);
  assert.equal(addedRes.entries[0].name, 'أحمد وسارة الصنعاني');
  assert.equal(addedRes.entries[0].createdAt, '2026-12-18');
  assert.equal(formatEntryDate('2026-12-18'), 'December 18, 2026');

  const afterDelete = deleteGuestbookEntry(addedRes.entries, addedRes.entries[0].id);
  assert.equal(afterDelete.length, INITIAL_GUESTBOOK_ENTRIES.length);
});

test('ICS generation includes Arwa & Zaid, Sana’a venue, and ARWAZAID27; escapeHtml sanitizes markup', () => {
  const ics = generateWeddingIcs(WEDDING_CONFIG);
  assert.match(ics, /Arwa Al-Ahdal & Zaid Al-Mutawakkil/);
  assert.match(ics, /Qasr Bustan Al-Sa'ada Heritage Courtyard/);
  assert.match(ics, /DTSTART:20270918T133000Z/);
  assert.match(ics, /ARWAZAID27/);

  assert.equal(escapeHtml('<script>"x"</script>'), '&lt;script&gt;&quot;x&quot;&lt;/script&gt;');
});

test('Language resolution defaults to Arabic (ar) first and supports English (en) second', () => {
  assert.equal(resolveInitialLanguage('', null), 'ar');
  assert.equal(resolveInitialLanguage('?lang=en', null), 'en');
  assert.equal(resolveInitialLanguage('?lang=ar', 'en'), 'ar');
  assert.equal(resolveInitialLanguage('', 'en'), 'en');
  assert.equal(resolveInitialLanguage('?lang=fr', null), 'ar');
});

test('Dietary filtering, catering stats, roster upsert, and venue check-in work accurately', () => {
  const rec = buildRsvpRecord(
    {
      name: 'نادية المنصور',
      email: 'nadia@example.com',
      choice: 'accept',
      guests: '2',
      events: ['ceremony-banquet'],
      menu: WEDDING_CONFIG.menuOptions[1],
      dietaryRequirements: ['halal', 'nut-allergy'],
      note: 'بدون مكسرات في بنت الصحن',
    },
    '2026-12-18T12:00:00Z'
  );

  assert.match(rec.passCode, /^EL-2027-[A-Z0-9]{4,8}$/);
  assert.deepEqual(rec.dietaryRequirements, ['halal', 'nut-allergy']);

  const updated = upsertRsvpInRoster(INITIAL_RSVP_ROSTER, rec);
  assert.equal(updated.length, INITIAL_RSVP_ROSTER.length + 1);
  assert.equal(updated[0].name, 'نادية المنصور');

  const halalGuests = filterRsvpRoster(updated, { dietary: 'halal' });
  assert.ok(halalGuests.length >= 2);
  assert.ok(halalGuests.every((g) => g.dietaryRequirements.includes('halal')));

  const nutGuests = filterRsvpRoster(updated, { dietary: 'nut-allergy' });
  assert.ok(nutGuests.some((g) => g.name === 'نادية المنصور'));

  const statsBefore = getCateringStats(updated);
  assert.ok(statsBefore.confirmedGuests > 0);
  assert.ok(statsBefore.dietaryCounts.halal >= 2);

  const afterCheckIn = toggleGuestCheckIn(updated, rec.id);
  const statsAfter = getCateringStats(afterCheckIn);
  assert.equal(statsAfter.checkedInCount, statsBefore.checkedInCount + 1);
});

test('Catering CSV export neutralizes formula injection and QR generator outputs deterministic SVG', () => {
  const malicious = buildRsvpRecord({
    name: '=HYPERLINK("http://evil.example","Click")',
    email: 'test@example.com',
    choice: 'accept',
    guests: '1',
    events: [],
    menu: WEDDING_CONFIG.menuOptions[0],
    dietaryRequirements: ['halal'],
    note: '+cmd|calc',
  });
  const csv = buildCateringCsv([malicious]);
  assert.ok(csv.includes(`"'=HYPERLINK(`));
  assert.ok(csv.includes(`'+cmd|calc`));

  const svg1 = generatePassQrSvg(malicious.passCode);
  const svg2 = generatePassQrSvg(malicious.passCode);
  assert.equal(svg1, svg2);
  assert.match(svg1, /^<svg /);
  assert.ok(svg1.includes('<rect'));
});
