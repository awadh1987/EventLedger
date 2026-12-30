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
  // AUD-FE-004 / AUD-SEC-006: Use CSPRNG when available (never predictable FNV-1a mod 9000).
  void name;
  void email;
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const buf = new Uint8Array(4);
    globalThis.crypto.getRandomValues(buf);
    const hex = Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
    return `EL-2027-${hex}`;
  }
  const fallback = Math.floor(Math.random() * 0xffffffff)
    .toString(16)
    .padStart(8, '0')
    .toUpperCase();
  return `EL-2027-${fallback}`;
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

export function formatEntryDate(isoDate: string, lang: 'ar' | 'en' = 'en'): string {
  const parts = isoDate.split('-').map((n) => parseInt(n, 10));
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) {
    return isoDate;
  }
  const [y, m, d] = parts;
  if (lang === 'ar') {
    const dt = new Date(Date.UTC(y, m - 1, d));
    try {
      return new Intl.DateTimeFormat('ar-YE', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        timeZone: 'UTC',
      }).format(dt);
    } catch {
      // fallback below
    }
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
 * Generates a real, scannable ISO/IEC 18004 QR code SVG (Byte mode, ECC-M)
 * keyed by EventLedger passCode (zero external network requests).
 */
export function generatePassQrSvg(passCode: string): string {
  return renderQrSvg(passCode, {
    size: 160,
    margin: 4,
    fg: '#18130E',
    bg: '#FFFFFF',
    label: `EventLedger QR ${passCode}`,
  });
}

/**
 * Zero-dependency ISO/IEC 18004 QR Code Encoder (Byte mode, ECC Level M, Versions 1–6).
 * Produces real, scannable QR matrices with Reed-Solomon ECC, BCH format info,
 * alignment/timing patterns, and optimal mask selection.
 */

// GF(256) with primitive polynomial 0x11D
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEc(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const res = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ res[0];
    res.copyWithin(0, 1);
    res[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) {
        res[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return res;
}

interface VersionSpec {
  version: number;
  dataCodewords: number; // total data codewords (ECC-M)
  ecPerBlock: number;
  blocks: number;
  align: number[];
}

// ISO/IEC 18004 Table 9 for Error Correction Level M (Versions 1–6)
const VERSION_SPECS_M: VersionSpec[] = [
  { version: 1, dataCodewords: 16, ecPerBlock: 10, blocks: 1, align: [] },
  { version: 2, dataCodewords: 28, ecPerBlock: 16, blocks: 1, align: [6, 18] },
  { version: 3, dataCodewords: 44, ecPerBlock: 26, blocks: 1, align: [6, 22] },
  { version: 4, dataCodewords: 64, ecPerBlock: 18, blocks: 2, align: [6, 26] },
  { version: 5, dataCodewords: 86, ecPerBlock: 24, blocks: 2, align: [6, 30] },
  { version: 6, dataCodewords: 108, ecPerBlock: 16, blocks: 4, align: [6, 34] },
];

function chooseVersion(byteLen: number): VersionSpec {
  // Byte mode overhead: 4 bits mode + 8 bits length (versions 1-9) + 4 bits terminator max
  for (const spec of VERSION_SPECS_M) {
    const maxBytes = spec.dataCodewords - 2; // 4 + 8 = 12 bits -> 2 bytes worst-case
    if (byteLen <= maxBytes) return spec;
  }
  throw new Error(`QR payload too long (${byteLen} bytes; max 106 for Version 6-M)`);
}

function encodeDataCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const totalBits = spec.dataCodewords * 8;
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) {
      bits.push((val >>> i) & 1);
    }
  };
  // Mode indicator: Byte (0100)
  pushBits(0b0100, 4);
  // Character count (8 bits for versions 1-9)
  pushBits(bytes.length, 8);
  // Payload bytes
  for (let i = 0; i < bytes.length; i++) {
    pushBits(bytes[i], 8);
  }
  // Terminator (up to 4 zero bits)
  const remaining = totalBits - bits.length;
  pushBits(0, Math.min(4, Math.max(0, remaining)));
  // Pad to byte boundary
  while (bits.length % 8 !== 0) bits.push(0);

  const out = new Uint8Array(spec.dataCodewords);
  for (let i = 0; i < bits.length / 8; i++) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i * 8 + j];
    out[i] = b;
  }
  let idx = bits.length / 8;
  const pads = [0xec, 0x11];
  let p = 0;
  while (idx < spec.dataCodewords) {
    out[idx++] = pads[p];
    p ^= 1;
  }
  return out;
}

function interleaveCodewords(data: Uint8Array, spec: VersionSpec): Uint8Array {
  const blockSize = Math.floor(spec.dataCodewords / spec.blocks);
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  for (let b = 0; b < spec.blocks; b++) {
    const start = b * blockSize;
    const block = data.slice(start, start + blockSize);
    dataBlocks.push(block);
    ecBlocks.push(rsComputeEc(block, spec.ecPerBlock));
  }
  const result: number[] = [];
  for (let i = 0; i < blockSize; i++) {
    for (let b = 0; b < spec.blocks; b++) result.push(dataBlocks[b][i]);
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (let b = 0; b < spec.blocks; b++) result.push(ecBlocks[b][i]);
  }
  return new Uint8Array(result);
}

