# Lab Protocols for Even Realities G2

Step-by-step lab protocols on the glasses: one step at a time, with timers, so
both hands stay on the bench. Built on the official Even Hub SDK
(`@evenrealities/even_hub_sdk`), which targets the **G2**.

The phone page (shown inside the Even app) is where protocols and recipes are
written and managed. The glasses show the current step and take the taps and
swipes.

## On the glasses

```
Neurons · Day 0 isolation · 15 Digest 30 min  23/45
15.2 DIGEST / 30 MIN
Move cortex into enzyme.
Incubate at 37 °C for 30 min.
Set timer. Record end time.

▶ 28:40 left · ends 10:12
Next: 15.3 DURING DIGESTION
```

| Gesture | On a step | On a list |
| --- | --- | --- |
| Tap | Confirm a stop point, start the step's timer, count one repetition, or check the step off and move on (on a step longer than one screen: turn the page first) | Select |
| Swipe down / up | Next / previous step (or page of a long step) | Move highlight |
| Double-tap | Protocol menu | Back; on the home screen, leave the app |

**Home** lists what is running, what is due today, the timers, and the protocol
and recipe libraries.

**Steps**

- **Timers** come from the step text. They keep counting when you swipe ahead,
  show on the bottom line of every screen and pulse when done. After the time is
  up the line keeps counting (`+0:42`); the run log records how long the step
  really took. A tap on a running timer does nothing, so a second touch cannot
  skip a step. Long waits also show the clock time they end.
- **Repeats:** "Wash 3 × 5 min" is a three-round timer.
- **Ranges:** "Let settle for 2-3 min" signals at 2 min, shows the time against
  the 3 min limit, and warns if the limit passes.
- **Tallies:** `[x5]` counts taps (`■■□□□ 2/5`), for rinses and washes.
- **Stop points:** a step starting with `STOP` (or tagged `[stop]`) needs two
  taps within ten seconds and cannot be swiped past.
- **Fill-in values:** `____` in a step is a value typed on the phone before the
  run (stock concentration, lot activity, cell dose). It shows on the glasses in
  place of the blank and is written into the run log. Values belong to one run
  and are cleared when it finishes.
- **Finishing:** the last step is checked off with one tap and the run ended
  with the next, and never while one of its timers is still counting.
- The **menu** (double-tap) has: next step to do, jump to step (by section for
  long protocols), materials, timer +1 min, undo last check-off, flag this step
  (with a reason), restart.

**Recipes** show their ingredients as a table at the batch scale you chose;
each tap ticks one off, then the method steps follow. Steps written above the
ingredient list (a stop point, a calculation) come before the table.

**Timers** lists every timer and starts free-standing ones (1 to 60 min).
**Today** lists calendar entries that are due and opens their protocols.

**Hands-free** (optional, after a calibration on the phone): tilt the head right
for the next step, left for the previous, look up briefly for the tap action.
Looking down at the bench is ignored. Touch keeps working.

The glasses' own contextual menu (tap then long press) gets five entries on a
step: add 1 min, undo last check-off, flag this step, jump to step, show
materials.

## On the phone

- **Protocols / Recipes:** library, text editor with a live preview, fill-in
  values, batch scale, and the record of every run (the current run and the 20
  before it are kept per protocol; copy older ones into your notebook).
- **Timers:** all timers, with custom ones.
- **Calendar:** agenda and month view, planning a multi-day protocol or a whole
  neuron culture from its plating day, export as text or as a calendar file.
- **Tools:** dilution, molarity, unit conversion, centrifuge rcf/rpm, cell
  counting, enzyme units, percent solutions. A result can be sent to the glasses.
- **Setup:** hands-free calibration and a gesture reference.

## Writing protocols

On the phone: **New**, then type or paste. One line per step:

```
# Title
Materials:
- PBS

## Day 1
1. Wash 3 × 5 min in PBS.
2. Block for 1 h at RT.
   ! Warning line
   > Note line (or just indent)
3. Rinse the wells [x5]
4. STOP: check the lot is ____ U/mL.
```

Note cards, as written for the glasses' built-in notes, paste in unchanged (a
code, two spaces, a title, the card's lines, a blank line). Grouped cards
(`15 Digest 30 min` followed by `02  DIGEST / 30 MIN`) work too; the group
becomes the section.

```
15.2  DIGEST / 30 MIN
Move cortex into enzyme.
Incubate at 37 C for 30 min.
Set timer. Record end time.
```

