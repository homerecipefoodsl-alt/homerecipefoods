import {
  getSiteSettingsD1,
  queryAiKnowledgeD1,
  queryCategoriesD1,
  queryOutletsD1,
  queryProductsD1,
  type D1DatabaseLike,
} from './d1Store';

export interface SelectiveAiContext {
  brand: string;
  tagline: string;
  note: string;
  supportPhone: string;
  supportHours: string;
  categories?: Array<{
    slug: string;
    nameEn: string;
    nameBn?: string;
  }>;
  products?: Array<{
    id?: string;
    slug: string;
    nameEn: string;
    nameBn?: string;
    category: string;
    priceBDT: number;
    unit: string;
    avail?: string;
    priceLabel?: string;
    oldPriceBDT?: number;
    sizes?: string[];
    weight?: string;
    descEn?: string;
    descBn?: string;
  }>;
  outlets?: Array<{
    id: string;
    nameEn: string;
    nameBn?: string;
    area?: string;
    addressEn?: string;
    addressBn?: string;
    phone?: string;
    openingHours?: string;
    isMain?: boolean;
  }>;
  knowledgeBase?: Array<{
    title: string;
    question_en?: string;
    question_bn?: string;
    answer_en?: string;
    answer_bn?: string;
  }>;
  missingNotice?: string;
}

const SENSITIVE_FIELD_PATTERN =
  /password|salt|secret|token|apikey|api_key|service_account|private_key|session|admin_email|nid|passport/i;

export function stripSensitiveAiData(input: unknown, depth = 0): unknown {
  if (depth > 5 || input === null || input === undefined) return undefined;
  if (typeof input === 'string' || typeof input === 'number' || typeof input === 'boolean') {
    return input;
  }
  if (Array.isArray(input)) {
    return input.map((item) => stripSensitiveAiData(item, depth + 1)).filter((v) => v !== undefined);
  }
  if (typeof input === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      if (k === 'admins' || k === 'rbac_roles' || k === 'users' || k === 'complaints' || k === 'jobApplications') {
        continue;
      }
      if (SENSITIVE_FIELD_PATTERN.test(k)) {
        continue;
      }
      const clean = stripSensitiveAiData(v, depth + 1);
      if (clean !== undefined) {
        out[k] = clean;
      }
    }
    return out;
  }
  return undefined;
}

const STOP_WORDS = new Set([
  'the',
  'is',
  'are',
  'was',
  'were',
  'what',
  'which',
  'who',
  'where',
  'when',
  'how',
  'much',
  'many',
  'price',
  'cost',
  'rate',
  'category',
  'products',
  'product',
  'item',
  'items',
  'available',
  'in',
  'of',
  'for',
  'and',
  'or',
  'to',
  'a',
  'an',
  'your',
  'you',
  'me',
  'tell',
  'about',
  'show',
  'list',
  'do',
  'have',
  'there',
  'দাম',
  'কত',
  'কি',
  'কী',
  'কোথায়',
  'কোন',
  'আছে',
  'নাকি',
  'এবং',
  'বা',
  'এর',
]);

export function extractAiSearchTokens(query: string, history?: Array<{ role?: string; text?: string }>): string[] {
  const recentHistory = Array.isArray(history)
    ? history
        .slice(-2)
        .map((h) => (typeof h?.text === 'string' ? h.text : ''))
        .join(' ')
    : '';
  const combined = `${query} ${recentHistory}`.toLowerCase();
  const rawTokens = combined
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
  return Array.from(new Set(rawTokens)).slice(0, 14);
}

const OUTLET_INTENT_REGEX =
  /\b(outlet|outlets|showroom|showrooms|branch|branches|location|locations|address|addresses|store|stores|shop|chattogram|chittagong|dhaka|open|opening|hours|phone|contact|map)\b|শোরুম|শাখা|আউটলেট|ঠিকানা|লোকেশন|কোথায়|চট্টগ্রাম|ঢাকা|খোলা|সময়|ফোন|যোগাযোগ/i;

const CONTACT_INTENT_REGEX =
  /\b(contact|phone|hotline|call|whatsapp|messenger|facebook|support|complaint|about|brand|story|email)\b|যোগাযোগ|হটলাইন|অভিযোগ|সম্পর্কে|ইমেইল/i;

function str(val: unknown): string {
  return typeof val === 'string' ? val.trim() : '';
}

function asArrayStr(val: unknown): string[] {
  return Array.isArray(val) ? val.filter((v): v is string => typeof v === 'string' && v.trim().length > 0) : [];
}

function isRecordActive(rec: Record<string, unknown>): boolean {
  if (rec.deleted === true) return false;
  if (rec.visible === false) return false;
  if (rec.active === false) return false;
  return true;
}

