import {
  INITIAL_GUESTBOOK_ENTRIES,
  type BotanicalSeal,
  type GuestbookEntry,
} from '../data/weddingData';
import {
  STORAGE_KEYS,
  addGuestbookEntry,
  deleteGuestbookEntry,
  escapeHtml,
  formatEntryDate,
} from '../lib/weddingStore';
import {
  fetchEventLedgerGuestbook,
  isHostStaffMode,
  syncGuestbookCreate,
  syncGuestbookDelete,
} from '../lib/eventLedgerClient';
import { getCurrentLanguage, getT } from '../lib/i18n';

function readEntries(): GuestbookEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.guestbook);
    if (!raw) return INITIAL_GUESTBOOK_ENTRIES.map((e) => ({ ...e }));
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed as GuestbookEntry[];
    return INITIAL_GUESTBOOK_ENTRIES.map((e) => ({ ...e }));
  } catch {
    return INITIAL_GUESTBOOK_ENTRIES.map((e) => ({ ...e }));
  }
}

function writeEntries(entries: GuestbookEntry[]): void {
  try {
    localStorage.setItem(STORAGE_KEYS.guestbook, JSON.stringify(entries));
  } catch {
    // Ignore storage quota errors
  }
}

function sealSvg(seal: BotanicalSeal): string {
  if (seal === 'lemon') {
    return `<svg viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M8 15 H20 L18 22 H10 Z"/>
      <path d="M11 22 L10 25 H18 L17 22"/>
      <path d="M10 15 Q14 11 18 15"/>
      <path d="M12 9 Q11 6 14 4 M16 8 Q18 6 16 3"/>
    </svg>`;
  }
  if (seal === 'rings') {
    return `<svg viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <circle cx="11" cy="15" r="6"/>
      <circle cx="17" cy="15" r="6"/>
      <path d="M17 6 L19 9 L15 9 Z"/>
    </svg>`;
  }
  return `<svg viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M6 22 Q13 15 22 6"/>
    <path d="M11 17 Q7 15 8 11 Q12 12 11 17"/>
    <path d="M16 12 Q12 9 13 6 Q17 7 16 12"/>
    <path d="M15 15 Q19 15 21 18 Q17 19 15 15"/>
  </svg>`;
}

