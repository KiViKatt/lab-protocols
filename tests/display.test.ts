import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeDebouncer } from '../src/glasses/input';
import type { Box, Page } from '../src/glasses/layout';

type DisplayModule = typeof import('../src/glasses/display');
type QueueModule = typeof import('../src/glasses/queue');

// The call queue is module state (one link, one queue). Each test gets its own copy so a
// call left hanging by one test cannot hold up the next.
let GlassesDisplay: DisplayModule['GlassesDisplay'];
let sameLayout: DisplayModule['sameLayout'];
let queue: QueueModule;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  ({ GlassesDisplay, sameLayout } = await import('../src/glasses/display'));
  queue = await import('../src/glasses/queue');
});

const text = (name: string, y: number, content: string, capture = false): Box => ({
  type: 'text', name, x: 0, y, w: 576, h: 40, content, color: 4, capture,
});

/** A step screen: same boxes for every step, only the texts differ. */
const stepPage = (n: number): Page => ({
  boxes: [text('head', 0, 'Day 0 isolation'), text('count', 40, `${n}/45`), text('body', 80, `Body of step ${n}`, true), text('status', 240, `Status of step ${n}`)],
});

const listPage = (items: string[]): Page => ({
  boxes: [text('head', 0, 'Jump to'), { type: 'list', name: 'list', x: 0, y: 40, w: 576, h: 200, items, capture: true }],
});

type Method = 'create' | 'rebuild' | 'upgrade';

/** A model of the glasses: remembers what each box shows, and can be told to misbehave. */
function fakeGlasses() {
  const glasses = {
    boxes: new Map<string, string>(),
    log: [] as string[],
    /** The call never answers and never reaches the glasses. */
    hang: (_method: Method, _data: any): boolean => false,
    /** The call is refused (false, or a failure code for create). */
    refuse: (_method: Method, _data: any): boolean => false,
    /** The call reaches the glasses, but the answer takes this long (ms). */
    slow: 0,
    count(method: string): number {
      return glasses.log.filter((entry) => entry.split(':')[0] === method).length;
    },
    /** The step number each box is showing, e.g. "3,3,3" when the screen is consistent. */
    steps(): string {
      return ['count', 'body', 'status'].map((name) => /\d+/.exec(glasses.boxes.get(name) ?? '')?.[0] ?? '-').join(',');
    },
  };
  const apply = (method: Method, data: any) => {
    if (method === 'upgrade') {
      glasses.boxes.set(data.containerName, data.content);
      return;
    }
    glasses.boxes.clear();
    for (const box of data.textObject ?? []) glasses.boxes.set(box.containerName, box.content);
    for (const box of data.listObject ?? []) glasses.boxes.set(box.containerName, box.itemContainer.itemName.join(' | '));
  };
  const call = (method: Method, ok: unknown, refused: unknown) => async (data: any) => {
    glasses.log.push(method === 'upgrade' ? `upgrade:${data.containerName}` : method);
    if (glasses.hang(method, data)) return new Promise<never>(() => undefined);
    if (glasses.refuse(method, data)) return refused;
    apply(method, data);
    if (glasses.slow) await new Promise((done) => setTimeout(done, glasses.slow));
    return ok;
  };
  const bridge: any = {
    createStartUpPageContainer: call('create', 0, 1),
    rebuildPageContainer: call('rebuild', true, false),
    textContainerUpgrade: call('upgrade', true, false),
    shutDownPageContainer: async () => true,
  };
  return { glasses, bridge };
}

