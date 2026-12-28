import {
  activeRun, deleteProtocol, discardRun, doneCount, getProtocol, openProtocol, runLog, saveProtocol,
} from '../core/app';
import { formatDuration, formatTimer } from '../core/duration';
import { NEW_PROTOCOL_TEMPLATE, parseProtocol, protocolFromSource } from '../core/parse';
import type { AppState, Protocol } from '../core/types';
import type { Store } from '../store';
import { h } from './dom';

type View =
  | { kind: 'home' }
  | { kind: 'edit'; id: string | null; text: string }
  | { kind: 'log'; id: string }
  | { kind: 'export' };

export interface GlassesStatus {
  /** 'preview' = plain browser, no glasses bridge. */
  mode: 'preview' | 'connected' | 'disconnected' | 'closed';
  battery?: number;
}

const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const stamp = (t: number) => `${new Date(t).toLocaleDateString()} ${clock(t)}`;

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

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function totalTimed(protocol: Protocol): number {
  return protocol.steps.reduce((sum, step) => sum + (step.timer ? step.timer.seconds * step.timer.rounds : 0), 0);
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = h('textarea', { style: 'position:fixed;opacity:0' });
    area.value = text;
    document.body.append(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }
}

export class PhoneUi {
  private view: View = { kind: 'home' };
  private status: GlassesStatus = { mode: 'preview' };
  private toastTimer: ReturnType<typeof setTimeout> | undefined;
  private lastHomeKey = '';

  constructor(
    private readonly root: HTMLElement,
    private readonly statusEl: HTMLElement,
    private readonly toastEl: HTMLElement,
    private readonly store: Store<AppState>,
    private readonly reopenGlasses: () => void,
  ) {
    store.subscribe(() => this.onState());
    this.render();
  }

  setStatus(status: GlassesStatus): void {
    this.status = status;
    this.renderStatus();
  }

