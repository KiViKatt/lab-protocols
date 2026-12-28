import { getAdvW, getTextWidth, measureTextWrap, pxTruncate } from '@evenrealities/pretext';

/** G2 display geometry. The firmware font has a single size with a fixed 27 px line height. */
export const SCREEN_W = 576;
export const SCREEN_H = 288;
export const LINE_H = 27;

/**
 * Characters the G2 firmware font cannot draw, mapped to ones it can.
 * Notably the micro sign (U+00B5) is missing while Greek mu (U+03BC) exists,
 * and superscript +/- (Ca²⁺, Cl⁻) are missing while superscript digits exist.
 */
const REPLACEMENTS: Record<string, string> = {
  '\u00b5': '\u03bc', // µ -> μ
  '\u207a': '+', '\u207b': '-', '\u208a': '+', '\u208b': '-',
  '\u223c': '~', '\u2206': '\u0394',
  '\u2011': '-', '\u2012': '-',
  '\u25e6': '\u2022', '\u2023': '\u2022', '\u2043': '-', '\u2219': '\u00b7', '\u2217': '*',
  '\u2009': ' ', '\u202f': ' ', '\u2007': ' ', '\u2002': ' ', '\u2003': ' ', '\t': ' ',
  '\u200b': '', '\u200c': '', '\u200d': '', '\ufeff': '', '\ufe0f': '',
  '\u2713': '\u25a0', '\u2714': '\u25a0', '\u2611': '\u25a0', '\u2610': '\u25a1',
  '\u26a0': '\u25b2', '\u25b8': '\u25b6', '\u25ba': '\u25b6',
  '\u21b5': '', '\u00ad': '',
  // Pasted from word processors and PDFs: without these a quantity reads "5?mL" at the bench.
  '\u2004': ' ', '\u2005': ' ', '\u2006': ' ', '\u2008': ' ', '\u200a': ' ', '\u205f': ' ',
  '\u2028': ' ', '\u2029': ' ',
  '\u22c5': '\u00b7', '\u2027': '\u00b7', '\u2215': '/',
  '\u0060': "'", '\u00b4': "'", '\u02bc': "'",
  '\u25aa': '\u25a0', '\u25ab': '\u25a1',
  '\u2715': 'x', '\u2716': 'x', '\u2717': 'x', '\u2718': 'x', '\u2612': 'x',
  '\u2153': '1/3', '\u2154': '2/3',
  '\u02dc': '~', '\u02da': '\u00b0',
};

const sanitizeCache = new Map<string, string>();

/** Rewrites text so every character exists in the glasses font. */
export function glassesText(text: string): string {
  const cached = sanitizeCache.get(text);
  if (cached !== undefined) return cached;
  let out = '';
  for (const ch of text) {
    if (ch === '\n' || ch === ' ') {
      out += ch;
      continue;
    }
    const mapped = REPLACEMENTS[ch];
    if (mapped !== undefined) {
      out += mapped;
      continue;
    }
    out += getAdvW(ch.codePointAt(0)!) > 0 ? ch : '?';
  }
  if (sanitizeCache.size > 2000) sanitizeCache.clear();
  sanitizeCache.set(text, out);
  return out;
}

export function textWidth(text: string): number {
  return getTextWidth(text);
}

export function lineCount(text: string, width: number): number {
  if (!text) return 0;
  return measureTextWrap(text, width).lineCount;
}

/** Truncates to a pixel width, ending in "..." when cut. */
export function fitWidth(text: string, maxPx: number): string {
  return pxTruncate(text, maxPx);
}

const encoder = new TextEncoder();

function byteLength(text: string): number {
  return encoder.encode(text).length;
}

/** Truncates to a UTF-8 byte budget (list items and menu names are limited in bytes). */
export function fitBytes(text: string, maxBytes: number): string {
  if (byteLength(text) <= maxBytes) return text;
  let out = '';
  let used = 3; // room for "..."
  for (const ch of text) {
    const size = byteLength(ch);
    if (used + size > maxBytes) break;
    out += ch;
    used += size;
  }
  return `${out.trimEnd()}...`;
}

/**
 * `lead + head + tail` on one line of `maxPx`, shortening only the head:
 * "▶ " + "Long protocol title" + " step 2 · 4:59" -> "▶ Long proto... step 2 · 4:59".
 * For lines whose end is the part that must not be lost (a time left, a step code, an
 * amount). A line that fits comes back unchanged; the tail is cut only when the line is too
 * narrow for the tail alone.
 */