const run = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('GlassesDisplay: a page the glasses did not take', () => {
  it('redraws the whole page after a text update that never answered, instead of leaving a mixed screen', async () => {
    const { glasses, bridge } = fakeGlasses();
    const errors: string[] = [];
    const display = new GlassesDisplay(bridge, (message) => errors.push(message));
    display.show(stepPage(2));
    await run(100);
    expect(glasses.steps()).toBe('2,2,2');

    // Tap: the app moves to step 3. The body and status updates arrive (they go first), the count update hangs once.
    let hung = 0;
    glasses.hang = (method, data) => method === 'upgrade' && data.containerName === 'count' && hung++ === 0;
    const page = stepPage(3);
    display.show(page);
    await run(6500);
    expect(glasses.steps()).toBe('2,3,3'); // body and status of step 3 under the count of step 2
    expect(errors).toHaveLength(1);
    expect(display.failed).toBe(true);
    expect(display.confirmed).toBeUndefined();
    expect(display.settled).toBe(false);

    await run(10 * 60_000);
    expect(glasses.steps()).toBe('3,3,3');
    expect(glasses.log.slice(-1)).toEqual(['rebuild']);
    expect(display.failed).toBe(false);
    expect(display.confirmed).toBe(page);
    expect(display.settled).toBe(true);
  });

  it('keeps sending a page that was refused at launch until the glasses accept it', async () => {
    const { glasses, bridge } = fakeGlasses();
    const display = new GlassesDisplay(bridge);
    glasses.refuse = () => true; // not ready yet
    const page = stepPage(1);
    display.show(page);
    await run(500);
    expect(display.confirmed).toBeUndefined();
    glasses.refuse = () => false;
    await run(10_000);
    expect(glasses.steps()).toBe('1,1,1');
    expect(display.confirmed).toBe(page);
    expect(display.settled).toBe(true);
  });

  it('retries with the newest page, not the one that failed', async () => {
    const { glasses, bridge } = fakeGlasses();
    const display = new GlassesDisplay(bridge);
    display.show(stepPage(2));
    await run(100);
    glasses.refuse = () => true;
    display.show(stepPage(3));
    await run(300);
    const newest = stepPage(5);
    display.show(stepPage(4));
    display.show(newest);
    glasses.refuse = () => false;
    glasses.log.length = 0;
    await run(60_000);
    expect(glasses.steps()).toBe('5,5,5');
    expect(glasses.log).toEqual(['rebuild']); // one redraw, of the newest page only
    expect(display.confirmed).toBe(newest);
  });

  it('waits 1, 2, 4, 8, 8 s between attempts while the glasses keep refusing, however often a page is shown', async () => {
    const { glasses, bridge } = fakeGlasses();
    const display = new GlassesDisplay(bridge);
    display.show(stepPage(1));
    await run(100);
    glasses.log.length = 0;
    glasses.refuse = () => true;
    const times: number[] = [];
    const rebuild = bridge.rebuildPageContainer;
    bridge.rebuildPageContainer = (data: any) => {
      times.push(Date.now());
      return rebuild(data);
    };
    // A running timer makes the app show a new page every half second.
    let n = 2;
    const tick = setInterval(() => display.show(stepPage(n++)), 500);
    await run(60_000);
    clearInterval(tick);
    expect(times.slice(1).map((t, i) => Math.round((t - times[i]) / 1000))).toEqual([1, 2, 4, 8, 8, 8, 8, 8, 8]);
    // Before the fix: 119 rebuilds and 119 creates in this minute.
    expect(glasses.count('rebuild')).toBe(10);
    expect(glasses.count('create')).toBe(1); // one attempt to create the page again, on the third refusal
  });

  it('starts again from a short wait once a page has been accepted', async () => {
    const { glasses, bridge } = fakeGlasses();
    const display = new GlassesDisplay(bridge);
    display.show(stepPage(1));
    await run(100);
    glasses.refuse = () => true;
    display.show(stepPage(2));
    await run(20_000); // now waiting 8 s between attempts
    glasses.refuse = () => false;
    await run(10_000);
    expect(glasses.steps()).toBe('2,2,2');

    glasses.refuse = () => true;
    display.show(listPage(['a', 'b']));
    await run(100);
    glasses.refuse = () => false;
    glasses.log.length = 0;
    await run(1000);
    expect(glasses.log).toEqual(['rebuild']); // retried after 1 s, not 8
  });

  it('sends at most one more call per two time limits (12 s) while the link does not answer at all', async () => {
    const { glasses, bridge } = fakeGlasses();
    const display = new GlassesDisplay(bridge);
    display.show(stepPage(1));
    await run(100);
    glasses.log.length = 0;
    glasses.hang = () => true;
    let n = 2;
    const tick = setInterval(() => display.show(listPage([`row ${n++}`])), 500);
    await run(10 * 60_000);
    clearInterval(tick);
    // Before the first fix: a new full-page rebuild every 6 s (100 in ten minutes), each left pending in the phone app.
    // Then one per 30 s, which kept the glasses on the old screen long after the link was back.
    // Now one probe goes out per time limit, and each takes a time limit to be given up.
    expect(glasses.log.length).toBeLessThanOrEqual(51);
    expect(glasses.count('create')).toBe(0);
  });
});

