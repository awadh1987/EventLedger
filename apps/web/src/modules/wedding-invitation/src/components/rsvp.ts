import { INITIAL_RSVP_ROSTER, WEDDING_CONFIG } from '../data/weddingData';
import {
  ALL_DIETARY_TAGS,
  STORAGE_KEYS,
  buildRsvpRecord,
  escapeHtml,
  formatTravelSummary,
  generatePassCode,
  generatePassQrSvg,
  getWelcomeShuttleHint,
  hasTravelDetails,
  normalizeDietaryTags,
  upsertRsvpInRoster,
  validateRsvpForm,
  type AttendanceChoice,
  type DietaryTag,
  type RsvpRecord,
} from '../lib/weddingStore';
import { getEventLedgerContext, syncRsvpToEventLedger } from '../lib/eventLedgerClient';
import { getCurrentLanguage, getT } from '../lib/i18n';

export function readSavedRsvp(): RsvpRecord | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.rsvp);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RsvpRecord>;
    if (!parsed || typeof parsed.name !== 'string') return null;
    const passCode = parsed.passCode || generatePassCode(parsed.name, parsed.email || '');
    return {
      id: parsed.id || `rsvp-${passCode.toLowerCase()}`,
      passCode,
      name: parsed.name,
      email: parsed.email || '',
      choice: parsed.choice === 'decline' ? 'decline' : 'accept',
      guests: parsed.guests || '1',
      events: Array.isArray(parsed.events) ? parsed.events : [],
      menu: parsed.menu || WEDDING_CONFIG.menuOptions[0],
      dietaryRequirements: normalizeDietaryTags(parsed.dietaryRequirements),
      note: parsed.note || '',
      travel: {
        arrivalDate: parsed.travel?.arrivalDate || '',
        arrivalTime: parsed.travel?.arrivalTime || '',
        arrivalHub: parsed.travel?.arrivalHub || '',
        flightNumber: parsed.travel?.flightNumber || '',
        hotel: parsed.travel?.hotel || '',
        needsShuttle: Boolean(parsed.travel?.needsShuttle),
      },
      checkedIn: Boolean(parsed.checkedIn),
      updatedAt: parsed.updatedAt || new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function readRsvpRoster(): RsvpRecord[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.rsvpList);
    if (!raw) {
      return INITIAL_RSVP_ROSTER.map((r) => ({
        ...r,
        travel: { ...r.travel },
        dietaryRequirements: [...r.dietaryRequirements],
      }));
    }
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed as RsvpRecord[];
    }
    return INITIAL_RSVP_ROSTER.map((r) => ({
      ...r,
      travel: { ...r.travel },
      dietaryRequirements: [...r.dietaryRequirements],
    }));
  } catch {
    return INITIAL_RSVP_ROSTER.map((r) => ({
      ...r,
      travel: { ...r.travel },
      dietaryRequirements: [...r.dietaryRequirements],
    }));
  }
}

export function saveRsvpRoster(roster: RsvpRecord[]): void {
  try {
    localStorage.setItem(STORAGE_KEYS.rsvpList, JSON.stringify(roster));
  } catch {
    // Ignore storage quota errors
  }
}

function saveRsvpRecord(rec: RsvpRecord): void {
  try {
    localStorage.setItem(STORAGE_KEYS.rsvp, JSON.stringify(rec));
    const updatedRoster = upsertRsvpInRoster(readRsvpRoster(), rec);
    saveRsvpRoster(updatedRoster);
  } catch {
    // Ignore storage quota errors in restricted frames
  }
}

function localizeMenu(menu: string, isAr: boolean): string {
  if (!isAr) return menu;
  return WEDDING_CONFIG.menuOptionsAr[menu] ?? menu;
}

function localizeEventList(events: string[], isAr: boolean): string {
  return events
    .map((evId) => {
      const found = WEDDING_CONFIG.events.find(
        (e) => e.id === evId || e.label === evId || e.shortLabel === evId
      );
      if (!found) return evId;
      return isAr ? found.shortLabelAr : found.shortLabel;
    })
    .join(' · ');
}

