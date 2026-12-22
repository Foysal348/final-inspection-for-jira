// Extracts an unambiguous order piece quantity from a Jira issue summary.
// Returns { quantity: number | null, matchedText?: string, ambiguous: boolean }.
// Intentionally conservative: refuses partial numeric fragments, packaging
// multipliers (e.g. "400 cartons x 6 pcs", "100 dozen shirts"), and conflicting
// counts so the inspector falls back to manual entry rather than guessing.

const MIN_QTY = 2;
const MAX_QTY = 5_000_000;

const MONTHS = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const PACK_UNITS = '(?:cartons?|ctns?|boxes?|box|pallets?|cases?|packs?|bags?|bundles?|containers?)';
const PIECE_UNITS = '(?:pcs?|pieces?|units?|ea|each|items?|pairs?|sets?)';

// Patterns that indicate an unsupported unit conversion or packaging multiplier
// where guessing a single piece count would be unsafe.
const UNSUPPORTED_MULTIPLIER_PATTERNS = [
  // Dozen / gross / score multipliers: "100 dozen shirts", "50 dz", "2 gross"
  /\b\d[\d,]*(?:\.\d+)?\s*(?:dozens?|doz\.?|dz|gross|scores?)\b/i,
  // Packaging x pieces: "400 cartons x 6 pcs", "400 cartons × 6 pieces", "10 boxes * 12 units"
  new RegExp(`\\b\\d[\\d,]*\\s*${PACK_UNITS}\\s*(?:x|×|\\*|of)\\s*\\d[\\d,]*\\b`, 'i'),
  // Pieces x packaging: "6 pcs x 400 cartons", "6 pieces × 400 boxes"
  new RegExp(`\\b\\d[\\d,]*\\s*(?:${PIECE_UNITS}\\s*)?(?:x|×|\\*)\\s*\\d[\\d,]*\\s*${PACK_UNITS}\\b`, 'i'),
  // Pieces per carton without an unambiguous total: "6 pcs/ctn", "24 pcs / carton", "24 pieces per carton"
  new RegExp(`\\b\\d[\\d,]*\\s*${PIECE_UNITS}\\s*(?:\\/\\s*|per\\s+)${PACK_UNITS}\\b`, 'i'),
  // Bare multipliers: "400 x 6 pcs", "10 x 200 shirts", "500 pcs x 2"
  new RegExp(`\\b\\d[\\d,]*\\s*(?:x|×|\\*)\\s*\\d[\\d,]*\\s*(?:${PIECE_UNITS}|[a-z][a-z-]{1,})\\b`, 'i'),
  new RegExp(`\\b\\d[\\d,]*\\s*${PIECE_UNITS}\\s*(?:x|×|\\*)\\s*\\d[\\d,]*\\b`, 'i'),
];