  toast(message: string): void {
    this.toastEl.textContent = message;
    this.toastEl.classList.add('is-on');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => this.toastEl.classList.remove('is-on'), 3500);
  }

  private go(view: View): void {
    this.view = view;
    this.lastHomeKey = '';
    this.render();
    window.scrollTo({ top: 0 });
  }

  /** Store changes redraw the library and log, but never an editor someone is typing in. */
  private onState(): void {
    if (this.view.kind === 'home' || this.view.kind === 'log') this.render();
  }

  private renderStatus(): void {
    const { mode, battery } = this.status;
    const label = {
      preview: 'Preview only · no glasses',
      connected: battery !== undefined ? `Glasses connected · ${battery}%` : 'Glasses connected',
      disconnected: 'Glasses not connected',
      closed: 'Closed on glasses',
    }[mode];
    const children: (Node | string)[] = [h('span', { class: `dot dot-${mode}` }), label];
    if (mode === 'closed') {
      children.push(h('button', { class: 'link', type: 'button', onClick: () => this.reopenGlasses() }, 'Reopen'));
    }
    this.statusEl.replaceChildren(...children);
  }

  private render(): void {
    this.renderStatus();
    const state = this.store.get();
    switch (this.view.kind) {
      case 'home': {
        // Timers tick the store only when something changes, but skip rebuilding identical DOM anyway.
        const key = JSON.stringify([state.protocols.map((p) => [p.id, p.updatedAt]), state.runs]);
        if (key === this.lastHomeKey) return;
        this.lastHomeKey = key;
        this.root.replaceChildren(this.home(state));
        return;
      }
      case 'edit':
        this.root.replaceChildren(this.editor(this.view));
        return;
      case 'log':
        this.root.replaceChildren(this.log(state, this.view.id));
        return;
      case 'export':
        this.root.replaceChildren(this.exporter(state));
        return;
    }
  }

  /* ---------- library ---------- */

  private home(state: AppState): HTMLElement {
    const cards = state.protocols.map((protocol) => this.card(state, protocol));
    return h('section', { class: 'stack' },
      h('div', { class: 'row between' },
        h('h2', {}, 'Protocols'),
        h('div', { class: 'row' },
          h('button', { class: 'btn', type: 'button', onClick: () => this.go({ kind: 'export' }) }, 'Export'),
          h('button', { class: 'btn primary', type: 'button', 'data-action': 'new', onClick: () => this.go({ kind: 'edit', id: null, text: NEW_PROTOCOL_TEMPLATE }) }, 'New'),
        ),
      ),
      cards.length
        ? h('ul', { class: 'cards' }, ...cards)
        : h('p', { class: 'empty' }, 'No protocols yet. Tap New and paste or type one.'),
    );
  }

  private card(state: AppState, protocol: Protocol): HTMLElement {
    const run = state.runs[protocol.id];
    const active = activeRun(state, protocol.id);
    const timers = protocol.steps.filter((s) => s.timer).length;
    const timed = totalTimed(protocol);
    const meta = [
      plural(protocol.steps.length, 'step'),
      timers ? `${plural(timers, 'timer')} (${formatDuration(timed)})` : '',
      protocol.materials.length ? plural(protocol.materials.length, 'material') : '',
    ].filter(Boolean).join(' · ');

    let chip: HTMLElement | false = false;
    if (active) {
      chip = h('span', { class: 'chip chip-live' }, `In progress · step ${active.stepIndex + 1}/${protocol.steps.length}`);
    } else if (run?.finishedAt !== undefined) {
      chip = h('span', { class: 'chip' }, `Finished ${clock(run.finishedAt)} · ${doneCount(run, protocol)}/${protocol.steps.length} checked`);
    }

    return h('li', { class: 'card', 'data-id': protocol.id },
      h('div', { class: 'card-head' }, h('h3', {}, protocol.title), chip),
      h('p', { class: 'meta' }, meta),
      h('div', { class: 'row wrap' },
        h('button', {
          class: 'btn primary', type: 'button', 'data-action': 'open', disabled: protocol.steps.length === 0,
          onClick: () => {
            this.store.set(openProtocol(this.store.get(), protocol.id));
            window.scrollTo({ top: 0, behavior: 'smooth' });
          },
        }, active ? 'Resume on glasses' : 'Open on glasses'),
        h('button', { class: 'btn', type: 'button', 'data-action': 'edit', onClick: () => this.go({ kind: 'edit', id: protocol.id, text: protocol.source }) }, 'Edit'),
        run ? h('button', { class: 'btn', type: 'button', 'data-action': 'log', onClick: () => this.go({ kind: 'log', id: protocol.id }) }, 'Run log') : false,
      ),
    );
  }

  /* ---------- editor ---------- */

  private editor(view: Extract<View, { kind: 'edit' }>): HTMLElement {
    const area = h('textarea', {
      class: 'editor', spellcheck: 'false', autocapitalize: 'sentences', rows: 16,
      'aria-label': 'Protocol text',
    });
    area.value = view.text;
    const parsed = h('div', { class: 'parsed' });
    const update = () => {
      view.text = area.value;
      parsed.replaceChildren(this.parsedPreview(area.value));
    };
    area.addEventListener('input', update);
    update();

    const save = () => {
      const parts = splitProtocols(area.value);
      if (!parts.length) {
        this.toast('Nothing to save yet.');
        return;
      }
      const now = Date.now();
      let state = this.store.get();
      parts.forEach((source, i) => {
        // Editing an existing protocol keeps its id (and its run); extra "# Title" blocks become new protocols.
        const existing = i === 0 && view.id ? { id: view.id } : undefined;
        state = saveProtocol(state, protocolFromSource(source, now, existing));
      });
      this.store.set(state);
      this.toast(parts.length > 1 ? `Saved ${parts.length} protocols.` : 'Saved.');
      this.go({ kind: 'home' });
    };

    const remove = () => {
      if (!view.id) return;
      const protocol = getProtocol(this.store.get(), view.id);
      if (!window.confirm(`Delete "${protocol?.title ?? 'this protocol'}"? Its run log goes too.`)) return;
      this.store.set(deleteProtocol(this.store.get(), view.id));
      this.go({ kind: 'home' });
    };

    return h('section', { class: 'stack' },
      h('div', { class: 'row between' },
        h('h2', {}, view.id ? 'Edit protocol' : 'New protocol'),
        h('button', { class: 'btn', type: 'button', onClick: () => this.go({ kind: 'home' }) }, 'Cancel'),
      ),
      h('details', { class: 'help' },
        h('summary', {}, 'How to write a protocol'),
        h('pre', {}, [
          '# Title                     first line is the name',
          'Materials:                  then one item per line',
          '- PBS',
          '## Day 1                    optional section',
          '1. Step text                one step per line',
          '   ! Warning                shown under the step',
          '   > Note                   (or just indent)',
          '',
          'Timers are picked up from the step text:',
          '"for 10 min", "2 h", "3 × 5 min" (3 rounds).',
          'Set one explicitly with [10m] [1h30m] [5m x3],',
          'or switch it off for a step with [-].',
          '',
          'Paste several "# Title" blocks to add several',
          'protocols at once.',
        ].join('\n')),
      ),
      area,
      h('div', { class: 'row between' },
        view.id ? h('button', { class: 'btn danger', type: 'button', onClick: remove }, 'Delete') : h('span', {}),
        h('button', { class: 'btn primary', type: 'button', 'data-action': 'save', onClick: save }, 'Save'),
      ),
      h('h3', { class: 'sub' }, 'How it will read on the glasses'),
      parsed,
    );
  }

  private parsedPreview(text: string): HTMLElement {
    const parts = splitProtocols(text);
    if (!parts.length) return h('p', { class: 'empty' }, 'Start typing to see the steps.');
    const blocks = parts.map((source) => {
      const protocol = parseProtocol(source);
      let section: string | undefined;
      const rows: HTMLElement[] = [];
      protocol.steps.forEach((step, i) => {
        if (step.section !== section) {
          section = step.section;
          if (section) rows.push(h('li', { class: 'section' }, section));
        }
        rows.push(h('li', { class: 'step' },
          h('span', { class: 'num' }, String(i + 1)),
          h('div', {},
            h('p', {}, step.text, step.timer ? h('span', { class: 'chip chip-timer' }, formatTimer(step.timer)) : false),
            ...step.warnings.map((w) => h('p', { class: 'warn' }, `▲ ${w}`)),
            ...step.notes.map((n) => h('p', { class: 'note' }, n)),
          ),
        ));
      });
      return h('div', { class: 'parsed-block' },
        h('h4', {}, protocol.title),
        h('p', { class: 'meta' }, `${plural(protocol.steps.length, 'step')} · ${plural(protocol.materials.length, 'material')}`),
        protocol.steps.length ? h('ol', { class: 'steps' }, ...rows) : h('p', { class: 'empty' }, 'No steps found yet.'),
      );
    });
    return h('div', { class: 'stack' }, ...blocks);
  }

  /* ---------- run log ---------- */

  private log(state: AppState, id: string): HTMLElement {
    const protocol = getProtocol(state, id);
    const run = state.runs[id];
    if (!protocol || !run) {
      return h('section', { class: 'stack' },
        h('p', { class: 'empty' }, 'No run recorded for this protocol.'),
        h('button', { class: 'btn', type: 'button', onClick: () => this.go({ kind: 'home' }) }, 'Back'),
      );
    }
    const text = runLog(protocol, run, stamp);
    return h('section', { class: 'stack' },
      h('div', { class: 'row between' },
        h('h2', {}, 'Run log'),
        h('button', { class: 'btn', type: 'button', onClick: () => this.go({ kind: 'home' }) }, 'Back'),
      ),
      h('pre', { class: 'log' }, text),
      h('div', { class: 'row between' },
        h('button', {
          class: 'btn danger', type: 'button',
          onClick: () => {
            if (!window.confirm('Discard this run and its log?')) return;
            this.store.set(discardRun(this.store.get(), id));
            this.go({ kind: 'home' });
          },
        }, 'Discard run'),
        h('button', {
          class: 'btn primary', type: 'button',
          onClick: async () => this.toast((await copyText(text)) ? 'Log copied.' : 'Could not copy. Select the text instead.'),
        }, 'Copy log'),
      ),
    );
  }

  /* ---------- export ---------- */

  private exporter(state: AppState): HTMLElement {
    const text = state.protocols.map((p) => p.source.trim()).join('\n\n\n');
    const area = h('textarea', { class: 'editor', rows: 16, readonly: true, 'aria-label': 'All protocols as text' });
    area.value = text;
    return h('section', { class: 'stack' },
      h('div', { class: 'row between' },
        h('h2', {}, 'Export'),
        h('button', { class: 'btn', type: 'button', onClick: () => this.go({ kind: 'home' }) }, 'Back'),
      ),
      h('p', { class: 'meta' }, 'All protocols as plain text. Keep a copy somewhere safe; paste it into New to restore.'),
      area,
      h('div', { class: 'row end' },
        h('button', {
          class: 'btn primary', type: 'button',
          onClick: async () => this.toast((await copyText(text)) ? 'Copied.' : 'Could not copy. Select the text instead.'),
        }, 'Copy all'),
      ),
    );
  }
}