function renderRsvpFormFieldsHtml(prefix: string, prefill: RsvpRecord | null): string {
  const t = getT();
  const isAr = getCurrentLanguage() === 'ar';
  const choice: AttendanceChoice | null = prefill?.choice ?? null;
  const guestCount = prefill?.guests || '1';
  const menuChoice = prefill?.menu || WEDDING_CONFIG.menuOptions[0];
  const savedEvents = Array.isArray(prefill?.events) ? prefill!.events : [];
  const savedDietary = normalizeDietaryTags(prefill?.dietaryRequirements);
  const travel = prefill?.travel;

  const eventChecksHtml = WEDDING_CONFIG.events
    .map((ev) => {
      const lbl =
        prefix === 'inline'
          ? isAr
            ? ev.labelAr
            : ev.label
          : isAr
          ? ev.shortLabelAr
          : ev.shortLabel;
      const checked =
        savedEvents.includes(ev.id) ||
        savedEvents.includes(ev.label) ||
        savedEvents.includes(ev.shortLabel);
      return `
        <label>
          <input type="checkbox" name="${prefix}Events" value="${escapeHtml(ev.id)}" ${
        checked ? 'checked' : ''
      } />
          ${escapeHtml(lbl)}
        </label>
      `;
    })
    .join('');

  const dietaryChecksHtml = ALL_DIETARY_TAGS.map((tag) => {
    const label = t.dietaryLabels[tag] || tag;
    return `
      <label class="dietary-check-item">
        <input type="checkbox" name="${prefix}Dietary" value="${escapeHtml(tag)}" ${
      savedDietary.includes(tag) ? 'checked' : ''
    } />
        <span>${escapeHtml(label)}</span>
      </label>
    `;
  }).join('');

  const menuOptsHtml = WEDDING_CONFIG.menuOptions
    .map(
      (m) =>
        `<option value="${escapeHtml(m)}" ${menuChoice === m ? 'selected' : ''}>${escapeHtml(
          localizeMenu(m, isAr)
        )}</option>`
    )
    .join('');

  const arrivalDatePlaceholder = isAr ? 'اختر يوم الوصول…' : 'Select arrival day…';
  const arrivalDateOptsHtml = [
    `<option value="">${escapeHtml(arrivalDatePlaceholder)}</option>`,
    ...WEDDING_CONFIG.arrivalDates.map((d) => {
      const label = isAr ? WEDDING_CONFIG.arrivalDatesAr[d] ?? d : d;
      return `<option value="${escapeHtml(d)}" ${
        travel?.arrivalDate === d ? 'selected' : ''
      }>${escapeHtml(label)}</option>`;
    }),
  ].join('');

  const arrivalHubOptsHtml = [
    `<option value="">${escapeHtml(t.rsvp.arrivalHubPlaceholder)}</option>`,
    ...WEDDING_CONFIG.arrivalHubs.map((h) => {
      const label = isAr ? WEDDING_CONFIG.arrivalHubsAr[h] ?? h : h;
      return `<option value="${escapeHtml(h)}" ${
        travel?.arrivalHub === h ? 'selected' : ''
      }>${escapeHtml(label)}</option>`;
    }),
  ].join('');

  const hotelOptsHtml = [
    `<option value="">${escapeHtml(t.rsvp.hotelPlaceholder)}</option>`,
    ...WEDDING_CONFIG.hotelOptions.map((h) => {
      const label = isAr ? WEDDING_CONFIG.hotelOptionsAr[h] ?? h : h;
      return `<option value="${escapeHtml(h)}" ${
        travel?.hotel === h ? 'selected' : ''
      }>${escapeHtml(label)}</option>`;
    }),
  ].join('');

  const elCtx = getEventLedgerContext();
  const initialName = prefill?.name || elCtx.guestName || '';
  const initialEmail = prefill?.email || elCtx.guestEmail || '';

  return `
    <div class="rsvp-field-row">
      <div>
        <label class="rsvp-field-label" for="${prefix}RsvpName">${escapeHtml(
          t.rsvp.guestNameLabel
        )}</label>
        <input class="contact-input" id="${prefix}RsvpName" type="text" required placeholder="${escapeHtml(
          t.rsvp.guestNamePlaceholder
        )}" value="${escapeHtml(initialName)}" />
      </div>
      <div>
        <label class="rsvp-field-label" for="${prefix}RsvpEmail">${escapeHtml(
          t.rsvp.emailLabel
        )}</label>
        <input class="contact-input" id="${prefix}RsvpEmail" type="email" required placeholder="${escapeHtml(
          t.rsvp.emailPlaceholder
        )}" value="${escapeHtml(initialEmail)}" />
      </div>
    </div>

    <div>
      <span class="rsvp-field-label">${escapeHtml(t.rsvp.attendanceLabel)}</span>
      <div class="rsvp-toggle-group" role="group" aria-label="${escapeHtml(
        t.rsvp.attendanceLabel
      )}">
        <button type="button" class="rsvp-toggle-btn ${
          choice === 'accept' ? 'selected' : ''
        }" data-choice="accept" aria-pressed="${choice === 'accept'}">${escapeHtml(
          t.rsvp.acceptBtn
        )}</button>
        <button type="button" class="rsvp-toggle-btn ${
          choice === 'decline' ? 'selected' : ''
        }" data-choice="decline" aria-pressed="${choice === 'decline'}">${escapeHtml(
          t.rsvp.declineBtn
        )}</button>
      </div>
    </div>

    <div class="rsvp-inline-events" id="${prefix}RsvpEventsWrap" style="${
      choice === 'decline' ? 'opacity:0.35;pointer-events:none;' : ''
    }">
      <div>
        <span class="rsvp-field-label">${escapeHtml(t.rsvp.eventsLabel)}</span>
        <div class="rsvp-checks">${eventChecksHtml}</div>
      </div>

      <div class="rsvp-field-row">
        <div>
          <label class="rsvp-field-label" for="${prefix}RsvpGuests">${escapeHtml(
            t.rsvp.partySizeLabel
          )}</label>
          <select class="contact-select" id="${prefix}RsvpGuests">
            <option value="1" ${guestCount === '1' ? 'selected' : ''}>${escapeHtml(
              t.rsvp.partyOptions['1']
            )}</option>
            <option value="2" ${guestCount === '2' ? 'selected' : ''}>${escapeHtml(
              t.rsvp.partyOptions['2']
            )}</option>
            <option value="3+" ${guestCount === '3+' ? 'selected' : ''}>${escapeHtml(
              t.rsvp.partyOptions['3+']
            )}</option>
          </select>
        </div>
        <div>
          <label class="rsvp-field-label" for="${prefix}RsvpMenu">${escapeHtml(
            t.rsvp.menuLabel
          )}</label>
          <select class="contact-select" id="${prefix}RsvpMenu">${menuOptsHtml}</select>
        </div>
      </div>

      <fieldset class="dietary-fieldset">
        <legend class="travel-coord-legend">${escapeHtml(t.rsvp.dietaryLabel)}</legend>
        <p class="travel-coord-helper">${escapeHtml(t.rsvp.dietaryHelper)}</p>
        <div class="dietary-checks-grid">${dietaryChecksHtml}</div>
      </fieldset>

      <fieldset class="travel-coord-fieldset" id="${prefix}TravelFieldset">
        <legend class="travel-coord-legend">${escapeHtml(t.rsvp.travelTitle)}</legend>
        <p class="travel-coord-helper">${escapeHtml(t.rsvp.travelDesc)}</p>

        <div class="rsvp-field-row">
          <div>
            <label class="rsvp-field-label" for="${prefix}ArrivalDate">${escapeHtml(
              t.rsvp.arrivalDateLabel
            )}</label>
            <select class="contact-select" id="${prefix}ArrivalDate">${arrivalDateOptsHtml}</select>
          </div>
          <div>
            <label class="rsvp-field-label" for="${prefix}ArrivalTime">${escapeHtml(
              t.rsvp.arrivalTimeLabel
            )}</label>
            <input class="contact-input" id="${prefix}ArrivalTime" type="time" value="${escapeHtml(
              travel?.arrivalTime ?? ''
            )}" />
          </div>
        </div>

        <div class="rsvp-field-row">
          <div>
            <label class="rsvp-field-label" for="${prefix}ArrivalHub">${escapeHtml(
              t.rsvp.arrivalHubLabel
            )}</label>
            <select class="contact-select" id="${prefix}ArrivalHub">${arrivalHubOptsHtml}</select>
          </div>
          <div>
            <label class="rsvp-field-label" for="${prefix}FlightNumber">${escapeHtml(
              t.rsvp.flightLabel
            )}</label>
            <input class="contact-input" id="${prefix}FlightNumber" type="text" placeholder="${escapeHtml(
              t.rsvp.flightPlaceholder
            )}" value="${escapeHtml(travel?.flightNumber ?? '')}" />
          </div>
        </div>

        <div>
          <label class="rsvp-field-label" for="${prefix}HotelSelect">${escapeHtml(
            t.rsvp.hotelLabel
          )}</label>
          <select class="contact-select" id="${prefix}HotelSelect">${hotelOptsHtml}</select>
        </div>

        <label class="travel-shuttle-check">
          <input type="checkbox" id="${prefix}NeedsShuttle" ${
            travel?.needsShuttle ? 'checked' : ''
          } />
          ${escapeHtml(t.rsvp.shuttleCheckbox)}
        </label>
      </fieldset>

      <div>
        <label class="rsvp-field-label" for="${prefix}RsvpNote">${escapeHtml(
          t.rsvp.notesLabel
        )}</label>
        <input class="contact-input" id="${prefix}RsvpNote" type="text" placeholder="${escapeHtml(
          t.rsvp.notesPlaceholder
        )}" value="${escapeHtml(prefill?.note ?? '')}" />
      </div>
    </div>

    <p id="${prefix}RsvpErr" class="form-error-msg" role="alert"></p>
  `;
}