describe('GlassesDisplay: closing and forced redraws', () => {
  it('markClosed() drops the page being retried and sends nothing more', async () => {
    const { glasses, bridge } = fakeGlasses();
    const display = new GlassesDisplay(bridge);
    display.show(stepPage(1));
    await run(100);
    glasses.refuse = () => true;
    display.show(stepPage(2));
    await run(1500);
    expect(display.settled).toBe(false);

    display.markClosed();
    await run(0);
    expect(display.settled).toBe(true);
    expect(display.failed).toBe(false);
    expect(display.confirmed).toBeUndefined();
    glasses.refuse = () => false;
    glasses.log.length = 0;
    await run(5 * 60_000);
    expect(glasses.log).toEqual([]); // the user left: the page must not come back by itself

    display.show(stepPage(2));
    await run(100);
    expect(glasses.log).toEqual(['create']);
  });

  it('does not send a call that was waiting behind a stuck one once markClosed() was called', async () => {
    const { glasses, bridge } = fakeGlasses();
    const display = new GlassesDisplay(bridge);
    display.show(stepPage(1));
    await run(100);

    // The link stops answering: two redraws time out (at 6 s and 13 s), and the third
    // attempt (15 s) is held in the queue until a probe may go out (19 s).
    glasses.hang = () => true;
    display.show(listPage(['row 1']));
    await run(18_000);
    expect(glasses.log.slice(1)).toEqual(['rebuild', 'rebuild']);

    // The user closes the app on the glasses while that third call is still waiting.
    display.markClosed();
    glasses.hang = () => false;
    glasses.log.length = 0;
    await run(5 * 60_000);
    // Before the fix the waiting rebuild went out when the hold ended and brought the page back.
    expect(glasses.log).toEqual([]);
    expect(display.settled).toBe(true);
    expect(display.failed).toBe(false);

    // Reopened: the page is created again, as after any close.
    display.show(stepPage(2));
    await run(100);
    expect(glasses.log).toEqual(['create']);
    expect(glasses.steps()).toBe('2,2,2');
  });

  it('sends the page shown after markClosed() even while the dropped call is still waiting its turn', async () => {
    const { glasses, bridge } = fakeGlasses();
    const display = new GlassesDisplay(bridge);
    display.show(stepPage(1));
    await run(100);
    glasses.hang = () => true;
    display.show(listPage(['row 1']));
    await run(20_000);
    display.markClosed();
    glasses.hang = () => false;
    glasses.log.length = 0;

    // Reopened right away, before the link is given up on (37 s).
    const page = stepPage(4);
    display.show(page);
    await run(60_000);
    expect(glasses.log).toEqual(['create']); // the old rebuild is dropped, the new page goes out once
    expect(display.confirmed).toBe(page);
  });

  it('markClosed() during an update in flight does not leave the page reported as up', async () => {
    const { glasses, bridge } = fakeGlasses();
    const display = new GlassesDisplay(bridge);
    display.show(stepPage(2));
    await run(100);
    glasses.slow = 300;
    const page = stepPage(3);
    display.show(page);
    await run(100); // first text update is on its way
    display.markClosed();
    await run(5000);
    expect(display.confirmed).toBeUndefined();

    glasses.slow = 0;
    glasses.log.length = 0;
    display.show(page); // "Show on glasses" on the phone
    await run(1000);
    expect(glasses.log).toEqual(['create']); // not text updates to a page that no longer exists
    expect(display.confirmed).toBe(page);
  });

  it('invalidate() during an update in flight still makes the next show() a full redraw', async () => {
    const { glasses, bridge } = fakeGlasses();
    const display = new GlassesDisplay(bridge);
    display.show(stepPage(2));
    await run(100);
    glasses.slow = 300;
    const page = stepPage(3);
    display.show(page);
    await run(100); // first text update is on its way
    glasses.boxes.clear(); // the glasses reconnect with an empty screen
    glasses.log.length = 0;
    display.invalidate();
    display.show(page);
    await run(60_000);
    expect(glasses.log).toContain('rebuild');
    expect(glasses.boxes.get('head')).toBe('Day 0 isolation');
    expect(glasses.steps()).toBe('3,3,3');
  });

  it('invalidate() while a full redraw is in flight forces one more', async () => {
    const { glasses, bridge } = fakeGlasses();
    const display = new GlassesDisplay(bridge);
    glasses.slow = 300;
    const page = stepPage(1);
    display.show(page);
    await run(100); // create is on its way
    display.invalidate();
    display.show(page);
    await run(5000);
    expect(glasses.log).toEqual(['create', 'rebuild']);
  });

  it('sends only the changed texts when nothing forces a redraw', async () => {
    const { glasses, bridge } = fakeGlasses();
    const display = new GlassesDisplay(bridge);
    display.show(stepPage(2));
    await run(100);
    glasses.log.length = 0;
    display.show(stepPage(3));
    await run(100);
    // The step's text first, then its status line: they are what the wearer acts on.
    expect(glasses.log).toEqual(['upgrade:body', 'upgrade:status', 'upgrade:count']);
    expect(display.settled).toBe(true);
  });

  it('reports an update in flight as not settled, but not as failed', async () => {
    const { glasses, bridge } = fakeGlasses();
    const display = new GlassesDisplay(bridge);
    const first = stepPage(2);
    display.show(first);
    await run(100);
    glasses.slow = 300;
    display.show(stepPage(3));
    await run(100);
    expect(display.settled).toBe(false);
    expect(display.failed).toBe(false);
    expect(display.confirmed).toBe(first); // still the last page the glasses confirmed
  });
});

