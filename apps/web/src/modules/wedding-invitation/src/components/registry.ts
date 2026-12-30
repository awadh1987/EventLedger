import {
  INITIAL_GIFTS,
  type GiftCategory,
  type GiftItem,
} from '../data/weddingData';
import {
  STORAGE_KEYS,
  escapeHtml,
  filterGifts,
  getRegistryStats,
  mergeStoredRegistry,
  releaseGift,
  reserveGift,
} from '../lib/weddingStore';
import {
  fetchEventLedgerRegistry,
  getGiftManageToken,
  isHostStaffMode,
  syncRegistryRelease,
  syncRegistryReserve,
} from '../lib/eventLedgerClient';
import { getCurrentLanguage, getT } from '../lib/i18n';

const CATEGORIES: Array<GiftCategory | 'All'> = [
  'All',
  'Tableware',
  'Kitchen',
  'Linen & Home',
  'Honeymoon',
];

function readGifts(): GiftItem[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.registry);
    if (!raw) return INITIAL_GIFTS.map((g) => ({ ...g }));
    return mergeStoredRegistry(INITIAL_GIFTS, JSON.parse(raw));
  } catch {
    return INITIAL_GIFTS.map((g) => ({ ...g }));
  }
}

function writeGifts(gifts: GiftItem[]): void {
  try {
    localStorage.setItem(STORAGE_KEYS.registry, JSON.stringify(gifts));
  } catch {
    // Ignore storage errors
  }
}

function renderGiftSvgIllustration(motif: GiftItem['svgMotif'], maker: string): string {
  const icons: Record<GiftItem['svgMotif'], string> = {
    espresso: `<svg viewBox="0 0 96 96" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M36 74 H60 C63 62 64 52 57 43 C54 39 53 33 53 28 H43 C43 33 42 39 39 43 C32 52 33 62 36 74 Z"/>
      <path d="M43 28 C44 21 52 21 53 28 M48 21 V15"/>
      <path d="M39 44 C30 41 23 34 20 26 C26 32 33 36 41 36"/>
      <path d="M57 40 C69 39 71 57 61 62"/>
    </svg>`,
    oliveoil: `<svg viewBox="0 0 96 96" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M32 36 H64 V66 C64 73 57 78 48 78 C39 78 32 73 32 66 Z"/>
      <path d="M36 36 V28 H60 V36"/>
      <path d="M32 48 Q48 53 64 48" opacity="0.6"/>
      <path d="M68 24 L54 44 M64 22 L72 28" />
    </svg>`,
    pan: `<svg viewBox="0 0 96 96" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M22 44 H74 V64 C74 72 64 76 48 76 C32 76 22 72 22 64 Z"/>
      <path d="M20 44 C22 36 34 33 48 33 C62 33 74 36 76 44"/>
      <path d="M44 33 V27 C44 24 52 24 52 27 V33"/>
      <path d="M14 50 H22 M74 50 H82"/>
      <path d="M32 56 L40 62 L48 56 L56 62 L64 56" opacity="0.55"/>
    </svg>`,
    linen: `<svg viewBox="0 0 96 96" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <rect x="20" y="28" width="56" height="40" rx="2"/>
      <path d="M20 42 H76 M20 55 H76"/>
      <path d="M48 24 V72" stroke-dasharray="3 3"/>
      <path d="M39 24 C42 18 48 21 48 24 C48 21 54 18 57 24"/>
    </svg>`,
    vase: `<svg viewBox="0 0 96 96" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M30 42 H66 L60 60 H36 Z"/>
      <path d="M40 60 L36 74 H60 L56 60"/>
      <path d="M34 42 Q48 32 62 42"/>
      <path d="M44 28 Q41 21 46 17 M53 26 Q56 19 51 14" opacity="0.65"/>
    </svg>`,
    boat: `<svg viewBox="0 0 96 96" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M48 76 V42"/>
      <path d="M24 44 C26 28 38 22 48 22 C58 22 70 28 72 44 Z"/>
      <path d="M48 42 L34 34 M48 42 L62 34 M48 42 V28"/>
      <path d="M20 76 Q48 80 76 76"/>
    </svg>`,
    carafe: `<svg viewBox="0 0 96 96" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M22 74 V46 C22 24 74 24 74 46 V74 Z"/>
      <path d="M26 50 H70 M48 28 V50 M34 34 L48 50 M62 34 L48 50"/>
      <path d="M36 50 V74 M48 50 V74 M60 50 V74"/>
    </svg>`,
    glasses: `<svg viewBox="0 0 96 96" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <rect x="34" y="34" width="28" height="38" rx="3"/>
      <path d="M34 46 H62 M48 34 V24 H64"/>
      <circle cx="64" cy="24" r="3"/>
      <path d="M40 58 Q48 63 56 58" opacity="0.6"/>
    </svg>`,
    plate: `<svg viewBox="0 0 96 96" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <rect x="22" y="34" width="52" height="36" rx="3"/>
      <path d="M22 46 H74"/>
      <path d="M44 46 V54 H52 V46"/>
      <path d="M36 28 Q48 20 60 28"/>
    </svg>`,
    blanket: `<svg viewBox="0 0 96 96" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <rect x="22" y="28" width="52" height="40" rx="3"/>
      <path d="M22 40 H74 M22 56 H74"/>
      <path d="M26 68 V75 M36 68 V75 M48 68 V75 M60 68 V75 M70 68 V75"/>
    </svg>`,
  };

  return `
    <div class="gift-svg-plate">
      ${icons[motif]}
      <span class="gift-svg-caption">${escapeHtml(maker)}</span>
    </div>
  `;
}

