# Lab Protocols for Even Realities G2

Step-by-step lab protocols on the glasses: one step at a time, with timers, so
both hands stay on the bench. Built on the official Even Hub SDK
(`@evenrealities/even_hub_sdk`), which targets the **G2**.

The phone page (shown inside the Even app) is where protocols are written and
managed. The glasses show the current step and take the taps and swipes.

## On the glasses

```
Free-floating IF · Day 1                       2/11
Permeabilize and block in blocking buffer for
1 h at RT.
· 300–500 μL per well

● Timer 1 h · tap to start
Next: Incubate in primary antibody diluted in…
```

| Gesture | On a step | On a list |
| --- | --- | --- |
| Tap | Start the step's timer, count one repetition, or check the step off and move on | Select |
| Swipe down / up | Next / previous step (or page of a long step) | Move highlight |
| Double-tap | Protocol menu (jump to step, materials, timer +1 min, restart) | Back; on the library, exit prompt |

- **Timers** keep counting when you move ahead. A running or finished timer shows on the
  bottom line of every screen and pulses when done. After the time is up the line keeps
  counting (`+0:42`), and the run log records how long the step really took.
- **Repeats:** "Wash 3 × 5 min" is a three-round timer.
- **Ranges:** "Let settle for 2-3 min" signals at 2 min, shows the time against the
  3 min limit, and warns if the limit passes.
- **Tallies:** `[x5]` counts taps (`■■□□□ 2/5`), for rinses and washes.
- **Stop points:** a step starting with `STOP` (or tagged `[stop]`) needs two taps to
  confirm and cannot be swiped past.
- **Fill-in values:** `____` in a step is a value typed on the phone before the run
  (stock concentration, lot activity, cell dose). It shows on the glasses in place of
  the blank and is written into the run log.
- **Run log:** every run is logged with timestamps (phone: **Run log** → Copy), including
  flags set from the glasses' menu and notes typed on the phone.
- Timers are stored as end times, so they survive the page being reloaded or the phone
  going to sleep.

The glasses' own contextual menu (tap then long press) gets five extra entries on a step:
add 1 min, reset timer or count, flag this step, jump to step, show materials.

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

Note cards, as written for the glasses' built-in notes, paste in unchanged (a code, two
spaces, a title, the card's lines, a blank line). Grouped cards (`15 Digest 30 min`
followed by `02  DIGEST / 30 MIN`) work too; the group becomes the section.

```
15.2  DIGEST / 30 MIN
Move cortex into enzyme.
Incubate at 37 C for 30 min.
Set timer. Record end time.
```

| Tag | Meaning |
| --- | --- |
| `[10m]` `[1h30m]` `[45s]` | Timer |
| `[5m x3]` | Timer repeated three times |
| `[2-3m]` | Range timer |
| `[x5]` | Tally, one tap per repetition |
| `[stop]` | Stop point |
| `[-]` | No timer, even though the text mentions a time |

Without a tag, the first duration in the text becomes the timer. Several `# Title`
blocks pasted together are saved as several protocols.

## Built-in protocols

- **Neurons** (five protocols, 107 cards): mouse cortical neuron culture after Hilgenberg
  and Smith, JoVE 562, from the lab's own note cards and reagent checklist: plan and
  reagents, day −1 glass, day 0 isolation, feeding, conditioned medium. The cards say
  where a value must be confirmed against the lab SOP before use.
- Four generic templates (free-floating IF, acute slice prep, transcardial perfusion,
  HotSHOT genotyping). Replace their volumes, dilutions and timings with your lab's
  validated SOPs before relying on them.

An update adds new built-ins to an existing library once; protocols you edited or deleted
are left alone.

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
  mode. Phone and computer must be on the same network.
- **Package:** set your own `package_id` in `app.json`, then `npm run pack`
  produces `lab-protocols.ehpk` for the Even Hub portal or `evenhub create`.

```bash
npm test
```

## Layout

| Path | What |
| --- | --- |
| `src/core/` | Protocol text parser, durations, and the state machine (navigation, runs, timers). No DOM. |
| `src/glasses/` | 576×288 page layout, pagination with the firmware's font metrics, bridge driver, input mapping. |
| `src/phone/` | Phone page: library, editor, run log, glasses mirror. |
| `src/data/` | Built-in protocols: the JoVE 562 neuron culture set and the generic templates. |

Notes for hardware:

- The glasses font lacks some characters (`µ` micro sign, superscript `⁺`/`⁻`);
  `src/glasses/text.ts` rewrites them (`μ`, `+`, `-`) before display.
- Screens that differ only in text are sent as in-place text updates rather
  than rebuilt, so stepping and countdowns do not flicker.
- Every call to the phone app and glasses (display and storage) goes through one queue
  with a time limit per call (`src/glasses/queue.ts`); the Bluetooth link does not
  tolerate overlapping calls.
- State is kept in the Even app's storage, not the WebView's, and is flushed when the
  app goes to the background, so the background copy of the page picks up where the
  visible one left off.
- The phone page uses the Even app's design tokens (light and dark, brand yellow accent).
