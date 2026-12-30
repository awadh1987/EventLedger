import type {
  BotanicalSeal,
  GiftCategory,
  GiftItem,
  GuestbookEntry,
  WeddingConfig,
} from '../data/weddingData';

export type AttendanceChoice = 'accept' | 'decline';

export type DietaryTag =
  | 'halal'
  | 'vegetarian'
  | 'vegan'
  | 'gluten-free'
  | 'nut-allergy'
  | 'dairy-free';

export const ALL_DIETARY_TAGS: DietaryTag[] = [
  'halal',
  'vegetarian',
  'vegan',
  'gluten-free',
  'nut-allergy',
  'dairy-free',
];

export interface TravelCoordination {
  arrivalDate: string;
  arrivalTime: string;
  arrivalHub: string;
  flightNumber: string;
  hotel: string;
  needsShuttle: boolean;
}

export interface RsvpFormInput {
  name: string;
  email: string;
  choice: AttendanceChoice | null;
  guests: string;
  events: string[];
  menu: string;
  dietaryRequirements?: DietaryTag[];
  note: string;
  travel?: Partial<TravelCoordination>;
}

export interface RsvpRecord {
  id: string;
  passCode: string;
  name: string;
  email: string;
  choice: AttendanceChoice;
  guests: string;
  events: string[];
  menu: string;
  dietaryRequirements: DietaryTag[];
  note: string;
  travel: TravelCoordination;
  checkedIn?: boolean;
  updatedAt: string;
}

export interface ValidationResult {
  ok: boolean;
  error?: string;
}

export const STORAGE_KEYS = {
  rsvp: 'arwa_zaid_rsvp_2027',
  rsvpList: 'arwa_zaid_rsvp_roster_2027',
  registry: 'arwa_zaid_registry_2027',
  guestbook: 'arwa_zaid_guestbook_2027',
} as const;

export function escapeHtml(str: unknown): string {
  return String(str ?? '').replace(/[&<>"']/g, (ch) => {
    const map: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    };
    return map[ch] ?? ch;
  });
}

export function normalizeDietaryTags(tags?: unknown): DietaryTag[] {
  if (!Array.isArray(tags)) return [];
  const valid = new Set<string>(ALL_DIETARY_TAGS);
  const out: DietaryTag[] = [];
  for (const t of tags) {
    if (typeof t === 'string' && valid.has(t) && !out.includes(t as DietaryTag)) {
      out.push(t as DietaryTag);
    }
  }
  return out;
}

export function generatePassCode(name: string, email: string): string {
  const seed = `${name.trim().toLowerCase()}|${email.trim().toLowerCase()}`;
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const code = ((hash >>> 0) % 9000 + 1000).toString(10);
  return `EL-2027-${code}`;
}

export function normalizeTravelCoordination(
  travel?: Partial<TravelCoordination>
): TravelCoordination {
  return {
    arrivalDate: (travel?.arrivalDate ?? '').trim(),
    arrivalTime: (travel?.arrivalTime ?? '').trim(),
    arrivalHub: (travel?.arrivalHub ?? '').trim(),
    flightNumber: (travel?.flightNumber ?? '').trim().toUpperCase(),
    hotel: (travel?.hotel ?? '').trim(),
    needsShuttle: Boolean(travel?.needsShuttle),
  };
}

export function validateRsvpForm(input: RsvpFormInput): ValidationResult {
  const name = (input.name ?? '').trim();
  const email = (input.email ?? '').trim();

  if (!name) {
    return { ok: false, error: 'Please enter the guest name(s) on your invitation.' };
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { ok: false, error: 'Please enter a valid email address.' };
  }
  if (input.choice !== 'accept' && input.choice !== 'decline') {
    return {
      ok: false,
      error: 'Please select whether you joyfully accept or regretfully decline.',
    };
  }
  return { ok: true };
}

