import type { RsvpRecord } from '../lib/weddingStore';

export type GiftCategory = 'Tableware' | 'Kitchen' | 'Linen & Home' | 'Honeymoon';
export type BotanicalSeal = 'olive' | 'lemon' | 'rings';

export interface BilingualText {
  ar: string;
  en: string;
}

export interface GiftItem {
  id: string;
  title: string;
  titleAr: string;
  maker: string;
  makerAr: string;
  category: GiftCategory;
  price: number;
  note: string;
  noteAr: string;
  image?: string;
  svgMotif: 'plate' | 'carafe' | 'espresso' | 'linen' | 'oliveoil' | 'boat' | 'vase' | 'pan' | 'glasses' | 'blanket';
  reservedBy: string | null;
  reservedAt: string | null;
  reservedNote?: string;
}

export interface GuestbookEntry {
  id: string;
  name: string;
  relation: string;
  message: string;
  seal: BotanicalSeal;
  createdAt: string;
  isSeed?: boolean;
}

export interface WeddingConfig {
  couple: {
    partnerOne: string;
    partnerTwo: string;
    partnerOneFirst: string;
    partnerTwoFirst: string;
    fullNames: string;
    fullNamesAr: string;
    monogram: string;
    monogramAr: string;
    conciergeEmail: string;
  };
  dates: {
    weekendLabel: string;
    weekendLabelAr: string;
    ceremonyDateLabel: string;
    ceremonyDateLabelAr: string;
    ceremonyTimeLabel: string;
    ceremonyTimeLabelAr: string;
    romanDate: string;
    rsvpDeadline: string;
    rsvpDeadlineAr: string;
    hotelBlockDeadline: string;
    hotelBlockDeadlineAr: string;
    isoStart: string;
    icsStartUtc: string;
    icsEndUtc: string;
  };
  venue: {
    name: string;
    nameAr: string;
    address: string;
    addressAr: string;
    region: string;
    regionAr: string;
    coordinates: string;
    roomBlockCode: string;
  };
  events: Array<{
    id: string;
    label: string;
    labelAr: string;
    shortLabel: string;
    shortLabelAr: string;
  }>;
  menuOptions: string[];
  menuOptionsAr: Record<string, string>;
  arrivalDates: string[];
  arrivalDatesAr: Record<string, string>;
  hotelOptions: string[];
  hotelOptionsAr: Record<string, string>;
  arrivalHubs: string[];
  arrivalHubsAr: Record<string, string>;
}

export const YEMENI_IMAGES = {
  sanaaArch: '/invitations/images/yemeni_sanaa_arch_1797795420844.jpg',
  qishrHospitality: '/invitations/images/yemeni_qishr_hospitality_1797795418788.jpg',
  bakhoorStationery: '/invitations/images/yemeni_bakhoor_stationery_1797795418835.jpg',
  courtyardBanquet: '/invitations/images/yemeni_courtyard_banquet_1797795421469.jpg',
  harazTerraces: '/invitations/images/yemeni_haraz_terraces_1797795422308.jpg',
  artisanGifts: '/invitations/images/yemeni_artisan_gifts_1797795421300.jpg',
} as const;

export const WEDDING_CONFIG: WeddingConfig = {
  couple: {
    partnerOne: 'Arwa Al-Ahdal',
    partnerTwo: 'Zaid Al-Mutawakkil',
    partnerOneFirst: 'Arwa',
    partnerTwoFirst: 'Zaid',
    fullNames: 'Arwa Al-Ahdal & Zaid Al-Mutawakkil',
    fullNamesAr: 'أروى الأهدل وزيد المتوكل',
    monogram: 'A&Z',
    monogramAr: 'أ&ز',
    conciergeEmail: 'concierge@arwaandzaid.example',
  },
  dates: {
    weekendLabel: 'September 17–19, 2027',
    weekendLabelAr: '١٧–١٩ سبتمبر ٢٠٢٧',
    ceremonyDateLabel: 'Saturday, September 18, 2027',
    ceremonyDateLabelAr: 'السبت، ١٨ سبتمبر ٢٠٢٧',
    ceremonyTimeLabel: 'at four thirty in the afternoon',
    ceremonyTimeLabelAr: 'الساعة الرابعة والنصف عصراً',
    romanDate: '18 · IX · 2027',
    rsvpDeadline: 'August 1, 2027',
    rsvpDeadlineAr: '١ أغسطس ٢٠٢٧',
    hotelBlockDeadline: 'July 20, 2027',
    hotelBlockDeadlineAr: '٢٠ يوليو ٢٠٢٧',
    isoStart: '2027-09-18T16:30:00+03:00',
    icsStartUtc: '20270918T133000Z',
    icsEndUtc: '20270918T210000Z',
  },
  venue: {
    name: "Qasr Bustan Al-Sa'ada Heritage Courtyard",
    nameAr: 'قصر بستان السعادة التراثي',
    address: "Hadda Old Quarter · Sana'a, Yemen",
    addressAr: 'حي حدة العريق · صنعاء، اليمن',
    region: "Sana'a, Yemen",
    regionAr: 'صنعاء، اليمن',
    coordinates: "15°18′42″N 44°11′15″E · 2,250m above sea level",
    roomBlockCode: 'ARWAZAID27',
  },
  events: [
    {
      id: 'henna-samrah',
      label: 'Fri 18:30 — Laylat Al-Hinna & Traditional Samrah Night',
      labelAr: 'الجمعة ١٨:٣٠ — ليلة الحنّاء والسمرة الصنعانية',
      shortLabel: 'Fri Henna & Samrah',
      shortLabelAr: 'ليلة الحنّاء والسمرة',
    },
    {
      id: 'ceremony-banquet',
      label: "Sat 16:30 — Aqd Al-Qiran, Sana'ani Zaffa & Grand Banquet",
      labelAr: 'السبت ١٦:٣٠ — عقد القران والزفّة الصنعانية ووليمة العرس',
      shortLabel: 'Sat Aqd, Zaffa & Banquet',
      shortLabelAr: 'عقد القران والزفّة والوليمة',
    },
    {
      id: 'sabahiya-morning',
      label: 'Sun 10:30 — Sabahiya Sidr Honey & Harazi Qishr Morning',
      labelAr: 'الأحد ١٠:٣٠ — صباحية العروسين بالعسل السِّدري وقشر حراز',
      shortLabel: 'Sun Sabahiya Morning',
      shortLabelAr: 'صباحية العسل السِّدري',
    },
  ],
  menuOptions: [
    "Royal Sana'ani & Adani Banquet (Zurbiyan, Lamb Mandi & Saltah)",
    'Yemeni Botanical & Heritage Feast (Shafout, Bint Al-Sahn & Roasted Veg)',
    'Gluten-Free & Custom Allergy Preparation',
  ],
  menuOptionsAr: {
    "Royal Sana'ani & Adani Banquet (Zurbiyan, Lamb Mandi & Saltah)":
      'المائدة الصنعانية والعدنية الملكية (زربيان عدني ومندي بلدي وسلتة)',
    'Yemeni Botanical & Heritage Feast (Shafout, Bint Al-Sahn & Roasted Veg)':
      'مائدة المطبخ اليماني النباتي (شفوت وبنت الصحن بالعسل السِّدري وخضار مشوية)',
    'Gluten-Free & Custom Allergy Preparation':
      'قائمة خاصة خالية من الغلوتين وحسب الحساسية الغذائية',
  },
  arrivalDates: [
    'Thursday, Sept 16',
    'Friday, Sept 17',
    'Saturday, Sept 18',
  ],
  arrivalDatesAr: {
    'Thursday, Sept 16': 'الخميس ١٦ سبتمبر',
    'Friday, Sept 17': 'الجمعة ١٧ سبتمبر',
    'Saturday, Sept 18': 'السبت ١٨ سبتمبر',
  },
  hotelOptions: [
    "Dar Al-Sa'ada Heritage Suites (Hadda)",
    "Mövenpick Hotel Sana'a",
    'Taj Sheba Hotel (Al-Tahrir)',
    "Bustan Sana'a Boutique Hotel (Old City)",
    'Family Residence / Private Diwan',
    'Still deciding / Booking later',
  ],
  hotelOptionsAr: {
    "Dar Al-Sa'ada Heritage Suites (Hadda)": 'أجنحة دار السعادة التراثية (حدة)',
    "Mövenpick Hotel Sana'a": 'فندق موفنبيك صنعاء',
    'Taj Sheba Hotel (Al-Tahrir)': 'فندق تاج سبأ (التحرير)',
    "Bustan Sana'a Boutique Hotel (Old City)": 'فندق بستان صنعاء التراثي (المدينة القديمة)',
    'Family Residence / Private Diwan': 'منزل العائلة / ديوان خاص',
    'Still deciding / Booking later': 'لم يُحدَّد بعد / الحجز لاحقاً',
  },
  arrivalHubs: [
    "Sana'a International Airport (SAH)",
    'Aden International Airport (ADE)',
    'Seiyun International Airport (GXF)',
    'Overland Scenic Arrival (Taiz / Ibb / Aden)',
    "Local Arrival within Sana'a",
  ],
  arrivalHubsAr: {
    "Sana'a International Airport (SAH)": 'مطار صنعاء الدولي (SAH)',
    'Aden International Airport (ADE)': 'مطار عدن الدولي (ADE)',
    'Seiyun International Airport (GXF)': 'مطار سيئون الدولي (GXF)',
    'Overland Scenic Arrival (Taiz / Ibb / Aden)': 'وصول بري (طريق عدن / تعز / إب)',
    "Local Arrival within Sana'a": 'حضور محلي من داخل صنعاء',
  },
};

