import type { DietaryTag } from './weddingStore';

export type Language = 'ar' | 'en';

const LANG_STORAGE_KEY = 'wedding_invitation_lang_v1';

export interface Translations {
  lang: Language;
  dir: 'rtl' | 'ltr';
  switchLangLabel: string;
  switchLangAria: string;
  brandTitle: string;
  coupleFull: string;
  coupleLine1: string;
  coupleLine2: string;
  coupleAmp: string;
  coupleLine3: string;
  coupleLine4: string;
  introLines: string;
  introDateLine1: string;
  introDateLine2: string;
  introVenue: string;
  introVenueSub: string;
  introReception: string;
  introHint: string;
  nav: {
    invitation: string;
    preWedding: string;
    weekend: string;
    villaStay: string;
    registry: string;
    cateringList: string;
    guestbook: string;
    rsvp: string;
    menu: string;
  };
  countdown: {
    days: string;
    hrs: string;
    min: string;
  };
  mosaic: {
    all: string;
    sanaa: string;
    story: string;
    details: string;
  };
  schedule: {
    stripHint: string;
    downloadIcs: string;
    openRsvp: string;
    readDossier: string;
    browseRegistry: string;
    rsvpForEvent: string;
    respondRsvp: string;
    addCalendar: string;
    exportIcs: string;
    copyCode: string;
    copiedCode: string;
    closeBtn: string;
  };
  swatches: Array<{ color: string; title: string; label: string }>;
  story: {
    heroCaption: string;
    lead1: string;
    saveSeatPrefix: string;
    rsvpFolioLink: string;
    beforeDate: string;
    giftRegistryLink: string;
    orText: string;
    addCalendarLink: string;
    para1: string;
    para2: string;
    timeline1Date: string;
    timeline1Title: string;
    timeline1Body: string;
    timeline2Date: string;
    timeline2Title: string;
    timeline2Body: string;
    timeline3Date: string;
    timeline3Title: string;
    timeline3Body: string;
    weekendBridgeBefore: string;
    weekendTimetableLink: string;
    stayTravelLink: string;
    weekendBridgeAfter: string;
    act1Eyebrow: string;
    act1Quote: string;
    seq1: string;
    seq2: string;
    seq3: string;
    seq4: string;
    seq5: string;
    pergolaCaption: string;
    loggiaCaption: string;
    loggiaPara1: string;
    loggiaPara2: string;
    satNoteLabel: string;
    satNoteBody: string;
    acousticsLabel: string;
    acousticsBody: string;
    orangerieCaption: string;
    coordsLine: string;
    travelLead: string;
    aperitivoCaption: string;
    friLabel: string;
    friBody: string;
    attireLabel: string;
    attireBody: string;
    stayPara: string;
    codeNoteBefore: string;
    codeNoteMid: string;
    codeNoteAfter: string;
    unpluggedNote: string;
    pullQuote: string;
    pullSig: string;
    weatherPara1: string;
    weatherPara2: string;
    closingThanks: string;
    folioVLabel: string;
    exploreRegistryBtn: string;
    signGuestbookBtn: string;
    footerEyebrow: string;
    footerHeadline: string;
    footerNoteBefore: string;
    footerColWeekend: string;
    footerFriRow: string;
    footerSatRow: string;
    footerSunRow: string;
    footerColTravel: string;
    footerAirportsRow: string;
    footerShuttlesRow: string;
    footerHotelCodeRow: string;
    footerConciergeRow: string;
    footerColExplore: string;
    footerBackTop: string;
  };
  about: {
    subtitle: string;
    body: string;
    linkRsvp: string;
    linkWeekend: string;
    linkVilla: string;
    linkRegistry: string;
    linkCatering: string;
    closeBtn: string;
  };
  rsvp: {
    eyebrow: string;
    title: string;
    subtitle: string;
    guestNameLabel: string;
    guestNamePlaceholder: string;
    emailLabel: string;
    emailPlaceholder: string;
    attendanceLabel: string;
    acceptBtn: string;
    declineBtn: string;
    partySizeLabel: string;
    partyOptions: Record<string, string>;
    menuLabel: string;
    dietaryLabel: string;
    dietaryHelper: string;
    eventsLabel: string;
    travelTitle: string;
    travelOptionalBadge: string;
    travelDesc: string;
    arrivalDateLabel: string;
    arrivalTimeLabel: string;
    arrivalHubLabel: string;
    arrivalHubPlaceholder: string;
    flightLabel: string;
    flightPlaceholder: string;
    hotelLabel: string;
    hotelPlaceholder: string;
    shuttleCheckbox: string;
    notesLabel: string;
    notesPlaceholder: string;
    submitBtn: string;
    saveSyncBtn: string;
    syncingBtn: string;
    footerHint: string;
    passEyebrow: string;
    passConfirmedTitle: string;
    passDeclinedTitle: string;
    passCodeLabel: string;
    passGuestLabel: string;
    passPartyLabel: string;
    passMenuLabel: string;
    passDietaryLabel: string;
    passNoDietary: string;
    passEventsLabel: string;
    passTravelLabel: string;
    passFlipBtn: string;
    passFlipBackBtn: string;
    passQrCaption: string;
    passQrBackTitle: string;
    passQrBackSub: string;
    passEditBtn: string;
    passCalendarBtn: string;
    passCateringBtn: string;
    passSyncedToast: string;
    passSavedLocalToast: string;
    validationName: string;
    validationEmail: string;
    validationChoice: string;
  };
  dietaryLabels: Record<DietaryTag, string>;
  catering: {
    eyebrow: string;
    title: string;
    subtitle: string;
    statConfirmed: string;
    statSpecialDiets: string;
    statShuttles: string;
    statCheckedIn: string;
    filterAll: string;
    filterSpecial: string;
    attendanceAll: string;
    attendanceAccept: string;
    attendanceDecline: string;
    searchPlaceholder: string;
    exportCsvBtn: string;
    addRsvpBtn: string;
    emptyState: string;
    badgeAccepted: string;
    badgeDeclined: string;
    badgeCheckedIn: string;
    badgePendingArrival: string;
    toggleCheckIn: string;
    undoCheckIn: string;
    guestsUnit: string;
    standardMenuBadge: string;
    shuttleNeeded: string;
    passLabel: string;
  };
  registry: {
    eyebrow: string;
    title: string;
    subtitle: string;
    statTotal: string;
    statAvailable: string;
    statReserved: string;
    filterAll: string;
    categories: Record<string, string>;
    badgeReserved: string;
    badgeAvailable: string;
    reservedByPrefix: string;
    releaseBtn: string;
    reserveBtn: string;
    cancelBtn: string;
    confirmReserveBtn: string;
    yourNameLabel: string;
    yourNamePlaceholder: string;
    noteLabel: string;
    notePlaceholder: string;
    emptyCategory: string;
    syncingText: string;
  };
  guestbook: {
    eyebrow: string;
    title: string;
    subtitle: string;
    notesCountSuffix: string;
    nameLabel: string;
    namePlaceholder: string;
    relationLabel: string;
    relations: string[];
    sealLabel: string;
    messageLabel: string;
    messagePlaceholder: string;
    submitBtn: string;
    storageNote: string;
    removeBtn: string;
    signedToast: string;
    sealLabels: Record<'olive' | 'lemon' | 'rings', string>;
  };
}