export function buildRsvpRecord(
  input: RsvpFormInput,
  nowIso: string = new Date().toISOString()
): RsvpRecord {
  const choice: AttendanceChoice = input.choice === 'decline' ? 'decline' : 'accept';
  const travel =
    choice === 'accept'
      ? normalizeTravelCoordination(input.travel)
      : normalizeTravelCoordination({});
  const cleanName = input.name.trim();
  const cleanEmail = input.email.trim();
  const passCode = generatePassCode(cleanName, cleanEmail);

  return {
    id: `rsvp-${passCode.toLowerCase()}`,
    passCode,
    name: cleanName,
    email: cleanEmail,
    choice,
    guests: choice === 'accept' ? input.guests || '1' : '0',
    events: choice === 'accept' ? [...(input.events || [])] : [],
    menu:
      choice === 'accept'
        ? input.menu || "Royal Sana'ani & Adani Banquet (Zurbiyan, Lamb Mandi & Saltah)"
        : '',
    dietaryRequirements: choice === 'accept' ? normalizeDietaryTags(input.dietaryRequirements) : [],
    note: (input.note || '').trim(),
    travel,
    checkedIn: false,
    updatedAt: nowIso,
  };
}

export function hasTravelDetails(travel?: Partial<TravelCoordination> | null): boolean {
  if (!travel) return false;
  return Boolean(
    travel.arrivalDate ||
      travel.arrivalTime ||
      travel.arrivalHub ||
      travel.flightNumber ||
      travel.hotel ||
      travel.needsShuttle
  );
}

export function formatTravelSummary(travel?: Partial<TravelCoordination> | null): string {
  if (!hasTravelDetails(travel)) {
    return 'No travel details submitted yet (optional — you may update anytime).';
  }
  const t = normalizeTravelCoordination(travel ?? undefined);
  const parts: string[] = [];

  if (t.arrivalDate || t.arrivalTime) {
    const arrivalStamp = [t.arrivalDate, t.arrivalTime ? `at ${t.arrivalTime}` : '']
      .filter(Boolean)
      .join(' ');
    parts.push(`Arriving ${arrivalStamp}`);
  }
  if (t.arrivalHub) {
    parts.push(t.flightNumber ? `${t.arrivalHub} (${t.flightNumber})` : t.arrivalHub);
  } else if (t.flightNumber) {
    parts.push(`Flight ${t.flightNumber}`);
  }
  if (t.hotel) {
    parts.push(`Staying at ${t.hotel}`);
  }
  if (t.needsShuttle) {
    parts.push('Hospitality convoy requested');
  }

  return parts.join(' · ');
}

export function getWelcomeShuttleHint(
  travel?: Partial<TravelCoordination> | null,
  lang: 'ar' | 'en' = 'en'
): string | null {
  if (!travel) return null;
  const t = normalizeTravelCoordination(travel);
  if (!t.arrivalTime && !t.needsShuttle && !t.hotel) return null;

  if (t.needsShuttle && t.arrivalTime) {
    const hour = parseInt(t.arrivalTime.split(':')[0] || '0', 10);
    if (!Number.isNaN(hour)) {
      if (hour < 12) {
        return lang === 'ar'
          ? 'موكب الاستقبال المقترح: انطلاق الساعة ١١:٣٠ من مطار صنعاء (SAH) إلى حي حدة مع وقت كافٍ للراحة قبل ليلة الحنّاء والسمرة الساعة ١٨:٣٠.'
          : "Suggested hospitality convoy: 11:30 transfer from Sana'a Airport (SAH) to Hadda, arriving with time to rest before the 18:30 Laylat Al-Hinna & Samrah.";
      }
      if (hour < 15) {
        return lang === 'ar'
          ? 'موكب الاستقبال المقترح: انطلاق الساعة ١٤:٠٠ إلى حدة — يصل بوقت مريح للاستعداد قبل ليلة الحنّاء والسمرة الساعة ١٨:٣٠.'
          : 'Suggested hospitality convoy: 14:00 Hadda transfer — arrives with generous time to check in before the 18:30 Laylat Al-Hinna & Samrah.';
      }
      return lang === 'ar'
        ? 'موكب الاستقبال المقترح: انطلاق الساعة ١٦:٣٠ عصراً ليصل بكم مباشرة قبيل بدء ليلة الحنّاء والسمرة الساعة ١٨:٣٠.'
        : "Suggested hospitality convoy: 16:30 afternoon transfer — brings you to Qasr Bustan Al-Sa'ada right as Laylat Al-Hinna begins at 18:30.";
    }
  }

  if (t.hotel && t.hotel !== 'Still deciding / Booking later') {
    return lang === 'ar'
      ? `سنقوم بإدراج ${t.hotel} ضمن مسار مواكب الاستقبال مساءي الجمعة والسبت.`
      : `We will include ${t.hotel} on our Friday & Saturday evening hospitality convoy route.`;
  }

  return lang === 'ar'
    ? 'شكراً لمشاركة تفاصيل وصولكم — سيتواصل معكم فريق الضيافة لتأكيد مواعيد الاستقبال في أواخر أغسطس.'
    : 'Thank you for sharing your travel window — our family hospitality team will confirm convoy timings in late August.';
}