export const INITIAL_GIFTS: GiftItem[] = [
  {
    id: 'gift-sanaa-dallah',
    title: "Hand-Hammered Brass Dallah & Qishr Service",
    titleAr: 'طقم دلّة النحاس الصنعاني وفناجين القشر',
    maker: "Old Sana'a Coppersmiths · Bab Al-Yaman",
    makerAr: 'سوق النحاس — صنعاء القديمة',
    category: 'Kitchen',
    price: 260,
    note: 'Engraved Yemeni brass coffee dallah with six stoneware cups for evening qishr and cardamom hospitality.',
    noteAr: 'دلّة نحاسية صنعانية منقوشة يدوياً مع ستة فناجين خزفية لضيافة القشر الحرازي والهيل.',
    image: YEMENI_IMAGES.qishrHospitality,
    svgMotif: 'espresso',
    reservedBy: null,
    reservedAt: null,
  },
  {
    id: 'gift-sidr-honey-set',
    title: "Royal Wadi Do'an Sidr Honey & Carved Dipper Chest",
    titleAr: 'صندوق عسل السِّدر الدوعني الملكي مع إناء فخاري',
    maker: "Wadi Do'an Apiaries · Hadramaut",
    makerAr: 'مناحل وادي دوعن — حضرموت',
    category: 'Tableware',
    price: 195,
    note: 'Single-harvest Hadrami Malaki Sidr honey presented in a stoneware jar for our first Sabahiya breakfasts.',
    noteAr: 'عسل سدر حضرمي ملكي من قطفة واحدة محفوظ في إناء حجري مع ملعقة خشب محفورة لفطور الصباحية.',
    image: YEMENI_IMAGES.artisanGifts,
    svgMotif: 'oliveoil',
    reservedBy: 'عبد الله وفاطمة الشيباني',
    reservedAt: '2026-12-10',
    reservedNote: 'بارك الله لكما وبارك عليكما وجمع بينكما في خير — هدية من قلوبنا.',
  },
  {
    id: 'gift-harad-cookware',
    title: 'Carved Yemeni Soapstone Harad & Maqla Trio',
    titleAr: 'طقم حرض ومقلى الحجر الصابوني اليماني (٣ قطع)',
    maker: "Sa'ada & Hajjah Stone Guild",
    makerAr: 'حرفيو الحجر الصابوني — صعدة وحجة',
    category: 'Kitchen',
    price: 230,
    note: 'Three hand-carved black soapstone vessels seasoned for slow-simmered Saltah, Fahsa, and aromatic stews.',
    noteAr: 'ثلاث قدور حجرية يمانية محفورة يدوياً ومعتّقة بالزيت لإعداد السلتة والفحسة الصنعانية الأصيلة.',
    svgMotif: 'pan',
    reservedBy: null,
    reservedAt: null,
  },
  {
    id: 'gift-zabid-linen',
    title: 'Hand-Loomed Zabidi Cotton Tablecloth & 8 Napkins',
    titleAr: 'مفرش مائدة قطني من أنوال زبيد و٨ مناديل',
    maker: 'Zabid Heritage Weavers · Tihamah',
    makerAr: 'أنوال زبيد التراثية — تهامة',
    category: 'Linen & Home',
    price: 210,
    note: 'Breathable hand-spun Yemeni cotton woven in warm gypsum cream and subtle Haraz sage borders.',
    noteAr: 'قطن يماني مغزول ومنسوج على الأنوال اليدوية بلون الجص الكريمي وحواف بلون ميرمية حراز.',
    svgMotif: 'linen',
    reservedBy: null,
    reservedAt: null,
  },
  {
    id: 'gift-silver-mabkhara',
    title: 'Sterling Silver & Aqeeq Yamani Incense Mabkhara',
    titleAr: 'مبخرة فضة صنعانية مرصّعة بالعقيق اليماني',
    maker: "Bab Al-Yaman Silver Artisans · Sana'a",
    makerAr: 'صاغة الفضة — باب اليمن، صنعاء',
    category: 'Linen & Home',
    price: 340,
    note: 'Filigree Yemeni silver incense burner set with a deep crimson Aqeeq stone for welcoming guests with Bakhoor Adani.',
    noteAr: 'مبخرة فضة يمانية مشغولة بالتخريم الدقيق ومرصعة بفص عقيق يماني أصيل لتطييب المجلس بالبخور العدني.',
    image: YEMENI_IMAGES.bakhoorStationery,
    svgMotif: 'vase',
    reservedBy: null,
    reservedAt: null,
  },
  {
    id: 'gift-socotra-honeymoon',
    title: 'Socotra Island Coastal Sanctuary & Detwah Sunset',
    titleAr: 'إقامة شهر العسل في جزيرة سقطرى ومحمية ديتوح',
    maker: 'Socotra Eco-Heritage Guides · Yemen',
    makerAr: 'محمية ديتوح الطبيعية — جزيرة سقطرى',
    category: 'Honeymoon',
    price: 420,
    note: 'Private coastal eco-camp stay beneath Dragon Blood trees with a traditional Socotri fisherman dinner at twilight.',
    noteAr: 'رحلة استجمام هادئة بين أشجار دم الأخوين وعشاء بحري سقطري تقليدي عند غروب الشمس على بحيرة ديتوح.',
    image: YEMENI_IMAGES.harazTerraces,
    svgMotif: 'boat',
    reservedBy: null,
    reservedAt: null,
  },
  {
    id: 'gift-qamariyah-lantern',
    title: "Hand-Cut Stained-Glass Qamarīyah Wall Lantern",
    titleAr: 'قمرية صنعانية مضيئة بالزجاج المعشّق والجص',
    maker: "Old Sana'a Qamarīyah Workshop",
    makerAr: 'ورشة القمرية الصنعانية — صنعاء القديمة',
    category: 'Linen & Home',
    price: 275,
    note: 'Traditional carved gypsum fanlight inlaid with sage, amber, and ivory stained glass for our new home foyer.',
    noteAr: 'قمرية تراثية محفورة بالجص ومطعّمة بالزجاج الملوّن بدرجات الميرمية والعنبر لتزيين مدخل بيتنا الجديد.',
    image: YEMENI_IMAGES.sanaaArch,
    svgMotif: 'carafe',
    reservedBy: null,
    reservedAt: null,
  },
  {
    id: 'gift-haraz-roaster',
    title: 'Single-Origin Haraz Mocha Coffee Barrel & Grinder',
    titleAr: 'مجموعة البن الحرازي المختص ومطحنة نحاسية',
    maker: 'Haraz Highland Growers · Manakhah',
    makerAr: 'مزارعو بن جبال حراز — مناخة',
    category: 'Kitchen',
    price: 165,
    note: 'A year of sun-dried high-altitude Haraz Arabica beans paired with a hand-cranked brass Yemeni mill.',
    noteAr: 'حبات بن حرازي مجففة على أسطح الحجر الجبلي مع مطحنة نحاسية يدوية لتحضير قهوة الصباح.',
    svgMotif: 'glasses',
    reservedBy: null,
    reservedAt: null,
  },
  {
    id: 'gift-bakhoor-chest',
    title: 'Bakhoor Adani, Musk & Rosewater Hospitality Chest',
    titleAr: 'صندوق البخور العدني المعتّق وماء الورد الطائفي',
    maker: 'Crater Heritage Perfumery · Aden',
    makerAr: 'بيت العود والبخور العدني — كريتر، عدن',
    category: 'Tableware',
    price: 185,
    note: 'Hand-blended Adani bakhoor pearls aged with ambergris, sandalwood, and silver-capped rosewater sprinklers.',
    noteAr: 'مجموعة بخور عدني فاخر معتّق بالعنبر وخشب الصندل مع مرشّة ماء ورد فضية لاستقبال الضيوف.',
    svgMotif: 'plate',
    reservedBy: null,
    reservedAt: null,
  },
  {
    id: 'gift-shibam-throw',
    title: 'Hand-Loomed Yemeni Wool & Cream Diwan Throw',
    titleAr: 'بطانية ديوان منسوجة من الصوف اليماني الطبيعي',
    maker: 'Shibam Heritage Artisans · Hadramaut',
    makerAr: 'حرفيو شبام — وادي حضرموت',
    category: 'Linen & Home',
    price: 190,
    note: 'Warm natural cream and botanical sage wool throw for cool highland evenings in Sana’a.',
    noteAr: 'نسج يدوي دافئ من الصوف الطبيعي بدرجات الكريمي والميرمية لأمسيات صنعاء العليلة.',
    svgMotif: 'blanket',
    reservedBy: null,
    reservedAt: null,
  },
];