function renderPassCardHtml(rec: RsvpRecord, animateFlip: boolean): string {
  const t = getT();
  const lang = getCurrentLanguage();
  const isArabic = lang === 'ar';
  const partyLabel = rec.guests && rec.guests !== '0' ? ` (${escapeHtml(rec.guests)})` : '';
  const travelSummary = hasTravelDetails(rec.travel)
    ? formatTravelSummary(rec.travel)
    : isArabic
    ? 'لم تُضاف تفاصيل السفر بعد (اختياري — يمكن التحديث في أي وقت).'
    : formatTravelSummary(rec.travel);
  const shuttleHint = rec.choice === 'accept' ? getWelcomeShuttleHint(rec.travel, lang) : null;
  const dietaryTags = normalizeDietaryTags(rec.dietaryRequirements);
  const dietaryDisplay =
    dietaryTags.length > 0
      ? dietaryTags.map((tag) => t.dietaryLabels[tag] || tag).join(' · ')
      : t.rsvp.passNoDietary;
  const qrSvg = generatePassQrSvg(rec.passCode);
  const defaultProgramLabel = isArabic
    ? 'عقد القران والزفّة الصنعانية ووليمة العرس'
    : "Aqd Al-Qiran, Sana'ani Zaffa & Grand Banquet";
  const acceptSummary = isArabic ? 'حضور مؤكد بكل سرور' : 'Joyfully Confirmed';
  const declineSummary = isArabic ? 'اعتذار مع أطيب التبريكات' : 'Regretfully Declines';

  return `
    <div class="rsvp-pass-scene" data-testid="rsvp-pass-scene">
      <div class="rsvp-pass-flipper ${animateFlip ? 'is-flipping-in' : ''}" data-pass-flipper>
        <!-- FRONT FACE: Revealed Sealed Guest Pass -->
        <div class="rsvp-pass-face rsvp-pass-face-front rsvp-inline-pass" data-testid="rsvp-pass">
          <div class="rsvp-inline-pass-head">
            <span>${escapeHtml(rec.passCode)}</span>
            <span>${escapeHtml(WEDDING_CONFIG.dates.romanDate)}</span>
          </div>

          <div class="rsvp-pass-main-grid">
            <div class="rsvp-pass-details-col">
              <div><strong>${escapeHtml(t.rsvp.passGuestLabel)}:</strong> ${escapeHtml(
                rec.name
              )}${rec.choice === 'accept' ? partyLabel : ''}</div>
              <div><strong>${escapeHtml(t.rsvp.attendanceLabel)}:</strong> ${escapeHtml(
                rec.choice === 'accept' ? acceptSummary : declineSummary
              )}</div>
              <div><strong>${escapeHtml(t.rsvp.passEventsLabel)}:</strong> ${
                rec.choice === 'accept' && rec.events.length
                  ? escapeHtml(localizeEventList(rec.events, isArabic))
                  : rec.choice === 'accept'
                  ? escapeHtml(defaultProgramLabel)
                  : escapeHtml(declineSummary)
              }</div>
              <div><strong>${escapeHtml(t.rsvp.passMenuLabel)}:</strong> ${
                rec.choice === 'accept'
                  ? escapeHtml(localizeMenu(rec.menu, isArabic)) +
                    (rec.note ? ` — ${escapeHtml(rec.note)}` : '')
                  : escapeHtml(t.rsvp.passDeclinedTitle)
              }</div>
              ${
                rec.choice === 'accept'
                  ? `<div><strong>${escapeHtml(t.rsvp.passDietaryLabel)}:</strong> <span class="${
                      dietaryTags.length > 0 ? 'rsvp-dietary-highlight' : ''
                    }">${escapeHtml(dietaryDisplay)}</span></div>`
                  : ''
              }
              ${
                rec.choice === 'accept'
                  ? `<div><strong>${escapeHtml(t.rsvp.passTravelLabel)}:</strong> ${escapeHtml(
                      travelSummary
                    )}</div>`
                  : ''
              }
            </div>

            ${
              rec.choice === 'accept'
                ? `
                  <div class="rsvp-pass-qr-col">
                    <div class="rsvp-qr-frame">${qrSvg}</div>
                    <span class="rsvp-qr-code-text">${escapeHtml(rec.passCode)}</span>
                    <span class="rsvp-qr-hint">${escapeHtml(t.rsvp.passQrCaption)}</span>
                  </div>
                `
                : ''
            }
          </div>

          ${
            rec.choice === 'accept' && hasTravelDetails(rec.travel) && shuttleHint
              ? `<div class="rsvp-shuttle-hint">${escapeHtml(shuttleHint)}</div>`
              : ''
          }
        </div>

        <!-- BACK FACE: Deep Sage Wax-Sealed Invitation Emblem -->
        <div class="rsvp-pass-face rsvp-pass-face-back" aria-hidden="true">
          <div class="rsvp-pass-back-inner">
            <svg class="rsvp-pass-back-crest" viewBox="0 0 64 42" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 30 C20 20, 27 16, 32 20 C37 16, 44 20, 52 30" />
              <path d="M32 20 L32 7 M28 12 L32 7 L36 12" />
              <circle cx="32" cy="30" r="7" />
            </svg>
            <div class="rsvp-pass-back-monogram">${escapeHtml(
              isArabic ? WEDDING_CONFIG.couple.monogramAr : WEDDING_CONFIG.couple.monogram
            )}</div>
            <div class="rsvp-pass-back-title">${escapeHtml(t.rsvp.passQrBackTitle)}</div>
            <div class="rsvp-pass-back-sub">${escapeHtml(t.rsvp.passQrBackSub)}</div>
            <div class="rsvp-pass-back-code">${escapeHtml(rec.passCode)}</div>
          </div>
        </div>
      </div>
    </div>
  `;
}

function wirePassFlipAndCopy(
  container: HTMLElement,
  rec: RsvpRecord,
  animateFlip: boolean
): void {
  const t = getT();
  const isAr = getCurrentLanguage() === 'ar';
  const flipper = container.querySelector<HTMLElement>('[data-pass-flipper]');
  const flipBtn = container.querySelector<HTMLButtonElement>('[data-flip-pass-btn]');

  if (flipper && animateFlip) {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        flipper.classList.remove('is-flipping-in');
        flipper.classList.add('is-revealed');
      });
    });
  }

  if (flipper && flipBtn) {
    flipBtn.addEventListener('click', () => {
      const showingBack = flipper.classList.toggle('is-showing-back');
      flipBtn.textContent = showingBack ? t.rsvp.passFlipBackBtn : t.rsvp.passFlipBtn;
      flipBtn.setAttribute('aria-pressed', String(showingBack));
    });
  }

  const copyBtn = container.querySelector<HTMLButtonElement>('[data-copy-pass-btn]');
  if (copyBtn) {
    const copyLabel = isAr ? 'نسخ بيانات البطاقة' : 'Copy Pass Details';
    const copiedLabel = isAr ? 'تم النسخ ✓' : 'Copied ✓';
    copyBtn.addEventListener('click', () => {
      const dietary = normalizeDietaryTags(rec.dietaryRequirements)
        .map((tag) => t.dietaryLabels[tag] || tag)
        .join(', ');
      const text = [
        `${t.coupleFull} — ${rec.passCode}`,
        `${t.rsvp.passGuestLabel}: ${rec.name} (${rec.guests})`,
        `${t.rsvp.passDietaryLabel}: ${dietary || t.rsvp.passNoDietary}`,
        `${isAr ? WEDDING_CONFIG.venue.nameAr : WEDDING_CONFIG.venue.name} · ${
          isAr ? WEDDING_CONFIG.venue.addressAr : WEDDING_CONFIG.venue.address
        }`,
      ].join('\n');
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(text).catch(() => {});
      }
      copyBtn.textContent = copiedLabel;
      setTimeout(() => {
        copyBtn.textContent = copyLabel;
      }, 2200);
    });
  }
}

function bindRsvpForm(
  container: HTMLElement,
  prefix: string,
  initialChoice: AttendanceChoice | null,
  onSaved: (rec: RsvpRecord) => void
): void {
  const t = getT();
  let choice: AttendanceChoice | null = initialChoice;

  container.querySelectorAll<HTMLButtonElement>('[data-choice]').forEach((btn) => {
    btn.addEventListener('click', () => {
      choice = btn.dataset.choice as AttendanceChoice;
      container.querySelectorAll<HTMLButtonElement>('[data-choice]').forEach((x) => {
        const isSel = x === btn;
        x.classList.toggle('selected', isSel);
        x.setAttribute('aria-pressed', String(isSel));
      });
      const wrap = container.querySelector<HTMLElement>(`#${prefix}RsvpEventsWrap`);
      if (wrap) {
        wrap.style.opacity = choice === 'decline' ? '0.35' : '1';
        wrap.style.pointerEvents = choice === 'decline' ? 'none' : 'auto';
      }
    });
  });

  const form = container.querySelector<HTMLFormElement>(`#${prefix}RsvpForm`);
  if (!form) return;

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const errEl = container.querySelector<HTMLElement>(`#${prefix}RsvpErr`);
    const name =
      container.querySelector<HTMLInputElement>(`#${prefix}RsvpName`)?.value ?? '';
    const email =
      container.querySelector<HTMLInputElement>(`#${prefix}RsvpEmail`)?.value ?? '';
    const guests =
      container.querySelector<HTMLSelectElement>(`#${prefix}RsvpGuests`)?.value ?? '1';
    const menu =
      container.querySelector<HTMLSelectElement>(`#${prefix}RsvpMenu`)?.value ??
      WEDDING_CONFIG.menuOptions[0];
    const note =
      container.querySelector<HTMLInputElement>(`#${prefix}RsvpNote`)?.value ?? '';
    const events = Array.from(
      container.querySelectorAll<HTMLInputElement>(`input[name="${prefix}Events"]:checked`)
    ).map((c) => c.value);
    const dietaryRequirements = Array.from(
      container.querySelectorAll<HTMLInputElement>(`input[name="${prefix}Dietary"]:checked`)
    ).map((c) => c.value as DietaryTag);

    const arrivalDate =
      container.querySelector<HTMLSelectElement>(`#${prefix}ArrivalDate`)?.value ?? '';
    const arrivalTime =
      container.querySelector<HTMLInputElement>(`#${prefix}ArrivalTime`)?.value ?? '';
    const arrivalHub =
      container.querySelector<HTMLSelectElement>(`#${prefix}ArrivalHub`)?.value ?? '';
    const flightNumber =
      container.querySelector<HTMLInputElement>(`#${prefix}FlightNumber`)?.value ?? '';
    const hotel =
      container.querySelector<HTMLSelectElement>(`#${prefix}HotelSelect`)?.value ?? '';
    const needsShuttle =
      container.querySelector<HTMLInputElement>(`#${prefix}NeedsShuttle`)?.checked ?? false;

    const input = {
      name,
      email,
      choice,
      guests,
      events,
      menu,
      dietaryRequirements,
      note,
      travel: {
        arrivalDate,
        arrivalTime,
        arrivalHub,
        flightNumber,
        hotel,
        needsShuttle,
      },
    };

    const validation = validateRsvpForm(input);
    if (!validation.ok) {
      let localizedErr = validation.error ?? t.rsvp.validationName;
      if (localizedErr.includes('name')) localizedErr = t.rsvp.validationName;
      else if (localizedErr.includes('email')) localizedErr = t.rsvp.validationEmail;
      else if (localizedErr.includes('select whether')) localizedErr = t.rsvp.validationChoice;
      if (errEl) errEl.textContent = localizedErr;
      return;
    }

    if (errEl) errEl.textContent = '';
    const rec = buildRsvpRecord(input);
    saveRsvpRecord(rec);
    void syncRsvpToEventLedger(rec).then((syncRes) => {
      if (syncRes.conflict && errEl) {
        errEl.textContent =
          getCurrentLanguage() === 'ar'
            ? 'هذا البريد الإلكتروني مسجل بالفعل. يرجى استخدام رابط الإدارة الخاص بك لتعديل التأكيد.'
            : 'This email already has an RSVP. Please use your manage token link to update it.';
      }
    });
    onSaved(rec);
  });
}