/* =========================================================================
   GIFT REGISTRY LOGIC
   ========================================================================= */

export interface ReserveGiftResult {
  ok: boolean;
  error?: string;
  gifts: GiftItem[];
}

export function filterGifts(
  gifts: GiftItem[],
  category: GiftCategory | 'All'
): GiftItem[] {
  if (category === 'All') return gifts;
  return gifts.filter((g) => g.category === category);
}

export function getRegistryStats(gifts: GiftItem[]): {
  total: number;
  available: number;
  reserved: number;
} {
  const reserved = gifts.filter((g) => Boolean(g.reservedBy)).length;
  return {
    total: gifts.length,
    available: gifts.length - reserved,
    reserved,
  };
}

export function reserveGift(
  gifts: GiftItem[],
  giftId: string,
  guestName: string,
  note: string = '',
  dateStr: string = new Date().toISOString().slice(0, 10)
): ReserveGiftResult {
  const cleanName = (guestName ?? '').trim();
  if (!cleanName) {
    return {
      ok: false,
      error: 'Please enter your name so Arwa & Zaid know who reserved this gift.',
      gifts,
    };
  }

  const target = gifts.find((g) => g.id === giftId);
  if (!target) {
    return { ok: false, error: 'Gift item could not be found.', gifts };
  }
  if (target.reservedBy) {
    return {
      ok: false,
      error: `This gift has already been reserved by ${target.reservedBy}.`,
      gifts,
    };
  }

  const updated = gifts.map((g) =>
    g.id === giftId
      ? {
          ...g,
          reservedBy: cleanName,
          reservedAt: dateStr,
          reservedNote: (note ?? '').trim() || undefined,
        }
      : g
  );

  return { ok: true, gifts: updated };
}

export function releaseGift(gifts: GiftItem[], giftId: string): GiftItem[] {
  return gifts.map((g) =>
    g.id === giftId
      ? {
          ...g,
          reservedBy: null,
          reservedAt: null,
          reservedNote: undefined,
        }
      : g
  );
}

export function mergeStoredRegistry(
  defaults: GiftItem[],
  storedRaw: unknown
): GiftItem[] {
  if (!Array.isArray(storedRaw)) return defaults.map((g) => ({ ...g }));
  const storedById = new Map<string, Partial<GiftItem>>();
  for (const item of storedRaw) {
    if (item && typeof item === 'object' && typeof (item as GiftItem).id === 'string') {
      storedById.set((item as GiftItem).id, item as Partial<GiftItem>);
    }
  }
  return defaults.map((base) => {
    const saved = storedById.get(base.id);
    if (!saved) return { ...base };
    return {
      ...base,
      reservedBy: typeof saved.reservedBy === 'string' ? saved.reservedBy : null,
      reservedAt: typeof saved.reservedAt === 'string' ? saved.reservedAt : null,
      reservedNote: typeof saved.reservedNote === 'string' ? saved.reservedNote : undefined,
    };
  });
}

/* =========================================================================
   GUESTBOOK LOGIC
   ========================================================================= */

export interface GuestbookInput {
  name: string;
  relation: string;
  message: string;
  seal: BotanicalSeal;
}

export interface AddGuestbookResult {
  ok: boolean;
  error?: string;
  entries: GuestbookEntry[];
  added?: GuestbookEntry;
}

export function validateGuestbookInput(input: GuestbookInput): ValidationResult {
  const name = (input.name ?? '').trim();
  const message = (input.message ?? '').trim();
  if (!name) {
    return { ok: false, error: 'Please enter your name before signing the guestbook.' };
  }
  if (!message) {
    return { ok: false, error: 'Please write a short congratulatory note or wish.' };
  }
  if (message.length > 500) {
    return { ok: false, error: 'Please keep your note under 500 characters.' };
  }
  return { ok: true };
}

