import {
  activeRun, addNote, deleteProtocol, discardPastRun, discardRun, filledCount, getProtocol, isRecipe,
  isScalableProtocol, lastUsedValues, libraryOf, openProtocol, runLog, saveProtocol, scaleOf, setScale, setValue, setValues,
  stepLabel,
} from '../core/app';
import { formatTimer } from '../core/duration';
import {
  BLANK, blankTotal, ingredientAmount, NEW_PROTOCOL_TEMPLATE, parseProtocol, protocolFromSource, resolveStep, stepLines,
} from '../core/parse';
import { NEW_RECIPE_TEMPLATE } from '../data/templates';
import type { AppState, Ingredient, LibraryKind, Protocol } from '../core/types';
import { glassesText } from '../glasses/text';
import type { Store } from '../store';
import { h } from './dom';
import {
  batchAmountText, cardMeta, dayKey, deleteConfirmLabel, deletedMessage, factorText, finishedChip, homeKey, isCurrentRun, isUserCommit,
  listRedraw, logKey, readBatchNumber, runsOf, saveOutcome, shownRun, tabTapOutcome, titleNotice, valuesDiffer, writtenStepCount,
} from './library';
import { exportText, inLibrary, splitProtocols } from './split';
import { createCalcView } from './views/calc';
import { createCalendarView } from './views/calendar';
import { glassesStateOf, type BaseViewContext, type PhoneView, type ViewContext } from './views/context';
import { createSetupView } from './views/setup';
import { createTimersView } from './views/timers';

type TabId = LibraryKind | 'timers' | 'calendar' | 'tools' | 'setup';

type View =
  | { kind: 'home' }
  | { kind: 'edit'; id: string | null; text: string; original: string }
  | { kind: 'log'; id: string; startedAt?: number; note?: string }
  | { kind: 'values'; id: string }
  | { kind: 'export' };

export interface GlassesStatus {
  /** 'preview' = plain browser, no glasses bridge. */
  mode: 'preview' | 'connected' | 'disconnected' | 'closed';
  battery?: number;
}

export interface UiOptions {
  root: HTMLElement;
  tabs: HTMLElement;
  statusEl: HTMLElement;
  toastEl: HTMLElement;
  store: Store<AppState>;
  version: string;
  /** What the tab views are given; the shell adds what it knows about the glasses (see ViewContext). */
  views: BaseViewContext;
  /** Puts the app back on the glasses after it was closed there. */
  reopenGlasses(): void;
}

const TABS: { id: TabId; label: string }[] = [
  { id: 'protocol', label: 'Protocols' },
  { id: 'recipe', label: 'Recipes' },
  { id: 'timers', label: 'Timers' },
  { id: 'calendar', label: 'Calendar' },
  { id: 'tools', label: 'Tools' },
  { id: 'setup', label: 'Setup' },
];

const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const stamp = (t: number) => `${new Date(t).toLocaleDateString()} ${clock(t)}`;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const LIST_NAME: Record<LibraryKind, string> = { protocol: 'Protocols', recipe: 'Recipes' };

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = h('textarea', { style: 'position:fixed;opacity:0;font-size:16px' });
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

/**
 * A button that needs a second tap within four seconds: the phone page cannot rely on confirm() dialogs.
 * A second label given as a function is made when the button is armed, so it can say what is at stake at that moment.
 */
function confirmButton(label: string, confirmLabel: string | (() => string), action: () => void, className = 'btn danger'): HTMLButtonElement {
  let armed: ReturnType<typeof setTimeout> | undefined;
  const button = h('button', { class: className, type: 'button' }, label);
  button.addEventListener('click', () => {
    if (armed === undefined) {
      button.textContent = typeof confirmLabel === 'function' ? confirmLabel() : confirmLabel;
      armed = setTimeout(() => {
        armed = undefined;
        button.textContent = label;
      }, 4000);
      return;
    }
    clearTimeout(armed);
    armed = undefined;
    button.textContent = label;
    action();
  });
  return button;
}

export class PhoneUi {
  private tab: TabId = 'protocol';
  private view: View = { kind: 'home' };
  private status: GlassesStatus = { mode: 'preview' };
  private toastTimer: ReturnType<typeof setTimeout> | undefined;
  private lastHomeKey = '';
  /** The day the library list was drawn on: its chips say "yesterday". */
  private homeDay = '';
  /** The store changed while a field of the list was in use: the list is drawn again when the field is left. */
  private homeStale = false;
  /** True while a view is being put on the page: a "change" event fired then is not the user entering a number. */
  private drawing = false;
  /** True while a batch size is being stored: its card is brought up to date in place, the list is not drawn again under the tap. */
  private applying = false;
  private readonly mounted = new Map<TabId, PhoneView>();
  private readonly viewContext: ViewContext;
  private logText: HTMLElement | undefined;
  private logShown = '';
  private noteField: HTMLInputElement | undefined;
  private valueFields: HTMLInputElement[] = [];
  private valuesStale = false;
  /** A finger (or the mouse button) is down. What would move or remove the buttons waits in `afterRelease` until it is up. */
  private pressed = false;
  private afterRelease: (() => void)[] = [];
  /** Set for four seconds after a tab tap that would have thrown typed text away. */
  private tabDiscard: ReturnType<typeof setTimeout> | undefined;
  private lastTick = 0;

