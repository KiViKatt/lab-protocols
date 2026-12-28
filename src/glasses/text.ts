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

/** Truncates to a UTF-8 byte budget (list items and menu names are limited in bytes). */
export function fitBytes(text: string, maxBytes: number): string {
  if (encoder.encode(text).length <= maxBytes) return text;
  let out = '';
  let used = 3; // room for "..."
  for (const ch of text) {
    const size = encoder.encode(ch).length;
    if (used + size > maxBytes) break;
    out += ch;
    used += size;
  }
  return `${out.trimEnd()}...`;
}

/**
 * Splits paragraphs into pages that each fit `maxLines` lines at `width` px.
 * A paragraph that fits on a page of its own is never split across two pages.
 */
export function paginate(paragraphs: string[], width: number, maxLines: number): string[] {
  const pages: string[] = [];
  let current = '';
  const fits = (text: string) => lineCount(text, width) <= maxLines;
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
      if (fits(next) || !current) {
        current = next;
      } else {
        flush();
        current = word;
      }
    }
  }
  flush();
  return pages.length ? pages : [''];
}