export function initGuestbookSection(mount: HTMLElement): { refresh: () => void } {
  let entries: GuestbookEntry[] = readEntries();
  let selectedSeal: BotanicalSeal = 'olive';
  let errorMsg = '';
  let draftName = '';
  let draftRelation = '';
  let draftMessage = '';

  function render() {
    const t = getT();
    const isAr = getCurrentLanguage() === 'ar';
    const relations = t.guestbook.relations;
    const effectiveRelation =
      draftRelation && relations.includes(draftRelation) ? draftRelation : relations[0];

    const relationOpts = relations
      .map(
        (r) =>
          `<option value="${escapeHtml(r)}" ${
            effectiveRelation === r ? 'selected' : ''
          }>${escapeHtml(r)}</option>`
      )
      .join('');

    const sealBtns: Array<{ id: BotanicalSeal; label: string }> = [
      { id: 'olive', label: t.guestbook.sealLabels.olive },
      { id: 'lemon', label: t.guestbook.sealLabels.lemon },
      { id: 'rings', label: t.guestbook.sealLabels.rings },
    ];

    const emptyText = isAr
      ? 'كونوا أول من يترك مباركة ودعوة جميلة لأروى وزيد.'
      : 'Be the first to leave a blessing for Arwa & Zaid.';
    const wallHeading = isAr ? 'التهاني والمباركات الموقّعة' : 'Signed Blessings & Notes';

    const notesHtml =
      entries.length === 0
        ? `<div class="registry-empty" style="grid-column:1/-1;">${escapeHtml(emptyText)}</div>`
        : entries
            .map(
              (entry) => `
                <article class="guestbook-note-card" data-guestbook-id="${escapeHtml(entry.id)}">
                  <div class="guestbook-note-top">
                    <p class="guestbook-note-message">&ldquo;${escapeHtml(entry.message)}&rdquo;</p>
                    <span class="guestbook-note-seal" title="${escapeHtml(
                      t.guestbook.sealLabels[entry.seal] || entry.seal
                    )}">${sealSvg(entry.seal)}</span>
                  </div>
                  <div class="guestbook-note-footer">
                    <div>
                      <div class="guestbook-note-author">${escapeHtml(entry.name)}</div>
                      <div class="guestbook-note-meta">
                        ${escapeHtml(entry.relation)} &middot; ${escapeHtml(
                formatEntryDate(entry.createdAt, getCurrentLanguage())
              )}
                      </div>
                    </div>
                    ${
                      !entry.isSeed && isHostStaffMode()
                        ? `<button type="button" class="guestbook-delete-btn" data-delete-note="${escapeHtml(
                            entry.id
                          )}" aria-label="${escapeHtml(t.guestbook.removeBtn)} ${escapeHtml(
                            entry.name
                          )}">${escapeHtml(t.guestbook.removeBtn)}</button>`
                        : ''
                    }
                  </div>
                </article>
              `
            )
            .join('');

    mount.innerHTML = `
      <div class="rsvp-folio-header">
        <span class="rsvp-folio-eyebrow">${escapeHtml(t.guestbook.eyebrow)}</span>
        <h2 class="rsvp-folio-title">${escapeHtml(t.guestbook.title)}</h2>
        <p class="rsvp-folio-sub">${escapeHtml(t.guestbook.subtitle)}</p>
      </div>

      <form class="rsvp-inline-form" id="guestbookForm" novalidate>
        <div class="rsvp-field-row">
          <div>
            <label class="rsvp-field-label" for="gbName">${escapeHtml(t.guestbook.nameLabel)}</label>
            <input class="contact-input" id="gbName" type="text" required placeholder="${escapeHtml(
              t.guestbook.namePlaceholder
            )}" value="${escapeHtml(draftName)}" />
          </div>
          <div>
            <label class="rsvp-field-label" for="gbRelation">${escapeHtml(
              t.guestbook.relationLabel
            )}</label>
            <select class="contact-select" id="gbRelation">${relationOpts}</select>
          </div>
        </div>

        <div>
          <span class="rsvp-field-label">${escapeHtml(t.guestbook.sealLabel)}</span>
          <div class="guestbook-seal-picker" role="group" aria-label="${escapeHtml(
            t.guestbook.sealLabel
          )}">
            ${sealBtns
              .map(
                (s) => `
                  <button
                    type="button"
                    class="seal-option-btn ${selectedSeal === s.id ? 'selected' : ''}"
                    data-gb-seal="${s.id}"
                    aria-pressed="${selectedSeal === s.id}"
                  >
                    ${sealSvg(s.id)}
                    <span>${escapeHtml(s.label)}</span>
                  </button>
                `
              )
              .join('')}
          </div>
        </div>

        <div>
          <div class="guestbook-char-row">
            <label class="rsvp-field-label" for="gbMessage">${escapeHtml(
              t.guestbook.messageLabel
            )}</label>
            <span class="guestbook-char-count" id="gbCharCount">${draftMessage.length} / 500</span>
          </div>
          <textarea
            class="contact-textarea"
            id="gbMessage"
            maxlength="500"
            required
            placeholder="${escapeHtml(t.guestbook.messagePlaceholder)}"
          >${escapeHtml(draftMessage)}</textarea>
        </div>

        <p class="form-error-msg" id="gbError" role="alert">${escapeHtml(errorMsg)}</p>

        <div class="rsvp-inline-footer">
          <button type="submit" class="contact-submit">${escapeHtml(t.guestbook.submitBtn)}</button>
          <span style="font-size:13px;color:var(--ink-muted);font-style:italic;">${escapeHtml(
            t.guestbook.storageNote
          )}</span>
        </div>
      </form>

      <div class="guestbook-wall-header">
        <span>${escapeHtml(wallHeading)}</span>
        <span data-testid="guestbook-count">${entries.length} ${escapeHtml(
          t.guestbook.notesCountSuffix
        )}</span>
      </div>

      <div class="guestbook-wall" data-testid="guestbook-wall">
        ${notesHtml}
      </div>
    `;

    const allSealBtns = mount.querySelectorAll<HTMLButtonElement>('[data-gb-seal]');
    allSealBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedSeal = (btn.dataset.gbSeal as BotanicalSeal) || 'olive';
        allSealBtns.forEach((b) => {
          const isSelected = b === btn;
          b.classList.toggle('selected', isSelected);
          b.setAttribute('aria-pressed', String(isSelected));
        });
      });
    });

    const msgEl = mount.querySelector<HTMLTextAreaElement>('#gbMessage');
    const countEl = mount.querySelector<HTMLElement>('#gbCharCount');
    msgEl?.addEventListener('input', () => {
      if (countEl) countEl.textContent = `${msgEl.value.length} / 500`;
    });

    mount.querySelector<HTMLFormElement>('#guestbookForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const nameVal = mount.querySelector<HTMLInputElement>('#gbName')?.value ?? '';
      const relVal =
        mount.querySelector<HTMLSelectElement>('#gbRelation')?.value ?? relations[0];
      const msgVal = mount.querySelector<HTMLTextAreaElement>('#gbMessage')?.value ?? '';

      const res = addGuestbookEntry(entries, {
        name: nameVal,
        relation: relVal,
        message: msgVal,
        seal: selectedSeal,
      });

      if (!res.ok) {
        draftName = nameVal;
        draftRelation = relVal;
        draftMessage = msgVal;
        if (isAr) {
          errorMsg = !nameVal.trim()
            ? 'يرجى كتابة اسمك قبل التوقيع في سجل التهاني.'
            : 'يرجى كتابة تهنئة أو دعوة قصيرة.';
        } else {
          errorMsg = res.error ?? 'Please fill in your name and message.';
        }
        render();
        return;
      }

      entries = res.entries;
      writeEntries(entries);
      if (entries[0]) {
        void syncGuestbookCreate(entries[0]);
      }
      draftName = '';
      draftRelation = relations[0];
      draftMessage = '';
      errorMsg = '';
      render();
    });

    mount.querySelectorAll<HTMLButtonElement>('[data-delete-note]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.deleteNote || '';
        entries = deleteGuestbookEntry(entries, id);
        writeEntries(entries);
        void syncGuestbookDelete(id);
        render();
      });
    });
  }

  render();

  void fetchEventLedgerGuestbook().then((remoteEntries) => {
    if (remoteEntries && remoteEntries.length > 0) {
      entries = remoteEntries;
      writeEntries(entries);
      render();
    }
  });

  return { refresh: () => render() };
}