export function initRegistryPage(
  mount: HTMLElement,
  opts: { onOpenLightbox: (src: string, caption: string) => void }
): { refresh: () => void } {
  let gifts: GiftItem[] = readGifts();
  let activeCategory: GiftCategory | 'All' = 'All';
  let onlyAvailable = false;
  let openReserveId: string | null = null;
  let reserveError = '';

  function render() {
    const t = getT();
    const isAr = getCurrentLanguage() === 'ar';
    const stats = getRegistryStats(gifts);
    let visible = filterGifts(gifts, activeCategory);
    if (onlyAvailable) {
      visible = visible.filter((g) => !g.reservedBy);
    }

    const tabsHtml = CATEGORIES.map((cat) => {
      const label = cat === 'All' ? t.registry.filterAll : t.registry.categories[cat] || cat;
      return `
        <button
          type="button"
          class="registry-filter-btn ${activeCategory === cat ? 'active' : ''}"
          data-registry-cat="${escapeHtml(cat)}"
          aria-pressed="${activeCategory === cat}"
        >
          ${escapeHtml(label)}
        </button>
      `;
    }).join('');

    const cardsHtml =
      visible.length === 0
        ? `<div class="registry-empty">${escapeHtml(t.registry.emptyCategory)}</div>`
        : visible
            .map((gift) => {
              const title = isAr ? gift.titleAr : gift.title;
              const maker = isAr ? gift.makerAr : gift.maker;
              const note = isAr ? gift.noteAr : gift.note;
              const catLabel = t.registry.categories[gift.category] || gift.category;
              const isReserved = Boolean(gift.reservedBy);
              const isDrawingOpen = openReserveId === gift.id && !isReserved;
              const mediaHtml = gift.image
                ? `<img src="${escapeHtml(gift.image)}" alt="${escapeHtml(title)}" data-gift-zoom="${escapeHtml(gift.id)}" />`
                : renderGiftSvgIllustration(gift.svgMotif, maker);

              return `
                <article class="gift-card ${isReserved ? 'is-reserved' : ''}" data-gift-id="${escapeHtml(gift.id)}">
                  <div class="gift-media">${mediaHtml}</div>
                  <div class="gift-body">
                    <div class="gift-meta-line">
                      <span>${escapeHtml(catLabel)} &middot; ${escapeHtml(maker)}</span>
                      <span class="gift-price">$${gift.price}</span>
                    </div>
                    <h3 class="gift-title">${escapeHtml(title)}</h3>
                    <p class="gift-desc">${escapeHtml(note)}</p>

                    <div class="gift-footer">
                      <div>
                        <div class="gift-status-text ${isReserved ? '' : 'available'}">
                          ${
                            isReserved
                              ? `${escapeHtml(t.registry.reservedByPrefix)} ${escapeHtml(gift.reservedBy)}`
                              : escapeHtml(t.registry.badgeAvailable)
                          }
                        </div>
                        ${
                          isReserved && gift.reservedNote
                            ? `<div class="gift-reserved-note">&ldquo;${escapeHtml(gift.reservedNote)}&rdquo;</div>`
                            : ''
                        }
                      </div>

                      ${
                        isReserved
                          ? getGiftManageToken(gift.id) || isHostStaffMode()
                            ? `<button type="button" class="gift-release-btn" data-release-gift="${escapeHtml(
                                gift.id
                              )}" aria-label="${escapeHtml(t.registry.releaseBtn)} ${escapeHtml(title)}">${escapeHtml(
                                t.registry.releaseBtn
                              )}</button>`
                            : ''
                          : `<button type="button" class="gift-reserve-btn" data-open-reserve="${escapeHtml(
                              gift.id
                            )}" aria-expanded="${isDrawingOpen}" aria-label="${escapeHtml(
                              t.registry.reserveBtn
                            )} ${escapeHtml(title)}">${escapeHtml(
                              isDrawingOpen ? t.registry.cancelBtn : t.registry.reserveBtn
                            )}</button>`
                      }
                    </div>

                    ${
                      isDrawingOpen
                        ? `
                          <form class="gift-reserve-drawer" data-reserve-form="${escapeHtml(gift.id)}" novalidate>
                            <div>
                              <label class="rsvp-field-label" for="reserveName-${escapeHtml(gift.id)}">${escapeHtml(
                                t.registry.yourNameLabel
                              )}</label>
                              <input class="contact-input" id="reserveName-${escapeHtml(
                                gift.id
                              )}" name="guestName" type="text" required placeholder="${escapeHtml(
                                t.registry.yourNamePlaceholder
                              )}" />
                            </div>
                            <div>
                              <label class="rsvp-field-label" for="reserveNote-${escapeHtml(gift.id)}">${escapeHtml(
                                t.registry.noteLabel
                              )}</label>
                              <input class="contact-input" id="reserveNote-${escapeHtml(
                                gift.id
                              )}" name="guestNote" type="text" placeholder="${escapeHtml(
                                t.registry.notePlaceholder
                              )}" />
                            </div>
                            ${
                              reserveError
                                ? `<p class="form-error-msg" role="alert">${escapeHtml(reserveError)}</p>`
                                : ''
                            }
                            <div class="gift-reserve-actions">
                              <button type="submit" class="gift-reserve-btn">${escapeHtml(
                                t.registry.confirmReserveBtn
                              )}</button>
                              <button type="button" class="gift-release-btn" data-cancel-reserve>${escapeHtml(
                                t.registry.cancelBtn
                              )}</button>
                            </div>
                          </form>
                        `
                        : ''
                    }
                  </div>
                </article>
              `;
            })
            .join('');

    const onlyAvailLabel = isAr ? 'عرض الهدايا المتاحة فقط' : 'Show available only';

    mount.innerHTML = `
      <div class="registry-page">
        <header class="registry-hero">
          <span class="registry-eyebrow">${escapeHtml(t.registry.eyebrow)}</span>
          <h1 class="registry-title">${escapeHtml(t.registry.title)}</h1>
          <p class="registry-intro">${escapeHtml(t.registry.subtitle)}</p>
          <div class="registry-stats-row" data-testid="registry-stats">
            <span><strong>${stats.total}</strong> ${escapeHtml(t.registry.statTotal)}</span>
            <span aria-hidden="true">&middot;</span>
            <span><strong>${stats.available}</strong> ${escapeHtml(t.registry.statAvailable)}</span>
            <span aria-hidden="true">&middot;</span>
            <span><strong>${stats.reserved}</strong> ${escapeHtml(t.registry.statReserved)}</span>
          </div>
        </header>

        <div class="registry-toolbar">
          <div class="registry-filter-tabs" role="group" aria-label="${escapeHtml(t.registry.title)}">
            ${tabsHtml}
          </div>
          <label class="registry-status-filter">
            <input type="checkbox" id="registryOnlyAvailable" ${onlyAvailable ? 'checked' : ''} />
            ${escapeHtml(onlyAvailLabel)}
          </label>
        </div>

        <div class="registry-grid" data-testid="registry-grid">
          ${cardsHtml}
        </div>
      </div>
    `;

    mount.querySelectorAll<HTMLButtonElement>('[data-registry-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeCategory = (btn.dataset.registryCat as GiftCategory | 'All') || 'All';
        openReserveId = null;
        reserveError = '';
        render();
      });
    });

    mount
      .querySelector<HTMLInputElement>('#registryOnlyAvailable')
      ?.addEventListener('change', (e) => {
        onlyAvailable = (e.target as HTMLInputElement).checked;
        render();
      });

    mount.querySelectorAll<HTMLImageElement>('[data-gift-zoom]').forEach((img) => {
      img.addEventListener('click', () => {
        const g = gifts.find((x) => x.id === img.dataset.giftZoom);
        if (g && g.image) {
          const title = isAr ? g.titleAr : g.title;
          const maker = isAr ? g.makerAr : g.maker;
          opts.onOpenLightbox(g.image, `${title} · ${maker} ($${g.price})`);
        }
      });
    });

    mount.querySelectorAll<HTMLButtonElement>('[data-open-reserve]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.openReserve || null;
        openReserveId = openReserveId === id ? null : id;
        reserveError = '';
        render();
        if (openReserveId) {
          mount.querySelector<HTMLInputElement>(`#reserveName-${openReserveId}`)?.focus();
        }
      });
    });

    mount.querySelectorAll<HTMLButtonElement>('[data-cancel-reserve]').forEach((btn) => {
      btn.addEventListener('click', () => {
        openReserveId = null;
        reserveError = '';
        render();
      });
    });

    mount.querySelectorAll<HTMLFormElement>('[data-reserve-form]').forEach((form) => {
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const giftId = form.dataset.reserveForm || '';
        const nameInput = form.querySelector<HTMLInputElement>('input[name="guestName"]');
        const noteInput = form.querySelector<HTMLInputElement>('input[name="guestNote"]');
        const res = reserveGift(
          gifts,
          giftId,
          nameInput?.value ?? '',
          noteInput?.value ?? ''
        );
        if (!res.ok) {
          reserveError =
            isAr && res.error?.includes('enter your name')
              ? 'يرجى إدخال اسمك لتأكيد حجز هذه الهدية.'
              : res.error ?? 'Could not reserve this gift.';
          render();
          mount.querySelector<HTMLInputElement>(`#reserveName-${giftId}`)?.focus();
          return;
        }
        gifts = res.gifts;
        writeGifts(gifts);
        const targetGift = gifts.find((g) => g.id === giftId);
        void syncRegistryReserve(
          giftId,
          nameInput?.value.trim() ?? '',
          noteInput?.value.trim() ?? '',
          targetGift
            ? {
                title: targetGift.title,
                category: targetGift.category,
                priceLabel: `$${targetGift.price}`,
                imageUrl: targetGift.image,
              }
            : undefined
        ).then((syncRes) => {
          if (syncRes.conflict) {
            gifts = releaseGift(gifts, giftId);
            writeGifts(gifts);
            reserveError = isAr
              ? 'تم حجز هذه الهدية بالفعل من قبل ضيف آخر. تم تحديث القائمة.'
              : 'This gift was already reserved by another guest. Please refresh.';
            openReserveId = giftId;
            render();
          }
        });
        openReserveId = null;
        reserveError = '';
        render();
      });
    });

    mount.querySelectorAll<HTMLButtonElement>('[data-release-gift]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const giftId = btn.dataset.releaseGift || '';
        void syncRegistryRelease(giftId).then((syncRes) => {
          if (!syncRes.ok && syncRes.status === 401) {
            reserveError = isAr
              ? 'لا تملك صلاحية إلغاء حجز هذه الهدية.'
              : 'You are not authorized to release this reservation.';
            render();
            return;
          }
          gifts = releaseGift(gifts, giftId);
          writeGifts(gifts);
          render();
        });
      });
    });
  }

  render();

  void fetchEventLedgerRegistry().then((remoteItems) => {
    if (remoteItems && remoteItems.length > 0) {
      gifts = mergeStoredRegistry(INITIAL_GIFTS, remoteItems);
      writeGifts(gifts);
      render();
    }
  });

  return { refresh: () => render() };
}