export function initInlineRsvp(
  mount: HTMLElement,
  opts: {
    isThumb: boolean;
    onDownloadIcs: () => void;
    onOpenCateringList?: () => void;
    onRosterUpdated?: () => void;
  }
): void {
  function renderForm(prefill: RsvpRecord | null) {
    const t = getT();
    mount.innerHTML = `
      <div class="rsvp-folio-header">
        <span class="rsvp-folio-eyebrow">${escapeHtml(t.rsvp.eyebrow)}</span>
        <h2 class="rsvp-folio-title">${escapeHtml(t.rsvp.title)}</h2>
        <p class="rsvp-folio-sub">${escapeHtml(t.rsvp.subtitle)}</p>
      </div>
      <form class="rsvp-inline-form" id="inlineRsvpForm" novalidate>
        ${renderRsvpFormFieldsHtml('inline', prefill)}
        <div class="rsvp-inline-footer">
          <button class="contact-submit" type="submit">${escapeHtml(t.rsvp.submitBtn)}</button>
          <div class="rsvp-inline-footer-links">
            <button type="button" class="inline-editorial-btn" id="inlineIcsBtn" style="font-size:14px;">${escapeHtml(
              t.rsvp.passCalendarBtn
            )}</button>
            ${
              opts.onOpenCateringList
                ? `<button type="button" class="inline-editorial-btn" id="inlineCateringBtn" style="font-size:14px;">${escapeHtml(
                    t.rsvp.passCateringBtn
                  )}</button>`
                : ''
            }
          </div>
        </div>
      </form>
    `;

    mount.querySelector('#inlineIcsBtn')?.addEventListener('click', opts.onDownloadIcs);
    mount.querySelector('#inlineCateringBtn')?.addEventListener('click', () => {
      opts.onOpenCateringList?.();
    });
    bindRsvpForm(mount, 'inline', prefill?.choice ?? null, (rec) => {
      opts.onRosterUpdated?.();
      renderPass(rec, true);
    });
  }

  function renderPass(rec: RsvpRecord, animateFlip: boolean) {
    const t = getT();
    const isAr = getCurrentLanguage() === 'ar';
    const copyLabel = isAr ? 'نسخ بيانات البطاقة' : 'Copy Pass Details';
    const printLabel = isAr ? 'طباعة البطاقة' : 'Print Pass';

    mount.innerHTML = `
      <div class="rsvp-folio-header">
        <span class="rsvp-folio-eyebrow">${escapeHtml(t.rsvp.passEyebrow)}</span>
        <h2 class="rsvp-folio-title">${escapeHtml(
          rec.choice === 'accept' ? t.rsvp.passConfirmedTitle : t.rsvp.passDeclinedTitle
        )}</h2>
        <p class="rsvp-folio-sub">${escapeHtml(t.rsvp.passSavedLocalToast)}</p>
      </div>
      ${renderPassCardHtml(rec, animateFlip)}
      <div class="rsvp-pass-actions">
        <button type="button" class="contact-submit" id="inlinePassIcsBtn">${escapeHtml(
          t.rsvp.passCalendarBtn
        )}</button>
        <button type="button" class="contact-submit contact-submit-secondary" data-flip-pass-btn aria-pressed="false">${escapeHtml(
          t.rsvp.passFlipBtn
        )}</button>
        <button type="button" class="contact-submit contact-submit-secondary" data-copy-pass-btn>${escapeHtml(
          copyLabel
        )}</button>
        <button type="button" class="contact-submit contact-submit-secondary" id="inlinePrintPassBtn">${escapeHtml(
          printLabel
        )}</button>
        <button type="button" class="contact-submit contact-submit-secondary" id="inlineEditRsvpBtn">${escapeHtml(
          t.rsvp.passEditBtn
        )}</button>
        ${
          opts.onOpenCateringList
            ? `<button type="button" class="contact-submit contact-submit-secondary" id="inlinePassCateringBtn">${escapeHtml(
                t.rsvp.passCateringBtn
              )}</button>`
            : ''
        }
      </div>
    `;

    wirePassFlipAndCopy(mount, rec, animateFlip);
    mount.querySelector('#inlinePassIcsBtn')?.addEventListener('click', opts.onDownloadIcs);
    mount.querySelector('#inlinePrintPassBtn')?.addEventListener('click', () => window.print());
    mount.querySelector('#inlineEditRsvpBtn')?.addEventListener('click', () => renderForm(rec));
    mount.querySelector('#inlinePassCateringBtn')?.addEventListener('click', () => {
      opts.onOpenCateringList?.();
    });
  }

  const saved = readSavedRsvp();
  if (saved && saved.name && !opts.isThumb) {
    renderPass(saved, false);
  } else {
    renderForm(saved);
  }
}

