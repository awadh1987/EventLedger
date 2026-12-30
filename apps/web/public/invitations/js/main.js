import { SITE_MEDIA_DATA, WEDDING_CONFIG, } from './data/weddingData.js';
import { escapeHtml, generateWeddingIcs } from './lib/weddingStore.js';
import { initInlineRsvp, renderModalRsvp } from './components/rsvp.js';
import { initRegistryPage } from './components/registry.js';
import { initGuestbookSection } from './components/guestbook.js';
import { initCateringRsvpView } from './components/catering.js';
import { initEventLedgerBridge, isHostStaffMode, onEventLedgerContextChange } from './lib/eventLedgerClient.js';
import { getCurrentLanguage, getT, initLanguage, onLanguageChange, toggleLanguage, } from './lib/i18n.js';
(() => {
    initLanguage();
    const params = new URLSearchParams(location.search);
    const isThumb = params.get('thumb') === '1';
    const isAutostart = params.get('autostart') === '1';
    const skipIntro = isThumb || isAutostart;
    let currentChapter = 'studio';
    let aboutOpen = false;
    let mobileMenuOpen = false;
    let activeMosaicTag = 'all';
    const introCurtain = document.getElementById('introCurtain');
    const heroWordmark = document.getElementById('heroWordmark');
    const introBioText = document.getElementById('introBioText');
    const aboutOverlay = document.getElementById('aboutOverlay');
    const chapterStage = document.getElementById('chapterStage');
    const mobileNavDrawer = document.getElementById('mobileNavDrawer');
    const mobileMenuBtn = document.getElementById('mobileMenuBtn');
    const pick = (text) => getCurrentLanguage() === 'ar' ? text.ar : text.en;
    // =========================================================================
    // 1. BILINGUAL STATIC COPY & WORD/CHAR INTRO REVEAL
    // =========================================================================
    function getNestedTranslation(path) {
        const t = getT();
        const parts = path.split('.');
        let cursor = t;
        for (const part of parts) {
            if (cursor && typeof cursor === 'object' && part in cursor) {
                cursor = cursor[part];
            }
            else {
                return null;
            }
        }
        return typeof cursor === 'string' ? cursor : null;
    }
    function buildIntroChars(immediate = false) {
        if (!introBioText)
            return;
        const t = getT();
        const isArabic = getCurrentLanguage() === 'ar';
        introBioText.dataset.lines = t.introLines;
        const lines = t.introLines.split('|');
        introBioText.innerHTML = '';
        let idx = 0;
        lines.forEach((line) => {
            const wrap = document.createElement('span');
            wrap.style.display = 'block';
            if (isArabic) {
                // Animate word-by-word in Arabic so cursive ligatures never break
                const words = line.split(' ');
                words.forEach((word, wIdx) => {
                    const s = document.createElement('span');
                    s.className = immediate ? 'char-reveal on' : 'char-reveal';
                    s.textContent = wIdx < words.length - 1 ? `${word}\u00a0` : word;
                    s.style.transitionDelay = immediate ? '0ms' : `${280 + idx * 55}ms`;
                    wrap.appendChild(s);
                    idx++;
                });
            }
            else {
                Array.from(line).forEach((ch) => {
                    const s = document.createElement('span');
                    s.className = immediate ? 'char-reveal on' : 'char-reveal';
                    s.textContent = ch === ' ' ? '\u00a0' : ch;
                    s.style.transitionDelay = immediate ? '0ms' : `${360 + idx * 12}ms`;
                    wrap.appendChild(s);
                    idx++;
                });
            }
            introBioText.appendChild(wrap);
        });
    }
    function applyStaticTranslations(immediateIntro = false) {
        const t = getT();
        document.querySelectorAll('[data-i18n]').forEach((el) => {
            const key = el.dataset.i18n;
            if (!key)
                return;
            const val = getNestedTranslation(key);
            if (val !== null) {
                el.textContent = val;
            }
        });
        document.querySelectorAll('[data-lang-toggle]').forEach((btn) => {
            btn.textContent = t.switchLangLabel;
            btn.setAttribute('aria-label', t.switchLangAria);
        });
        const sigSvgText = document.getElementById('introSigSvgText');
        if (sigSvgText) {
            sigSvgText.textContent = t.brandTitle;
        }
        buildIntroChars(immediateIntro);
    }
    function animateSvgStrokes(container, delayMs, stepMs = 24, dur = 0.5) {
        if (!container)
            return;
        const paths = container.querySelectorAll('path');
        paths.forEach((p, i) => {
            const len = p.getTotalLength ? p.getTotalLength() : 120;
            p.style.strokeDasharray = String(len);
            p.style.strokeDashoffset = String(len);
            p.style.transition = 'none';
            requestAnimationFrame(() => {
                setTimeout(() => {
                    p.style.transition = `stroke-dashoffset ${dur}s cubic-bezier(0.22, 1, 0.36, 1)`;
                    p.style.strokeDashoffset = '0';
                }, delayMs + i * stepMs);
            });
        });
    }
    applyStaticTranslations(skipIntro);
    document.querySelectorAll('[data-lang-toggle]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            toggleLanguage();
        });
    });
    if (skipIntro) {
        document.body.classList.add('thumb-mode', 'chrome-visible');
        introCurtain?.classList.add('settled');
        document.querySelectorAll('.reveal-on-scroll').forEach((el) => el.classList.add('in-view'));
    }
    else {
        requestAnimationFrame(() => {
            heroWordmark?.classList.add('revealed');
            introCurtain?.classList.add('loaded');
            document.querySelectorAll('#introBioText .char-reveal').forEach((el) => el.classList.add('on'));
            animateSvgStrokes(document.querySelector('.welcome-top-crest'), 260, 42, 0.52);
            animateSvgStrokes(document.getElementById('welcomeMotifs'), 760, 26, 0.48);
        });
    }
    function dismissIntroCurtain() {
        window.scrollTo({ top: 260, behavior: 'smooth' });
    }
    introCurtain?.addEventListener('click', (e) => {
        if (e.target.closest('[data-lang-toggle]'))
            return;
        dismissIntroCurtain();
    });
    introCurtain?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            dismissIntroCurtain();
        }
    });
    // Live Countdown Ticker (Target: Sat Sept 18, 2027 16:30 AST)
    const TARGET_TS = new Date(WEDDING_CONFIG.dates.isoStart).getTime();
    function tickCountdown() {
        const diff = Math.max(0, TARGET_TS - Date.now());
        const d = Math.floor(diff / 86400000);
        const h = Math.floor((diff % 86400000) / 3600000);
        const m = Math.floor((diff % 3600000) / 60000);
        const cdDays = document.getElementById('cdDays');
        const cdHours = document.getElementById('cdHours');
        const cdMin = document.getElementById('cdMin');
        if (cdDays)
            cdDays.textContent = String(d);
        if (cdHours)
            cdHours.textContent = String(h).padStart(2, '0');
        if (cdMin)
            cdMin.textContent = String(m).padStart(2, '0');
    }
    tickCountdown();
    if (!isThumb)
        setInterval(tickCountdown, 15000);
    // Story Chronology Accordion
    document.querySelectorAll('.chron-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
            const row = btn.closest('.chron-row');
            if (!row)
                return;
            const opening = !row.classList.contains('open');
            document.querySelectorAll('.chron-row').forEach((r) => {
                r.classList.remove('open');
                const sym = r.querySelector('.chron-btn span:last-child');
                if (sym)
                    sym.textContent = '+';
            });
            if (opening) {
                row.classList.add('open');
                const sym = btn.querySelector('span:last-child');
                if (sym)
                    sym.innerHTML = '&minus;';
            }
        });
    });
    // =========================================================================
    // 2. SCROLL-SCRUBBED CURTAIN & TOP BAR CHROME VISIBILITY
    // =========================================================================
    function clamp(v, min, max) {
        return Math.max(min, Math.min(max, v));
    }
    function smoothstep(e0, e1, x) {
        const t = clamp((x - e0) / (e1 - e0), 0, 1);
        return t * t * (3 - 2 * t);
    }
    function updateScrollChrome() {
        if (skipIntro || currentChapter !== 'studio') {
            document.body.classList.add('chrome-visible');
            return;
        }
        const y = window.scrollY;
        const bioBox = document.getElementById('introBioBox');
        if (y > 4) {
            heroWordmark?.classList.add('scrubbing');
        }
        else {
            heroWordmark?.classList.remove('scrubbing');
        }
        const p = clamp(y / 220, 0, 1);
        const wordOp = 1 - clamp(y / 145, 0, 1);
        if (introCurtain) {
            introCurtain.style.opacity = (1 - smoothstep(90, 210, y)).toFixed(3);
            introCurtain.style.pointerEvents = p > 0.55 ? 'none' : 'auto';
            introCurtain.style.visibility = p >= 0.99 ? 'hidden' : 'visible';
        }
        document.body.classList.toggle('chrome-visible', y > 160);
        if (y > 2) {
            if (heroWordmark) {
                heroWordmark.style.opacity = wordOp.toFixed(3);
                heroWordmark.style.transform = `translate3d(0, ${(p * 24).toFixed(1)}px, 0)`;
            }
            if (bioBox) {
                bioBox.style.opacity = wordOp.toFixed(3);
                bioBox.style.transform = `translate3d(0, ${(p * 24).toFixed(1)}px, 0)`;
            }
        }
        else {
            if (heroWordmark) {
                heroWordmark.style.opacity = '';
                heroWordmark.style.transform = '';
            }
            if (bioBox) {
                bioBox.style.opacity = '';
                bioBox.style.transform = '';
            }
        }
    }
    // =========================================================================
    // 3. CHAPTER POPULATORS (CAROUSELS, MOSAIC, CELEBRATION, PALACE & STAY)
    // =========================================================================
    const carouselStates = {};
    function initPhotoCarousel(id, slides) {
        const track = document.getElementById(`track-${id}`);
        if (!track || !track.parentElement)
            return;
        const wrap = track.parentElement;
        const allSlides = [...slides, ...slides];
        track.innerHTML = '';
        allSlides.forEach((item) => {
            const div = document.createElement('div');
            div.className = 'h-carousel-slide';
            div.style.width = `${item.w}px`;
            const img = document.createElement('img');
            img.src = SITE_MEDIA_DATA.imgs[item.key];
            img.alt = pick(item.caption);
            div.appendChild(img);
            div.addEventListener('click', () => {
                if (carouselStates[id].dragDist < 6) {
                    openLightbox(img.src, `${pick(item.caption)} — ${pick(item.meta)}`);
                }
            });
            track.appendChild(div);
        });
        if (carouselStates[id]?.bound) {
            return;
        }
        const st = (carouselStates[id] = {
            offset: -420,
            targetOffset: -420,
            vel: 0,
            dragging: false,
            startX: 0,
            lastX: 0,
            dragDist: 0,
            wrap,
            track,
            bound: true,
        });
        wrap.addEventListener('pointerdown', (e) => {
            if (e.target.closest('.car-arrow-btn'))
                return;
            st.dragging = true;
            st.dragDist = 0;
            st.startX = e.clientX;
            st.lastX = e.clientX;
            wrap.classList.add('dragging');
            wrap.setPointerCapture(e.pointerId);
        });
        wrap.addEventListener('pointermove', (e) => {
            if (!st.dragging)
                return;
            const dx = e.clientX - st.lastX;
            st.lastX = e.clientX;
            st.dragDist += Math.abs(dx);
            st.targetOffset += dx;
            st.vel = dx;
        });
        wrap.addEventListener('pointerup', () => {
            if (!st.dragging)
                return;
            st.dragging = false;
            wrap.classList.remove('dragging');
            st.targetOffset += st.vel * 8;
        });
        wrap.addEventListener('wheel', (e) => {
            if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
                e.preventDefault();
                st.targetOffset -= e.deltaX;
            }
        }, { passive: false });
    }
    function renderMosaic() {
        const mosaic = document.getElementById('photoMosaic');
        if (!mosaic)
            return;
        mosaic.innerHTML = '';
        [0, 1, 2].forEach((colIdx) => {
            const colEl = document.createElement('div');
            colEl.className = `mosaic-col mosaic-col-${colIdx + 1}`;
            SITE_MEDIA_DATA.photographs
                .filter((p) => p.col === colIdx)
                .forEach((p) => {
                const card = document.createElement('div');
                card.className = 'mosaic-item';
                card.dataset.tag = p.tag;
                if (activeMosaicTag !== 'all' && p.tag !== activeMosaicTag) {
                    card.classList.add('is-filtered-out');
                }
                const title = pick(p.title);
                const loc = pick(p.loc);
                card.innerHTML = `<img src="${escapeHtml(SITE_MEDIA_DATA.imgs[p.key])}" alt="${escapeHtml(title)}" /><div class="mosaic-overlay"><div class="mosaic-title">${escapeHtml(title)}</div><div class="mosaic-loc">${escapeHtml(loc)}</div></div>`;
                card.addEventListener('click', () => openLightbox(SITE_MEDIA_DATA.imgs[p.key], `${title} · ${loc}`));
                colEl.appendChild(card);
            });
            mosaic.appendChild(colEl);
        });
    }
    document.querySelectorAll('.mosaic-filter-pill').forEach((pill) => {
        pill.addEventListener('click', () => {
            activeMosaicTag = pill.dataset.tag || 'all';
            document
                .querySelectorAll('.mosaic-filter-pill')
                .forEach((p) => p.classList.toggle('active', p === pill));
            document.querySelectorAll('.mosaic-item').forEach((item) => {
                item.classList.toggle('is-filtered-out', activeMosaicTag !== 'all' && item.dataset.tag !== activeMosaicTag);
            });
        });
    });
    // Chapter III: Celebration Horizontal Strip & Concierge Grid
    const edWrap = document.getElementById('editionsStripWrap');
    let edOffset = 0;
    function renderEditionsAndArchive() {
        const t = getT();
        const edTrack = document.getElementById('editionsTrack');
        if (edTrack) {
            edTrack.innerHTML = '';
            SITE_MEDIA_DATA.editionsTop.forEach((ed) => {
                const card = document.createElement('article');
                card.className = 'edition-card';
                card.innerHTML = `
          <div class="edition-card-img"><img src="${escapeHtml(SITE_MEDIA_DATA.imgs[ed.key])}" alt="${escapeHtml(pick(ed.title))}" /></div>
          <div class="edition-card-meta">
            <div class="edition-roman">${escapeHtml(pick(ed.roman))}</div>
            <div class="edition-info">
              <h3 class="edition-title">${pick(ed.title)}</h3>
              <p class="edition-desc">${pick(ed.summary)}</p>
              <button type="button" class="arrow-cta">${pick(ed.cta)} <span class="arr">&#8599;</span></button>
            </div>
          </div>
        `;
                card
                    .querySelector('.edition-card-img')
                    ?.addEventListener('click', () => openEditionReader(ed));
                card.querySelector('.arrow-cta')?.addEventListener('click', () => openEditionReader(ed));
                edTrack.appendChild(card);
            });
        }
        const archGrid = document.getElementById('archiveIndex');
        if (archGrid) {
            archGrid.innerHTML = '';
            SITE_MEDIA_DATA.articles.forEach((art) => {
                const card = document.createElement('article');
                card.className = 'archive-row-card';
                const ctaLabel = art.action === 'rsvp'
                    ? t.schedule.openRsvp
                    : art.action === 'registry'
                        ? t.schedule.browseRegistry
                        : t.schedule.readDossier;
                card.innerHTML = `
          <div class="archive-thumb"><img src="${escapeHtml(SITE_MEDIA_DATA.imgs[art.key])}" alt="${escapeHtml(pick(art.title))}" /></div>
          <div class="archive-copy">
            <div>
              <div class="archive-cat">${pick(art.cat)} &middot; ${pick(art.year)}</div>
              <h4 class="archive-title">${pick(art.pub)}<br/>${pick(art.title)}</h4>
            </div>
            <span class="arrow-cta">${ctaLabel} <span class="arr">&#8599;</span></span>
          </div>
        `;
                card.addEventListener('click', () => {
                    if (art.action === 'rsvp') {
                        openRsvp();
                    }
                    else if (art.action === 'registry') {
                        switchChapter('registry');
                    }
                    else {
                        openArticleReader(art);
                    }
                });
                archGrid.appendChild(card);
            });
        }
    }
    if (edWrap) {
        let edDragging = false;
        let edLast = 0;
        edWrap.addEventListener('pointerdown', (e) => {
            edDragging = true;
            edLast = e.clientX;
            edWrap.classList.add('dragging');
        });
        window.addEventListener('pointermove', (e) => {
            if (!edDragging)
                return;
            const edTrack = document.getElementById('editionsTrack');
            if (!edTrack)
                return;
            edOffset = clamp(edOffset + (e.clientX - edLast), -620, 40);
            edLast = e.clientX;
            edTrack.style.transform = `translate3d(${edOffset}px, 0, 0)`;
        });
        window.addEventListener('pointerup', () => {
            edDragging = false;
            edWrap.classList.remove('dragging');
        });
    }
    // Chapter IV: Palace, Stay & Attire 50/50 Split Dossiers
    function renderInteriors() {
        const t = getT();
        const intPhotos = document.getElementById('interiorsPhotos');
        const intDossiers = document.getElementById('interiorsDossiers');
        if (!intPhotos || !intDossiers)
            return;
        intPhotos.innerHTML = '';
        intDossiers.innerHTML = '';
        SITE_MEDIA_DATA.interiors.forEach((proj) => {
            const title = pick(proj.title);
            const roomCaption = pick(proj.roomCaption);
            const obj1Label = pick(proj.obj1Label);
            const obj2Label = pick(proj.obj2Label);
            const pWrap = document.createElement('div');
            pWrap.className = 'interiors-room-photo';
            pWrap.innerHTML = `<img src="${escapeHtml(SITE_MEDIA_DATA.imgs[proj.roomKey])}" alt="${escapeHtml(title)}" />`;
            pWrap.addEventListener('click', () => openLightbox(SITE_MEDIA_DATA.imgs[proj.roomKey], `${title} — ${roomCaption}`));
            intPhotos.appendChild(pWrap);
            let extraInteractive = `<span>${obj1Label} &middot; ${obj2Label}</span>`;
            if (proj.kind === 'copycode') {
                extraInteractive = `
          <button type="button" class="code-copy-inline" id="blockCopyBtn">${t.schedule.copyCode} ${WEDDING_CONFIG.venue.roomBlockCode}</button>
          <span>${obj1Label}</span>
        `;
            }
            else if (proj.kind === 'swatches') {
                const swatchButtons = t.swatches
                    .map((sw, idx) => `<button type="button" class="earth-swatch ${idx === 0 ? 'active' : ''}" style="background:${sw.color}" data-label="${sw.label}" title="${sw.title}"></button>`)
                    .join('');
                extraInteractive = `
          <div class="earth-swatch-row" aria-label="Yemeni Attire Swatches">${swatchButtons}</div>
          <span id="swatchNote">${t.swatches[0]?.label ?? obj1Label}</span>
        `;
            }
            const box = document.createElement('div');
            box.className = 'dossier-box';
            box.innerHTML = `
        <div class="dossier-q dossier-q-tl">
          <div>
            <h3 class="dossier-title">${title}</h3>
            <p class="dossier-desc">${pick(proj.desc)}</p>
          </div>
          <div class="dossier-specs"><div class="dossier-specs-inner">${pick(proj.notes)}</div></div>
        </div>
        <div class="dossier-q dossier-q-tr">
          <button type="button" class="plus-toggle" aria-expanded="false" aria-label="Toggle details for ${title}">+</button>
          <img class="cutout-img" src="${SITE_MEDIA_DATA.imgs[proj.obj2]}" alt="${obj2Label}" />
        </div>
        <div class="dossier-q dossier-q-bl">
          <button type="button" class="plus-toggle" aria-expanded="false" aria-label="Toggle details for ${title}">+</button>
          <img class="cutout-img" src="${SITE_MEDIA_DATA.imgs[proj.obj1]}" alt="${obj1Label}" />
        </div>
        <div class="dossier-q dossier-q-br">
          ${extraInteractive}
        </div>
      `;
            box.querySelectorAll('.plus-toggle').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const open = box.classList.toggle('expanded');
                    box
                        .querySelectorAll('.plus-toggle')
                        .forEach((b) => b.setAttribute('aria-expanded', String(open)));
                });
            });
            box.querySelectorAll('.cutout-img').forEach((im, idx) => {
                const lbl = idx === 0 ? obj2Label : obj1Label;
                im.addEventListener('click', () => openLightbox(im.src, `${title} · ${lbl}`));
            });
            const cpBtn = box.querySelector('#blockCopyBtn');
            if (cpBtn) {
                cpBtn.addEventListener('click', () => {
                    if (navigator.clipboard?.writeText) {
                        navigator.clipboard.writeText(WEDDING_CONFIG.venue.roomBlockCode).catch(() => { });
                    }
                    cpBtn.textContent = `${t.schedule.copiedCode} ${WEDDING_CONFIG.venue.roomBlockCode} ✓`;
                    setTimeout(() => {
                        cpBtn.textContent = `${t.schedule.copyCode} ${WEDDING_CONFIG.venue.roomBlockCode}`;
                    }, 2000);
                });
            }
            box.querySelectorAll('.earth-swatch').forEach((sw) => {
                sw.addEventListener('click', () => {
                    box
                        .querySelectorAll('.earth-swatch')
                        .forEach((s) => s.classList.toggle('active', s === sw));
                    const noteEl = box.querySelector('#swatchNote');
                    if (noteEl && sw.dataset.label)
                        noteEl.textContent = sw.dataset.label;
                });
            });
            intDossiers.appendChild(box);
        });
    }
    function renderBilingualChapters() {
        initPhotoCarousel('c1', SITE_MEDIA_DATA.carousel1);
        initPhotoCarousel('c2', SITE_MEDIA_DATA.carousel2);
        renderMosaic();
        renderEditionsAndArchive();
        renderInteriors();
    }
    renderBilingualChapters();
    // =========================================================================
    // 4. CONTINUOUS CAROUSEL INERTIA LOOP
    // =========================================================================
    function tickLoop() {
        Object.values(carouselStates).forEach((st) => {
            const rect = st.wrap.getBoundingClientRect();
            const scrollDrift = (rect.top - window.innerHeight * 0.5) * 0.06;
            st.offset += (st.targetOffset - st.offset) * 0.12;
            const maxSpan = st.track.scrollWidth / 2;
            if (maxSpan > 0) {
                if (st.offset > 0) {
                    st.offset -= maxSpan;
                    st.targetOffset -= maxSpan;
                }
                if (st.offset < -maxSpan) {
                    st.offset += maxSpan;
                    st.targetOffset += maxSpan;
                }
            }
            st.track.style.transform = `translate3d(${(st.offset + scrollDrift).toFixed(1)}px, 0, 0)`;
        });
        requestAnimationFrame(tickLoop);
    }
    requestAnimationFrame(tickLoop);
    // =========================================================================
    // 5. SCROLL REVEALS
    // =========================================================================
    const io = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
            if (entry.isIntersecting) {
                entry.target.classList.add('in-view');
            }
        });
    }, { threshold: 0.1 });
    document.querySelectorAll('.reveal-on-scroll').forEach((el) => io.observe(el));
    window.addEventListener('scroll', updateScrollChrome, { passive: true });
    updateScrollChrome();
    // =========================================================================
    // 6. CHAPTER NAVIGATION, MOBILE DRAWER, MODALS, RSVP, REGISTRY & GUESTBOOK
    // =========================================================================
    function setMobileMenu(open) {
        mobileMenuOpen = open;
        mobileNavDrawer?.classList.toggle('open', open);
        mobileMenuBtn?.setAttribute('aria-expanded', String(open));
    }
    mobileMenuBtn?.addEventListener('click', () => setMobileMenu(!mobileMenuOpen));
    function updateActiveNav(id) {
        document.querySelectorAll('[data-chapter]').forEach((el) => {
            el.classList.toggle('active', el.dataset.chapter === id);
        });
    }
    function switchChapter(id) {
        setMobileMenu(false);
        closeModals();
        if (aboutOpen)
            toggleAbout(false);
        if (id === currentChapter) {
            window.scrollTo({ top: id === 'studio' && !skipIntro ? 240 : 0, behavior: 'smooth' });
            return;
        }
        chapterStage.classList.add('switching');
        setTimeout(() => {
            currentChapter = id;
            document.querySelectorAll('.chapter-view').forEach((v) => v.classList.remove('active'));
            document.getElementById(`view-${id}`)?.classList.add('active');
            updateActiveNav(id);
            if (id === 'studio') {
                document.body.classList.remove('chapter-alt');
                window.scrollTo(0, skipIntro ? 0 : 240);
            }
            else {
                document.body.classList.add('chapter-alt', 'chrome-visible');
                window.scrollTo(0, 0);
            }
            updateScrollChrome();
            requestAnimationFrame(() => chapterStage.classList.remove('switching'));
        }, 200);
    }
    function scrollToSectionOnInvitation(sectionId) {
        setMobileMenu(false);
        closeModals();
        if (aboutOpen)
            toggleAbout(false);
        const doScroll = () => {
            const target = document.getElementById(sectionId);
            if (target) {
                document.body.classList.add('chrome-visible');
                if (introCurtain) {
                    introCurtain.style.opacity = '0';
                    introCurtain.style.pointerEvents = 'none';
                    introCurtain.style.visibility = 'hidden';
                }
                target.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
        };
        if (currentChapter !== 'studio') {
            currentChapter = 'studio';
            document.querySelectorAll('.chapter-view').forEach((v) => v.classList.remove('active'));
            document.getElementById('view-studio')?.classList.add('active');
            document.body.classList.remove('chapter-alt');
            document.body.classList.add('chrome-visible');
            updateActiveNav('studio');
            requestAnimationFrame(() => {
                setTimeout(doScroll, 40);
            });
        }
        else {
            doScroll();
        }
    }
    document.querySelectorAll('[data-chapter]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const ch = btn.dataset.chapter;
            if (ch)
                switchChapter(ch);
        });
    });
    document.querySelectorAll('[data-scroll-guestbook]').forEach((btn) => {
        btn.addEventListener('click', () => scrollToSectionOnInvitation('guestbookSection'));
    });
    function toggleAbout(forceState) {
        setMobileMenu(false);
        aboutOpen = typeof forceState === 'boolean' ? forceState : !aboutOpen;
        aboutOverlay?.classList.toggle('open', aboutOpen);
    }
    document.getElementById('aboutCloseBtn')?.addEventListener('click', () => toggleAbout(false));
    aboutOverlay?.addEventListener('click', (e) => {
        if (e.target === aboutOverlay)
            toggleAbout(false);
    });
    const lightboxModal = document.getElementById('lightboxModal');
    const articleModal = document.getElementById('articleModal');
    const articleSheetBody = document.getElementById('articleSheetBody');
    function openLightbox(src, caption = '') {
        const img = document.getElementById('lightboxImg');
        const cap = document.getElementById('lightboxCap');
        if (img)
            img.src = src;
        if (cap)
            cap.textContent = caption;
        lightboxModal?.classList.add('open');
    }
    function openArticleReader(art) {
        const t = getT();
        articleSheetBody.innerHTML = `
      <div style="font-size:12px;letter-spacing:0.06em;text-transform:uppercase;color:var(--sage);">${pick(art.cat)} &middot; ${pick(art.year)}</div>
      <h2 style="font-family:var(--font-display);font-weight:400;font-size:28px;line-height:36px;color:var(--ink-strong);">${pick(art.pub)} — ${pick(art.title)}</h2>
      <img src="${SITE_MEDIA_DATA.imgs[art.key]}" alt="${pick(art.title)}" />
      <p style="font-size:18px;line-height:28px;">${pick(art.excerpt)}</p>
      <div style="display:flex;gap:12px;flex-wrap:wrap;padding-top:8px;">
        <button type="button" class="contact-submit" id="readerRsvpBtn">${t.schedule.respondRsvp}</button>
        <button type="button" class="contact-submit contact-submit-secondary" id="readerIcsBtn">${t.schedule.addCalendar}</button>
      </div>
    `;
        articleSheetBody.querySelector('#readerRsvpBtn')?.addEventListener('click', openRsvp);
        articleSheetBody.querySelector('#readerIcsBtn')?.addEventListener('click', downloadIcs);
        articleModal.classList.add('open');
    }
    function openEditionReader(ed) {
        const t = getT();
        articleSheetBody.innerHTML = `
      <div style="font-size:12px;letter-spacing:0.06em;text-transform:uppercase;color:var(--sage);">${pick(ed.roman)}</div>
      <h2 style="font-family:var(--font-display);font-weight:400;font-size:28px;line-height:36px;color:var(--ink-strong);">${pick(ed.title)}</h2>
      <img src="${SITE_MEDIA_DATA.imgs[ed.key]}" alt="${pick(ed.title)}" />
      <p style="font-size:18px;line-height:28px;">${pick(ed.summary)}</p>
      <p style="font-size:15px;line-height:24px;color:var(--ink);">${pick(ed.detail)}</p>
      <div style="display:flex;gap:12px;flex-wrap:wrap;padding-top:6px;">
        <button type="button" class="contact-submit" id="editionRsvpBtn">${t.schedule.rsvpForEvent}</button>
        <button type="button" class="contact-submit contact-submit-secondary" id="editionIcsBtn">${t.schedule.exportIcs}</button>
      </div>
    `;
        articleSheetBody.querySelector('#editionRsvpBtn')?.addEventListener('click', openRsvp);
        articleSheetBody.querySelector('#editionIcsBtn')?.addEventListener('click', downloadIcs);
        articleModal.classList.add('open');
    }
    function downloadIcs() {
        const ics = generateWeddingIcs(WEDDING_CONFIG);
        const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'Arwa-Zaid-Sanaa-2027.ics';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    void initEventLedgerBridge();
    let cateringHandle = null;
    const cateringMount = document.getElementById('cateringMount');
    if (cateringMount) {
        cateringHandle = initCateringRsvpView(cateringMount);
    }
    const inlineRsvpMount = document.getElementById('inlineRsvpMount');
    const syncInlineRsvp = () => {
        if (inlineRsvpMount) {
            initInlineRsvp(inlineRsvpMount, {
                isThumb,
                onDownloadIcs: downloadIcs,
                onOpenCateringList: () => switchChapter('catering'),
                onRosterUpdated: () => cateringHandle?.refresh(),
            });
        }
    };
    syncInlineRsvp();
    onEventLedgerContextChange(() => syncInlineRsvp());
    const registryMount = document.getElementById('registryMount');
    const registryHandle = registryMount
        ? initRegistryPage(registryMount, { onOpenLightbox: openLightbox })
        : null;
    const guestbookMount = document.getElementById('guestbookMount');
    const guestbookHandle = guestbookMount ? initGuestbookSection(guestbookMount) : null;
    onLanguageChange(() => {
        applyStaticTranslations(true);
        renderBilingualChapters();
        syncInlineRsvp();
        registryHandle?.refresh();
        guestbookHandle?.refresh();
        cateringHandle?.refresh();
    });
    function openRsvp() {
        setMobileMenu(false);
        if (aboutOpen)
            toggleAbout(false);
        renderModalRsvp(articleSheetBody, {
            isThumb,
            onDownloadIcs: downloadIcs,
            onSyncInline: syncInlineRsvp,
            onRosterUpdated: () => cateringHandle?.refresh(),
        });
        articleModal.classList.add('open');
    }
    document.getElementById('contactOpenBtn')?.addEventListener('click', openRsvp);
    function closeModals() {
        lightboxModal?.classList.remove('open');
        articleModal?.classList.remove('open');
    }
    lightboxModal?.addEventListener('click', (e) => {
        if (e.target === lightboxModal)
            closeModals();
    });
    articleModal?.addEventListener('click', (e) => {
        if (e.target === articleModal)
            closeModals();
    });
    window.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            closeModals();
            if (aboutOpen)
                toggleAbout(false);
            if (mobileMenuOpen)
                setMobileMenu(false);
        }
    });
    // AUD-FE-005 / AUD-FE-007: Delegated click handler replacing inline onclick attributes
    document.addEventListener('click', (evt) => {
        const target = evt.target;
        if (!target)
            return;
        const el = target.closest('[data-ws-action],[data-ws-chapter],[data-ws-nudge],[data-ws-lightbox]');
        if (!el)
            return;
        const action = el.dataset.wsAction;
        if (action) {
            if (el.tagName === 'A')
                evt.preventDefault();
            if (action === 'open-rsvp')
                openRsvp();
            else if (action === 'close-modals')
                closeModals();
            else if (action === 'download-ics')
                downloadIcs();
            else if (action === 'scroll-guestbook')
                scrollToSectionOnInvitation('guestbookSection');
            else if (action === 'scroll-rsvp')
                scrollToSectionOnInvitation('rsvpSection');
            else if (action === 'scroll-top')
                window.scrollTo({ top: 0, behavior: 'smooth' });
            return;
        }
        const ch = el.dataset.wsChapter;
        if (ch) {
            if (el.tagName === 'A')
                evt.preventDefault();
            if (ch === 'catering' && !isHostStaffMode()) {
                scrollToSectionOnInvitation('rsvpSection');
                return;
            }
            switchChapter(ch);
            return;
        }
        const nudge = el.dataset.wsNudge;
        if (nudge) {
            const [id, deltaStr] = nudge.split(':');
            const delta = Number(deltaStr);
            if (id && Number.isFinite(delta) && carouselStates[id]) {
                carouselStates[id].targetOffset += delta;
            }
            return;
        }
        const lbCaption = el.dataset.wsLightbox;
        if (lbCaption !== undefined && el instanceof HTMLImageElement) {
            openLightbox(el.src, lbCaption);
        }
    });
    // Hide host-only catering links from public guests until explicit host mode is granted
    const syncHostOnlyVisibility = () => {
        const allowed = isHostStaffMode();
        document.querySelectorAll('[data-ws-chapter="catering"], [data-chapter="catering"]').forEach((node) => {
            node.style.display = allowed ? '' : 'none';
        });
    };
    syncHostOnlyVisibility();
    onEventLedgerContextChange(syncHostOnlyVisibility);
    window.WeddingSite = {
        switchChapter,
        scrollToGuestbook: () => scrollToSectionOnInvitation('guestbookSection'),
        scrollToRsvp: () => scrollToSectionOnInvitation('rsvpSection'),
        toggleAbout,
        openLightbox,
        openRsvp,
        openCateringList: () => switchChapter('catering'),
        toggleLanguage,
        downloadIcs,
        closeModals,
        nudgeCarousel: (id, delta) => {
            if (carouselStates[id])
                carouselStates[id].targetOffset += delta;
        },
    };
})();
