import type { Protocol } from '../core/types';

/** Splits pasted text holding several protocols (several "# Title" lines) into one text per protocol. */
export function splitProtocols(text: string): string[] {
  const parts: string[] = [];
  let current: string[] = [];
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (/^#\s+\S/.test(line) && current.some((l) => l.trim())) {
      parts.push(current.join('\n'));
      current = [];
    }
    current.push(line);
  }
  if (current.some((l) => l.trim())) parts.push(current.join('\n'));
  return parts.map((part) => `${part.trim()}\n`);
}

/** One protocol as a block of the export: its text, given a "# Title" line if it lacks one. */
export function exportBlock(protocol: Pick<Protocol, 'title' | 'source'>): string {
  const source = protocol.source.trim();
  return /^#\s+\S/.test(source) ? source : `# ${protocol.title}\n${source}`;
}

/** All protocols as one text that splitProtocols() takes apart again: each block gets a "# Title" line if it lacks one. */
export function exportText(protocols: Protocol[]): string {
  return protocols.map(exportBlock).join('\n\n\n');
}

const sameText = (text: string) => text.replace(/\r\n?/g, '\n').trim();

/**
 * Whether a pasted block is the text of a protocol the library already holds, as it was
 * written or as the export hands it out. Pasting an export back to restore must not add a
 * second copy of everything that is still there.
 */
export function inLibrary(part: string, protocols: readonly Pick<Protocol, 'title' | 'source'>[]): boolean {
  const text = sameText(part);
  return protocols.some((p) => sameText(p.source) === text || sameText(exportBlock(p)) === text);
}