export const INITIAL_GUESTBOOK_ENTRIES: GuestbookEntry[] = [
  {
    id: 'gb-seed-1',
    name: 'الشيخ عبد الله وفاطمة الشيباني',
    relation: 'أهل العروس (آل الأهدل)',
    message:
      'بارك الله لكما وبارك عليكما وجمع بينكما في خير. كم تغمرنا السعادة بأن نجتمع بين أحجار حدة وقمرية صنعاء لنشهد فرحتكما مع الأهل والأحبة.',
    seal: 'olive',
    createdAt: '2026-12-08',
    isSeed: true,
  },
  {
    id: 'gb-seed-2',
    name: 'طارق ومنى باوزير',
    relation: 'أصدقاء حضرموت وعدن',
    message:
      'ألف مبروك يا أروى وزيد! قادمون من عدن والمكلا محمّلين بالفلّ العدني والبخور، ومتشوقون لليلة السمرة والزفّة الصنعانية.',
    seal: 'lemon',
    createdAt: '2026-12-11',
    isSeed: true,
  },
  {
    id: 'gb-seed-3',
    name: 'Salma & Omar Al-Eryani',
    relation: 'أصدقاء صنعاء والمهجر',
    message:
      'From Bab Al-Yaman gallery days to the terraces of Haraz, your warmth brings everyone together. Counting down the days to Qasr Bustan Al-Sa’ada!',
    seal: 'rings',
    createdAt: '2026-12-14',
    isSeed: true,
  },
];