export function selectAiContextFromRecords(params: {
  query: string;
  history?: Array<{ role?: string; text?: string }>;
  products: Record<string, unknown>[];
  categories: Record<string, unknown>[];
  outlets: Record<string, unknown>[];
  knowledge?: Record<string, unknown>[];
  siteSettings?: Record<string, unknown> | null;
}): SelectiveAiContext {
  const queryLower = params.query.trim().toLowerCase();
  const tokens = extractAiSearchTokens(params.query, params.history);
  const asksAboutOutlets = OUTLET_INTENT_REGEX.test(params.query) || CONTACT_INTENT_REGEX.test(params.query);

  const activeCategories = params.categories.filter(isRecordActive);
  const matchedCategories = activeCategories.filter((cat) => {
    const hay = [
      str(cat.slug),
      str(cat.nameEn || cat.name_en),
      str(cat.name || cat.name_bn),
    ]
      .join(' ')
      .toLowerCase();
    return tokens.some((tok) => hay.includes(tok)) || (queryLower.length >= 3 && hay.includes(queryLower));
  });

  const matchedCategorySlugs = new Set(
    matchedCategories.map((c) => str(c.slug).toLowerCase()).filter(Boolean)
  );

  const activeProducts = params.products.filter(isRecordActive);
  const scoredProducts: Array<{ score: number; item: Record<string, unknown> }> = [];

  for (const prod of activeProducts) {
    const nameEn = str(prod.nameEn || prod.name_en).toLowerCase();
    const nameBn = str(prod.nameBn || prod.name_bn || prod.name).toLowerCase();
    const slug = str(prod.slug || prod.id).toLowerCase();
    const catSlug = str(prod.categorySlug || prod.category).toLowerCase();
    const catName = `${str(prod.categoryNameEn)} ${str(prod.categoryName)}`.toLowerCase();
    const desc = `${str(prod.shortDescriptionEn || prod.short_description_en)} ${str(prod.shortDescription || prod.short_description_bn)} ${str(prod.productType)}`.toLowerCase();

    let score = 0;
    if (queryLower && (nameEn === queryLower || nameBn === queryLower || slug === queryLower)) {
      score += 100;
    } else if (queryLower && (nameEn.includes(queryLower) || nameBn.includes(queryLower))) {
      score += 60;
    }

    if (matchedCategorySlugs.has(catSlug)) {
      score += 25;
    }

    for (const tok of tokens) {
      if (nameEn.includes(tok) || nameBn.includes(tok)) {
        score += 18;
      } else if (slug.includes(tok)) {
        score += 14;
      } else if (catName.includes(tok) || catSlug.includes(tok)) {
        score += 10;
      } else if (desc.includes(tok)) {
        score += 4;
      }
    }

    if (score > 0) {
      scoredProducts.push({ score, item: prod });
    }
  }

  scoredProducts.sort((a, b) => b.score - a.score);

  const selectedRawProducts =
    scoredProducts.length > 0
      ? scoredProducts.slice(0, matchedCategorySlugs.size > 0 ? 16 : 10).map((s) => s.item)
      : !asksAboutOutlets
      ? activeProducts.filter((p) => p.featured === true || p.popular === true).slice(0, 6)
      : [];

  const compactProducts = selectedRawProducts.map((p) => {
    const nameEn = str(p.nameEn || p.name_en || p.name);
    const nameBn = str(p.nameBn || p.name_bn || p.name);
    const unit = str(p.unit || p.priceUnit || 'Piece');
    const sizes = asArrayStr(p.sizes);
    const descEn = str(p.shortDescriptionEn || p.short_description_en).slice(0, 140);
    const descBn = str(p.shortDescription || p.short_description_bn).slice(0, 140);
    return {
      id: str(p.id),
      slug: str(p.slug || p.id),
      nameEn,
      ...(nameBn && nameBn !== nameEn ? { nameBn } : {}),
      category: str(p.categoryNameEn || p.categoryName || p.categorySlug || p.category),
      priceBDT: Number(p.price ?? 0) || 0,
      unit,
      ...(str(p.availability) ? { avail: str(p.availability) } : {}),
      ...(str(p.price_label) ? { priceLabel: str(p.price_label) } : {}),
      ...(typeof p.old_price === 'number' && p.old_price > 0 ? { oldPriceBDT: p.old_price } : {}),
      ...(sizes.length > 0 ? { sizes } : {}),
      ...(str(p.weight) ? { weight: str(p.weight) } : {}),
      ...(descEn ? { descEn } : {}),
      ...(descBn ? { descBn } : {}),
    };
  });

  const activeOutlets = params.outlets.filter(isRecordActive);
  const selectedOutlets = asksAboutOutlets
    ? activeOutlets.slice(0, 15).map((s) => ({
        id: str(s.id),
        nameEn: str(s.nameEn || s.name_en || s.name),
        ...(str(s.name) ? { nameBn: str(s.name) } : {}),
        ...(str(s.areaEn || s.area) ? { area: str(s.areaEn || s.area) } : {}),
        ...(str(s.addressEn || s.address_en) ? { addressEn: str(s.addressEn || s.address_en) } : {}),
        ...(str(s.address || s.address_bn) ? { addressBn: str(s.address || s.address_bn) } : {}),
        ...(str(s.phone) ? { phone: str(s.phone) } : {}),
        ...(str(s.openingHoursEn || s.openingHours)
          ? { openingHours: str(s.openingHoursEn || s.openingHours) }
          : {}),
        ...(s.isMain ? { isMain: true } : {}),
      }))
    : undefined;

  const activeKnowledge = (params.knowledge || []).filter(isRecordActive);
  const matchedKnowledge = activeKnowledge
    .map((k) => {
      const hay = [
        str(k.title),
        str(k.question_en),
        str(k.question_bn),
        str(k.answer_en),
        str(k.answer_bn),
      ]
        .join(' ')
        .toLowerCase();
      const score = tokens.reduce((acc, tok) => (hay.includes(tok) ? acc + 1 : acc), 0);
      return { score, k };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map(({ k }) => ({
      title: str(k.title),
      ...(str(k.question_en) ? { question_en: str(k.question_en) } : {}),
      ...(str(k.question_bn) ? { question_bn: str(k.question_bn) } : {}),
      ...(str(k.answer_en) ? { answer_en: str(k.answer_en).slice(0, 280) } : {}),
      ...(str(k.answer_bn) ? { answer_bn: str(k.answer_bn).slice(0, 280) } : {}),
    }));

  const settings = params.siteSettings || {};
  return {
    brand: str(settings.brandName) || 'Home Recipe Foods',
    tagline: str(settings.tagline) || 'খাঁটি স্বাদ, সুন্দর মুহূর্তের বিশ্বস্ত সঙ্গী',
    note: 'Showcase only. No online ordering, cart, or online checkout. Customers visit or call showrooms to purchase or reserve custom items.',
    supportPhone: str(settings.supportPhone),
    supportHours: str(settings.chatSupportHours) || 'প্রতিদিন সকাল ৮:০০ – রাত ১১:০০',
    categories: activeCategories.slice(0, 20).map((c) => ({
      slug: str(c.slug || c.id),
      nameEn: str(c.nameEn || c.name_en || c.name),
      ...(str(c.name) ? { nameBn: str(c.name) } : {}),
    })),
    ...(compactProducts.length > 0 ? { products: compactProducts } : {}),
    ...(selectedOutlets && selectedOutlets.length > 0 ? { outlets: selectedOutlets } : {}),
    ...(matchedKnowledge.length > 0 ? { knowledgeBase: matchedKnowledge } : {}),
    ...(scoredProducts.length === 0 && !asksAboutOutlets
      ? {
          missingNotice:
            'No exact product matched the user query in the live database. If asking for an unlisted item, clearly say that specific information/item is not currently available.',
        }
      : {}),
  };
}

export async function selectAiContextFromD1(params: {
  db: D1DatabaseLike;
  query: string;
  history?: Array<{ role?: string; text?: string }>;
}): Promise<{
  context: SelectiveAiContext;
  aiConfig: {
    aiSupportEnabled: boolean;
    aiAssistantName?: string;
    aiFallbackMessage?: string;
    aiCustomInstructions?: string;
  };
}> {
  const asksAboutOutlets = OUTLET_INTENT_REGEX.test(params.query) || CONTACT_INTENT_REGEX.test(params.query);
  const [settings, categories, allProducts, outlets, knowledge] = await Promise.all([
    getSiteSettingsD1(params.db),
    queryCategoriesD1(params.db, false),
    queryProductsD1(params.db, { includeHidden: false, limit: 350 }),
    asksAboutOutlets ? queryOutletsD1(params.db, false) : Promise.resolve([]),
    queryAiKnowledgeD1(params.db),
  ]);

  const context = selectAiContextFromRecords({
    query: params.query,
    history: params.history,
    products: allProducts,
    categories,
    outlets,
    knowledge,
    siteSettings: settings,
  });

  return {
    context,
    aiConfig: {
      aiSupportEnabled: settings?.aiSupportEnabled !== false,
      aiAssistantName: typeof settings?.aiAssistantName === 'string' ? settings.aiAssistantName : undefined,
      aiFallbackMessage: typeof settings?.aiFallbackMessage === 'string' ? settings.aiFallbackMessage : undefined,
      aiCustomInstructions:
        typeof settings?.aiCustomInstructions === 'string' ? settings.aiCustomInstructions : undefined,
    },
  };
}