export function addGuestbookEntry(
  entries: GuestbookEntry[],
  input: GuestbookInput,
  nowDate: Date = new Date()
): AddGuestbookResult {
  const check = validateGuestbookInput(input);
  if (!check.ok) {
    return { ok: false, error: check.error, entries };
  }

  const validSeals: BotanicalSeal[] = ['olive', 'lemon', 'rings'];
  const seal: BotanicalSeal = validSeals.includes(input.seal) ? input.seal : 'olive';

  const entry: GuestbookEntry = {
    id: `gb-${nowDate.getTime()}-${Math.random().toString(36).slice(2, 7)}`,
    name: input.name.trim(),
    relation: (input.relation || 'Honored Guest').trim(),
    message: input.message.trim(),
    seal,
    createdAt: nowDate.toISOString().slice(0, 10),
    isSeed: false,
  };

  return {
    ok: true,
    entries: [entry, ...entries],
    added: entry,
  };
}

export function deleteGuestbookEntry(
  entries: GuestbookEntry[],
  entryId: string
): GuestbookEntry[] {
  return entries.filter((e) => e.id !== entryId);
}

export function formatEntryDate(isoDate: string): string {
  const parts = isoDate.split('-').map((n) => parseInt(n, 10));
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) {
    return isoDate;
  }
  const months = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ];
  const [y, m, d] = parts;
  const monthName = months[m - 1] ?? '';
  return `${monthName} ${d}, ${y}`.trim();
}

/* =========================================================================
   CALENDAR (.ICS) GENERATOR
   ========================================================================= */

export function generateWeddingIcs(config: WeddingConfig): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:-//${config.couple.partnerOneFirst}${config.couple.partnerTwoFirst}//YemeniWedding2027//EN`,
    'BEGIN:VEVENT',
    `UID:${config.couple.partnerOneFirst.toLowerCase()}-${config.couple.partnerTwoFirst.toLowerCase()}-ceremony-2027@bustanalsaada.example`,
    'DTSTAMP:20261218T000000Z',
    `DTSTART:${config.dates.icsStartUtc}`,
    `DTEND:${config.dates.icsEndUtc}`,
    `SUMMARY:Marriage Celebration of ${config.couple.fullNames}`,
    `LOCATION:${config.venue.name}, ${config.venue.address}`,
    `DESCRIPTION:Laylat Al-Hinna & Samrah Fri Sept 17 (18:30), Aqd Al-Qiran & Sana'ani Zaffa Sat Sept 18 (16:30 AST), Sidr Honey Sabahiya Sun Sept 19 (10:30). Hotel Code: ${config.venue.roomBlockCode}.`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}

/* =========================================================================
   GUEST RSVP ROSTER, DIETARY FILTERING, CHECK-IN, QR & CATERING CSV
   ========================================================================= */

export type DietaryFilterValue = 'all' | 'special' | DietaryTag;
export type AttendanceFilterValue = 'all' | AttendanceChoice;

export function parsePartySizeCount(guests: string, choice: AttendanceChoice): number {
  if (choice === 'decline') return 0;
  if (guests === '3+') return 3;
  const n = parseInt(guests, 10);
  return Number.isNaN(n) || n < 1 ? 1 : n;
}

export function upsertRsvpInRoster(roster: RsvpRecord[], record: RsvpRecord): RsvpRecord[] {
  const emailKey = record.email.trim().toLowerCase();
  const filtered = roster.filter(
    (r) => r.id !== record.id && r.email.trim().toLowerCase() !== emailKey
  );
  return [record, ...filtered];
}

export function toggleGuestCheckIn(roster: RsvpRecord[], recordId: string): RsvpRecord[] {
  return roster.map((r) => (r.id === recordId ? { ...r, checkedIn: !r.checkedIn } : r));
}