export const INITIAL_RSVP_ROSTER: RsvpRecord[] = [
  {
    id: 'rsvp-el-2027-4102',
    passCode: 'EL-2027-4102',
    name: 'الشيخ عبد الله وفاطمة الشيباني',
    email: 'alshaibani@example.com',
    choice: 'accept',
    guests: '2',
    events: ['henna-samrah', 'ceremony-banquet', 'sabahiya-morning'],
    menu: "Royal Sana'ani & Adani Banquet (Zurbiyan, Lamb Mandi & Saltah)",
    dietaryRequirements: ['halal'],
    note: 'نأمل سماع مقطوعة «يا منيتي» على العود في سمرة الجمعة.',
    travel: {
      arrivalDate: '2027-09-17',
      arrivalTime: '11:30',
      arrivalHub: "Sana'a International Airport (SAH)",
      flightNumber: 'IY 601',
      hotel: "Dar Al-Sa'ada Heritage Suites (Hadda)",
      needsShuttle: true,
    },
    checkedIn: true,
    updatedAt: '2026-12-12T10:20:00.000Z',
  },
  {
    id: 'rsvp-el-2027-5821',
    passCode: 'EL-2027-5821',
    name: 'طارق ومنى باوزير',
    email: 'tariq.bawazir@example.com',
    choice: 'accept',
    guests: '2',
    events: ['henna-samrah', 'ceremony-banquet', 'sabahiya-morning'],
    menu: 'Yemeni Botanical & Heritage Feast (Shafout, Bint Al-Sahn & Roasted Veg)',
    dietaryRequirements: ['halal', 'vegetarian', 'nut-allergy'],
    note: 'حساسية شديدة من الفستق واللوز في الحلويات وبنت الصحن — نرجو الانتباه مع الشكر.',
    travel: {
      arrivalDate: '2027-09-17',
      arrivalTime: '13:45',
      arrivalHub: 'Aden International Airport (ADE)',
      flightNumber: 'IY 618',
      hotel: "Mövenpick Hotel Sana'a",
      needsShuttle: true,
    },
    checkedIn: false,
    updatedAt: '2026-12-14T15:10:00.000Z',
  },
  {
    id: 'rsvp-el-2027-7319',
    passCode: 'EL-2027-7319',
    name: 'ياسمين باحميد',
    email: 'yasmin.bahameed@example.com',
    choice: 'accept',
    guests: '1',
    events: ['henna-samrah', 'ceremony-banquet'],
    menu: 'Gluten-Free & Custom Allergy Preparation',
    dietaryRequirements: ['halal', 'gluten-free', 'dairy-free'],
    note: 'يرجى تقديم أطباق خالية من القمح واللبن في الشفوت والخبز الملوح.',
    travel: {
      arrivalDate: '2027-09-17',
      arrivalTime: '15:10',
      arrivalHub: 'Seiyun International Airport (GXF)',
      flightNumber: 'IY 512',
      hotel: 'Taj Sheba Hotel (Al-Tahrir)',
      needsShuttle: true,
    },
    checkedIn: false,
    updatedAt: '2026-12-15T09:05:00.000Z',
  },
  {
    id: 'rsvp-el-2027-2944',
    passCode: 'EL-2027-2944',
    name: 'سلمى وعمر الإرياني',
    email: 'salma.eryani@example.com',
    choice: 'accept',
    guests: '2',
    events: ['ceremony-banquet', 'sabahiya-morning'],
    menu: 'Yemeni Botanical & Heritage Feast (Shafout, Bint Al-Sahn & Roasted Veg)',
    dietaryRequirements: ['vegan'],
    note: 'ضيافة نباتية صرفة بدون سمن بلدي أو عسل في طبق سلمى.',
    travel: {
      arrivalDate: '2027-09-18',
      arrivalTime: '10:30',
      arrivalHub: "Local Arrival within Sana'a",
      flightNumber: '',
      hotel: "Bustan Sana'a Boutique Hotel (Old City)",
      needsShuttle: false,
    },
    checkedIn: true,
    updatedAt: '2026-12-16T18:40:00.000Z',
  },
  {
    id: 'rsvp-el-2027-8840',
    passCode: 'EL-2027-8840',
    name: 'خالد ورنا المقطري',
    email: 'khaled.almaqtari@example.com',
    choice: 'accept',
    guests: '3+',
    events: ['henna-samrah', 'ceremony-banquet', 'sabahiya-morning'],
    menu: "Royal Sana'ani & Adani Banquet (Zurbiyan, Lamb Mandi & Saltah)",
    dietaryRequirements: ['halal'],
    note: 'قادمون مع أطفالنا من تعز وإب للمشاركة في البرعة والزفّة!',
    travel: {
      arrivalDate: '2027-09-17',
      arrivalTime: '12:15',
      arrivalHub: 'Overland Scenic Arrival (Taiz / Ibb / Aden)',
      flightNumber: '',
      hotel: "Dar Al-Sa'ada Heritage Suites (Hadda)",
      needsShuttle: true,
    },
    checkedIn: false,
    updatedAt: '2026-12-17T12:00:00.000Z',
  },
  {
    id: 'rsvp-el-2027-6091',
    passCode: 'EL-2027-6091',
    name: 'نورة الهمداني',
    email: 'noura.alhamdani@example.com',
    choice: 'decline',
    guests: '0',
    events: [],
    menu: '',
    dietaryRequirements: [],
    note: 'أطيب التبريكات والدعوات من القلب — سأتابعكم من الغربة وأزوركم في صنعاء قريباً.',
    travel: {
      arrivalDate: '',
      arrivalTime: '',
      arrivalHub: '',
      flightNumber: '',
      hotel: '',
      needsShuttle: false,
    },
    checkedIn: false,
    updatedAt: '2026-12-18T08:15:00.000Z',
  },
];

export interface CarouselSlide {
  key: string;
  w: number;
  caption: BilingualText;
  meta: BilingualText;
}

export interface MosaicPhoto {
  key: string;
  title: BilingualText;
  loc: BilingualText;
  tag: 'sanaa' | 'story' | 'details';
  col: number;
}

export interface EditionCard {
  roman: BilingualText;
  title: BilingualText;
  key: string;
  summary: BilingualText;
  detail: BilingualText;
  cta: BilingualText;
}

export interface ConciergeArticle {
  cat: BilingualText;
  year: BilingualText;
  pub: BilingualText;
  title: BilingualText;
  key: string;
  excerpt: BilingualText;
  action?: 'rsvp' | 'registry';
}

export interface InteriorDossier {
  title: BilingualText;
  roomKey: string;
  roomCaption: BilingualText;
  desc: BilingualText;
  notes: BilingualText;
  obj1: string;
  obj1Label: BilingualText;
  obj2: string;
  obj2Label: BilingualText;
  kind?: 'copycode' | 'swatches';
}