describe('sameLayout', () => {
  it('ignores what a page carries besides boxes and menu (e.g. actions)', () => {
    const plain = stepPage(1);
    // The shape of an action is the app's business; anything at all must be ignored here.
    const withActions = { ...stepPage(2), actions: [{ t: 'next' }, { t: 'flag' }] } as unknown as Page;
    const otherActions = { ...stepPage(3), actions: [{ t: 'jump', index: 7 }] } as unknown as Page;
    expect(sameLayout(plain, withActions)).toBe(true);
    expect(sameLayout(withActions, otherActions)).toBe(true);
    expect(sameLayout(withActions, { ...withActions, menu: [{ id: 1, label: 'Flag' }] })).toBe(false);
  });

  it('does not rebuild the page when only the actions differ', async () => {
    const { glasses, bridge } = fakeGlasses();
    const display = new GlassesDisplay(bridge);
    display.show({ ...stepPage(1), actions: [{ t: 'a' }] } as unknown as Page);
    await run(100);
    glasses.log.length = 0;
    display.show({ ...stepPage(1), actions: [{ t: 'b' }] } as unknown as Page);
    await run(100);
    expect(glasses.log).toEqual([]);
  });
});

describe('bridge call queue: calls that time out', () => {
  const never = () => new Promise<never>(() => undefined);

  it('lets the next call through right after a single timeout', async () => {
    const failed = queue.bridgeCall(never).catch((error) => String(error));
    const next = queue.bridgeCall(async () => 'ok');
    await run(queue.CALL_TIMEOUT_MS);
    expect(await failed).toContain('timed out');
    expect(await next).toBe('ok');
  });

  it('after two timeouts in a row holds the next call back for one time limit, then lets it out as a probe', async () => {
    const started: number[] = [];
    const t0 = Date.now();
    const hang = () => {
      started.push(Date.now() - t0);
      return never();
    };
    void queue.bridgeCall(hang).catch(() => undefined);
    void queue.bridgeCall(hang).catch(() => undefined);
    const third = queue.bridgeCall(async () => {
      started.push(Date.now() - t0);
      return 'ok';
    });
    await run(60_000);
    expect(await third).toBe('ok');
    // The second call starts when the first is given up (6 s). The third used to wait until 30 s after
    // the second had started, also when the link was long back. Now it goes one time limit after the hold began.
    expect(started).toEqual([0, 6000, 18_000]);
  });

  it('releases the held call as soon as the stuck one answers, and stops holding after that', async () => {
    let answer: (value: string) => void = () => undefined;
    void queue.bridgeCall(never).catch(() => undefined);
    void queue.bridgeCall(() => new Promise<string>((done) => (answer = done))).catch(() => undefined);
    let ran = false;
    const third = queue.bridgeCall(async () => {
      ran = true;
      return 'ok';
    });
    await run(13_000);
    expect(ran).toBe(false);
    answer('late');
    await run(0);
    expect(await third).toBe('ok');

    // The link answered, so one new timeout is again just skipped over.
    void queue.bridgeCall(never).catch(() => undefined);
    const after = queue.bridgeCall(async () => 'ok');
    await run(queue.CALL_TIMEOUT_MS);
    expect(await after).toBe('ok');
  });
});