  constructor(private readonly options: UiOptions) {
    this.viewContext = {
      ...options.views,
      glassesState: () => glassesStateOf(this.status.mode, options.views.glassesConnected()),
      showOnGlasses: () => {
        if (this.status.mode === 'closed') options.reopenGlasses();
      },
    };
    options.store.subscribe(() => this.onState());
    // What was held back while a field was in use is drawn once the field is left.
    options.root.addEventListener('focusout', () => {
      if (this.homeStale || this.valuesStale) this.drawLater();
    });
    document.addEventListener('pointerdown', () => {
      this.pressed = true;
    }, true);
    const released = () => {
      this.pressed = false;
      this.afterRelease.splice(0).forEach((run) => this.afterPress(run));
    };
    document.addEventListener('pointerup', released, true);
    document.addEventListener('pointercancel', released, true);
    this.renderTabs();
    this.render();
  }

  private get store(): Store<AppState> {
    return this.options.store;
  }

  setStatus(status: GlassesStatus): void {
    this.status = status;
    this.renderStatus();
  }

  toast(message: string): void {
    const el = this.options.toastEl;
    el.textContent = message;
    el.classList.add('is-on');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => el.classList.remove('is-on'), 3500);
  }

  /** Called twice a second: lets the live views (countdowns) keep time. */
  tick(): void {
    const now = Date.now();
    if (now - this.lastTick < 900) return;
    this.lastTick = now;
    if (this.isLibraryTab()) {
      // "Finished yesterday" has to change at midnight although nothing in the store does.
      if (this.view.kind === 'home' && dayKey(now) !== this.homeDay) this.onState();
      return;
    }
    this.mounted.get(this.tab)?.update(this.store.get());
  }

  private isLibraryTab(): boolean {
    return this.tab === 'protocol' || this.tab === 'recipe';
  }

  private go(view: View): void {
    this.view = view;
    this.lastHomeKey = '';
    this.logText = undefined;
    this.render();
    this.options.root.scrollIntoView({ block: 'start' });
  }

  /** Typed text that is not saved yet: a changed protocol text, or a run-log note that was not added. */
  private draft(): 'text' | 'note' | undefined {
    if (this.view.kind === 'edit' && this.view.text !== this.view.original) return 'text';
    if (this.view.kind === 'log' && this.view.note?.trim()) return 'note';
    return undefined;
  }

  private selectTab(tab: TabId): void {
    const draft = this.draft();
    const fromLibrary = this.isLibraryTab();
    const outcome = tabTapOutcome({
      sameTab: tab === this.tab, home: this.view.kind === 'home', dirty: draft !== undefined, fromLibrary,
      toLibrary: tab === 'protocol' || tab === 'recipe', armed: this.tabDiscard !== undefined,
    });
    if (outcome === 'ignore') return;
    if (outcome === 'warn') {
      // The tabs sit right above the editor: one stray tap must not cost a typed protocol.
      this.toast(`Unsaved ${draft}: tap again to discard`);
      this.tabDiscard = setTimeout(() => {
        this.tabDiscard = undefined;
      }, 4000);
      return;
    }
    clearTimeout(this.tabDiscard);
    this.tabDiscard = undefined;
    if (outcome === 'keep' && fromLibrary) this.toast(`Unsaved ${draft} kept under ${LIST_NAME[this.tab as LibraryKind]}.`);
    this.mounted.get(this.tab)?.hide?.();
    this.tab = tab;
    // 'keep': the editor (or the log with its note) is shown again as it was left.
    if (outcome === 'reset') this.view = { kind: 'home' };
    this.lastHomeKey = '';
    this.logText = undefined;
    this.renderTabs();
    this.render();
  }

  /** Whether a field of the library views has the focus. */
  private typing(): boolean {
    const el = document.activeElement;
    return el instanceof HTMLInputElement && this.options.root.contains(el);
  }

  /**
   * Runs something that moves or replaces what is on the page once the tap in progress is over.
   * Leaving a field by tapping a button enters the field's number first; if the page changed
   * under the finger at that moment, the button would never get its tap.
   */
  private afterPress(run: () => void): void {
    setTimeout(() => {
      if (this.pressed) this.afterRelease.push(run);
      else run();
    }, 0);
  }

  /** Draws what was held back, once the tap or key that ended the typing has been dealt with. */
  private drawLater(): void {
    this.afterPress(() => {
      if ((this.homeStale || this.valuesStale) && this.isLibraryTab() && !this.typing()) this.render();
    });
  }

  /**
   * Store changes redraw the lists, the log and the values form, but never a field someone is
   * typing in: a redraw would take the field away, and with it the digits typed so far (some
   * browsers even hand them on as if they had been entered).
   */
  private onState(): void {
    if (!this.isLibraryTab()) {
      this.mounted.get(this.tab)?.update(this.store.get());
      return;
    }
    if (this.view.kind === 'home') {
      const redraw = listRedraw({ same: this.currentHomeKey() === this.lastHomeKey, fieldInUse: this.typing() || this.applying });
      if (redraw === 'later') this.homeStale = true;
      else if (redraw === 'now') this.render();
    } else if (this.view.kind === 'log') this.refreshLog();
    else if (this.view.kind === 'values') this.refreshValues();
  }

  private currentHomeKey(): string {
    return homeKey(this.store.get(), this.tab as LibraryKind, dayKey(Date.now()));
  }

  private renderTabs(): void {
    const buttons = TABS.map(({ id, label }) =>
      h('button', {
        class: `tab${id === this.tab ? ' is-on' : ''}`, type: 'button', role: 'tab', 'aria-selected': id === this.tab ? 'true' : 'false', 'data-tab': id,
        onClick: () => this.selectTab(id),
      }, label),
    );
    this.options.tabs.replaceChildren(...buttons);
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
      children.push(h('button', { class: 'link', type: 'button', onClick: () => this.options.reopenGlasses() }, 'Reopen'));
    }
    this.options.statusEl.replaceChildren(...children);
  }

  private mountView(tab: TabId): PhoneView {
    const existing = this.mounted.get(tab);
    if (existing) return existing;
    const ctx = this.viewContext;
    const view = tab === 'timers' ? createTimersView(ctx)
      : tab === 'calendar' ? createCalendarView(ctx)
      : tab === 'tools' ? createCalcView(ctx)
      : createSetupView(ctx, { version: this.options.version });
    this.mounted.set(tab, view);
    return view;
  }

  /**
   * Puts a view on the page. Taking a focused field off the page makes some browsers fire its
   * "change" event; `drawing` tells the fields that this is the page changing, not the user.
   */
  private put(node: HTMLElement): void {
    this.drawing = true;
    try {
      this.options.root.replaceChildren(node);
    } finally {
      this.drawing = false;
    }
  }

  private render(): void {
    this.renderStatus();
    this.homeStale = false;
    this.valuesStale = false;
    const state = this.store.get();
    if (!this.isLibraryTab()) {
      const view = this.mountView(this.tab);
      view.update(state);
      if (this.options.root.firstElementChild !== view.element) this.put(view.element);
      return;
    }
    switch (this.view.kind) {
      case 'home': {
        const list = this.tab as LibraryKind;
        this.homeDay = dayKey(Date.now());
        const key = homeKey(state, list, this.homeDay);
        if (key === this.lastHomeKey) return;
        this.lastHomeKey = key;
        this.put(this.home(state, list));
        // If putting the list up changed the store after all, a newer list was drawn inside
        // that call and this older one now covers it: draw again, so the list is what is stored.
        if (this.lastHomeKey !== key || this.store.get() !== state) {
          this.lastHomeKey = '';
          this.render();
        }
        return;
      }
      case 'edit':
        this.put(this.editor(this.view));
        return;
      case 'log':
        this.put(this.log(state, this.view));
        return;
      case 'values':
        this.put(this.valuesForm(state, this.view.id));
        return;
      case 'export':
        this.put(this.exporter(state));
        return;
    }
  }

  /* ---------- library ---------- */

  private home(state: AppState, list: LibraryKind): HTMLElement {
    const cards = libraryOf(state, list).map((protocol) => this.card(state, protocol));
    const template = list === 'recipe' ? NEW_RECIPE_TEMPLATE : NEW_PROTOCOL_TEMPLATE;
    return h('section', { class: 'stack' },
      h('div', { class: 'row between' },
        h('h2', {}, list === 'recipe' ? 'Recipes' : 'Protocols'),
        h('div', { class: 'row' },
          h('button', { class: 'btn', type: 'button', onClick: () => this.go({ kind: 'export' }) }, 'Export'),
          h('button', { class: 'btn primary', type: 'button', 'data-action': 'new', onClick: () => this.go({ kind: 'edit', id: null, text: template, original: template }) }, 'New'),
        ),
      ),
      cards.length
        ? h('ul', { class: 'cards' }, ...cards)
        : h('p', { class: 'empty' }, list === 'recipe' ? 'No recipes yet. Tap New and write one: an ingredient list makes it a recipe.' : 'No protocols yet. Tap New and paste or type one.'),
    );
  }

  private card(state: AppState, protocol: Protocol): HTMLElement {
    const run = state.runs[protocol.id];
    const active = activeRun(state, protocol.id);
    const past = state.history[protocol.id]?.length ?? 0;
    const blanks = blankTotal(protocol);
    const filled = filledCount(state, protocol);
    const scale = scaleOf(state, protocol.id);
    const meta = h('p', { class: 'meta' }, cardMeta(protocol, scale));

    let chip: HTMLElement | false = false;
    if (active) {
      chip = h('span', { class: 'chip chip-live' }, `In progress · step ${active.stepIndex + 1}/${protocol.steps.length}`);
    } else if (run?.finishedAt !== undefined) {
      chip = h('span', { class: 'chip' }, finishedChip(run, protocol, Date.now()));
    }

    return h('li', { class: 'card', 'data-id': protocol.id },
      h('div', { class: 'card-head' }, h('h3', {}, protocol.title), chip),
      meta,
      !active && isScalableProtocol(protocol) ? this.scaleRow(protocol, scale, (stored) => {
        meta.textContent = cardMeta(protocol, stored);
      }) : false,
      h('div', { class: 'row wrap' },
        h('button', {
          class: 'btn primary', type: 'button', 'data-action': 'open', disabled: protocol.steps.length === 0,
          onClick: () => {
            this.store.set(openProtocol(this.store.get(), protocol.id));
            // "Open" has to show something even if the app was closed on the glasses.
            this.viewContext.showOnGlasses();
            document.getElementById('glasses')?.scrollIntoView({ block: 'start' });
          },
        }, active ? 'Resume on glasses' : 'Open on glasses'),
        h('button', { class: 'btn', type: 'button', 'data-action': 'edit', onClick: () => this.go({ kind: 'edit', id: protocol.id, text: protocol.source, original: protocol.source }) }, 'Edit'),
        blanks ? h('button', {
          class: `btn${filled < blanks ? ' attention' : ''}`, type: 'button', 'data-action': 'values',
          onClick: () => this.go({ kind: 'values', id: protocol.id }),
        }, `Fill in values ${filled}/${blanks}`) : false,
        run || past ? h('button', { class: 'btn', type: 'button', 'data-action': 'log', onClick: () => this.go({ kind: 'log', id: protocol.id }) }, past ? `Run log (${past + (run ? 1 : 0)})` : 'Run log') : false,
      ),
    );
  }

  /**
   * Batch size for the next run: a factor, or the amount to make when the recipe states its batch.
   * A number counts once the user commits it (Enter, or leaving the field). The card is then
   * brought up to date where it stands (`shown` gets the stored scale for the rest of it), so
   * the button whose tap ended the typing is still there to take that tap.
   */
  private scaleRow(protocol: Protocol, scale: number, shown: (stored: number) => void): HTMLElement {
    const id = protocol.id;
    const base = protocol.makes?.amount && protocol.makes.amount.value > 0 ? protocol.makes.amount : undefined;
    const factor = h('input', {
      class: 'field scale-field', type: 'text', inputmode: 'decimal', autocomplete: 'off', 'aria-label': `Scale factor for ${protocol.title}`, 'data-scale': id,
    });
    // The batch in the unit the recipe states it in: typing 250 for a 500 mL recipe means half.
    const amount = base ? h('input', {
      class: 'field scale-field', type: 'text', inputmode: 'decimal', autocomplete: 'off', 'aria-label': `Amount of ${protocol.title} to make, in ${base.unit}`,
    }) : undefined;
    const reset = h('button', { class: 'btn small', type: 'button', 'data-action': 'scale-reset', onClick: () => apply(1) }, 'Reset');

    /** Shows what is stored, whatever was typed. */
    const show = (): void => {
      const stored = scaleOf(this.store.get(), id);
      factor.value = factorText(stored);
      if (amount && base) amount.value = batchAmountText(base.value, stored);
      shown(stored);
      // Reset coming or going can move the buttons below by a line: only once the tap is over.
      this.afterPress(() => {
        reset.hidden = scaleOf(this.store.get(), id) === 1;
      });
    };
    const apply = (value: number): void => {
      if (!(value > 0) || !Number.isFinite(value) || value > 1000) {
        this.toast('Scale has to be a number above 0.');
        show();
        return;
      }
      if (activeRun(this.store.get(), id)) {
        // The row can still be on screen if the run was started from the glasses while a field had the focus.
        this.toast('A run is in progress: the batch is fixed until it ends.');
        this.homeStale = true;
        show();
        return;
      }
      const next = setScale(this.store.get(), id, value);
      // Nothing but this card changes, so the list is not drawn again. Unless something else is
      // already waiting to be drawn: then the whole list follows once this tap is over.
      if (!this.homeStale) this.lastHomeKey = homeKey(next, this.tab as LibraryKind, this.homeDay);
      this.applying = true;
      try {
        this.store.set(next);
      } finally {
        this.applying = false;
      }
      show();
      if (this.homeStale) this.drawLater();
    };
    const commit = (field: HTMLInputElement, toScale: (typed: number) => number) => (): void => {
      // Not while the page is being rebuilt: a field taken off the page did not have its number entered.
      if (!isUserCommit({ drawing: this.drawing, onPage: field.isConnected })) return;
      const read = readBatchNumber(field.value);
      if (read.ok) return apply(toScale(read.value));
      this.toast(read.message);
      show();
    };
    factor.addEventListener('change', commit(factor, (typed) => typed));
    const row = h('div', { class: 'row wrap scale-row' }, h('label', { class: 'meta' }, 'Scale ×', factor));
    if (amount && base) {
      amount.addEventListener('change', commit(amount, (typed) => typed / base.value));
      row.append(h('label', { class: 'meta' }, 'makes', amount, base.unit));
    }
    row.append(reset);
    factor.value = factorText(scale);
    if (amount && base) amount.value = batchAmountText(base.value, scale);
    reset.hidden = scale === 1;
    return row;
  }

  /* ---------- editor ---------- */

  private editor(view: Extract<View, { kind: 'edit' }>): HTMLElement {
    const area = h('textarea', {
      class: 'editor', spellcheck: 'false', autocapitalize: 'off', autocorrect: 'off', autocomplete: 'off', rows: 16,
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
      const before = view.id ? getProtocol(state, view.id) : undefined;
      // A text without steps cannot carry a run: saving it over a protocol with a record would strand that record.
      if (view.id && (state.runs[view.id] || state.history[view.id]?.length) && !protocolFromSource(parts[0], now, { id: view.id }).steps.length) {
        this.toast('This text has no steps, and this protocol has a run record. Add a step, or delete the protocol.');
        return;
      }
      const filledBefore = before ? filledCount(state, before) : 0;
      const kinds: LibraryKind[] = [];
      let skipped = 0;
      parts.forEach((source, i) => {
        // Editing an existing protocol keeps its id (and its run); extra "# Title" blocks become new protocols.
        const existing = i === 0 && view.id ? { id: view.id } : undefined;
        // A new block that the library already holds word for word is left out: an export pasted
        // back to restore must not double everything that is still there.
        if (!existing && inLibrary(source, state.protocols)) {
          skipped++;
          return;
        }
        const protocol = protocolFromSource(source, now, existing);
        state = saveProtocol(state, protocol);
        kinds.push(isRecipe(protocol) ? 'recipe' : 'protocol');
      });
      this.store.set(state);
      const after = view.id ? getProtocol(state, view.id) : undefined;
      const lost = after ? filledBefore - filledCount(state, after) : 0;
      // The text decides the list (an Ingredients list makes a recipe): go where the saved item is, and say so.
      const outcome = saveOutcome({ kinds, skipped, lostValues: lost }, this.tab as LibraryKind);
      this.toast(outcome.message);
      if (outcome.tab !== this.tab) {
        this.tab = outcome.tab;
        this.renderTabs();
      }
      this.go({ kind: 'home' });
    };

    const leave = () => this.go({ kind: 'home' });
    const cancel = h('button', { class: 'btn', type: 'button' }, 'Cancel');
    let discardArmed = false;
    cancel.addEventListener('click', () => {
      // Typed work is not thrown away by one stray tap.
      if (area.value === view.original || discardArmed) return leave();
      discardArmed = true;
      cancel.textContent = 'Discard changes?';
      setTimeout(() => {
        discardArmed = false;
        cancel.textContent = 'Cancel';
      }, 4000);
    });

    const running = view.id ? activeRun(this.store.get(), view.id) : undefined;
    return h('section', { class: 'stack' },
      h('div', { class: 'row between' },
        h('h2', {}, view.id ? 'Edit' : 'New'),
        cancel,
      ),
      running ? h('p', { class: 'notice' }, 'A run of this protocol is in progress. Its checked-off steps and timers follow their steps by text, so reword a step only if you mean it as a new one.') : false,
      this.help(),
      area,
      h('div', { class: 'row between' },
        // Deleting takes the run in progress, its timers and every run record along: the second label says so.
        view.id ? confirmButton('Delete', () => deleteConfirmLabel(this.store.get(), view.id!), () => {
          const before = this.store.get();
          this.store.set(deleteProtocol(before, view.id!));
          this.toast(deletedMessage(before, view.id!));
          leave();
        }, 'btn danger wrap') : h('span', {}),
        h('button', { class: 'btn primary', type: 'button', 'data-action': 'save', onClick: save }, 'Save'),
      ),
      h('h3', { class: 'sub' }, 'How it will read on the glasses'),
      parsed,
    );
  }

  private help(): HTMLElement {
    const rows: [string, string][] = [
      ['# Title', 'The first line is the name.'],
      ['Materials:', 'Then one item per line.'],
      ['## Day 1', 'A section heading (optional).'],
      ['1. Step text', 'One step per line.'],
      ['   ! Warning', 'Shown under the step, marked ▲.'],
      ['   > Note', 'A note under the step (or just indent the line).'],
      ['15.2  TITLE', 'A note card: code, two spaces, title; its lines follow; a blank line or the next card ends it. Cards paste in as they are.'],
      ['for 10 min · 2 h · 3 × 5 min · 2-3 min', 'A time in the text becomes the step\'s timer (rounds and ranges too).'],
      ['[10m] [1h30m] [5m x3] [2-3m]', 'Sets the timer explicitly.'],
      ['[x5]', 'A tally: one tap per repetition.'],
      ['[stop] or a step starting with STOP', 'A stop point, confirmed with two taps.'],
      ['[-]', 'No timer for this step.'],
      ['____', 'A value you fill in on the phone before the run.'],
      ['Makes: 500 mL', 'Batch size of a recipe.'],
      ['Ingredients:', 'Then "- 25 mL stock A" lines: makes it a recipe, each ingredient is ticked off.'],
      ['{500 mL}', 'An amount in a step that scales with the batch.'],
    ];
    return h('details', { class: 'help' },
      h('summary', {}, 'How to write a protocol or recipe'),
      h('dl', { class: 'help-list' }, ...rows.flatMap(([code, meaning]) => [h('dt', {}, code), h('dd', {}, meaning)])),
      h('p', { class: 'meta' }, 'Several "# Title" blocks in one text are saved as several protocols.'),
    );
  }

  private parsedPreview(text: string): HTMLElement {
    const parts = splitProtocols(text);
    if (!parts.length) return h('p', { class: 'empty' }, 'Start typing to see the steps.');
    const blocks = parts.map((source) => {
      const protocol = parseProtocol(source);
      let section: string | undefined;
      // The steps in the order the glasses go through them: written steps as lists, the
      // ingredients as a table where they stand among them. Every row carries its step number.
      const lists: HTMLElement[] = [];
      let rows: HTMLElement[] = [];
      let ingredients: HTMLElement[] = [];
      const flush = () => {
        if (rows.length) lists.push(h('ol', { class: 'steps' }, ...rows));
        if (ingredients.length) lists.push(h('table', { class: 'ingredients' }, h('tbody', {}, ...ingredients)));
        rows = [];
        ingredients = [];
      };
      protocol.steps.forEach((raw, index) => {
        const number = String(index + 1);
        if (raw.ingredient) {
          if (rows.length) flush();
          ingredients.push(this.ingredientRow(raw.ingredient, number));
          return;
        }
        if (ingredients.length) flush();
        const step = resolveStep(raw, [], 1);
        if (step.section !== section) {
          section = step.section;
          if (section) rows.push(h('li', { class: 'section' }, section));
        }
        // A character the glasses cannot draw is shown there as "?": say so before the bench does.
        const lines = [step.text, ...step.body, ...step.warnings, ...step.notes];
        const unreadable = lines.some((line) => glassesText(line).split('?').length > line.split('?').length);
        rows.push(h('li', { class: 'step' },
          h('span', { class: 'num' }, number),
          h('div', {},
            h('p', {}, step.text,
              step.timer ? h('span', { class: 'chip chip-timer' }, formatTimer(step.timer)) : false,
              step.count ? h('span', { class: 'chip chip-timer' }, `tally × ${step.count}`) : false,
              step.hold ? h('span', { class: 'chip chip-stop' }, 'stop point') : false,
              unreadable ? h('span', { class: 'chip chip-stop' }, 'has a character the glasses show as ?') : false,
            ),
            ...step.body.map((line) => h('p', { class: 'body-line' }, line)),
            ...step.warnings.map((w) => h('p', { class: 'warn' }, `▲ ${w}`)),
            ...step.notes.map((n) => h('p', { class: 'note' }, n)),
          ),
        ));
      });
      flush();
      const steps = writtenStepCount(protocol);
      const notice = titleNotice(protocol.title, source);
      return h('div', { class: 'parsed-block' },
        h('h4', {}, protocol.title),
        notice ? h('p', { class: 'notice', 'data-role': 'title-notice' }, notice) : false,
        h('p', { class: 'meta' }, [
          protocol.ingredients.length ? `Recipe · ${plural(protocol.ingredients.length, 'ingredient')}` : '',
          protocol.makes ? `makes ${protocol.makes.text}` : '',
          plural(steps, 'step'),
          protocol.materials.length ? plural(protocol.materials.length, 'material') : '',
          blankTotal(protocol) ? `${plural(blankTotal(protocol), 'value')} to fill in` : '',
        ].filter(Boolean).join(' · ')),
        ...lists,
        steps ? false : h('p', { class: 'empty' }, 'No steps found yet.'),
      );
    });
    return h('div', { class: 'stack' }, ...blocks);
  }

  /** One ingredient of the preview table. One that is only a count ("24 coverslips") has no name: its amount takes the name's place too. */
  private ingredientRow(ingredient: Ingredient, number: string): HTMLElement {
    const amount = ingredientAmount(ingredient, 1);
    return h('tr', {},
      h('td', { class: 'num' }, number),
      ...(ingredient.name
        ? [h('td', {}, ingredient.name), h('td', { class: 'amount' }, amount || '—')]
        : [h('td', { colspan: 2 }, amount || '—')]),
      h('td', { class: 'meta' }, ingredient.note ?? ''),
    );
  }

  /* ---------- run log ---------- */

  private logTextOf(state: AppState, view: Extract<View, { kind: 'log' }>): string | undefined {
    const protocol = getProtocol(state, view.id);
    const run = shownRun(state, view.id, view.startedAt);
    if (!protocol || !run) return undefined;
    return runLog(protocol, run, stamp, state.values[view.id]);
  }

  /**
   * Updates the log text in place, so a note being typed keeps its field, focus and keyboard.
   * When a run came or went, or another run became the current one (a restart on the glasses),
   * the whole view is built again: its picker, note form and buttons were about the old run.
   */
  private refreshLog(): void {
    if (this.view.kind !== 'log' || !this.logText) return;
    const state = this.store.get();
    if (logKey(state, this.view.id, this.view.startedAt) !== this.logShown) {
      const typing = !!this.noteField && document.activeElement === this.noteField;
      this.render();
      // The typed note is carried over (it is kept on the view); so is the keyboard.
      if (typing) this.noteField?.focus({ preventScroll: true });
      return;
    }
    const text = this.logTextOf(state, this.view);
    if (text === undefined) this.render();
    else if (this.logText.textContent !== text) this.logText.textContent = text;
  }

  private log(state: AppState, view: Extract<View, { kind: 'log' }>): HTMLElement {
    const id = view.id;
    const protocol = getProtocol(state, id);
    const runs = runsOf(state, id);
    const text = this.logTextOf(state, view);
    const run = shownRun(state, id, view.startedAt);
    const back = h('button', { class: 'btn', type: 'button', onClick: () => this.go({ kind: 'home' }) }, 'Back');
    this.logShown = logKey(state, id, view.startedAt);
    this.noteField = undefined;
    if (!protocol || !run || text === undefined) {
      return h('section', { class: 'stack' }, h('p', { class: 'empty' }, 'No run recorded for this protocol.'), back);
    }
    const isCurrent = isCurrentRun(state, id, run.startedAt);
    const pre = h('pre', { class: 'log' }, text);
    this.logText = pre;

    const picker = runs.length > 1
      ? h('label', { class: 'meta' }, 'Run ',
        (() => {
          const select = h('select', { class: 'field', 'aria-label': 'Which run' },
            ...runs.map((r) => {
              const option = h('option', { value: String(r.startedAt) }, `${stamp(r.startedAt)}${r.finishedAt === undefined && isCurrentRun(state, id, r.startedAt) ? ' · in progress' : ''}`);
              if (r.startedAt === run.startedAt) option.selected = true;
              return option;
            }));
          // A note typed so far goes along: looking at another run must not lose it.
          select.addEventListener('change', () => this.go({ kind: 'log', id, startedAt: Number(select.value), note: view.note }));
          return select;
        })())
      : false;

    const noteInput = h('input', {
      class: 'field', type: 'text', placeholder: 'Observation, deviation, lot number…', 'aria-label': 'Note for the run log', enterkeyhint: 'done', autocomplete: 'off',
    });
    noteInput.value = view.note ?? '';
    noteInput.addEventListener('input', () => {
      view.note = noteInput.value;
    });
    if (isCurrent) this.noteField = noteInput;
    const noteForm = isCurrent ? h('form', {
      class: 'row note-form',
      onSubmit: (event: Event) => {
        event.preventDefault();
        const value = noteInput.value.trim();
        if (!value) return;
        // Decided now, not when the view was drawn: the note must go into the run that is shown.
        const live = this.store.get();
        if (!isCurrentRun(live, id, run.startedAt)) {
          this.toast('This run is over: the note was not added.');
          this.render();
          return;
        }
        this.store.set(addNote(live, id, value, Date.now()));
        noteInput.value = '';
        view.note = undefined;
        this.toast('Note added to the log.');
      },
    }, noteInput, h('button', { class: 'btn', type: 'submit' }, 'Add note'))
      : view.note?.trim() ? h('p', { class: 'notice', 'data-role': 'note-waiting' }, `Not added: "${view.note.trim()}". A note can only go to the current run.`) : false;

    return h('section', { class: 'stack' },
      h('div', { class: 'row between' }, h('h2', {}, 'Run log'), back),
      picker,
      pre,
      noteForm,
      h('div', { class: 'row between' },
        confirmButton('Discard this run', 'Tap again to discard', () => {
          // The run that is shown, wherever it is by now: never another one.
          const live = this.store.get();
          this.store.set(isCurrentRun(live, id, run.startedAt) ? discardRun(live, id) : discardPastRun(live, id, run.startedAt));
          this.go({ kind: 'home' });
        }),
        h('button', {
          class: 'btn primary', type: 'button',
          onClick: async () => this.toast((await copyText(pre.textContent ?? '')) ? 'Log copied.' : 'Could not copy. Select the text instead.'),
        }, 'Copy log'),
      ),
    );
  }

  /* ---------- fill-in values ---------- */

  /**
   * Keeps the form on what is stored. The values belong to one run: when that run is finished
   * on the glasses they are cleared, and a form still showing them would promise the next run
   * a value it does not have. The field being typed in is left alone until it is left.
   */
  private refreshValues(): void {
    if (this.view.kind !== 'values') return;
    const stored = this.store.get().values[this.view.id];
    if (!valuesDiffer(this.valueFields.map((field) => field.value), stored)) return;
    if (!this.typing()) {
      this.render();
      return;
    }
    this.valueFields.forEach((field, blank) => {
      if (field !== document.activeElement) field.value = stored?.[blank] ?? '';
    });
    this.valuesStale = true;
  }

  private valuesForm(state: AppState, id: string): HTMLElement {
    this.valueFields = [];
    const protocol = getProtocol(state, id);
    if (!protocol || !blankTotal(protocol)) {
      return h('section', { class: 'stack' },
        h('p', { class: 'empty' }, 'This protocol has no values to fill in.'),
        h('button', { class: 'btn', type: 'button', onClick: () => this.go({ kind: 'home' }) }, 'Back'),
      );
    }
    const values = state.values[id] ?? [];
    const scale = scaleOf(state, id);
    const blocks = protocol.steps.flatMap((raw, stepIndex) => {
      if (!raw.blankCount) return [];
      const step = resolveStep(raw, [], scale);
      let index = raw.blankStart;
      const rows = stepLines(step).flatMap((line, lineIndex) => {
        const parts = line.text.split(BLANK);
        // Lines without blanks are shown for context (the title is already the block heading).
        if (parts.length === 1) return lineIndex === 0 ? [] : [h('p', { class: 'meta' }, line.text)];
        const row = h('p', { class: 'fill-line' });
        parts.forEach((part, i) => {
          if (part) row.append(part);
          if (i === parts.length - 1) return;
          const blank = index++;
          const input = h('input', {
            class: 'field fill', type: 'text', inputmode: 'text', autocapitalize: 'off', autocorrect: 'off', autocomplete: 'off',
            maxlength: 40, // a value stands inside a step on a small display
            'aria-label': `Value ${blank + 1} for ${stepLabel(step, stepIndex)}`, 'data-blank': blank,
            onInput: () => this.store.set(setValue(this.store.get(), id, blank, input.value)),
          });
          input.value = values[blank] ?? '';
          this.valueFields[blank] = input;
          row.append(input);
        });
        return [row];
      });
      return [h('div', { class: 'parsed-block' }, h('h4', {}, stepLabel(step, stepIndex)), ...rows)];
    });
    const last = lastUsedValues(state, id);
    const empty = !values.some((v) => v?.trim());
    return h('section', { class: 'stack' },
      h('div', { class: 'row between' },
        h('h2', {}, 'Fill in values'),
        h('button', { class: 'btn primary', type: 'button', 'data-action': 'values-done', onClick: () => this.go({ kind: 'home' }) }, 'Done'),
      ),
      h('p', { class: 'meta' }, `${protocol.title}. Values show in place of the blanks on the glasses and are written into the run log. They belong to one run: after it is finished they are cleared, so nothing old is carried into the next prep unseen. Fill them in before you put gloves on.`),
      last && empty ? h('button', {
        class: 'btn', type: 'button', 'data-action': 'values-last',
        onClick: () => {
          this.store.set(setValues(this.store.get(), id, last));
          this.go({ kind: 'values', id });
          this.toast('Copied from the last run. Check each value.');
        },
      }, 'Start from the last run\'s values') : false,
      ...blocks,
    );
  }

  /* ---------- export ---------- */

  private exporter(state: AppState): HTMLElement {
    const text = exportText(state.protocols);
    const area = h('textarea', { class: 'editor', rows: 16, readonly: true, 'aria-label': 'All protocols as text' });
    area.value = text;
    return h('section', { class: 'stack' },
      h('div', { class: 'row between' },
        h('h2', {}, 'Export'),
        h('button', { class: 'btn', type: 'button', onClick: () => this.go({ kind: 'home' }) }, 'Back'),
      ),
      h('p', { class: 'meta' }, 'All protocols and recipes as plain text. Keep a copy somewhere safe; paste it into New to restore.'),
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