export const SITE_MEDIA_DATA: {
  imgs: Record<string, string>;
  carousel1: CarouselSlide[];
  carousel2: CarouselSlide[];
  photographs: MosaicPhoto[];
  editionsTop: EditionCard[];
  articles: ConciergeArticle[];
  interiors: InteriorDossier[];
} = {
  imgs: {
    sanaa_arch: YEMENI_IMAGES.sanaaArch,
    qishr_hospitality: YEMENI_IMAGES.qishrHospitality,
    bakhoor_stationery: YEMENI_IMAGES.bakhoorStationery,
    courtyard_banquet: YEMENI_IMAGES.courtyardBanquet,
    haraz_terraces: YEMENI_IMAGES.harazTerraces,
    artisan_gifts: YEMENI_IMAGES.artisanGifts,
  },
  carousel1: [
    {
      key: 'sanaa_arch',
      w: 500,
      caption: {
        ar: 'قمرية حدة وفناء الحجر البازلتي والفلّ',
        en: "Hadda Qamarīyah & Jasmine Courtyard",
      },
      meta: {
        ar: 'قصر بستان السعادة · صنعاء',
        en: "Qasr Bustan Al-Sa'ada · Sana'a",
      },
    },
    {
      key: 'qishr_hospitality',
      w: 560,
      caption: {
        ar: 'قهوة القشر الحرازي وبنت الصحن بالعسل السِّدري',
        en: 'Spiced Harazi Qishr & Sidr Honey Bint Al-Sahn',
      },
      meta: {
        ar: 'ضيافة الأصيل اليمانية',
        en: 'Traditional Yemeni Hospitality',
      },
    },
    {
      key: 'bakhoor_stationery',
      w: 440,
      caption: {
        ar: 'مبخرة الفضة الصنعانية والعقيق اليماني وبطاقة الدعوة',
        en: 'Silver Mabkhara, Aqeeq Ring & Wax-Sealed Suite',
      },
      meta: {
        ar: 'ورق قطني مختوم بشمع الميرمية',
        en: 'Cotton Letterpress & Sage Wax Seal',
      },
    },
    {
      key: 'haraz_terraces',
      w: 560,
      caption: {
        ar: 'مدرجات البن العتيقة في جبال حراز عند الغروب',
        en: 'Golden-Hour Coffee Terraces of Haraz',
      },
      meta: {
        ar: 'حيث نمت حكاية أروى وزيد',
        en: 'Where Our Story Deepened',
      },
    },
    {
      key: 'courtyard_banquet',
      w: 460,
      caption: {
        ar: 'وليمة العرس تحت أقواس الحجر والقمرية المضيئة',
        en: 'Candlelit Courtyard Banquet Beneath Stained Glass',
      },
      meta: {
        ar: 'السبت ١٨ سبتمبر · ١٩:٣٠',
        en: 'Saturday Sept 18 · 19:30',
      },
    },
  ],
  carousel2: [
    {
      key: 'courtyard_banquet',
      w: 480,
      caption: {
        ar: 'موائد الكتان الكريمي وأغصان الفلّ والميرمية',
        en: 'Cream Linen Tables Dressed in Jasmine & Sage',
      },
      meta: {
        ar: 'فناء قصر بستان السعادة',
        en: "Bustan Al-Sa'ada Courtyard",
      },
    },
    {
      key: 'artisan_gifts',
      w: 540,
      caption: {
        ar: 'حرفية النحاس والحرض الحجري والمنسوجات الحضرمية',
        en: 'Hand-Hammered Brass, Harad Stone & Woven Linen',
      },
      meta: {
        ar: 'حرفيو صنعاء وصعدة وحضرموت',
        en: "Artisans of Sana'a, Sa'ada & Hadramaut",
      },
    },
    {
      key: 'haraz_terraces',
      w: 560,
      caption: {
        ar: 'قرى الحجر فوق السحاب في مرتفعات حراز',
        en: 'Stone Cliffside Villages of the Haraz Highlands',
      },
      meta: {
        ar: 'مناخة · اليمن',
        en: 'Manakhah · Yemen',
      },
    },
    {
      key: 'qishr_hospitality',
      w: 540,
      caption: {
        ar: 'صباحية العروسين بالعسل الدوعني والهيل',
        en: "Sabahiya Morning with Wadi Do'an Sidr Honey",
      },
      meta: {
        ar: 'الأحد ١٩ سبتمبر · ١٠:٣٠',
        en: 'Sunday Sept 19 · 10:30',
      },
    },
    {
      key: 'bakhoor_stationery',
      w: 440,
      caption: {
        ar: 'عبق البخور العدني والفلّ التهامي',
        en: 'Fragrant Bakhoor Adani & Arabian Jasmine',
      },
      meta: {
        ar: 'تفاصيل ليلة الزفاف',
        en: 'Wedding Eve Rituals',
      },
    },
  ],
  photographs: [
    {
      key: 'sanaa_arch',
      title: { ar: 'قوس القمرية وفناء الفلّ', en: 'Qamarīyah Arch & Jasmine Court' },
      loc: { ar: 'قصر بستان السعادة، حدة', en: "Qasr Bustan Al-Sa'ada, Hadda" },
      tag: 'sanaa',
      col: 0,
    },
    {
      key: 'qishr_hospitality',
      title: { ar: 'سكب القشر الحرازي وبنت الصحن', en: 'Harazi Qishr & Bint Al-Sahn' },
      loc: { ar: 'ضيافة الديوان الصنعاني', en: "Sana'ani Diwan Hospitality" },
      tag: 'details',
      col: 0,
    },
    {
      key: 'haraz_terraces',
      title: { ar: 'مدرجات البن في جبال حراز', en: 'Haraz Mountain Coffee Terraces' },
      loc: { ar: 'مناخة، غرب صنعاء', en: "Manakhah, West of Sana'a" },
      tag: 'story',
      col: 0,
    },
    {
      key: 'courtyard_banquet',
      title: { ar: 'مائدة العرس تحت الفوانيس النحاسية', en: 'Lantern-Lit Heritage Banquet' },
      loc: { ar: 'الفناء الكبير · مساء السبت', en: 'Grand Courtyard · Saturday Eve' },
      tag: 'sanaa',
      col: 1,
    },
    {
      key: 'bakhoor_stationery',
      title: { ar: 'مبخرة الفضة وخاتم العقيق اليماني', en: 'Silver Mabkhara & Aqeeq Ring' },
      loc: { ar: 'ورق الدعوة والختم الشمعي', en: 'Cotton Suite & Wax Seal' },
      tag: 'details',
      col: 1,
    },
    {
      key: 'artisan_gifts',
      title: { ar: 'تراث الحرف اليمانية للبيت الجديد', en: 'Yemeni Craft Heirlooms' },
      loc: { ar: 'نحاس صنعاء وحرض صعدة', en: "Sana'a Brass & Sa'ada Stone" },
      tag: 'details',
      col: 1,
    },
    {
      key: 'haraz_terraces',
      title: { ar: 'غروب الشمس فوق قرى الحجر', en: 'Sunset Over Stone Fortresses' },
      loc: { ar: 'رحلة الخطوبة في حراز', en: 'Haraz Engagement Journey' },
      tag: 'story',
      col: 2,
    },
    {
      key: 'sanaa_arch',
      title: { ar: 'زخارف الجص الصنعاني والبازلت', en: 'Gypsum Friezes & Warm Basalt' },
      loc: { ar: 'باب القصر الشرقي · صنعاء', en: "East Courtyard Gate · Sana'a" },
      tag: 'sanaa',
      col: 2,
    },
    {
      key: 'qishr_hospitality',
      title: { ar: 'قطرات عسل السِّدر الدوعني', en: "Golden Wadi Do'an Sidr Honey" },
      loc: { ar: 'مائدة الصباحية · الأحد', en: 'Sabahiya Table · Sunday' },
      tag: 'story',
      col: 2,
    },
  ],
  editionsTop: [
    {
      roman: { ar: 'الجمعة ١٧ سبتمبر · ١٨:٣٠', en: 'FRI SEPT 17 · 18:30' },
      title: { ar: 'ليلة الحنّاء والسمرة الصنعانية', en: 'Laylat Al-Hinna & Traditional Samrah' },
      key: 'qishr_hospitality',
      summary: {
        ar: 'أمسية ترحيبية على أنغام العود والقنبوس الصنعاني، تتعطر بالبخور العدني والفلّ، مع قهوة القشر الحرازي وبنت الصحن الساخنة بالعسل السِّدري.',
        en: "An intimate welcome evening of Sana'ani oud and qambus melodies, fragrant Bakhoor Adani, spiced Harazi qishr, and warm Bint Al-Sahn drizzled with Sidr honey.",
      },
      detail: {
        ar: 'المكان: بستان الفلّ والديوان الشرقي في قصر بستان السعادة. اللباس: ثياب يمانية تقليدية خفيفة أو أزياء كتان بدرجات الكريمي والميرمية.',
        en: "Location: The Jasmine Courtyard & East Diwan at Qasr Bustan Al-Sa'ada. Attire: Light Yemeni heritage dress or relaxed cream & sage linen.",
      },
      cta: { ar: 'تفاصيل ليلة السمرة', en: 'Samrah Details' },
    },
    {
      roman: { ar: 'السبت ١٨ سبتمبر · ١٦:٣٠', en: 'SAT SEPT 18 · 16:30' },
      title: { ar: 'عقد القران، البرعة والزفّة ووليمة العرس', en: "Aqd Al-Qiran, Bar'ah, Zaffa & Grand Banquet" },
      key: 'courtyard_banquet',
      summary: {
        ar: 'تبدأ المراسم باستقبال البرعة التراثية ثم عقد القران المبارك، تعقبه الزفّة الصنعانية الأصيلة وعشاء المائدة الملكية (الزربيان العدني والمندي والشفوت) تحت القمرية المضيئة.',
        en: "Afternoon heritage Bar'ah welcome and Aqd Al-Qiran blessing, followed by the traditional Sana'ani Zaffa procession and a lantern-lit banquet of Adani Zurbiyan, Lamb Mandi, and Shafout.",
      },
      detail: {
        ar: '١٦:٠٠ وصول المواكب · ١٦:٣٠ استقبال العود والقشر · ١٧:٠٠ عقد القران · ١٨:١٥ الزفّة والتصوير · ١٩:٣٠ وليمة العرس الكبرى.',
        en: '16:00 Guest convoys · 16:30 Oud & Qishr welcome · 17:00 Aqd Al-Qiran · 18:15 Traditional Zaffa · 19:30 Grand Banquet under the Qamarīyah.',
      },
      cta: { ar: 'جدول يوم الزفاف', en: 'Wedding Day Flow' },
    },
    {
      roman: { ar: 'الأحد ١٩ سبتمبر · ١٠:٣٠', en: 'SUN SEPT 19 · 10:30' },
      title: { ar: 'صباحية العروسين وفطور العسل السِّدري', en: 'Sabahiya Farewell & Sidr Honey Breakfast' },
      key: 'sanaa_arch',
      summary: {
        ar: 'صباح هادئ في الفناء المشمس مع خبز الملوح الطازج، الفول الصنعاني، العسل الدوعني، والشاي العدني بالهيل والقرنفل لوداع الضيوف.',
        en: 'A unhurried morning in the sunlit basalt courtyard with freshly baked Malawah, Hadrami Sidr honey, Adani spiced chai, and Harazi mocha pour-over.',
      },
      detail: {
        ar: 'المكان: الفناء الرئيسي بين شجيرات البن والفلّ. حضور مرن بين ١٠:٣٠ و١٣:٣٠ قبل توصيل الضيوف إلى مطار صنعاء.',
        en: "Location: Main Courtyard among the jasmine and coffee trees. Drop-in from 10:30 to 13:30 with direct airport transfers following.",
      },
      cta: { ar: 'تفاصيل الصباحية', en: 'Sabahiya Menu' },
    },
  ],
  articles: [
    {
      cat: { ar: 'الطيران والمواكب', en: 'FLIGHTS & TRANSFERS' },
      year: { ar: 'مطار صنعاء SAH · عدن ADE', en: 'SAH · ADE · GXF' },
      pub: { ar: 'الوصول إلى صنعاء', en: "Arriving in Sana'a" },
      title: { ar: 'الرحلات الجوية والتوصيل الخاص', en: 'Airports & Private Hospitality Convoys' },
      key: 'haraz_terraces',
      excerpt: {
        ar: 'يبعد مطار صنعاء الدولي (SAH) نحو ٢٥ دقيقة عن حي حدة. ستنتظر سيارات الاستقبال الخاصة بضيوف العرس مع القهوة والتمر يوم الجمعة في الساعة ١١:٣٠ و١٤:٠٠ و١٦:٣٠، كما نرتّب استقبال القادمين عبر مطار عدن أو سيئون.',
        en: "Sana'a International Airport (SAH) is 25 minutes from Hadda. Our family hospitality shuttles meet Friday arrivals at 11:30, 14:00, and 16:30 with cold water, dates, and warm Qishr. Share your flight number in the RSVP form for seamless coordination.",
      },
    },
    {
      cat: { ar: 'حجز الفنادق', en: 'HOTEL BLOCKS' },
      year: { ar: 'الرمز: ARWAZAID27', en: 'CODE: ARWAZAID27' },
      pub: { ar: 'الإقامة في حدة وصنعاء', en: 'Where to Stay' },
      title: { ar: 'أجنحة دار السعادة وموفنبيك وتاج سبأ', en: "Dar Al-Sa'ada, Mövenpick & Taj Sheba" },
      key: 'sanaa_arch',
      excerpt: {
        ar: 'حجزنا أجنحة مفضلة بأسعار خاصة لضيوفنا في أجنحة دار السعادة التراثية بحدة (٥ دقائق عن القصر)، وفندق موفنبيك صنعاء، وفندق تاج سبأ، وفندق بستان صنعاء في المدينة القديمة. استخدموا رمز الحجز ARWAZAID27 قبل ٢٠ يوليو ٢٠٢٧.',
        en: "Preferred guest rates are held at Dar Al-Sa'ada Heritage Suites in Hadda (5 min from the courtyard), Mövenpick Hotel Sana'a, Taj Sheba Hotel, and Bustan Sana'a Boutique Hotel in the Old City. Quote ARWAZAID27 before July 20, 2027.",
      },
    },
    {
      cat: { ar: 'قواعد الزي التراثي', en: 'ATTIRE GUIDE' },
      year: { ar: 'تراث يماني وأناقة مسائية', en: 'YEMENI HERITAGE FORMAL' },
      pub: { ar: 'دليل الأزياء', en: 'Dress Code' },
      title: { ar: 'الثوب الصنعاني، الجنبية، الستارة والكتان الكريمي', en: "Thobe, Jambiya, Embroidered Silk & Sage" },
      key: 'bakhoor_stationery',
      excerpt: {
        ar: 'نرحب بالأزياء اليمانية الأصيلة بكل فخر: الثوب الصنعاني والمعوز الحضرمي والجنبية والشال الكشميري للرجال؛ والقميص الصنعاني المطرز والحلي الفضية والعقيق اليماني أو فساتين الحرير بدرجات الكريمي والميرمية للسيدات.',
        en: "We warmly celebrate Yemeni heritage attire: Sana'ani Thobe, Hadrami Ma'awis, ceremonial Jambiya & shawl for gentlemen; embroidered Sana'ani silk, silver Mushabak jewelry, or sage & cream evening kaftans for ladies.",
      },
    },
    {
      cat: { ar: 'طقس صنعاء', en: 'HIGHLAND CLIMATE' },
      year: { ar: '٢٤°م نهاراً · ١٣°م ليلاً', en: '24°C DAY · 13°C NIGHT' },
      pub: { ar: 'مناخ المرتفعات', en: 'September Weather' },
      title: { ar: 'أجواء صنعاء العليلة في سبتمبر', en: "Crisp Sana'a Highland Evenings" },
      key: 'haraz_terraces',
      excerpt: {
        ar: 'تتمتع صنعاء على ارتفاع ٢٢٥٠ متراً بأيام مشمسة صافية وأمسيات باردة منعشة في منتصف سبتمبر. ننصح بإحضار شال كشميري أو عباءة دافئة لساعات السمرة المسائية في الفناء المفتوح.',
        en: "At 2,250m elevation, mid-September in Sana'a brings crisp sunny afternoons and cool mountain evenings (13°C). Please bring a Kashmir shawl or light jacket for the open-air courtyard banquet.",
      },
    },
    {
      cat: { ar: 'قائمة الهدايا', en: 'GIFT REGISTRY' },
      year: { ar: 'حرف يمانية وشهر العسل', en: 'HERITAGE & HONEYMOON' },
      pub: { ar: 'هدايا البيت الجديد', en: 'Curated Gifts' },
      title: { ar: 'حجز الهدايا التراثية أو رحلة سقطرى', en: 'Reserve Yemeni Crafts & Socotra Experiences' },
      key: 'artisan_gifts',
      action: 'registry',
      excerpt: {
        ar: 'حضوركم ومباركتكم هما أجمل هدية. لمن يرغب بتقديم هدية، أعددنا قائمة تضم قطعاً يدوية من نحاس باب اليمن وحرض صعدة ومنسوجات زبيد وعسل دوعن، بالإضافة إلى محطات من رحلتنا إلى جزيرة سقطرى.',
        en: 'Your presence and blessings are our greatest gift. For those wishing to contribute, we curated handcrafted pieces from Old Sana’a, Sa’ada, Zabid, and Hadramaut alongside moments from our Socotra honeymoon.',
      },
    },
    {
      cat: { ar: 'الوليمة والضيافة', en: 'BANQUET & DIETARY' },
      year: { ar: 'مطبخ صنعاني وعدني', en: 'SANAANI & ADANI KITCHEN' },
      pub: { ar: 'المأدبة اليمانية', en: 'Wedding Feast' },
      title: { ar: 'الزربيان العدني والمندي والشفوت والحميات الخاصة', en: 'Zurbiyan, Mandi, Shafout & Custom Diets' },
      key: 'qishr_hospitality',
      excerpt: {
        ar: 'تُحضَّر جميع الأطباق من لحوم بلدية حلال وتوابل يمانية طازجة. كما خصص فريق الضيافة ركناً نباتياً أصيلاً وخيارات خالية من الغلوتين والمكسرات والألبان لتلبية احتياجات جميع الضيوف.',
        en: 'Every dish is prepared 100% Halal using local highland ingredients and heirloom spices, with dedicated vegetarian, vegan, nut-free, dairy-free, and gluten-free preparations tracked for our catering team.',
      },
    },
    {
      cat: { ar: 'الألحان والزفّة', en: 'MUSIC & ZAFFA' },
      year: { ar: 'العود الصنعاني والبرعة', en: 'OUD, QAMBUS & ZAFFA' },
      pub: { ar: 'الفن اليماني', en: 'Musical Program' },
      title: { ar: 'غناء صنعاني، سمرة حضرمية، وزفّة المزمار', en: "Sana'ani Lyrics, Hadrami Dan & Zaffa Drums" },
      key: 'courtyard_banquet',
      excerpt: {
        ar: 'تصدح ليلة الجمعة باللون الصنعاني الأصيل والدان الحضرمي على العود والصحن النحاسي، وتُستقبل العروسين يوم السبت بالبرعة التراثية والزفّة اليمانية المبهجة.',
        en: "Friday's Samrah celebrates classical Sana'ani lute and copper-plate percussion alongside Hadrami Dan melodies, culminating Saturday in a joyful Bar'ah welcome and traditional Zaffa.",
      },
    },
    {
      cat: { ar: 'آداب المراسم', en: 'CEREMONY NOTE' },
      year: { ar: 'خصوصية وحضور كامل', en: 'PRIVACY & PRESENCE' },
      pub: { ar: 'لحظة عقد القران', en: 'Unplugged Aqd' },
      title: { ar: 'احترام خصوصية العائلات والتصوير الرسمي', en: 'Family Privacy & Official Photography' },
      key: 'sanaa_arch',
      excerpt: {
        ar: 'حرصاً على خصوصية ضيوفنا وجمال اللحظة، نرجو الامتناع عن التصوير بالهواتف أثناء عقد القران وقاعة النساء، وسنشارككم ألبوماً رقمياً فاخراً من عدسة فريق التصوير المعتمد.',
        en: 'To honor family privacy and stay fully present during the Aqd Al-Qiran and ladies’ hall celebrations, we kindly request no phone photography during formal rituals.',
      },
    },
    {
      cat: { ar: 'بطاقة EventLedger', en: 'EVENTLEDGER RSVP' },
      year: { ar: 'قبل ١ أغسطس ٢٠٢٧', en: 'DUE AUGUST 1, 2027' },
      pub: { ar: 'تأكيد الحضور', en: 'RSVP & Travel' },
      title: { ar: 'أكّد حضورك واحصل على بطاقة الدخول المختومة', en: 'Confirm Attendance & Generate Sealed Pass' },
      key: 'bakhoor_stationery',
      action: 'rsvp',
      excerpt: {
        ar: 'سجّل حضورك واختر قائمة الطعام والمتطلبات الغذائية وموعد رحلتك وفندقك لتحصل فوراً على بطاقة دخول رقمية بختم EventLedger ورمز QR.',
        en: 'Confirm your seat, dietary preferences, flight arrival, and hotel to immediately generate your animated 3D EventLedger sealed guest pass with QR check-in.',
      },
    },
  ],
  interiors: [
    {
      title: {
        ar: 'قصر بستان السعادة التراثي · حدة، صنعاء',
        en: "Qasr Bustan Al-Sa'ada · Hadda, Sana'a",
      },
      roomKey: 'sanaa_arch',
      roomCaption: {
        ar: 'الفناء البازلتي والقمرية الصنعانية في قصر بستان السعادة',
        en: "Basalt courtyard and stained-glass Qamarīyah at Qasr Bustan Al-Sa'ada",
      },
      desc: {
        ar: 'بيت تراثي صنعاني شُيّد بالحجر البازلتي والياجور المزخرف بالجص الأبيض، تحيط به بساتين الفلّ واللوز وشجيرات البن، خُصّص بالكامل لعائلتينا وضيوفنا طيلة أيام الفرح الثلاثة.',
        en: "A historic Sana'ani stone estate crafted in warm basalt and carved white gypsum, surrounded by jasmine and almond terraces reserved exclusively for our families across all three days.",
      },
      notes: {
        ar: 'العنوان: حي حدة العريق، صنعاء · الارتفاع: ٢٢٥٠م فوق سطح البحر · قاعات مستقلة ومجهزة بالكامل للرجال والنساء مع فناء مفتوح للزفّة · خدمة صفّ السيارات ومواكب الاستقبال متوفرة.',
        en: "Address: Hadda Old Quarter, Sana'a · Elevation: 2,250m · Dedicated heritage Majlis halls for gentlemen and ladies plus open lantern courtyard · Valet & guest shuttles provided.",
      },
      obj1: 'bakhoor_stationery',
      obj1Label: { ar: 'البخور العدني وختم الدعوة', en: 'Bakhoor Adani & Wax Seal' },
      obj2: 'qishr_hospitality',
      obj2Label: { ar: 'ضيافة القشر وبنت الصحن', en: 'Harazi Qishr & Bint Al-Sahn' },
    },
    {
      title: {
        ar: 'أجنحة الإقامة والفنادق · رمز الحجز ARWAZAID27',
        en: 'Guest Suites & Hotels · Block ARWAZAID27',
      },
      roomKey: 'haraz_terraces',
      roomCaption: {
        ar: 'إطلالة المرتفعات اليمانية القريبة من حدة وصنعاء القديمة',
        en: "Yemeni highland vistas welcoming guests arriving in Sana'a",
      },
      desc: {
        ar: 'رتّبنا أسعاراً تفضيلية لضيوفنا القادمين من عدن وحضرموت وتعز والمهجر في أجنحة دار السعادة بحدة وفندق موفنبيك صنعاء وفندق تاج سبأ مع مواصلات مجانية إلى القصر.',
        en: "Preferential guest blocks have been arranged for family and friends traveling from Aden, Hadramaut, Taiz, and abroad at Dar Al-Sa'ada Suites, Mövenpick Sana'a, and Taj Sheba Hotel.",
      },
      notes: {
        ar: 'أجنحة دار السعادة (حدة · ٥ دقائق) · فندق موفنبيك صنعاء (١٢ دقيقة) · فندق تاج سبأ (١٥ دقيقة) · فندق بستان صنعاء بالمدينة القديمة · يُرجى تأكيد الحجز قبل ٢٠ يوليو ٢٠٢٧ باستخدام الرمز ARWAZAID27.',
        en: "Dar Al-Sa'ada Suites (5 min) · Mövenpick Hotel Sana'a (12 min) · Taj Sheba Hotel (15 min) · Bustan Sana'a Old City · Reserve before July 20, 2027 quoting ARWAZAID27.",
      },
      obj1: 'artisan_gifts',
      obj1Label: { ar: 'هدايا الترحيب بالغرف (بن حرازي وعسل سدر)', en: 'In-Room Welcome (Haraz Coffee & Sidr Honey)' },
      obj2: 'sanaa_arch',
      obj2Label: { ar: 'أجنحة الفناء التراثية بحدة', en: 'Hadda Heritage Suites' },
      kind: 'copycode',
    },
    {
      title: {
        ar: 'أزياء الزفاف التراثية ولوحة ألوان الميرمية والكريمي',
        en: 'Yemeni Heritage Attire & Sage-Cream Palette',
      },
      roomKey: 'courtyard_banquet',
      roomCaption: {
        ar: 'أمسية الفناء المضيء بالفوانيس النحاسية والكتان الكريمي',
        en: 'Lantern-lit courtyard banquet in cream linen and sage botanicals',
      },
      desc: {
        ar: 'الجمعة: أزياء يمانية تقليدية خفيفة أو كتان كريمي مريح لليلة الحنّاء والسمرة. السبت: الثوب الصنعاني والجنبية أو البذلة الرسمية للرجال، والتطريز اليماني أو فساتين السهرة بدرجات الميرمية والكريمي للسيدات.',
        en: "Friday: Traditional Yemeni heritage wear or relaxed cream linen for Laylat Al-Hinna. Saturday: Sana'ani Thobe & Jambiya or formal tailoring for gentlemen; embroidered silk or sage & cream evening gowns for ladies.",
      },
      notes: {
        ar: 'لوحة الألوان المقترحة: كريمي جصّي صنعاني، ميرمية ورق البن الحرازي، أخضر سبئي داكن، وبازلت صنعاء الفحمي. يُنصح بشال دافئ لأجواء صنعاء الليلية.',
        en: "Suggested Palette: Sana'ani Gypsum Cream, Haraz Coffee-Leaf Sage, Sheba Moss Green, and Old Sana'a Basalt Charcoal. A Kashmir shawl is recommended for crisp highland evenings.",
      },
      obj1: 'bakhoor_stationery',
      obj1Label: { ar: 'جص صنعاني كريمي · حرير أو كتان دافئ', en: "Sana'ani Gypsum Cream — Warm ivory silk or thobe" },
      obj2: 'artisan_gifts',
      obj2Label: { ar: 'منسوجات زبيد وحضرموت اليدوية', en: 'Hand-Loomed Zabid & Hadrami Textiles' },
      kind: 'swatches',
    },
  ],
};