describe('bridge call queue: kinds of call', () => {
  const never = () => new Promise<never>(() => undefined);

  it('two storage calls that time out do not hold back a display update', async () => {
    const started: string[] = [];
    const t0 = Date.now();
    const at = (name: string) => started.push(`${name}@${Date.now() - t0}`);
    const hang = () => {
      at('storage');
      return never();
    };
    // The phone app's storage stops answering; the glasses themselves are fine.
    void queue.bridgeCall(hang, queue.CALL_TIMEOUT_MS, 'storage').catch(() => undefined);
    void queue.bridgeCall(hang, queue.CALL_TIMEOUT_MS, 'storage').catch(() => undefined);
    const display = queue.bridgeCall(async () => {
      at('display');
      return 'ok';
    });
    const laterWrite = queue.bridgeCall(async () => {
      at('storage');
      return 'stored';
    }, queue.CALL_TIMEOUT_MS, 'storage');
    await run(60_000);
    expect(await display).toBe('ok');
    expect(await laterWrite).toBe('stored');
    // Before the first fix the display call started at 36 s. Now it does not wait for storage at all,
    // and the next storage call goes out as a probe one time limit after the hold began.
    expect(started).toEqual(['display@0', 'storage@0', 'storage@6000', 'storage@18000']);
  });

  it('an answer from the glasses does not make a stuck storage call look answered', async () => {
    const started: number[] = [];
    const t0 = Date.now();
    void queue.bridgeCall(never, queue.CALL_TIMEOUT_MS, 'storage').catch(() => undefined);
    void queue.bridgeCall(never, queue.CALL_TIMEOUT_MS, 'storage').catch(() => undefined);
    const write = queue.bridgeCall(async () => {
      started.push(Date.now() - t0);
      return 'stored';
    }, queue.CALL_TIMEOUT_MS, 'storage');
    await run(13_000);
    expect(await queue.bridgeCall(async () => 'drawn')).toBe('drawn');
    await run(1000);
    expect(started).toEqual([]); // still held: storage has not answered
    await run(60_000);
    expect(await write).toBe('stored');
    expect(started).toEqual([18_000]); // as storage's own probe, not because the glasses answered
  });

  it('still runs one call at a time across kinds, a waiting screen update ahead of waiting storage calls', async () => {
    const log: string[] = [];
    const slow = (name: string) => async () => {
      log.push(`${name} start`);
      await new Promise((done) => setTimeout(done, 50));
      log.push(`${name} end`);
    };
    const all = [queue.bridgeCall(slow('write'), queue.CALL_TIMEOUT_MS, 'storage'), queue.bridgeCall(slow('draw')), queue.bridgeCall(slow('read'), queue.CALL_TIMEOUT_MS, 'storage')];
    await run(200);
    await Promise.all(all);
    expect(log).toEqual(['draw start', 'draw end', 'write start', 'write end', 'read start', 'read end']);
  });
});

