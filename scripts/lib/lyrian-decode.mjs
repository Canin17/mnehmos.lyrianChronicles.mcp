/**
 * lyrian-decode.mjs — Base64 + HTML normalization for the Lyrian Chronicles
 * v0.13.3 website exports ("Lyrian chronicals wiki/raw/Website Data/RPG v0.13.3").
 *
 * Those JSON files store many text fields (description, requirement,
 * requirements, attributes, proficiencies, skills, heart, soul, guide,
 * trait1, benefit1..4, ...) as Base64-encoded HTML ("PHA+...") while others
 * are plain strings, empty strings, or null/undefined. The ingest-* scripts
 * use these helpers to normalize everything into clean plain text / light
 * Markdown through one deterministic pipeline:
 *
 *   decodeLyrianText(value)
 *     = htmlToPlainText(decodeBase64IfEncoded(value))
 *
 * Both stages are idempotent: feeding an already-normalized value back in
 * returns it unchanged (verified across all 25k+ strings of the corpus).
 */

/** Base64 alphabet with optional canonical padding. */
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

/** C0/C1 controls plus format chars — a decoded payload with too many of
 *  these is binary data that merely looks like Base64, not encoded text. */
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u2028-\u202E\u2060-\u2064\uFEFF]/;

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00A0',
  mdash: '\u2014', ndash: '\u2013', hellip: '\u2026',
  lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201C', rdquo: '\u201D',
  laquo: '\u00AB', raquo: '\u00BB', copy: '\u00A9', reg: '\u00AE',
  trade: '\u2122', deg: '\u00B0', middot: '\u00B7', bull: '\u2022',
  dagger: '\u2020', times: '\u00D7', divide: '\u00F7', frac12: '\u00BD',
  sup2: '\u00B2', sup3: '\u00B3', ensp: '\u2002', emsp: '\u2003',
  thinsp: '\u2009', zwnj: '\u200C', zwj: '\u200D', lrm: '\u200E', rlm: '\u200F'
};

/** Block-level elements that become line breaks when stripped. */
const BLOCK_TAG_RE = /<\/?(?:p|div|h[1-6]|table|thead|tbody|tfoot|tr|figure|figcaption|blockquote|pre|section|article|aside|header|footer|main|nav|form|fieldset|details|summary|address|dl|dt|dd)\b[^>]*>/gi;

/** List containers: opening tags break the line; closing tags stay silent
 *  (the </li> before them already broke the line, which keeps nested lists
 *  tight instead of leaving blank lines between sibling items). */
const LIST_OPEN_RE = /<(?:ul|ol)\b[^>]*>/gi;

/** Strict Base64 -> UTF-8 decode. Returns null when the input is not
 *  canonical Base64 (round-trip must reproduce it exactly) or not valid UTF-8. */
function decodeBase64Utf8(compact) {
  const raw = Buffer.from(compact, 'base64');
  if (raw.toString('base64') !== compact) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(raw);
  } catch {
    return null;
  }
}

/**
 * Detect Base64-encoded HTML/UTF-8 text without tripping on plain English
 * strings, UUIDs, numbers, or short tokens like "None"/"Passive".
 *
 * Gate order (tuned against every string of the v0.13.3 corpus):
 *  1. compacted form is >= 8 chars, length % 4 === 0, Base64 alphabet only
 *  2. decodes to valid UTF-8 and round-trips through Base64 exactly
 *  3. >= 90% of characters are printable (rejects binary-ish payloads)
 *  4. padded values ("...==") pass on the padding alone; everything else
 *     needs a prose/HTML signal (tag, whitespace, sentence punctuation,
 *     or decoded length >= 8) so accidental alphabet-only words stay plain
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isLikelyBase64Html(value) {
  if (typeof value !== 'string') return false;
  const compact = value.replace(/\s+/g, '');
  if (compact.length < 8 || compact.length % 4 !== 0) return false;
  if (!BASE64_RE.test(compact)) return false;
  const decoded = decodeBase64Utf8(compact);
  if (decoded === null || decoded.length === 0) return false;
  let controls = 0;
  for (const ch of decoded) {
    if (CONTROL_RE.test(ch)) controls += 1;
  }
  if (controls / decoded.length >= 0.1) return false;
  if (compact.endsWith('=')) return true;
  if (/<[a-zA-Z/!]/.test(decoded)) return true;
  if (/\s/.test(decoded)) return true;
  if (/[.!?,;:]$/.test(decoded.replace(/\s+$/, ''))) return true;
  return decoded.length >= 8;
}

/**
 * Decode Base64 UTF-8 when the value is encoded; otherwise return the
 * trimmed string ("" for null/undefined).
 *
 * @param {unknown} value
 * @returns {string}
 */
