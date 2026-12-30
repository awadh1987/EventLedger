import { WEDDING_CONFIG } from '../data/weddingData';
import {
  ALL_DIETARY_TAGS,
  buildCateringCsv,
  escapeHtml,
  filterRsvpRoster,
  formatTravelSummary,
  getCateringStats,
  normalizeDietaryTags,
  parsePartySizeCount,
  toggleGuestCheckIn,
  type AttendanceFilterValue,
  type DietaryFilterValue,
  type RsvpRecord,
} from '../lib/weddingStore';
import { readRsvpRoster, saveRsvpRoster } from './rsvp';
import { isHostStaffMode } from '../lib/eventLedgerClient';
import { getCurrentLanguage, getT } from '../lib/i18n';
import { fetchEventLedgerRsvps, syncGuestCheckIn } from '../lib/eventLedgerClient';

export interface CateringViewHandle {
  refresh: () => void;
}

export function initCateringRsvpView(mount: HTMLElement): CateringViewHandle {
  let roster: RsvpRecord[] = readRsvpRoster();
  let dietaryFilter: DietaryFilterValue = 'all';
  let attendanceFilter: AttendanceFilterValue = 'all';
  let searchQuery = '';

  function downloadCateringCsv(rows: RsvpRecord[]) {
    const csv = buildCateringCsv(rows);
    const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'EventLedger-Sanaa-Catering-RSVP-List.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function render() {
    const t = getT();
    const isAr = getCurrentLanguage() === 'ar';
    if (!isHostStaffMode()) {
      mount.innerHTML = `<div class="registry-empty" role="status">${escapeHtml(
        isAr
          ? 'سجل الضيوف والمتطلبات الغذائية متاح فقط لإدارة الحفل والموظفين المصرح لهم عبر لوحة التحكم.'
          : 'The catering roster and check-in panel are restricted to authorized hosts and EventLedger staff.'
      )}</div>`;
      return;
    }
    const stats = getCateringStats(roster);
    const filtered = filterRsvpRoster(roster, {
      dietary: dietaryFilter,
      attendance: attendanceFilter,
      query: searchQuery,
    });

    const colHeaders = isAr
      ? {
          guest: 'الضيف والبطاقة',
          status: 'الحضور والفعاليات',
          menuDietary: 'المائدة والمتطلبات الغذائية',
          travel: 'الفندق وموكب الاستقبال',
          checkIn: 'بوابة EventLedger',
        }
      : {
          guest: 'Guest & Pass',
          status: 'Attendance & Events',
          menuDietary: 'Banquet & Dietary',
          travel: 'Hotel & Convoy',
          checkIn: 'Gate Check-In',
        };

    const dietaryButtons: Array<{ value: DietaryFilterValue; label: string; count?: number }> = [
      { value: 'all', label: t.catering.filterAll, count: roster.length },
      { value: 'special', label: t.catering.filterSpecial, count: stats.specialDietaryCount },
      ...ALL_DIETARY_TAGS.map((tag) => ({
        value: tag as DietaryFilterValue,
        label: t.dietaryLabels[tag] || tag,
        count: stats.dietaryCounts[tag],
      })),
    ];

    const filterTabsHtml = dietaryButtons
      .map(
        (btn) => `
          <button
            type="button"
            class="registry-filter-btn ${dietaryFilter === btn.value ? 'active' : ''}"
            data-dietary-filter="${escapeHtml(btn.value)}"
            aria-pressed="${dietaryFilter === btn.value}"
          >
            ${escapeHtml(btn.label)} <span class="filter-count-num">(${btn.count ?? 0})</span>
          </button>
        `
      )
      .join('');

    const rowsHtml =
      filtered.length === 0
        ? `<div class="registry-empty">${escapeHtml(t.catering.emptyState)}</div>`
        : filtered
            .map((rec) => {
              const tags = normalizeDietaryTags(rec.dietaryRequirements);
              const partyCount = parsePartySizeCount(rec.guests, rec.choice);
              const hasAllergy = tags.includes('nut-allergy') || tags.includes('gluten-free');

              const dietaryIndicatorsHtml =
                tags.length > 0
                  ? `<div class="catering-dietary-markers" aria-label="${escapeHtml(
                      t.rsvp.passDietaryLabel
                    )}">
                      ${tags
                        .map((tag) => {
                          const isAlert = tag === 'nut-allergy' || tag === 'gluten-free';
                          return `<span class="catering-dietary-marker ${
                            isAlert ? 'is-allergy' : 'is-diet'
                          }" data-dietary-tag="${escapeHtml(tag)}">${escapeHtml(
                            t.dietaryLabels[tag] || tag
                          )}</span>`;
                        })
                        .join('')}
                    </div>`
                  : `<div class="catering-standard-label">${escapeHtml(
                      t.catering.standardMenuBadge
                    )}</div>`;

              const localizedMenu =
                isAr && rec.menu ? WEDDING_CONFIG.menuOptionsAr[rec.menu] ?? rec.menu : rec.menu;
              const localizedHotel =
                isAr && rec.travel?.hotel
                  ? WEDDING_CONFIG.hotelOptionsAr[rec.travel.hotel] ?? rec.travel.hotel
                  : rec.travel?.hotel || '—';

              const localizedEvents = rec.events
                .slice(0, 2)
                .map((evId) => {
                  const found = WEDDING_CONFIG.events.find((e) => e.id === evId);
                  return found ? (isAr ? found.shortLabelAr : found.shortLabel) : evId;
                })
                .join(' · ');

              const travelLine = [
                rec.travel?.arrivalDate,
                rec.travel?.arrivalTime,
                rec.travel?.flightNumber,
              ]
                .filter(Boolean)
                .join(' · ');

              return `
                <article class="catering-row ${
                  hasAllergy ? 'has-allergy-alert' : ''
                }" data-rsvp-id="${escapeHtml(rec.id)}">
                  <div class="catering-col-guest">
                    <div class="catering-guest-name">${escapeHtml(rec.name)}</div>
                    <div class="catering-guest-meta">
                      <span>${escapeHtml(rec.passCode)}</span>
                      <span aria-hidden="true">&middot;</span>
                      <span>${partyCount} ${escapeHtml(
                        t.lang === 'en' && partyCount === 1 ? 'guest' : t.catering.guestsUnit
                      )}</span>
                    </div>
                  </div>

                  <div class="catering-col-status">
                    <div class="catering-attendance-text ${
                      rec.choice === 'accept' ? 'is-accepted' : 'is-declined'
                    }">
                      ${escapeHtml(
                        rec.choice === 'accept' ? t.catering.badgeAccepted : t.catering.badgeDeclined
                      )}
                    </div>
                    <div class="catering-events-meta">
                      ${escapeHtml(localizedEvents || '—')}
                    </div>
                  </div>

                  <div class="catering-col-dietary">
                    <div class="catering-menu-name">${escapeHtml(localizedMenu || '—')}</div>
                    ${dietaryIndicatorsHtml}
                    ${
                      rec.note
                        ? `<div class="catering-kitchen-note">&ldquo;${escapeHtml(rec.note)}&rdquo;</div>`
                        : ''
                    }
                  </div>

                  <div class="catering-col-travel">
                    <div>${escapeHtml(localizedHotel)}</div>
                    <div class="catering-guest-meta">
                      ${escapeHtml(travelLine || '—')}
                      ${
                        rec.travel?.needsShuttle
                          ? ` &middot; <strong class="catering-shuttle-flag">${escapeHtml(
                              t.catering.shuttleNeeded
                            )}</strong>`
                          : ''
                      }
                    </div>
                  </div>

                  <div class="catering-col-action">
                    ${
                      rec.choice === 'accept'
                        ? `<button
                            type="button"
                            class="catering-checkin-btn ${rec.checkedIn ? 'is-checked' : ''}"
                            data-checkin-id="${escapeHtml(rec.id)}"
                            aria-pressed="${Boolean(rec.checkedIn)}"
                          >
                            ${escapeHtml(
                              rec.checkedIn ? t.catering.badgeCheckedIn : t.catering.toggleCheckIn
                            )}
                          </button>`
                        : `<span class="catering-standard-label">—</span>`
                    }
                  </div>
                </article>
              `;
            })
            .join('');

    mount.innerHTML = `
      <div class="registry-page catering-page">
        <header class="registry-hero">
          <span class="registry-eyebrow">${escapeHtml(t.catering.eyebrow)}</span>
          <h1 class="registry-title">${escapeHtml(t.catering.title)}</h1>
          <p class="registry-intro">${escapeHtml(t.catering.subtitle)}</p>
          <div class="registry-stats-row" data-testid="catering-stats">
            <span><strong>${stats.confirmedGuests}</strong> ${escapeHtml(
              t.catering.statConfirmed
            )}</span>
            <span aria-hidden="true">&middot;</span>
            <span><strong>${stats.specialDietaryCount}</strong> ${escapeHtml(
              t.catering.statSpecialDiets
            )}</span>
            <span aria-hidden="true">&middot;</span>
            <span><strong>${stats.shuttleCount}</strong> ${escapeHtml(
              t.catering.statShuttles
            )}</span>
            <span aria-hidden="true">&middot;</span>
            <span><strong>${stats.checkedInCount}</strong> ${escapeHtml(
              t.catering.statCheckedIn
            )}</span>
          </div>
        </header>

        <div class="catering-controls">
          <div class="registry-filter-tabs catering-dietary-tabs" role="group" aria-label="${escapeHtml(
            colHeaders.menuDietary
          )}">
            ${filterTabsHtml}
          </div>

          <div class="catering-secondary-bar">
            <input
              type="search"
              id="cateringSearchInput"
              class="catering-search-input"
              placeholder="${escapeHtml(t.catering.searchPlaceholder)}"
              value="${escapeHtml(searchQuery)}"
              aria-label="${escapeHtml(t.catering.searchPlaceholder)}"
            />

            <div class="catering-right-controls">
              <select id="cateringAttendanceSelect" class="catering-select" aria-label="${escapeHtml(
                colHeaders.status
              )}">
                <option value="all" ${attendanceFilter === 'all' ? 'selected' : ''}>${escapeHtml(
                  t.catering.attendanceAll
                )}</option>
                <option value="accept" ${
                  attendanceFilter === 'accept' ? 'selected' : ''
                }>${escapeHtml(t.catering.attendanceAccept)}</option>
                <option value="decline" ${
                  attendanceFilter === 'decline' ? 'selected' : ''
                }>${escapeHtml(t.catering.attendanceDecline)}</option>
              </select>

              <button type="button" class="gift-reserve-btn" id="exportCateringCsvBtn">
                ${escapeHtml(t.catering.exportCsvBtn)}
              </button>
            </div>
          </div>
        </div>

        <div class="catering-ledger" data-testid="catering-roster">
          <div class="catering-ledger-head" aria-hidden="true">
            <span>${escapeHtml(colHeaders.guest)}</span>
            <span>${escapeHtml(colHeaders.status)}</span>
            <span>${escapeHtml(colHeaders.menuDietary)}</span>
            <span>${escapeHtml(colHeaders.travel)}</span>
            <span>${escapeHtml(colHeaders.checkIn)}</span>
          </div>
          ${rowsHtml}
        </div>
      </div>
    `;

    mount.querySelectorAll<HTMLButtonElement>('[data-dietary-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        dietaryFilter = (btn.dataset.dietaryFilter as DietaryFilterValue) || 'all';
        render();
      });
    });

    const searchEl = mount.querySelector<HTMLInputElement>('#cateringSearchInput');
    searchEl?.addEventListener('input', () => {
      searchQuery = searchEl.value;
      // AUD-FE-006: Update ONLY the roster rows container to preserve Arabic IME composition.
      const ledgerEl = mount.querySelector<HTMLElement>('[data-testid="catering-roster"]');
      if (!ledgerEl) return;
      const updated = filterRsvpRoster(roster, {
        dietary: dietaryFilter,
        attendance: attendanceFilter,
        query: searchQuery,
      });
      const curLang = getCurrentLanguage();
      const nextRowsHtml =
        updated.length === 0
          ? `<div class="registry-empty">${escapeHtml(t.catering.emptyState)}</div>`
          : updated
              .map((rec) => {
                const isAccept = rec.choice === 'accept';
                const travelSummary = formatTravelSummary(rec.travel);
                return `<article class="catering-row"><div class="catering-col-guest"><div class="catering-guest-name">${escapeHtml(rec.name)}</div><div class="catering-guest-meta">${escapeHtml(rec.email)}</div></div><div class="catering-col-status"><div class="catering-attendance-text ${isAccept ? 'is-accept' : 'is-decline'}">${escapeHtml(isAccept ? t.catering.badgeAccepted : t.catering.badgeDeclined)}</div></div><div class="catering-col-dietary">${escapeHtml((rec.dietaryRequirements || []).join(', ') || '—')}</div><div class="catering-col-travel">${escapeHtml(travelSummary || '—')}</div><div class="catering-col-checkin">${escapeHtml(rec.passCode || '')}</div></article>`;
              })
              .join('');
      const headEl = ledgerEl.querySelector('.catering-ledger-head');
      ledgerEl.innerHTML = (headEl ? headEl.outerHTML : '') + nextRowsHtml;
    });

    mount
      .querySelector<HTMLSelectElement>('#cateringAttendanceSelect')
      ?.addEventListener('change', (e) => {
        attendanceFilter = (e.target as HTMLSelectElement).value as AttendanceFilterValue;
        render();
      });

    mount.querySelector('#exportCateringCsvBtn')?.addEventListener('click', () => {
      downloadCateringCsv(filtered);
    });

    mount.querySelectorAll<HTMLButtonElement>('[data-checkin-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.checkinId || '';
        roster = toggleGuestCheckIn(roster, id);
        saveRsvpRoster(roster);
        const updated = roster.find((r) => r.id === id);
        if (updated) {
          void syncGuestCheckIn(updated.passCode, Boolean(updated.checkedIn));
        }
        render();
      });
    });
  }

  render();

  void fetchEventLedgerRsvps().then((remote) => {
    if (remote && remote.length > 0) {
      roster = remote;
      saveRsvpRoster(roster);
      render();
    }
  });

  return {
    refresh: () => {
      roster = readRsvpRoster();
      render();
    },
  };
}