const TRANSLATIONS: Record<Language, Translations> = {
  ar: {
    lang: 'ar',
    dir: 'rtl',
    switchLangLabel: 'English',
    switchLangAria: 'التبديل إلى اللغة الإنجليزية',
    brandTitle: 'أروى و زيد',
    coupleFull: 'أروى الأهدل وزيد المتوكل',
    coupleLine1: 'أروى',
    coupleLine2: 'الأهدل',
    coupleAmp: 'و',
    coupleLine3: 'زيد',
    coupleLine4: 'المتوكل',
    introLines: 'بكل مودة وسرور وبمباركة عائلتيهما|يتشرفان بدعوتكم لحضور|حفل زفافهما السعيد في صنعاء',
    introDateLine1: 'السبت، ١٨ سبتمبر ٢٠٢٧',
    introDateLine2: 'الساعة الرابعة والنصف عصراً',
    introVenue: 'قصر بستان السعادة التراثي',
    introVenueSub: 'حي حدة العريق · صنعاء، اليمن',
    introReception: 'تلي عقد القران الزفّة الصنعانية ووليمة العرس الكبرى',
    introHint: 'مرّر للأسفل أو انقر لفتح الدعوة ↓',
    nav: {
      invitation: '١. الدعوة',
      preWedding: 'ألبوم التراث',
      weekend: 'برنامج الفرح',
      villaStay: 'القصر والإقامة',
      registry: 'قائمة الهدايا',
      cateringList: 'الضيوف والضيافة',
      guestbook: 'سجل التهاني',
      rsvp: 'تأكيد الحضور',
      menu: 'القائمة',
    },
    countdown: {
      days: 'يوم',
      hrs: 'ساعة',
      min: 'دقيقة',
    },
    mosaic: {
      all: 'جميع اللقطات (٩)',
      sanaa: 'صنعاء والقصر',
      story: 'حكايتنا وحراز',
      details: 'القشر والبخور والتفاصيل',
    },
    schedule: {
      stripHint: 'دليل الضيوف وبرنامج أيام الفرح الثلاثة · انقر على أي بطاقة لعرض التفاصيل الكاملة',
      downloadIcs: 'تحميل التقويم (.ICS)',
      openRsvp: 'فتح بطاقة تأكيد الحضور',
      readDossier: 'قراءة التفاصيل',
      browseRegistry: 'تصفح قائمة الهدايا',
      rsvpForEvent: 'تأكيد الحضور لهذه الأمسية',
      respondRsvp: 'تأكيد الحضور الآن',
      addCalendar: 'إضافة الموعد للتقويم (.ICS)',
      exportIcs: 'تصدير للتقويم (.ICS)',
      copyCode: 'نسخ الرمز:',
      copiedCode: 'تم النسخ:',
      closeBtn: 'إغلاق ×',
    },
    swatches: [
      {
        color: '#F3ECE0',
        title: 'جص صنعاني كريمي',
        label: 'كريمي جصّي صنعاني — ثوب صنعاني أو حرير عاجي دافئ',
      },
      {
        color: '#8FA392',
        title: 'ميرمية ورق البن الحرازي',
        label: 'ميرمية حراز — كتان أو حرير ناعم بدرجة ورق البن الأخضر',
      },
      {
        color: '#4B6150',
        title: 'زمردي سبئي',
        label: 'أخضر سبئي داكن — تطريز مسائي أو شال كشميري أنيق',
      },
      {
        color: '#263029',
        title: 'بازلت صنعاء الفحمي',
        label: 'بازلت صنعاني — بذلة مسائية كلاسيكية أو معوز حضرمي فاخر',
      },
    ],
    story: {
      heroCaption: 'فناء قصر بستان السعادة والقمرية الصنعانية · حي حدة، صنعاء',
      lead1:
        'تتشرف عائلتا آل الأهدل وآل المتوكل بدعوتكم لمشاركة أروى وزيد فرحة زفافهما من الجمعة ١٧ سبتمبر حتى الأحد ١٩ سبتمبر ٢٠٢٧ في قصر بستان السعادة بحي حدة العريق في صنعاء. نجمع أحباءنا القادمين من صنعاء وعدن وحضرموت وتعز والمهجر لثلاثة أيام عامرة بالعود الصنعاني والبخور العدني وموائد الكرم اليماني',
      saveSeatPrefix: 'تأكيد المقعد.',
      rsvpFolioLink: 'بطاقة تأكيد الحضور',
      beforeDate: 'قبل ١ أغسطس ٢٠٢٧، أو تصفحوا',
      giftRegistryLink: 'قائمة الهدايا',
      orText: 'أو',
      addCalendarLink: 'إضافة الموعد للتقويم (.ics)',
      para1:
        'ما بدأ بلقاء عابر في معرض للخط العربي والعمارة الصنعانية بسوق السمسرة قرب باب اليمن، نما عبر رحلات العائلة بين مدرجات البن في جبال حراز ونسيم عدن الدافئ، وأمسيات القشر الحرازي التي جمعت القلوب.',
      para2:
        'حلمنا بعرس يشبه دفء بيوتنا اليمانية العتيقة؛ حيث تفوح رائحة الفلّ والبخور العدني بين أقواس الحجر البازلتي، وتجتمع العائلتان والأصدقاء حول موائد الكتان الكريمي وأغصان الميرمية تحت ضوء القمرية والفوانيس.',
      timeline1Date: 'أكتوبر ٢٠٢٠',
      timeline1Title: 'لقاء باب اليمن وسوق السمسرة، صنعاء القديمة',
      timeline1Body:
        'في معرض لترميم القمرية الصنعانية والخط العربي بقلب صنعاء القديمة، تحوّل حديث عن جمال الجص والبازلت إلى فنجان قشر بالهيل وبداية حكاية لا تنتهي.',
      timeline2Date: 'أبريل ٢٠٢٣',
      timeline2Title: 'مدرجات البن فوق السحاب في جبال حراز',
      timeline2Body:
        'قضينا ربيعاً ساحراً بين مزارع البن العائلية في مناخة وحراز، نراقب غروب الشمس فوق القرى الحجرية العتيقة ونتبادل الأحلام حول بيتنا المشترك.',
      timeline3Date: 'سبتمبر ٢٠٢٦',
      timeline3Title: 'قراءة الفاتحة ومباركة الأهل بين صنعاء وعدن',
      timeline3Body:
        'بمباركة الأهل من صنعاء وعدن وحضرموت، اجتمعنا على الفلّ والعسل السِّدري وقراءة الفاتحة، واتفقنا على أن نجمع كل من نحب في قصر بستان السعادة في سبتمبر ٢٠٢٧.',
      weekendBridgeBefore:
        'على مدار ثلاثة أيام — من ليلة الحنّاء والسمرة الصنعانية مساء الجمعة، إلى عقد القران والزفّة ووليمة العرس يوم السبت، وصباحية العسل السِّدري يوم الأحد — يفتح قصر بستان السعادة أبوابه حصرياً لضيوفنا. تصفحوا',
      weekendTimetableLink: 'برنامج أيام الفرح',
      stayTravelLink: 'دليل القصر والإقامة والسفر',
      weekendBridgeAfter: 'في أي وقت.',
      act1Eyebrow: 'الفصل الأول · عقد القران والزفّة الصنعانية',
      act1Quote: '«عندما يلامس نور الغروب زجاج القمرية وتصدح أنغام العود والبرعة في فناء حدة.»',
      seq1: 'وصول مواكب الضيوف من فنادق حدة وموفنبيك وتاج سبأ',
      seq2: 'استقبال البرعة التراثية وضيافة القشر الحرازي بالهيل والتمر والبخور العدني',
      seq3: 'مراسم عقد القران المبارك في القاعة الرئيسية (يرجى احترام خصوصية التصوير)',
      seq4: 'الزفّة الصنعانية الأصيلة على أنغام المزمار والدفوف والتقاط الصور التذكارية',
      seq5: 'وليمة العرس الكبرى (الزربيان العدني والمندي البلدي والشفوت وبنت الصحن)',
      pergolaCaption: 'مدرجات البن في جبال حراز · إلهام لوحة الميرمية والحجر الدافئ',
      loggiaCaption: 'الفناء البازلتي والقمرية الصنعانية · قصر بستان السعادة، حدة',
      loggiaPara1:
        'عند الرابعة والنصف عصراً، يمتلئ الفناء البازلتي بعبق البخور العدني وأكاليل الفلّ الأبيض بينما يستقبل الأهل الضيوف بالترحاب الصنعاني الدافئ.',
      loggiaPara2:
        'عقب عقد القران والزفّة، تُضاء الفوانيس النحاسية وتُفتح موائد العرس المزينة بالكتان الكريمي وأغصان الميرمية لتذوق أطيب ما في المطبخ اليماني الأصيل.',
      satNoteLabel: 'السبت ١٦:٣٠',
      satNoteBody:
        'تبدأ المراسم بعقد القران المبارك تليها الزفّة الصنعانية ثم مأدبة العشاء الكبرى في الفناء المضيء بالقمرية.',
      acousticsLabel: 'الألحان والعود',
      acousticsBody:
        'ترافق فرقة الغناء الصنعاني والعود والقنبوس أمسية الفرح بأعذب الألحان التراثية والدان الحضرمي.',
      orangerieCaption: 'مائدة وليمة العرس على ضوء الشموع والفوانيس · الساعة ١٩:٣٠',
      coordsLine: '15°18′42″N 44°11′15″E · على ارتفاع ٢٢٥٠م في حدة، صنعاء',
      travelLead:
        'سواء كان قدومكم عبر مطار صنعاء الدولي (SAH) أو مطار عدن (ADE) أو سيئون (GXF) أو براً من تعز وإب، خصصنا مواكب استقبال مريحة تربط المطار والفنادق بقصر بستان السعادة.',
      aperitivoCaption: 'ليلة الحنّاء والسمرة التراثية · القشر الحرازي وبنت الصحن بالعسل السِّدري',
      friLabel: 'الجمعة ١٨:٣٠',
      friBody:
        'نستهل الفرح بليلة الحنّاء والسمرة الصنعانية مع قهوة القشر بالزنجبيل والقرفة، وبنت الصحن الدافئة بعسل السِّدر الدوعني، وعزف العود الهادئ.',
      attireLabel: 'اللباس التراثي',
      attireBody:
        'نعتز بالثوب الصنعاني والجنبية والمعوز الحضرمي والستارة والقميص المطرز، أو الأزياء المسائية الأنيقة بدرجات الكريمي والميرمية والبازلت.',
      stayPara:
        'حضوركم ومشاركتنا الفرح هما أجمل هدية. رتبنا حجوزات مفضلة في أجنحة دار السعادة بحدة وفندق موفنبيك صنعاء وفندق تاج سبأ مع مواصلات مجانية؛ يرجى مشاركة موعد رحلتكم وفندقكم في بطاقة التأكيد أدناه.',
      codeNoteBefore: 'استخدموا رمز الحجز',
      codeNoteMid: 'قبل ٢٠ يوليو ٢٠٢٧، أو انسخوه في صفحة',
      codeNoteAfter: 'أو تصفحوا',
      unpluggedNote:
        'حرصاً على خصوصية العائلات وجمال لحظة عقد القران وقاعة السيدات، نرجو بلطف إبقاء الهواتف جانباً خلال المراسم الرسمية.',
      pullQuote: '«بيتٌ عامر بالمحبة، وفنجان قشرٍ بالهيل، وأحبةٌ اجتمعوا من كل أرجاء اليمن.»',
      pullSig: '— أروى و زيد',
      weatherPara1:
        'تتميز صنعاء في منتصف سبتمبر بأجواء جبلية لطيفة نهاراً (٢٤°م) ونسيم ليلي بارد ومنعش (١٣°م)، لذا يُنصح بإحضار شال كشميري دافئ لأمسيات الفناء.',
      weatherPara2:
        'إن تغيّر موعد رحلتكم أو الفندق أو أي ملاحظات غذائية لاحقاً، يمكنكم تحديث بياناتكم في بطاقة EventLedger في أي وقت.',
      closingThanks:
        'شكراً لقلوبكم الغالية التي قطعت المسافات من صنعاء وعدن وحضرموت وتعز وإب وبلاد المهجر لتشاركنا هذه الفرحة. نتشوق لاستقبالكم بالفلّ والبخور مساء الجمعة.',
      folioVLabel: 'الفصل الخامس:',
      exploreRegistryBtn: 'تصفح قائمة الهدايا التراثية',
      signGuestbookBtn: 'التوقيع في سجل التهاني',
      footerEyebrow: 'حياكم الله في قصر بستان السعادة · ١٧–١٩ سبتمبر ٢٠٢٧',
      footerHeadline: 'أهلاً وسهلاً بكم بين الفلّ والبخور العدني، في ليلة من ليالي صنعاء العامرة.',
      footerNoteBefore:
        'من أروقة باب اليمن إلى مدرجات جبال حراز وقصر حدة — ممتنون لحضوركم ومباركتكم لأجمل أيام حياتنا. بكل الود،',
      footerColWeekend: 'برنامج الفرح',
      footerFriRow: 'الجمعة ١٨:٣٠ · ليلة الحنّاء والسمرة الصنعانية',
      footerSatRow: 'السبت ١٦:٣٠ · عقد القران والزفّة والوليمة',
      footerSunRow: 'الأحد ١٠:٣٠ · صباحية العسل السِّدري والبن',
      footerColTravel: 'السفر والاستقبال',
      footerAirportsRow: 'المطارات: مطار صنعاء (SAH) · عدن (ADE) · سيئون (GXF)',
      footerShuttlesRow: 'مواكب الاستقبال: الجمعة ١١:٣٠ و١٤:٠٠ و١٦:٣٠',
      footerHotelCodeRow: 'رمز الفنادق: ARWAZAID27 (قبل ٢٠ يوليو)',
      footerConciergeRow: 'تنسيق الضيوف: concierge@arwaandzaid.example',
      footerColExplore: 'روابط سريعة',
      footerBackTop: 'العودة للأعلى ↑',
    },
    about: {
      subtitle: 'حدة، صنعاء، اليمن · ١٧–١٩ سبتمبر ٢٠٢٧',
      body: 'بعد أعوام جمعت بين عبق صنعاء القديمة ونسيم عدن ومدرجات جبال حراز، نجمع أهلنا وأحباءنا في قصر بستان السعادة لبدء حياتنا الزوجية ببركة الله ودعواتكم.',
      linkRsvp: 'تأكيد الحضور قبل ١ أغسطس',
      linkWeekend: 'جدول أيام الفرح الثلاثة',
      linkVilla: 'القصر والفنادق والأزياء التراثية',
      linkRegistry: 'قائمة الهدايا اليمانية المختارة',
      linkCatering: 'سجل الضيوف والمتطلبات الغذائية',
      closeBtn: '[ إغلاق · Esc ]',
    },
    rsvp: {
      eyebrow: 'بطاقة الرد والتنسيق · EventLedger',
      title: 'تأكيد الحضور وتنسيق السفر',
      subtitle:
        'يرجى تأكيد حضوركم قبل ١ أغسطس ٢٠٢٧، ومشاركة تفضيلات المائدة اليمانية وموعد وصول رحلتكم أو الفندق لنرتّب استقبالكم وضيافتكم على أكمل وجه.',
      guestNameLabel: 'الاسم الكامل للضيف / العائلة *',
      guestNamePlaceholder: 'مثال: طارق ومنى باوزير',
      emailLabel: 'البريد الإلكتروني (لإرسال بطاقة الدعوة) *',
      emailPlaceholder: 'guest@example.com',
      attendanceLabel: 'حالة الحضور *',
      acceptBtn: 'نحضر بكل سرور ومباركة',
      declineBtn: 'نعتذر مع أطيب التبريكات',
      partySizeLabel: 'عدد الحضور',
      partyOptions: {
        '1': 'ضيف واحد (١)',
        '2': 'ضيفان (٢)',
        '3+': 'عائلة (٣ أو أكثر)',
      },
      menuLabel: 'اختيار المائدة الاحتفالية (السبت)',
      dietaryLabel: 'المتطلبات الغذائية والحساسية (لفريق الضيافة والمطبخ)',
      dietaryHelper: 'اختر جميع الخيارات المناسبة ليقوم فريق الضيافة بإعداد أطباق مخصصة لك.',
      eventsLabel: 'الفعاليات التي ستحضرونها',
      travelTitle: 'تنسيق السفر والاستقبال (اختياري)',
      travelOptionalBadge: 'يساعدنا في ترتيب مواكب المطار والاستقبال',
      travelDesc:
        'شارك موعد وصول رحلتك (طيران اليمنية وغيرها) ومقر الإقامة في صنعاء لنرتّب توصيلك إلى قصر بستان السعادة.',
      arrivalDateLabel: 'تاريخ الوصول',
      arrivalTimeLabel: 'وقت الوصول المتوقع',
      arrivalHubLabel: 'المطار أو منفذ القدوم',
      arrivalHubPlaceholder: 'اختر المطار أو المسار…',
      flightLabel: 'رقم الرحلة (اختياري)',
      flightPlaceholder: 'مثال: IY 601 أو IY 618',
      hotelLabel: 'الفندق أو مقر الإقامة في صنعاء',
      hotelPlaceholder: 'اختر الفندق أو الإقامة…',
      shuttleCheckbox: 'نعم، نرغب بموكب استقبال مجاني من المطار / الفندق إلى القصر',
      notesLabel: 'ملاحظات المطبخ أو طلب أغنية صنعانية / حضرمية',
      notesPlaceholder: 'مثال: حساسية من المكسرات، أو نرغب بسماع «يا منيتي» على العود…',
      submitBtn: 'إصدار بطاقة الحضور المختومة',
      saveSyncBtn: 'تحديث البطاقة والمزامنة مع EventLedger',
      syncingBtn: 'جاري إصدار البطاقة والمزامنة مع EventLedger…',
      footerHint: 'مرتبط مباشرة بمنصة EventLedger (events-ye.services) مع حفظ فوري لبياناتك.',
      passEyebrow: 'بطاقة ضيف مختومة · EventLedger',
      passConfirmedTitle: 'بكل سرور، تم تأكيد حضوركم',
      passDeclinedTitle: 'وصلت مباركتكم الكريمة',
      passCodeLabel: 'رمز البطاقة',
      passGuestLabel: 'الضيف الكريم',
      passPartyLabel: 'عدد الحضور',
      passMenuLabel: 'المائدة المختارة',
      passDietaryLabel: 'المتطلبات الغذائية',
      passNoDietary: 'المائدة القياسية (حلال)',
      passEventsLabel: 'الفعاليات المؤكدة',
      passTravelLabel: 'تفاصيل السفر والاستقبال',
      passFlipBtn: 'اقلب البطاقة لعرض رمز الدخول QR ↻',
      passFlipBackBtn: 'العودة إلى تفاصيل البطاقة ↺',
      passQrCaption: 'أبرز هذا الرمز عند بوابة قصر بستان السعادة للترحيب الفوري عبر EventLedger',
      passQrBackTitle: 'بطاقة العبور الرقمية · EventLedger',
      passQrBackSub: 'قصر بستان السعادة التراثي · حدة، صنعاء · ١٨ سبتمبر ٢٠٢٧',
      passEditBtn: 'تعديل البيانات أو السفر',
      passCalendarBtn: 'إضافة للتقويم (.ICS)',
      passCateringBtn: 'عرض سجل الضيوف والضيافة',
      passSyncedToast: 'تم إصدار البطاقة ومزامنتها مباشرة مع EventLedger.',
      passSavedLocalToast: 'تم إصدار بطاقة الحضور وحفظها بنجاح في سجل الضيوف.',
      validationName: 'يرجى إدخال اسم الضيف أو العائلة.',
      validationEmail: 'يرجى إدخال بريد إلكتروني صحيح.',
      validationChoice: 'يرجى اختيار حالة الحضور (قبول أو اعتذار).',
    },
    dietaryLabels: {
      halal: 'حلال',
      vegetarian: 'نباتي',
      vegan: 'نباتي صرف',
      'gluten-free': 'خالٍ من الغلوتين',
      'nut-allergy': 'حساسية مكسرات',
      'dairy-free': 'خالٍ من الألبان',
    },
    catering: {
      eyebrow: 'الفصل السادس · إدارة الضيافة والمطبخ · EventLedger',
      title: 'سجل الضيوف والمتطلبات الغذائية',
      subtitle:
        'نظرة شاملة لفريق الضيافة والمطبخ اليماني لتصفية الضيوف حسب الحساسية الغذائية والحميات الخاصة، ومتابعة مواكب الاستقبال وتسجيل الدخول عبر EventLedger.',
      statConfirmed: 'إجمالي الحضور المؤكد',
      statSpecialDiets: 'طلبات غذائية خاصة',
      statShuttles: 'مقاعد مواكب الاستقبال',
      statCheckedIn: 'تم الترحيب عند البوابة',
      filterAll: 'الكل',
      filterSpecial: 'ذوو المتطلبات الخاصة',
      attendanceAll: 'جميع الردود',
      attendanceAccept: 'المؤكدون فقط',
      attendanceDecline: 'المعتذرون',
      searchPlaceholder: 'ابحث باسم الضيف، رمز البطاقة، الفندق، أو الملاحظة الغذائية…',
      exportCsvBtn: 'تصدير كشف المطبخ (CSV)',
      addRsvpBtn: '+ تسجيل ضيف جديد',
      emptyState: 'لا يوجد ضيوف يطابقون معايير التصفية الحالية.',
      badgeAccepted: 'حاضر',
      badgeDeclined: 'معتذر',
      badgeCheckedIn: 'تم الدخول ✓',
      badgePendingArrival: 'بانتظار الوصول',
      toggleCheckIn: 'تسجيل الدخول',
      undoCheckIn: 'إلغاء الدخول',
      guestsUnit: 'أشخاص',
      standardMenuBadge: 'مائدة يمانية قياسية',
      shuttleNeeded: 'موكب استقبال مطلوب',
      passLabel: 'البطاقة',
    },
    registry: {
      eyebrow: 'الفصل الخامس · هدايا البيت الجديد وشهر العسل',
      title: 'قائمة الهدايا اليمانية المختارة',
      subtitle:
        'حضوركم ودعواتكم لنا هما أثمن هدية. ولمن أحب أن يشاركنا هدية تذكارية، اخترنا قطعاً حرفية من صنعاء وصعدة وزبيد وحضرموت ومحطات من شهر عسلنا في سقطرى.',
      statTotal: 'إجمالي الهدايا',
      statAvailable: 'متاحة للحجز',
      statReserved: 'محجوزة',
      filterAll: 'الكل',
      categories: {
        Tableware: 'الضيافة والمائدة',
        Kitchen: 'المطبخ اليماني والبن',
        'Linen & Home': 'المنسوجات والبيت',
        Honeymoon: 'شهر العسل في سقطرى',
      },
      badgeReserved: 'تم الحجز',
      badgeAvailable: 'متاحة',
      reservedByPrefix: 'محجوزة بواسطة',
      releaseBtn: 'إلغاء الحجز',
      reserveBtn: 'حجز هذه الهدية',
      cancelBtn: 'إلغاء',
      confirmReserveBtn: 'تأكيد الحجز',
      yourNameLabel: 'الاسم *',
      yourNamePlaceholder: 'مثال: طارق ومنى باوزير',
      noteLabel: 'رسالة تهنئة قصيرة (اختياري)',
      notePlaceholder: 'بارك الله لكما وبارك عليكما…',
      emptyCategory: 'لا توجد هدايا ضمن هذه الفئة حالياً.',
      syncingText: 'جاري حفظ الحجز…',
    },
    guestbook: {
      eyebrow: 'سجل التهاني والمباركات الرقمي',
      title: 'اتركوا دعوة ومباركة لأروى وزيد',
      subtitle:
        'اكتبوا لنا دعوة صادقة، تهنئة من القلب، أو ذكرى جميلة لنحتفظ بها دائماً وتُحفظ مباشرة في هذا المتصفح ومنصة EventLedger.',
      notesCountSuffix: 'مباركة محفوظة',
      nameLabel: 'الاسم *',
      namePlaceholder: 'مثال: خالد ورنا المقطري',
      relationLabel: 'صلة القرابة أو المدينة',
      relations: [
        'أهل العروس (آل الأهدل)',
        'أهل العريس (آل المتوكل)',
        'أصدقاء صنعاء وعدن',
        'أصدقاء حضرموت وتعز وإب',
        'أصدقاء المهجر',
        'ضيف كريم',
      ],
      sealLabel: 'اختر ختماً يمانياً',
      messageLabel: 'التهنئة والمباركة *',
      messagePlaceholder: 'بارك الله لكما وبارك عليكما وجمع بينكما في خير…',
      submitBtn: 'التوقيع في سجل التهاني',
      storageNote: 'تُحفظ التهاني فوراً في المتصفح وتُزامن مع EventLedger عند التفعيل.',
      removeBtn: 'حذف',
      signedToast: 'شكراً جزيلاً — تمت إضافة مباركتكم إلى سجل التهاني.',
      sealLabels: {
        olive: 'غصن البن الحرازي',
        lemon: 'فلّ وبخور عدني',
        rings: 'خاتما الزفاف',
      },
    },
  },
  en: {
    lang: 'en',
    dir: 'ltr',
    switchLangLabel: 'العربية',
    switchLangAria: 'Switch language to Arabic',
    brandTitle: 'Arwa & Zaid',
    coupleFull: 'Arwa Al-Ahdal & Zaid Al-Mutawakkil',
    coupleLine1: 'ARWA',
    coupleLine2: 'AL-AHDAL',
    coupleAmp: 'and',
    coupleLine3: 'ZAID',
    coupleLine4: 'AL-MUTAWAKKIL',
    introLines: 'Together with their families|joyfully invite you to celebrate|their Yemeni wedding in Sana’a',
    introDateLine1: 'Saturday, September 18, 2027',
    introDateLine2: 'at four thirty in the afternoon',
    introVenue: "Qasr Bustan Al-Sa'ada Heritage Courtyard",
    introVenueSub: "Hadda Old Quarter · Sana'a, Yemen",
    introReception: "Sana'ani Zaffa & Grand Courtyard Banquet to follow",
    introHint: 'Scroll or click to open invitation ↓',
    nav: {
      invitation: 'I. Invitation',
      preWedding: 'Heritage Roll',
      weekend: 'Celebration',
      villaStay: 'Palace & Stay',
      registry: 'Gift Registry',
      cateringList: 'Guests & Catering',
      guestbook: 'Guestbook',
      rsvp: 'RSVP',
      menu: 'Menu',
    },
    countdown: {
      days: 'Days',
      hrs: 'Hrs',
      min: 'Min',
    },
    mosaic: {
      all: 'All Frames (9)',
      sanaa: "Sana'a & Courtyard",
      story: 'Our Story & Haraz',
      details: 'Qishr, Bakhoor & Craft',
    },
    schedule: {
      stripHint: 'Three-Day Yemeni Wedding Program & Guest Index · Click any card for full directions',
      downloadIcs: 'Download Celebration .ICS',
      openRsvp: 'Open RSVP Pass',
      readDossier: 'Read Dossier',
      browseRegistry: 'Browse Gift Registry',
      rsvpForEvent: 'RSVP for this Gathering',
      respondRsvp: 'Respond via RSVP',
      addCalendar: 'Add to Calendar (.ICS)',
      exportIcs: 'Export .ICS',
      copyCode: 'Copy Code:',
      copiedCode: 'Copied:',
      closeBtn: 'Close ×',
    },
    swatches: [
      {
        color: '#F3ECE0',
        title: "Sana'ani Gypsum Cream",
        label: "Sana'ani Gypsum Cream — Ivory silk, linen, or traditional thobe",
      },
      {
        color: '#8FA392',
        title: 'Haraz Coffee-Leaf Sage',
        label: 'Haraz Coffee-Leaf Sage — Soft botanical silk kaftan or tailored linen',
      },
      {
        color: '#4B6150',
        title: 'Sheba Moss Green',
        label: 'Sheba Moss Green — Deep sage embroidery or Kashmir shawl',
      },
      {
        color: '#263029',
        title: "Old Sana'a Basalt",
        label: "Old Sana'a Basalt — Formal evening suit or ceremonial Ma'awis",
      },
    ],
    story: {
      heroCaption: "Qasr Bustan Al-Sa'ada Courtyard & Qamarīyah · Hadda, Sana'a",
      lead1:
        "The Al-Ahdal and Al-Mutawakkil families joyfully invite you to celebrate the marriage of Arwa and Zaid from Friday, September 17 through Sunday, September 19, 2027 at Qasr Bustan Al-Sa'ada in Hadda, Sana'a. We gather family and friends arriving from Sana'a, Aden, Hadramaut, Taiz, and abroad for three radiant days of Sana'ani oud, fragrant Bakhoor Adani, and traditional Yemeni hospitality",
      saveSeatPrefix: 'Save your seat.',
      rsvpFolioLink: 'Complete your RSVP folio',
      beforeDate: 'before August 1, 2027, explore our',
      giftRegistryLink: 'Gift Registry',
      orText: 'or',
      addCalendarLink: 'add the date to your calendar (.ics)',
      para1:
        "What began over a shared admiration for stained-glass qamarīyah craftsmanship and Arabic calligraphy at Samsarah Gallery near Bab Al-Yaman grew across mountain drives through Haraz coffee terraces, seaside visits in Aden, and endless evenings of spiced qishr.",
      para2:
        "We dreamed of a wedding grounded in the warmth of Yemeni heritage: basalt arches scented with Arabian jasmine and Adani bakhoor, long cream linen tables dressed in Haraz sage, and music carrying beneath lantern-lit arches.",
      timeline1Date: 'Oct 2020',
      timeline1Title: "Bab Al-Yaman & Samsarah Gallery, Old Sana'a",
      timeline1Body:
        "A chance conversation at an architectural restoration exhibition in Old Sana'a turned into four hours over cardamom-spiced qishr and a walk past sunset-lit gypsum facades.",
      timeline2Date: 'Apr 2023',
      timeline2Title: 'Coffee Terraces Above the Clouds in Haraz',
      timeline2Body:
        'Visiting family terraced coffee farms in Manakhah and Haraz, watching golden mist drift across ancient stone cliffside villages as we planned our shared home.',
      timeline3Date: 'Sept 2026',
      timeline3Title: "Fatiha Blessing Between Sana'a & Aden",
      timeline3Body:
        "With both families gathered over jasmine garlands and Wadi Do'an Sidr honey, we shared our engagement Fatiha and chose Qasr Bustan Al-Sa'ada for September 2027.",
      weekendBridgeBefore:
        "Across three days — from Friday evening's Laylat Al-Hinna & Samrah to Saturday's Aqd Al-Qiran, Zaffa & Grand Banquet and Sunday's Sidr Honey Sabahiya — Qasr Bustan Al-Sa'ada is reserved exclusively for our guests. Explore our",
      weekendTimetableLink: 'Three-Day Celebration Program',
      stayTravelLink: 'Palace, Stay & Travel Guide',
      weekendBridgeAfter: 'at any time.',
      act1Eyebrow: "Act I · Aqd Al-Qiran & Sana'ani Zaffa",
      act1Quote: '“When late-afternoon highland light glows through stained-glass qamarīyah arches.”',
      seq1: "Private guest convoys depart Dar Al-Sa'ada, Mövenpick & Taj Sheba",
      seq2: "Heritage Bar'ah welcome, Harazi qishr with cardamom, dates & Bakhoor Adani",
      seq3: 'Aqd Al-Qiran blessing ceremony in the Heritage Hall (unplugged privacy)',
      seq4: "Traditional Sana'ani Zaffa procession with drums and courtyard portraits",
      seq5: 'Grand Yemeni Banquet (Adani Zurbiyan, Lamb Mandi, Shafout & Bint Al-Sahn)',
      pergolaCaption: 'Haraz Mountain Coffee Terraces · Inspiration for our sage & stone palette',
      loggiaCaption: "Basalt Courtyard & Stained-Glass Qamarīyah · Qasr Bustan Al-Sa'ada, Hadda",
      loggiaPara1:
        'At half past four, the scent of Bakhoor Adani and fresh white Arabian jasmine fills the basalt courtyard as families gather with warm highland hospitality.',
      loggiaPara2:
        'Following the Aqd blessing and celebratory Zaffa, brass lanterns illuminate cream linen banquet tables laid with the finest dishes of Sana’a and Aden.',
      satNoteLabel: 'SAT 16:30',
      satNoteBody:
        "We begin with the Aqd Al-Qiran blessing before the traditional Sana'ani Zaffa leads guests into the lantern-lit courtyard banquet.",
      acousticsLabel: 'OUD & SAMRAH',
      acousticsBody:
        "Master Sana'ani oud, qambus, and copper-plate percussionists perform classical Yemeni melodies and Hadrami Dan throughout the evening.",
      orangerieCaption: 'Candlelit Heritage Courtyard Banquet · 19:30',
      coordsLine: "15°18′42″N 44°11′15″E · 2,250m elevation in Hadda, Sana'a",
      travelLead:
        "Whether arriving via Sana'a International Airport (SAH), Aden (ADE), Seiyun (GXF), or overland from Taiz and Ibb, our private hospitality convoys connect arriving guests directly to Hadda.",
      aperitivoCaption: 'Laylat Al-Hinna & Samrah · Spiced Harazi Qishr & Sidr Honey Bint Al-Sahn',
      friLabel: 'FRI 18:30',
      friBody:
        "We open the celebrations with Laylat Al-Hinna and traditional Samrah: ginger-spiced qishr, freshly baked Bint Al-Sahn drizzled with Wadi Do'an honey, and oud music.",
      attireLabel: 'ATTIRE',
      attireBody:
        "We proudly welcome Yemeni heritage dress — Sana'ani Thobe, Jambiya, Ma'awis, embroidered silk & silver Mushabak — or formal attire in gypsum cream, sage, and basalt.",
      stayPara:
        "Having you travel to celebrate with us is the finest gift. Preferred room blocks are held at Dar Al-Sa'ada Heritage Suites, Mövenpick Sana'a, and Taj Sheba Hotel with complimentary transfers; please share your flight and hotel below.",
      codeNoteBefore: 'Quote block code',
      codeNoteMid: 'before July 20, 2027, copy it on',
      codeNoteAfter: 'or browse our',
      unpluggedNote:
        'To honor family privacy during the Aqd Al-Qiran and ladies’ hall celebrations, we kindly ask that phones remain tucked away during formal rituals.',
      pullQuote: '“A warm basalt courtyard, a cup of cardamom qishr, and loved ones from every corner of Yemen.”',
      pullSig: '— Arwa & Zaid',
      weatherPara1:
        "Mid-September in highland Sana'a offers crisp sunny afternoons (24°C) and cool mountain evenings (13°C). A Kashmir shawl or tailored coat is warmly recommended for courtyard evenings.",
      weatherPara2:
        'If your flight number, hotel, or dietary notes change later, you may revisit your EventLedger RSVP pass at any time to update your details.',
      closingThanks:
        "Thank you for traveling across Yemen and beyond to bless our marriage. We cannot wait to welcome you with Arabian jasmine, bakhoor, and warm qishr on Friday evening.",
      folioVLabel: 'Chapter V:',
      exploreRegistryBtn: 'Browse Heritage Gift Registry',
      signGuestbookBtn: 'Sign the Guestbook',
      footerEyebrow: "Welcome to Qasr Bustan Al-Sa'ada · September 17–19, 2027",
      footerHeadline: 'Bring your blessings, a warm highland shawl, and a heart ready for a Sana’ani celebration.',
      footerNoteBefore:
        "From Old Sana'a's Bab Al-Yaman to the terraces of Haraz and Hadda — thank you for sharing our joy. With all our love,",
      footerColWeekend: 'The Celebration',
      footerFriRow: 'Fri 18:30 · Laylat Al-Hinna & Samrah Night',
      footerSatRow: "Sat 16:30 · Aqd Al-Qiran, Zaffa & Banquet",
      footerSunRow: 'Sun 10:30 · Sidr Honey Sabahiya Morning',
      footerColTravel: 'Travel & Hospitality',
      footerAirportsRow: "Airports: Sana'a (SAH) · Aden (ADE) · Seiyun (GXF)",
      footerShuttlesRow: 'Hospitality Convoys: Fri 11:30, 14:00 & 16:30',
      footerHotelCodeRow: 'Hotel Code: ARWAZAID27 (due July 20)',
      footerConciergeRow: 'Concierge: concierge@arwaandzaid.example',
      footerColExplore: 'Explore',
      footerBackTop: 'Back to Top ↑',
    },
    about: {
      subtitle: "Hadda, Sana'a, Yemen · September 17–19, 2027",
      body: "Rooted in the warmth of Old Sana'a, Aden, and the Haraz highlands, we gather our families and dearest friends at Qasr Bustan Al-Sa'ada to begin our marriage with blessings and song.",
      linkRsvp: 'RSVP by August 1',
      linkWeekend: 'Three-Day Celebration Program',
      linkVilla: 'Palace, Hotel Blocks & Attire',
      linkRegistry: 'Curated Yemeni Gift Registry',
      linkCatering: 'Guest RSVP & Dietary List',
      closeBtn: '[ Close · Esc ]',
    },
    rsvp: {
      eyebrow: 'Response & Travel Folio · EventLedger',
      title: 'RSVP & Travel Coordination',
      subtitle:
        'Kindly respond by August 1, 2027. Share your banquet preferences, dietary needs, and flight arrival or hotel so our family hospitality team can welcome you smoothly.',
      guestNameLabel: 'Guest Full Name(s) *',
      guestNamePlaceholder: 'e.g. Tariq & Mona Bawazir',
      emailLabel: 'Email Address (for Sealed Pass) *',
      emailPlaceholder: 'guest@example.com',
      attendanceLabel: 'Attendance *',
      acceptBtn: 'Joyfully Accepts',
      declineBtn: 'Regretfully Declines',
      partySizeLabel: 'Party Size',
      partyOptions: {
        '1': '1 Guest',
        '2': '2 Guests',
        '3+': 'Family (3+ Guests)',
      },
      menuLabel: 'Saturday Banquet Selection',
      dietaryLabel: 'Dietary Requirements & Allergies (for Catering Team)',
      dietaryHelper: 'Select all that apply so our kitchen prepares your dedicated plates.',
      eventsLabel: 'Gatherings Attending',
      travelTitle: 'Travel Coordination (Optional)',
      travelOptionalBadge: 'Helps plan airport convoys & welcome',
      travelDesc:
        'Share your flight arrival (Yemenia or regional) and hotel in Sana’a so we can arrange seamless transfers to Hadda.',
      arrivalDateLabel: 'Arrival Date',
      arrivalTimeLabel: 'Arrival Time',
      arrivalHubLabel: 'Airport / Arrival Route',
      arrivalHubPlaceholder: 'Select airport or route…',
      flightLabel: 'Flight Number (Optional)',
      flightPlaceholder: 'e.g. IY 601 or IY 618',
      hotelLabel: 'Hotel / Residence in Sana’a',
      hotelPlaceholder: 'Select hotel or residence…',
      shuttleCheckbox: 'Yes, include us on the complimentary hospitality transfer to Qasr Bustan Al-Sa’ada',
      notesLabel: 'Kitchen Notes or Sana’ani / Hadrami Song Request',
      notesPlaceholder: 'e.g. Tree-nut allergy, or play "Ya Munyati" on the oud…',
      submitBtn: 'Generate Sealed RSVP Pass',
      saveSyncBtn: 'Update Pass & Sync to EventLedger',
      syncingBtn: 'Issuing Sealed Pass & Syncing to EventLedger…',
      footerHint: 'Prepared for live EventLedger (events-ye.services) synchronization with local fallback.',
      passEyebrow: 'Sealed Guest Pass · EventLedger',
      passConfirmedTitle: 'Joyfully Confirmed',
      passDeclinedTitle: 'Warmly Received',
      passCodeLabel: 'Pass Code',
      passGuestLabel: 'Guest(s)',
      passPartyLabel: 'Party Size',
      passMenuLabel: 'Banquet Selection',
      passDietaryLabel: 'Dietary Tags',
      passNoDietary: 'Standard Halal Banquet',
      passEventsLabel: 'Gatherings',
      passTravelLabel: 'Travel Coordination',
      passFlipBtn: 'Flip Pass for QR Check-In ↻',
      passFlipBackBtn: 'Flip Back to Details ↺',
      passQrCaption: "Present this code at Qasr Bustan Al-Sa'ada gate for instant EventLedger check-in",
      passQrBackTitle: 'Digital Gate Pass · EventLedger',
      passQrBackSub: "Qasr Bustan Al-Sa'ada · Hadda, Sana'a · Sept 18, 2027",
      passEditBtn: 'Edit RSVP or Travel',
      passCalendarBtn: 'Add to Calendar (.ICS)',
      passCateringBtn: 'View Guests & Catering',
      passSyncedToast: 'Sealed pass generated & synced live to EventLedger.',
      passSavedLocalToast: 'Sealed guest pass generated & saved to the guest roster.',
      validationName: 'Please enter the guest name(s) on your invitation.',
      validationEmail: 'Please enter a valid email address.',
      validationChoice: 'Please select whether you joyfully accept or regretfully decline.',
    },
    dietaryLabels: {
      halal: 'Halal',
      vegetarian: 'Vegetarian',
      vegan: 'Vegan',
      'gluten-free': 'Gluten-Free',
      'nut-allergy': 'Nut Allergy',
      'dairy-free': 'Dairy-Free',
    },
    catering: {
      eyebrow: 'Chapter VI · Catering & EventLedger Operations',
      title: 'Guest RSVP & Dietary Coordination',
      subtitle:
        'Live roster for our Yemeni hospitality and kitchen team to filter allergies and special diets, coordinate airport convoys, and check guests in via EventLedger.',
      statConfirmed: 'Confirmed Guests',
      statSpecialDiets: 'Special Dietary Menus',
      statShuttles: 'Convoy Transfer Seats',
      statCheckedIn: 'Checked In at Gate',
      filterAll: 'All Guests',
      filterSpecial: 'Special Diets Only',
      attendanceAll: 'All Responses',
      attendanceAccept: 'Accepted Only',
      attendanceDecline: 'Declined',
      searchPlaceholder: 'Search guest name, pass code, hotel, or kitchen note…',
      exportCsvBtn: 'Export Catering CSV',
      addRsvpBtn: '+ Add / Update RSVP',
      emptyState: 'No guests match the selected dietary filter or search query.',
      badgeAccepted: 'Accepted',
      badgeDeclined: 'Declined',
      badgeCheckedIn: 'Checked In ✓',
      badgePendingArrival: 'Awaiting Arrival',
      toggleCheckIn: 'Check In',
      undoCheckIn: 'Undo Check-In',
      guestsUnit: 'guests',
      standardMenuBadge: 'Standard Yemeni Banquet',
      shuttleNeeded: 'Convoy Transfer',
      passLabel: 'Pass',
    },
    registry: {
      eyebrow: 'Chapter V · Yemeni Craft & Honeymoon',
      title: 'Curated Heritage Gift Registry',
      subtitle:
        "Your presence and blessings are our greatest gift. For those wishing to share a keepsake, we selected artisanal Yemeni pieces from Sana'a, Sa'ada, Zabid, and Hadramaut plus Socotra honeymoon moments.",
      statTotal: 'Curated Pieces',
      statAvailable: 'Available',
      statReserved: 'Reserved',
      filterAll: 'All',
      categories: {
        Tableware: 'Tableware & Hospitality',
        Kitchen: 'Yemeni Kitchen & Coffee',
        'Linen & Home': 'Textiles & Home',
        Honeymoon: 'Socotra Honeymoon',
      },
      badgeReserved: 'Reserved',
      badgeAvailable: 'Available',
      reservedByPrefix: 'Reserved by',
      releaseBtn: 'Release',
      reserveBtn: 'Reserve this Gift',
      cancelBtn: 'Cancel',
      confirmReserveBtn: 'Confirm Reservation',
      yourNameLabel: 'Your Name *',
      yourNamePlaceholder: 'e.g. Tariq & Mona Bawazir',
      noteLabel: 'Short blessing or note (optional)',
      notePlaceholder: 'Wishing you a lifetime of barakah and joy…',
      emptyCategory: 'No gifts in this category yet.',
      syncingText: 'Saving reservation…',
    },
    guestbook: {
      eyebrow: 'Interactive Guestbook',
      title: 'Leave a Blessing for Arwa & Zaid',
      subtitle:
        'Share a heartfelt prayer, congratulatory wish, or cherished memory. Notes are saved immediately in your browser and synced with EventLedger when active.',
      notesCountSuffix: 'notes signed',
      nameLabel: 'Your Name *',
      namePlaceholder: 'e.g. Khaled & Rana Al-Maqtari',
      relationLabel: 'Family / City',
      relations: [
        "Bride's Family (Al-Ahdal)",
        "Groom's Family (Al-Mutawakkil)",
        "Friends from Sana'a & Aden",
        'Friends from Hadramaut, Taiz & Ibb',
        'Friends Abroad',
        'Honored Guest',
      ],
      sealLabel: 'Choose a Yemeni Seal',
      messageLabel: 'Your Blessing or Note *',
      messagePlaceholder: 'BarakAllahu lakuma — wishing you endless joy and peace…',
      submitBtn: 'Sign the Guestbook',
      storageNote: 'Saved locally in your browser and synced to EventLedger when active.',
      removeBtn: 'Remove',
      signedToast: 'Thank you — your blessing has been added to the guestbook.',
      sealLabels: {
        olive: 'Haraz Coffee Sprig',
        lemon: 'Jasmine & Bakhoor',
        rings: 'Twin Rings',
      },
    },
  },
};