describe('bridge call queue: calls that are not what the SDK declares', () => {
  const never = () => new Promise<never>(() => undefined);

  it('a bridge method that returns a plain value instead of a promise does not wedge the queue', async () => {
    const plain = queue.bridgeCall((() => 5) as unknown as () => Promise<number>);
    const next = queue.bridgeCall(async () => 'ok');
    let outcome: unknown;
    void Promise.all([plain, next]).then(
      (values) => (outcome = values),
      (error) => (outcome = String(error)),
    );
    await run(60_000);
    // Before the fix: the first call was reported as timed out and the second never ran.
    expect(outcome).toEqual([5, 'ok']);
  });

  it('a call that throws before anything is sent is passed on, and is not taken as an answer from the link', async () => {
    const started: number[] = [];
    const t0 = Date.now();
    void queue.bridgeCall(never).catch(() => undefined);
    void queue.bridgeCall(never).catch(() => undefined);
    const thrown = queue.bridgeCall(() => {
      throw new Error('not sent');
    }).catch((error) => String(error));
    const after = queue.bridgeCall(async () => {
      started.push(Date.now() - t0);
      return 'ok';
    });
    await run(60_000);
    expect(await thrown).toContain('not sent');
    expect(await after).toBe('ok');
    // 18 s is when the held lane lets a probe out. The thrown call was that probe and probed nothing, so the next goes at once.
    expect(started).toEqual([18_000]);
  });
});

describe('makeDebouncer', () => {
  it('does not let a dropped repeat restart the window, so a steady stream is never swallowed whole', () => {
    const fresh = makeDebouncer();
    // Before the fix only the first of these got through.
    expect([0, 100, 200, 300, 400, 500].map((at) => fresh({ type: 'tap' }, at))).toEqual([true, false, true, false, true, false]);
  });

  it('still drops one touch reported twice within 120 ms, and keeps a deliberate second tap', () => {
    const fresh = makeDebouncer();
    expect(fresh({ type: 'tap' }, 1000)).toBe(true);
    expect(fresh({ type: 'tap' }, 1050)).toBe(false);
    expect(fresh({ type: 'tap' }, 1119)).toBe(false);
    expect(fresh({ type: 'tap' }, 1120)).toBe(true);
    expect(fresh({ type: 'down' }, 1130)).toBe(true);
  });
});

describe('wiring-14: a step change reaches the glasses text first', () => {
  it('never shows a step number newer than the text under it while the updates arrive one call apart', async () => {
    const { glasses, bridge } = fakeGlasses();
    const display = new GlassesDisplay(bridge);
    display.show(stepPage(1));
    await run(100);
    glasses.slow = 200;
    const seen = new Set<string>();
    const watch = setInterval(() => seen.add(glasses.steps()), 50);
    for (let n = 2; n <= 6; n++) {
      display.show(stepPage(n)); // a swipe every 320 ms
      await run(320);
    }
    await run(2000);
    clearInterval(watch);
    expect(glasses.steps()).toBe('6,6,6');
    const numberAhead = [...seen].filter((steps) => {
      const [count, body] = steps.split(',').map(Number);
      return count > body;
    });
    // Before the fix: '2,1,1', '3,2,2', ... the new number over the old step's text.
    expect(numberAhead).toEqual([]);
  });
});

describe('wiring-10: asking the glasses for their exit prompt', () => {
  it('says whether the glasses took the request', async () => {
    const { bridge } = fakeGlasses();
    const display = new GlassesDisplay(bridge);
    display.show(stepPage(1));
    await run(100);
    const asked = display.exitPrompt();
    await run(100);
    expect(await asked).toBe(true);

    bridge.shutDownPageContainer = async () => false; // refused
    const refused = display.exitPrompt();
    await run(100);
    expect(await refused).toBe(false);

    bridge.shutDownPageContainer = async () => {
      throw new Error('host error');
    };
    const errors: string[] = [];
    const noisy = new GlassesDisplay(bridge, (message) => errors.push(message));
    const failed = noisy.exitPrompt();
    await run(100);
    expect(await failed).toBe(false);
    expect(errors).toHaveLength(1);
  });

  it('goes out after the page update in flight, and nothing is drawn after it', async () => {
    const { glasses, bridge } = fakeGlasses();
    bridge.shutDownPageContainer = async () => {
      glasses.log.push('exit');
      return true;
    };
    const display = new GlassesDisplay(bridge);
    display.show(stepPage(1));
    await run(100);
    glasses.log.length = 0;
    glasses.slow = 300;
    display.show(stepPage(2)); // three text updates, 900 ms
    await run(100);
    display.show(listPage(['home'])); // waiting behind them: the home page of "leave with timers"
    const asked = display.exitPrompt();
    await run(5000);
    expect(await asked).toBe(true);
    // The update in flight is finished (no half-drawn step under the prompt), then the request; the waiting page is not sent.
    expect(glasses.log).toEqual(['upgrade:body', 'upgrade:status', 'upgrade:count', 'exit']);

    // After a "no" the app draws again as usual.
    display.invalidate();
    display.show(listPage(['home']));
    await run(1000);
    expect(glasses.log.slice(-1)).toEqual(['rebuild']);
  });

  it('does not wait out a page that keeps failing', async () => {
    const { glasses, bridge } = fakeGlasses();
    const display = new GlassesDisplay(bridge);
    display.show(stepPage(1));
    await run(100);
    glasses.refuse = (method) => method !== 'create';
    display.show(listPage(['a']));
    await run(20_000); // retrying, 8 s apart by now
    let asked: boolean | undefined;
    void display.exitPrompt().then((ok) => (asked = ok));
    await run(100);
    expect(asked).toBe(true);
  });
});