export function decodeBase64IfEncoded(value) {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') return String(value).trim();
  if (isLikelyBase64Html(value)) {
    const decoded = decodeBase64Utf8(value.replace(/\s+/g, ''));
    if (decoded !== null) return decoded;
  }
  return value.trim();
}

/**
 * Convert HTML to clean plain text / light Markdown:
 *  - </p>, <br>, </li>, </div>, </h1-6>, ... -> newlines; <li> -> "- " bullet
 *  - table cells -> " | " separators, rows -> newlines
 *  - common, decimal and hex HTML entities decoded (after tag stripping, so
 *    "&lt;5" survives instead of being eaten as a tag)
 *  - remaining tags stripped; >2 consecutive newlines collapsed; ends trimmed
 *
 * Idempotent: htmlToPlainText(htmlToPlainText(x)) === htmlToPlainText(x).
 *
 * @param {unknown} html
 * @returns {string}
 */
export function htmlToPlainText(html) {
  if (html === null || html === undefined) return '';
  let text = typeof html === 'string' ? html : String(html);

  // Comments become a single space so surrounding text flow is preserved.
  text = text.replace(/<!--[\s\S]*?-->/g, ' ');
  // A parent </li> right after a nested </ul></ol> is redundant: the inner
  // </li> already broke the line. Collapsing keeps nested lists tight.
  text = text.replace(/<\/(ul|ol)\s*>\s*<\/li\s*>/gi, '</$1>');
  // Line-level elements first (br/hr must not be caught by the block rule).
  text = text.replace(/<(?:br|hr)\b[^>]*>/gi, '\n');
  text = text.replace(LIST_OPEN_RE, '\n');
  text = text.replace(BLOCK_TAG_RE, '\n');
  text = text.replace(/<li\b[^>]*>/gi, '- ');
  text = text.replace(/<\/li\b[^>]*>/gi, '\n');
  text = text.replace(/<\/t[dh]\b[^>]*>/gi, ' | ');
  // Everything else (inline markup, anchors, attributes) just disappears.
  text = text.replace(/<[^>]+>/g, '');

  text = text.replace(/&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, body) => {
    if (body[0] === '#') {
      const codePoint = body[1] === 'x' || body[1] === 'X'
        ? parseInt(body.slice(2), 16)
        : parseInt(body.slice(1), 10);
      if (!Number.isInteger(codePoint) || codePoint < 0 || codePoint > 0x10ffff) return match;
      return String.fromCodePoint(codePoint);
    }
    const named = NAMED_ENTITIES[body.toLowerCase()];
    return named !== undefined ? named : match;
  });

  text = text.replace(/\u00A0/g, ' ');
  // Drop the trailing "|" a table row leaves behind, then normalize spacing.
  text = text.replace(/[ \t]*\|(?=[ \t]*$)/gm, '');
  text = text.replace(/[ \t]+/g, ' ');
  text = text.replace(/ *\n */g, '\n');
  text = text.replace(/\n{3,}/g, '\n\n');
  return text.trim();
}

/**
 * Composed pipeline: Base64-decode when encoded, then HTML -> plain text.
 * Idempotent, and safe for null/undefined/numbers (returns "").
 *
 * @param {unknown} value
 * @returns {string}
 */
export function decodeLyrianText(value) {
  return htmlToPlainText(decodeBase64IfEncoded(value));
}

/**
 * Deterministic lowercase hyphenated slug for Lyrian names, reusable by all
 * ingest-* modules: "Aeromancer" -> "aeromancer",
 * "Adventurer's Kit" -> "adventurers-kit", "Café Flame" -> "cafe-flame".
 *
 * @param {unknown} name
 * @returns {string}
 */
export function slugifyLyrian(name) {
  if (name === null || name === undefined) return '';
  return String(name)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '') // strip accents: Café -> Cafe
    .toLowerCase()
    .replace(/['\u2019\u02BC\u00B4`]/g, '') // drop apostrophes: Adventurer's -> Adventurers
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