// Compute BCH(15,5) format string for ECC-M (format indicator = 0b00) and mask (0-7)
function getFormatBits(mask: number): number {
  const data = (0b00 << 3) | (mask & 0x7); // ECC-M is 00
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) {
      rem ^= 0x537 << (i - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function drawFinder(modules: boolean[][], isFunc: boolean[][], row: number, col: number): void {
  const size = modules.length;
  for (let dr = -1; dr <= 7; dr++) {
    for (let dc = -1; dc <= 7; dc++) {
      const r = row + dr;
      const c = col + dc;
      if (r < 0 || r >= size || c < 0 || c >= size) continue;
      const onOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6 && (dr === 0 || dr === 6 || dc === 0 || dc === 6);
      const onInner = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
      modules[r][c] = onOuter || onInner;
      isFunc[r][c] = true;
    }
  }
}

function drawAlignment(modules: boolean[][], isFunc: boolean[][], row: number, col: number): void {
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
      modules[row + dr][col + dc] = dark;
      isFunc[row + dr][col + dc] = true;
    }
  }
}

function drawFormatBits(modules: boolean[][], isFunc: boolean[][], mask: number): void {
  const size = modules.length;
  const bits = getFormatBits(mask);
  const bit = (i: number) => ((bits >>> i) & 1) !== 0;

  // Around top-left finder
  for (let i = 0; i <= 5; i++) {
    modules[8][i] = bit(i);
    isFunc[8][i] = true;
  }
  modules[8][7] = bit(6);
  isFunc[8][7] = true;
  modules[8][8] = bit(7);
  isFunc[8][8] = true;
  modules[7][8] = bit(8);
  isFunc[7][8] = true;
  for (let i = 9; i < 15; i++) {
    modules[14 - i][8] = bit(i);
    isFunc[14 - i][8] = true;
  }

  // Bottom-left and top-right
  for (let i = 0; i < 8; i++) {
    modules[8][size - 1 - i] = bit(i);
    isFunc[8][size - 1 - i] = true;
  }
  for (let i = 8; i < 15; i++) {
    modules[size - 15 + i][8] = bit(i);
    isFunc[size - 15 + i][8] = true;
  }
  // Dark module
  modules[size - 8][8] = true;
  isFunc[size - 8][8] = true;
}

function maskCond(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function penaltyScore(modules: boolean[][]): number {
  const n = modules.length;
  let score = 0;
  // Rule 1: runs of 5+ same color
  for (let r = 0; r < n; r++) {
    let run = 1;
    for (let c = 1; c < n; c++) {
      if (modules[r][c] === modules[r][c - 1]) run++;
      else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  for (let c = 0; c < n; c++) {
    let run = 1;
    for (let r = 1; r < n; r++) {
      if (modules[r][c] === modules[r - 1][c]) run++;
      else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  // Rule 2: 2x2 blocks
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = modules[r][c];
      if (modules[r][c + 1] === v && modules[r + 1][c] === v && modules[r + 1][c + 1] === v) {
        score += 3;
      }
    }
  }
  // Rule 4: balance
  let dark = 0;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (modules[r][c]) dark++;
  const pct = (dark * 100) / (n * n);
  score += Math.floor(Math.abs(pct - 50) / 5) * 10;
  return score;
}

export function encodeQrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  const spec = chooseVersion(bytes.length);
  const size = 17 + spec.version * 4;
  const dataCw = encodeDataCodewords(bytes, spec);
  const stream = interleaveCodewords(dataCw, spec);

  const baseModules: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));
  const isFunc: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));

  drawFinder(baseModules, isFunc, 0, 0);
  drawFinder(baseModules, isFunc, 0, size - 7);
  drawFinder(baseModules, isFunc, size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    baseModules[6][i] = i % 2 === 0;
    isFunc[6][i] = true;
    baseModules[i][6] = i % 2 === 0;
    isFunc[i][6] = true;
  }

  // Alignment patterns
  if (spec.align.length > 0) {
    for (const ar of spec.align) {
      for (const ac of spec.align) {
        if ((ar === 6 && ac === 6) || (ar === 6 && ac === size - 7) || (ar === size - 7 && ac === 6)) continue;
        drawAlignment(baseModules, isFunc, ar, ac);
      }
    }
  }

  // Reserve format info cells before placing data
  drawFormatBits(baseModules, isFunc, 0);

  // Place data bits in zig-zag order
  const totalDataBits = stream.length * 8;
  let bitIdx = 0;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      const r = upward ? size - 1 - vert : vert;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (!isFunc[r][c]) {
          let dark = false;
          if (bitIdx < totalDataBits) {
            dark = ((stream[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) !== 0;
          }
          baseModules[r][c] = dark;
          bitIdx++;
        }
      }
    }
    upward = !upward;
  }

  // Select mask with lowest penalty score
  let bestMask = 0;
  let bestScore = Number.POSITIVE_INFINITY;
  let bestModules = baseModules;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = baseModules.map((row) => row.slice());
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!isFunc[r][c] && maskCond(mask, r, c)) {
          candidate[r][c] = !candidate[r][c];
        }
      }
    }
    drawFormatBits(candidate, isFunc, mask);
    const sc = penaltyScore(candidate);
    if (sc < bestScore) {
      bestScore = sc;
      bestMask = mask;
      bestModules = candidate;
    }
  }
  void bestMask;
  return bestModules;
}

export function renderQrSvg(
  text: string,
  opts?: { size?: number; margin?: number; fg?: string; bg?: string; label?: string }
): string {
  const matrix = encodeQrMatrix(text);
  const count = matrix.length;
  const margin = opts?.margin ?? 4;
  const total = count + margin * 2;
  const size = opts?.size ?? 192;
  const fg = opts?.fg ?? '#18130E';
  const bg = opts?.bg ?? '#FFFFFF';
  const label = (opts?.label ?? text).replace(/[&<>"']/g, (ch) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] || ch)
  );
  const rects: string[] = [];
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (matrix[r][c]) {
        rects.push(`<rect x="${c + margin}" y="${r + margin}" width="1" height="1" />`);
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${size}" height="${size}" role="img" aria-label="QR Code ${label}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="${bg}" /><g fill="${fg}">${rects.join('')}</g></svg>`;
}