let currentLang: Language = 'ar';
const listeners = new Set<(lang: Language) => void>();

export function getCurrentLanguage(): Language {
  return currentLang;
}

export function getT(lang: Language = currentLang): Translations {
  return TRANSLATIONS[lang];
}

export function applyDocumentLanguage(lang: Language): void {
  if (typeof document === 'undefined') return;
  const t = TRANSLATIONS[lang];
  document.documentElement.lang = t.lang;
  document.documentElement.dir = t.dir;
  document.body.classList.toggle('lang-ar', lang === 'ar');
  document.body.classList.toggle('lang-en', lang === 'en');
}

export function resolveInitialLanguage(search: string, stored: string | null): Language {
  try {
    const urlLang = new URLSearchParams(search).get('lang');
    if (urlLang === 'ar' || urlLang === 'en') {
      return urlLang;
    }
  } catch {
    // Ignore malformed query string
  }
  return stored === 'en' ? 'en' : 'ar';
}

export function initLanguage(): Language {
  let search = '';
  let saved: string | null = null;
  try {
    if (typeof window !== 'undefined') {
      search = window.location.search;
      saved = localStorage.getItem(LANG_STORAGE_KEY);
    }
  } catch {
    saved = null;
  }
  currentLang = resolveInitialLanguage(search, saved);
  applyDocumentLanguage(currentLang);
  return currentLang;
}

export function setLanguage(lang: Language): Language {
  currentLang = lang;
  try {
    localStorage.setItem(LANG_STORAGE_KEY, lang);
  } catch {
    // Ignore storage quota errors
  }
  applyDocumentLanguage(lang);
  listeners.forEach((cb) => cb(lang));
  return currentLang;
}

export function toggleLanguage(): Language {
  return setLanguage(currentLang === 'ar' ? 'en' : 'ar');
}

export function onLanguageChange(cb: (lang: Language) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