A recipe is a protocol with a batch size and an ingredient list:

```
# Working DS
Makes: 500 mL
Ingredients:
- 25 mL stock A
- 3.0 g D-glucose | 33 mM
1. Dissolve. Adjust to pH 7.4.
2. Bring to {500 mL} with water.
```

| Tag | Meaning |
| --- | --- |
| `[10m]` `[1h30m]` `[45s]` | Timer |
| `[5m x3]` | Timer repeated three times |
| `[2-3m]` | Range timer |
| `[x5]` | Tally, one tap per repetition |
| `[stop]` | Stop point |
| `[-]` | No timer, even though the text mentions a time |
| `{500 mL}` | An amount that scales with the batch |

Without a tag, the first duration in the text becomes the timer ("1 h 30 min"
and "2-3 min" are understood). Several `# Title` blocks pasted together are
saved as several protocols.

## Built-in content

- **Neurons** (five protocols, 107 cards): mouse cortical neuron culture after
  Hilgenberg and Smith, JoVE 562, from the lab's own note cards: plan and
  reagents, day −1 glass, day 0 isolation, feeding, conditioned medium.
- **Eighteen recipes** from the lab's reagent checklist for that culture
  (dissecting solution and its stocks, PDL, APV, BSA/trypsin inhibitor, media,
  enzyme and wash solutions). Where the checklist says a value must be confirmed
  first, the recipe starts with a stop point; amounts the checklist marks as
  inferred are kept and carry "confirm vs SOP" on their row.
- Four generic templates (free-floating IF, acute slice prep, transcardial
  perfusion, HotSHOT genotyping).

Built-in content is a starting point: check every amount and time against your
lab's validated SOPs. An update adds new built-ins once and refreshes built-ins
you never edited; protocols you edited or deleted are left alone.

## Run it

```bash
npm install
```

```bash
npm run dev
```

- **Browser:** open the printed URL. Without glasses the page runs in preview
  mode and the on-page mirror is fully usable.
- **Simulator:** `npm run sim` (with the dev server running).
- **Glasses:** `npm run qr`, then scan the code from the Even app's developer
  mode. Phone and computer must be on the same network. A sideloaded page stops
  when the phone locks; install a packaged beta build to test with the phone
  locked.
- **Package:** set your own `package_id` in `app.json`, then `npm run pack`
  produces `lab-protocols.ehpk`. Icon and listing text are in `store/`.

```bash
npm test
```

## Layout

| Path | What |
| --- | --- |
| `src/core/` | Protocol text parser, durations, quantities and scaling, calculators, calendar, and the state machine (navigation, runs, timers). No DOM. |
| `src/glasses/` | 576×288 page layout, pagination with the firmware's font metrics, bridge driver, input mapping and de-duplication, head gestures. |
| `src/phone/` | Phone page: library, editor, run log, glasses mirror, and the tab views. |
| `src/data/` | Built-in protocols and recipes. |
| `store/` | Store icon and listing text. |

Notes for hardware (none of this has run on real glasses yet):

- The glasses font lacks some characters (`µ` micro sign, superscript `⁺`/`⁻`);
  `src/glasses/text.ts` rewrites them (`μ`, `+`, `-`) before display.
- Screens that differ only in text are sent as in-place text updates rather
  than rebuilt, so stepping and countdowns do not flicker. A failed update is
  retried.
- Real glasses report a touch more than once; `src/glasses/gate.ts` drops the
  echoes. A tap acts only when the glasses have confirmed the screen the app is
  on, so a second tap made while the display was still catching up cannot check
  off a step that was never shown. A tap that turns out to be the start of a
  double-tap or of the glasses' menu gesture is taken back.
- Every call to the phone app and glasses goes through one queue with a time
  limit per call; the Bluetooth link does not tolerate overlapping calls. Screen
  updates go ahead of saves.
- State is kept in the Even app's storage, written at once when a run changes.
  Before each write the stored copy is read again: if another copy of the page
  (the one that runs while the phone is locked) has gone further, its progress
  is taken over instead of being overwritten, and the copy that fell behind
  stops drawing and alerting until it is used again. Saved data that could not
  be read at launch is read again later and merged with what happened since.
- After the app is closed on the glasses it cannot come back by itself to
  announce a timer. Leaving with a timer running asks first.
- The phone page uses the Even app's design tokens (light and dark, brand
  yellow accent).
