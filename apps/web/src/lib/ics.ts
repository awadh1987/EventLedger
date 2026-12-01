export interface CalendarIcsEventInput {
  uid: string;
  summary: string;
  startTimeIso: string;
  endTimeIso: string;
  location?: string | null;
  description?: string | null;
}

function escapeIcsText(val: string): string {
  return val
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n/g, '\\n')
    .replace(/\n/g, '\\n');
}

function formatIcsLocalDateTime(iso: string): string {
  const clean = (iso || '').trim();
  const match = clean.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (match) {
    const [, y, m, d, hh = '00', mm = '00', ss = '00'] = match;
    return `${y}${m}${d}T${hh}${mm}${ss}`;
  }
  const dt = new Date(clean);
  if (Number.isNaN(dt.getTime())) {
    return new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
  }
  return dt.toISOString().replace(/[-:]/g, '').slice(0, 15);
}

export function buildCalendarIcs(input: CalendarIcsEventInput): string {
  const dtStamp = `${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`;
  const dtStart = formatIcsLocalDateTime(input.startTimeIso);
  const dtEnd = formatIcsLocalDateTime(input.endTimeIso);
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//EventLedger//Calendar//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${escapeIcsText(input.uid)}@eventledger.local`,
    `DTSTAMP:${dtStamp}`,
    `DTSTART:${dtStart}`,
    `DTEND:${dtEnd}`,
    `SUMMARY:${escapeIcsText(input.summary)}`,
    `LOCATION:${escapeIcsText(input.location || '')}`,
    `DESCRIPTION:${escapeIcsText(input.description || '')}`,
    'STATUS:CONFIRMED',
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return `${lines.join('\r\n')}\r\n`;
}

export function downloadCalendarIcs(filename: string, input: CalendarIcsEventInput): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const content = buildCalendarIcs(input);
  const safeName = filename.replace(/[^A-Za-z0-9._-]/g, '_').replace(/\.ics$/i, '') + '.ics';
  const blob = new Blob([content], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}