export function filterRsvpRoster(
  roster: RsvpRecord[],
  opts: {
    dietary: DietaryFilterValue;
    attendance?: AttendanceFilterValue;
    query?: string;
  }
): RsvpRecord[] {
  const q = (opts.query ?? '').trim().toLowerCase();
  const attendance = opts.attendance ?? 'all';

  return roster.filter((rec) => {
    if (attendance !== 'all' && rec.choice !== attendance) return false;

    const tags = normalizeDietaryTags(rec.dietaryRequirements);
    if (opts.dietary === 'special') {
      if (tags.length === 0 && !rec.note.trim()) return false;
    } else if (opts.dietary !== 'all') {
      if (!tags.includes(opts.dietary)) return false;
    }

    if (q) {
      const hay = [
        rec.name,
        rec.email,
        rec.passCode,
        rec.menu,
        rec.note,
        rec.travel?.hotel ?? '',
        tags.join(' '),
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function getCateringStats(roster: RsvpRecord[]): {
  confirmedGuests: number;
  specialDietaryCount: number;
  shuttleCount: number;
  checkedInCount: number;
  dietaryCounts: Record<DietaryTag, number>;
} {
  const dietaryCounts: Record<DietaryTag, number> = {
    halal: 0,
    vegetarian: 0,
    vegan: 0,
    'gluten-free': 0,
    'nut-allergy': 0,
    'dairy-free': 0,
  };

  let confirmedGuests = 0;
  let specialDietaryCount = 0;
  let shuttleCount = 0;
  let checkedInCount = 0;

  for (const rec of roster) {
    if (rec.choice !== 'accept') continue;
    const count = parsePartySizeCount(rec.guests, rec.choice);
    confirmedGuests += count;
    if (rec.travel?.needsShuttle) shuttleCount += count;
    if (rec.checkedIn) checkedInCount += 1;
    const tags = normalizeDietaryTags(rec.dietaryRequirements);
    if (tags.length > 0 || rec.note.trim()) {
      specialDietaryCount += 1;
    }
    for (const tag of tags) {
      dietaryCounts[tag] += 1;
    }
  }

  return {
    confirmedGuests,
    specialDietaryCount,
    shuttleCount,
    checkedInCount,
    dietaryCounts,
  };
}

function escapeCsvCell(value: unknown): string {
  let str = String(value ?? '').replace(/\r?\n/g, ' ').trim();
  // Neutralize spreadsheet formula injection
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildCateringCsv(roster: RsvpRecord[]): string {
  const headers = [
    'Pass Code',
    'Guest Name',
    'Email',
    'Attendance',
    'Party Size',
    'Menu Selection',
    'Dietary Requirements',
    'Kitchen & Music Notes',
    'Arrival Date',
    'Arrival Time',
    'Flight',
    'Hotel',
    'Convoy Requested',
    'Checked In',
  ];

  const rows = roster.map((r) => [
    r.passCode,
    r.name,
    r.email,
    r.choice === 'accept' ? 'Accepted' : 'Declined',
    parsePartySizeCount(r.guests, r.choice),
    r.menu,
    normalizeDietaryTags(r.dietaryRequirements).join('; ') || 'Standard Halal',
    r.note,
    r.travel?.arrivalDate || '',
    r.travel?.arrivalTime || '',
    r.travel?.flightNumber || '',
    r.travel?.hotel || '',
    r.travel?.needsShuttle ? 'Yes' : 'No',
    r.checkedIn ? 'Yes' : 'No',
  ]);

  return [headers, ...rows].map((row) => row.map(escapeCsvCell).join(',')).join('\r\n');
}

/**
 * Generates a deterministic crisp inline SVG QR-style check-in badge
 * keyed by EventLedger passCode (zero external network requests).
 */
export function generatePassQrSvg(passCode: string): string {
  const size = 21;
  let seed = 2166136261;
  for (let i = 0; i < passCode.length; i += 1) {
    seed ^= passCode.charCodeAt(i);
    seed = Math.imul(seed, 16777619);
  }

  const nextBit = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return ((seed >>> 0) & 1) === 1;
  };

  const inFinder = (r: number, c: number) =>
    (r < 7 && c < 7) || (r < 7 && c >= size - 7) || (r >= size - 7 && c < 7);

  const finderCell = (r: number, c: number) => {
    const lr = r < 7 ? r : r - (size - 7);
    const lc = c < 7 ? c : c - (size - 7);
    if (lr === 0 || lr === 6 || lc === 0 || lc === 6) return true;
    if (lr >= 2 && lr <= 4 && lc >= 2 && lc <= 4) return true;
    return false;
  };

  const rects: string[] = [];
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      const filled = inFinder(r, c)
        ? finderCell(r, c)
        : r === 7 || c === 7
        ? false
        : nextBit();
      if (filled) {
        rects.push(`<rect x="${c + 1}" y="${r + 1}" width="1" height="1" />`);
      }
    }
  }

  return `<svg viewBox="0 0 ${size + 2} ${size + 2}" width="84" height="84" fill="currentColor" aria-label="EventLedger QR ${escapeHtml(
    passCode
  )}" role="img">${rects.join('')}</svg>`;
}