describe('wiring-11: the link is known to be back', () => {
  it('retryNow() ends the pause between retries', async () => {
    const { glasses, bridge } = fakeGlasses();
    const display = new GlassesDisplay(bridge);
    display.show(stepPage(1));
    await run(100);
    glasses.refuse = () => true;
    display.show(listPage(['a']));
    await run(20_000); // pauses have grown to 8 s
    glasses.refuse = () => false;
    glasses.log.length = 0;
    display.retryNow();
    await run(50);
    expect(glasses.log).toEqual(['rebuild']);
    expect(display.failed).toBe(false);
  });

  it('retryNow() while a call is still out skips the pause that would follow its failure', async () => {
    const { glasses, bridge } = fakeGlasses();
    const display = new GlassesDisplay(bridge);
    display.show(stepPage(1));
    await run(100);
    glasses.hang = () => true;
    const page = listPage(['a']);
    display.show(page);
    await run(1000); // the rebuild is out and will never answer
    glasses.hang = () => false;
    display.retryNow(); // connected again
    await run(queue.CALL_TIMEOUT_MS - 1000);
    await run(50);
    // Before: another 1 s pause after the time limit (up to 8 s after a long outage).
    expect(display.confirmed).toBe(page);
  });

  it('invalidate() leaves no page confirmed until the redraw has been taken', async () => {
    const { glasses, bridge } = fakeGlasses();
    const display = new GlassesDisplay(bridge);
    const page = stepPage(1);
    display.show(page);
    await run(100);
    expect(display.confirmed).toBe(page);
    display.invalidate();
    expect(display.confirmed).toBeUndefined();
    glasses.slow = 300;
    display.show(page);
    await run(100);
    expect(display.confirmed).toBeUndefined();
    await run(300);
    expect(display.confirmed).toBe(page);
    expect(glasses.log.slice(-1)).toEqual(['rebuild']);
  });

  it('a text update that was in flight when invalidate() was called does not confirm its page', async () => {
    const { glasses, bridge } = fakeGlasses();
    const display = new GlassesDisplay(bridge);
    display.show(stepPage(1));
    await run(100);
    glasses.slow = 300;
    display.show(stepPage(2));
    await run(100);
    display.invalidate(); // another copy drew on the glasses meanwhile
    await run(2000);
    expect(display.confirmed).toBeUndefined();
    expect(display.settled).toBe(true);
  });
});

describe('wiring-3: whether this copy of the page has drawn on the glasses', () => {
  it('calls counts what went out, and stays put when a page changes nothing', async () => {
    const { bridge } = fakeGlasses();
    const display = new GlassesDisplay(bridge);
    expect(display.calls).toBe(0);
    display.show(stepPage(1));
    await run(100);
    expect(display.calls).toBe(1); // create
    display.show(stepPage(1)); // the half-second tick with nothing new
    await run(100);
    expect(display.calls).toBe(1);
    display.show(stepPage(2));
    await run(100);
    expect(display.calls).toBe(4); // body, count, status
  });
});