// Order matters: strip composite non-quantity tokens before scanning for quantities.
// Every ID pattern forbids cutting off the leading digits of a comma-formatted number via (?!,\d{3}).
const STRIP_PATTERNS = [
  // ISO & numeric dates: 2026-12-22, 12/22/2026, 22.12.2026, 2026-12
  /\b\d{4}[-/.]\d{1,2}(?:[-/.]\d{1,2})?\b/gi,
  /\b\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}\b/gi,
  // Month-name dates: 15 Dec 2026, Dec 15, 2026, 15th December 2026
  new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTHS}(?:,?\\s+\\d{2,4})?\\b`, 'gi'),
  new RegExp(`\\b${MONTHS}\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{2,4})?\\b`, 'gi'),
  new RegExp(`\\b${MONTHS}\\s+\\d{4}\\b`, 'gi'),
  // Fiscal/season years: Q4 2026, FY2026, FY 2026, SS2026, FW26
  /\b(?:q[1-4]|fy|ss|fw|aw|season|spring|summer|fall|autumn|winter)\s*[-/]?\s*\d{2,4}\b/gi,
  // Unambiguous reference/ID prefixes: PO-2045, PO 2045, INV-9001, SKU-4020, LOT-12
  /\b(?:p\.?o\.?|s\.?o\.?|w\.?o\.?|inv(?:oice)?|ref(?:erence)?|sku|lot|batch|style|model|art(?:icle)?|asn|awb|bl|ticket)\s*(?:#|no\.?|[-:/])?\s*#?\d[\dA-Za-z-]*(?!,\d{3})\b/gi,
  // Words like "Order", "Ship" or "Shipment" ONLY when followed by an explicit ID marker (#, No., -, :, /)
  // so "Order 2,400 polo shirts" and "Ship 500 pcs" are never treated as IDs.
  /\b(?:order|ship|shipment|item|no\.?|num(?:ber)?|id)\s*(?:#|no\.?|[-:/])\s*#?\d[\dA-Za-z-]*(?!,\d{3})\b/gi,
  // Generic uppercase code-hyphen-number tokens: PO-2045, SHIP-11, ABC-1234
  /\b[A-Z]{2,}-\d[\dA-Za-z-]*(?!,\d{3})\b/g,
  // Hash-prefixed IDs: #2045
  /#\d[\dA-Za-z-]*(?!,\d{3})\b/g,
  // Currency amounts: $2,400, $ 2400, USD 2400, 2,400 USD
  /(?:[$€£¥]\s*|(?:usd|eur|gbp|bdt|cad|aud)\s*)\d[\d,]*(?:\.\d+)?\b/gi,
  /\b\d[\d,]*(?:\.\d+)?\s*(?:usd|eur|gbp|bdt|cad|aud)\b/gi,
  // AQL & inspection levels
  /\baql\s*\d+(?:\.\d+)?\b/gi,
  /\blevel\s*(?:[1-3]|i{1,3})\b/gi,
  // Percentages
  /\b\d[\d,]*(?:\.\d+)?\s*%/g,
  // Packaging counts (not piece quantities): 60 cartons, 400 ctns, 12/ctn, 24 / carton, 24 per carton
  new RegExp(`\\b\\d[\\d,]*(?:\\.\\d+)?\\s*(?:\\/\\s*|per\\s+)${PACK_UNITS}\\b`, 'gi'),
  new RegExp(`\\b\\d[\\d,]*(?:\\.\\d+)?\\s*${PACK_UNITS}\\b`, 'gi'),
  // Physical weights, dimensions, volumes, durations
  /\b\d[\d,]*(?:\.\d+)?\s*(?:kg|kgs|g|gm|gms|grams?|lb|lbs|oz|cm|mm|km|ft|inch|inches|ml|l|liters?|litres?|gsm|days?|hrs?|hours?|mins?|minutes?|secs?|seconds?|weeks?|months?|years?)\b/gi,
  // Ordinals & phases: 1st, 2nd, Round 2, Phase 3, Week 48
  /\b\d+(?:st|nd|rd|th)\b/gi,
  /\b(?:round|phase|stage|week|container|truck|batch|lot|ver(?:sion)?|rev(?:ision)?|v)\s*\.?\s*\d+\b/gi,
  // Decimal numbers (piece quantities are whole integers)
  /\b\d[\d,]*\.\d+\b/g,
];

// Negative lookbehind/lookahead prevents extracting partial numeric fragments (e.g. ",400", ".500"),
// signed negatives ("-500 pcs"), or trailing halves of ranges/ratios ("100-500 pcs", "500/1000 pcs")
// while allowing trailing sentence punctuation such as "Qty: 2500, 400 cartons".
const RANGE_OR_RATIO_PATTERN = new RegExp(
  `\\b(?:qty|quantity)\\s*[:=-]?\\s*\\d[\\d,]*\\s*(?:[-–—−~/]|\\bto\\b)\\s*\\d[\\d,]*\\b|\\b\\d[\\d,]*\\s*(?:[-–—−~/]|\\bto\\b)\\s*\\d[\\d,]*\\s*(?:${PIECE_UNITS}|[a-z][a-z-]{1,})\\b`,
  'i',
);
const EXPLICIT_UNIT = new RegExp(
  `\\b(?:qty|quantity)(?:\\s*[:=]\\s*|\\s+)(?<![\\d,.\\-\\/~–—−])(\\d{1,3}(?:,\\d{3})+|\\d+)(?!\\d|[.,]\\d)\\b|(?<![\\d,.\\-\\/~–—−])(\\d{1,3}(?:,\\d{3})+|\\d+)(?!\\d|[.,]\\d)\\s*${PIECE_UNITS}\\b`,
  'gi',
);
const PRODUCT_QTY = /(?<![\d,.\-\/~–—−])(\d{1,3}(?:,\d{3})+|\d+)(?!\d|[.,]\d)\s+([a-z][a-z-]{1,})\b/gi;

const NON_PRODUCT_WORDS = new Set([
  'of', 'to', 'from', 'at', 'by', 'in', 'on', 'for', 'and', 'or', 'the', 'with', 'via',
  'try', 'test', 'demo', 'only', 'total', 'max', 'min', 'per', 'plus', 'minus',
  'dozen', 'dozens', 'doz', 'dz', 'gross', 'score', 'scores',
  'carton', 'cartons', 'ctn', 'ctns', 'box', 'boxes', 'pallet', 'pallets', 'case', 'cases', 'pack', 'packs', 'bag', 'bags', 'bundle', 'bundles',
  'collection', 'season', 'spring', 'summer', 'fall', 'autumn', 'winter', 'edition', 'series', 'release', 'delivery', 'schedule', 'shipment', 'order', 'line',
  'jan', 'january', 'feb', 'february', 'mar', 'march', 'apr', 'april', 'may', 'jun', 'june', 'jul', 'july', 'aug', 'august', 'sep', 'sept', 'september', 'oct', 'october', 'nov', 'november', 'dec', 'december',
]);

function parseWhole(raw) {
  const num = Number(raw.replace(/,/g, ''));
  return Number.isInteger(num) && num >= MIN_QTY && num <= MAX_QTY ? num : null;
}

export function extractOrderQuantity(summary) {
  if (typeof summary !== 'string' || !summary.trim()) return { quantity: null, ambiguous: false };

  // Refuse unsupported packaging multipliers / unit conversions rather than guessing.
  for (const pattern of UNSUPPORTED_MULTIPLIER_PATTERNS) {
    if (pattern.test(summary)) return { quantity: null, ambiguous: true };
  }

  let cleaned = summary;
  for (const pattern of STRIP_PATTERNS) cleaned = cleaned.replace(pattern, ' ');

  // Refuse numeric ranges/ratios (e.g. "100-500 pcs", "500/1000 pcs", "100~200 pcs") after dates/IDs are stripped.
  if (RANGE_OR_RATIO_PATTERN.test(cleaned)) return { quantity: null, ambiguous: true };

  // Collect and reconcile ALL credible quantity occurrences by source span so
  // overlapping regex matches on the same number merge, while separate occurrences
  // with equal numeric values (e.g. "500 shirts + 500 mugs") stay distinct.
  const occurrences = [];
  const addOccurrence = (num, start, end, matchedText) => {
    if (occurrences.some((o) => start < o.end && end > o.start)) return;
    occurrences.push({ num, start, end, matchedText });
  };

  for (const m of cleaned.matchAll(EXPLICIT_UNIT)) {
    const raw = m[1] ?? m[2];
    const num = parseWhole(raw);
    if (num === null) continue;
    const start = m.index + m[0].indexOf(raw);
    addOccurrence(num, start, start + raw.length, m[0].trim());
  }

  for (const m of cleaned.matchAll(PRODUCT_QTY)) {
    const word = m[2].toLowerCase();
    if (NON_PRODUCT_WORDS.has(word)) continue;
    const num = parseWhole(m[1]);
    if (num === null) continue;
    // Skip bare 4-digit year-like numbers unless formatted with a comma (e.g., 2,026).
    if (!m[1].includes(',') && num >= 1990 && num <= 2099) continue;
    const start = m.index;
    addOccurrence(num, start, start + m[1].length, m[0].trim());
  }

  if (occurrences.length === 1) {
    const [{ num: quantity, matchedText }] = occurrences;
    return { quantity, matchedText, ambiguous: false };
  }
  if (occurrences.length > 1) return { quantity: null, ambiguous: true };

  return { quantity: null, ambiguous: false };
}