export function fitHead(head: string, tail: string, maxPx: number, lead = ''): string {
  const whole = lead + head + tail;
  if (textWidth(whole) <= maxPx) return whole;
  let room = maxPx - textWidth(lead) - textWidth(tail);
  let cut = fitWidth(head, room);
  // Glyph widths are rounded one by one and the parts kern where they meet: measure the
  // joined line and give way a little more until it really fits.
  while (cut !== '...' && textWidth(lead + cut + tail) > maxPx) {
    room -= 2;
    cut = fitWidth(head, room);
  }
  return fitWidth(lead + cut + tail, maxPx);
}

/** Share of a middle-cut line that is kept from its end. */
const END_SHARE = 0.4;

/**
 * Cuts a line that is too wide (or has too many bytes) in the middle, so that its start and
 * its end both stay readable: two long names that differ only in their last word
 * ("... panel A · 1/5", "... panel B · 1/5") must not come out the same.
 * A line that fits comes back unchanged.
 */
export function fitMiddle(text: string, maxPx: number, maxBytes = Infinity): string {
  const fits = (candidate: string) => textWidth(candidate) <= maxPx && byteLength(candidate) <= maxBytes;
  if (fits(text)) return text;
  const chars = Array.from(text);
  let from = chars.length;
  while (from > 0) {
    const end = chars.slice(from - 1).join('');
    if (textWidth(end) > maxPx * END_SHARE || byteLength(end) > maxBytes * END_SHARE) break;
    from--;
  }
  // The kept end starts at a word where it can: half a word, or the last digits of a number,
  // would read as something else.
  let atWord = from === 0 || chars[from - 1] === ' ' || chars[from] === ' ';
  const space = chars.indexOf(' ', from);
  if (!atWord && space >= 0 && space < chars.length - 1) {
    from = space;
    atWord = true;
  }
  const end = chars.slice(from).join('').trimStart();
  const joint = atWord ? '... ' : '...';
  let keep = Math.min(from, chars.length - 1);
  const cut = () => `${chars.slice(0, keep).join('').trimEnd()}${joint}${end}`;
  while (keep > 0 && !fits(cut())) keep--;
  // Nothing of the end fits (a row of very wide or many-byte signs): cut at the end instead.
  return end && fits(cut()) ? cut() : fitBytes(fitWidth(text, maxPx), maxBytes);
}

/** What one text box may hold: the firmware takes at most 999 bytes when a page is built. */
export const PAGE_BYTES = 990;

/**
 * A word too long for one page, cut into pieces that each fill a page (the last may be shorter).
 * `fits` says whether a text fits one page; it can only turn false as the text grows, so the
 * longest piece is found by halving instead of letter by letter.
 */
function pageSizedPieces(word: string, fits: (text: string) => boolean): string[] {
  const letters = Array.from(word);
  const pieces: string[] = [];
  for (let at = 0; at < letters.length;) {
    let lo = 1; // A piece takes at least one letter, or a page too small for any would never end this.
    let hi = letters.length - at;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (fits(letters.slice(at, at + mid).join(''))) lo = mid;
      else hi = mid - 1;
    }
    pieces.push(letters.slice(at, at + lo).join(''));
    at += lo;
  }
  return pieces;
}

/**
 * Splits paragraphs into pages that each fit `maxLines` lines at `width` px and PAGE_BYTES.
 * A paragraph that fits on a page of its own is never split across two pages. Nothing is
 * left out: a word too long for a whole page is continued on the next one.
 */
export function paginate(paragraphs: string[], width: number, maxLines: number): string[] {
  const pages: string[] = [];
  let current = '';
  // The byte limit matters for long runs of narrow accented or Greek letters: six lines of
  // them are more than a text box may hold, and what is over would be dropped unseen.
  const fits = (text: string) => byteLength(text) <= PAGE_BYTES && lineCount(text, width) <= maxLines;
  const flush = () => {
    if (current) pages.push(current);
    current = '';
  };

  for (const para of paragraphs) {
    if (!para) continue;
    const joined = current ? `${current}\n${para}` : para;
    if (fits(joined)) {
      current = joined;
      continue;
    }
    flush();
    if (fits(para)) {
      current = para;
      continue;
    }
    // Paragraph is longer than a whole page: fill pages word by word.
    for (const word of para.split(' ')) {
      const next = current ? `${current} ${word}` : word;
      if (fits(next)) {
        current = next;
        continue;
      }
      flush();
      if (fits(word)) {
        current = word;
        continue;
      }
      // One unbroken word longer than a whole page (a pasted sequence, a value typed without
      // spaces): it fills pages of its own, and the words after it follow its last piece.
      const pieces = pageSizedPieces(word, fits);
      pages.push(...pieces.slice(0, -1));
      current = pieces[pieces.length - 1];
    }
  }
  flush();
  return pages.length ? pages : [''];
}