describe('what a tap depends on: the text and the status line', () => {
  /** A step screen with a bottom line, as the app draws it. */
  const fullPage = (n: number, banner = 'Next: something'): Page => ({ boxes: [...stepPage(n).boxes, text('banner', 264, banner)] });

  it('sends the text, then the status line, then the rest', async () => {
    const { glasses, bridge } = fakeGlasses();
    const display = new GlassesDisplay(bridge);
    display.show(fullPage(2, 'Next: three'));
    await run(100);
    glasses.log.length = 0;
    display.show(fullPage(3, 'Next: four'));
    await run(100);
    expect(glasses.log).toEqual(['upgrade:body', 'upgrade:status', 'upgrade:count', 'upgrade:banner']);
  });

  it('reports a page as ready for a tap once its text and status are confirmed, before the whole page is', async () => {
    const { glasses, bridge } = fakeGlasses();
    const display = new GlassesDisplay(bridge);
    const first = fullPage(2, 'Next: three');
    display.show(first);
    await run(100);
    expect(display.acting).toBe(first);
    glasses.slow = 300;
    const second = fullPage(3, 'Next: four');
    display.show(second);
    await run(100); // the text is on its way
    expect(display.acting).toBe(first);
    await run(300); // text confirmed, the status line on its way: it still belongs to step 2
    expect(glasses.log.slice(-2)).toEqual(['upgrade:body', 'upgrade:status']);
    expect(display.acting).toBe(first);
    await run(300); // status confirmed; the number and the bottom line are still to come
    expect(display.acting).toBe(second);
    expect(display.confirmed).toBe(first);
    expect(display.settled).toBe(false);
    await run(600);
    expect(display.confirmed).toBe(second);
    expect(display.acting).toBe(second);
  });

  it('a page whose text and status are the ones already shown is ready as soon as its turn comes', async () => {
    const { glasses, bridge } = fakeGlasses();
    const display = new GlassesDisplay(bridge);
    const first = fullPage(2, '▶ Spin · 0:10');
    display.show(first);
    await run(100);
    glasses.slow = 300;
    const second = fullPage(2, '■ Spin: timer done'); // a timer elsewhere ended: only the bottom line changes
    display.show(second);
    await run(100);
    expect(display.acting).toBe(second);
    expect(display.confirmed).toBe(first);
    // But not before its turn: a page still waiting behind another says nothing about the glasses.
    const third = fullPage(3);
    const fourth = { boxes: third.boxes.map((box) => (box.name === 'count' ? { ...box, content: 'x/45' } : box)) };
    display.show(third);
    display.show(fourth);
    expect(display.acting).toBe(second);
  });

  it('two steps that read the same: the tap waits until the new step number is on the glasses', async () => {
    const { glasses, bridge } = fakeGlasses();
    const display = new GlassesDisplay(bridge);
    const first = fullPage(1);
    display.show(first);
    await run(100);
    glasses.slow = 300;
    // Same text, same status line, only the number in the header differs ("Wash with PBS." twice).
    const second = { boxes: first.boxes.map((box) => (box.name === 'count' ? { ...box, content: '2/45' } : box)) };
    display.show(second);
    await run(100);
    expect(display.acting).toBe(first);
    await run(400);
    expect(display.acting).toBe(second);
  });

  it('no page is ready after invalidate(), a failed update or a close, until a page has been taken again', async () => {
    const { glasses, bridge } = fakeGlasses();
    const display = new GlassesDisplay(bridge);
    const page = fullPage(1);
    display.show(page);
    await run(100);
    display.invalidate();
    expect(display.acting).toBeUndefined();
    display.show(page);
    await run(100);
    expect(display.acting).toBe(page);

    // The status update is refused: what the glasses show is not known until the redraw is taken.
    let refused = 0;
    glasses.refuse = (method, data) => (method === 'upgrade' && data.containerName === 'status') || (method === 'rebuild' && refused++ < 1);
    const next = fullPage(2);
    display.show(next);
    await run(100);
    expect(display.acting).toBeUndefined();
    glasses.refuse = () => false;
    await run(2000);
    expect(display.acting).toBe(next);

    display.markClosed();
    expect(display.acting).toBeUndefined();
  });

  it('text updates that were in flight when invalidate() was called make no page ready', async () => {
    const { glasses, bridge } = fakeGlasses();
    const display = new GlassesDisplay(bridge);
    display.show(fullPage(1));
    await run(100);
    glasses.slow = 300;
    display.show(fullPage(2));
    await run(100);
    display.invalidate(); // another copy drew on the glasses meanwhile
    await run(3000);
    expect(display.acting).toBeUndefined();
  });
});