export function renderModalRsvp(
  sheetBody: HTMLElement,
  opts: {
    isThumb: boolean;
    onDownloadIcs: () => void;
    onSyncInline: () => void;
    onRosterUpdated?: () => void;
  }
): void {
  function renderForm(prefill: RsvpRecord | null) {
    const t = getT();
    sheetBody.innerHTML = `
      <div style="font-size:12px;letter-spacing:0.06em;text-transform:uppercase;color:var(--sage);">
        ${escapeHtml(t.rsvp.eyebrow)}
      </div>
      <h2 style="font-family:var(--font-display);font-weight:400;font-size:30px;line-height:36px;color:var(--ink-strong);">
        ${escapeHtml(t.rsvp.title)}
      </h2>
      <p style="font-size:15px;line-height:22px;color:var(--ink);">
        ${escapeHtml(t.rsvp.subtitle)}
      </p>
      <form class="contact-form" id="modalRsvpForm" novalidate>
        ${renderRsvpFormFieldsHtml('modal', prefill)}
        <button class="contact-submit" type="submit">${escapeHtml(t.rsvp.submitBtn)}</button>
      </form>
    `;

    bindRsvpForm(sheetBody, 'modal', prefill?.choice ?? null, (rec) => {
      opts.onSyncInline();
      opts.onRosterUpdated?.();
      renderPass(rec, true);
    });
  }

  function renderPass(rec: RsvpRecord, animateFlip: boolean) {
    const t = getT();
    const isAr = getCurrentLanguage() === 'ar';
    const copyLabel = isAr ? 'نسخ بيانات البطاقة' : 'Copy Pass Details';
    const printLabel = isAr ? 'طباعة البطاقة' : 'Print Pass';

    sheetBody.innerHTML = `
      <div style="font-size:12px;letter-spacing:0.06em;text-transform:uppercase;color:var(--sage);">
        ${escapeHtml(t.rsvp.passEyebrow)}
      </div>
      <h2 style="font-family:var(--font-display);font-weight:400;font-size:30px;line-height:36px;color:var(--ink-strong);">
        ${escapeHtml(
          rec.choice === 'accept' ? t.rsvp.passConfirmedTitle : t.rsvp.passDeclinedTitle
        )}
      </h2>
      ${renderPassCardHtml(rec, animateFlip)}
      <div class="rsvp-pass-actions">
        <button type="button" class="contact-submit" id="modalPassIcsBtn">${escapeHtml(
          t.rsvp.passCalendarBtn
        )}</button>
        <button type="button" class="contact-submit contact-submit-secondary" data-flip-pass-btn aria-pressed="false">${escapeHtml(
          t.rsvp.passFlipBtn
        )}</button>
        <button type="button" class="contact-submit contact-submit-secondary" data-copy-pass-btn>${escapeHtml(
          copyLabel
        )}</button>
        <button type="button" class="contact-submit contact-submit-secondary" id="modalPrintPassBtn">${escapeHtml(
          printLabel
        )}</button>
        <button type="button" class="contact-submit contact-submit-secondary" id="modalEditRsvpBtn">${escapeHtml(
          t.rsvp.passEditBtn
        )}</button>
      </div>
    `;

    wirePassFlipAndCopy(sheetBody, rec, animateFlip);
    sheetBody.querySelector('#modalPassIcsBtn')?.addEventListener('click', opts.onDownloadIcs);
    sheetBody.querySelector('#modalPrintPassBtn')?.addEventListener('click', () => window.print());
    sheetBody.querySelector('#modalEditRsvpBtn')?.addEventListener('click', () => renderForm(rec));
  }

  const saved = readSavedRsvp();
  if (saved && saved.name && !opts.isThumb) {
    renderPass(saved, false);
  } else {
    renderForm(saved);
  }
}
