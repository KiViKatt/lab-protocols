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
| Tap | Start the step's timer; otherwise check the step off and move on | Select |
| Swipe down / up | Next / previous step (or page of a long step) | Move highlight |
| Double-tap | Protocol menu (jump to step, materials, timer +1 min, restart) | Back; on the library, exit prompt |

- Tapping a step whose timer is running moves ahead and leaves the timer
  counting. It shows on the bottom line of every screen and pulses when done.
- "Wash 3 × 5 min" becomes a three-round timer.
- Timers are stored as end times, so they survive the page being reloaded or
  the phone going to sleep.
- Every run is logged with timestamps (phone: **Run log** → Copy) for your notebook.

## Writing protocols

On the phone: **New**, then type or paste.

```
# Title
Materials:
- PBS

## Day 1
1. Wash 3 × 5 min in PBS.
2. Block for 1 h at RT.
   ! Warning line
   > Note line (or just indent)
3. Step with an explicit timer [1h30m]
4. Mentions 5 min but should not get a timer [-]
```

Timers are read from the step text (`10 min`, `2 h`, `30 s`, `3 × 5 min`);
`[10m]`, `[1h30m]`, `[5m x3]` set one explicitly and `[-]` switches it off.
Several `# Title` blocks pasted together are saved as several protocols.

The four built-in protocols are generic templates. Replace their volumes,
dilutions and timings with your lab's validated SOPs before relying on them.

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
| `src/data/starter.ts` | Built-in protocol templates. |

Notes for hardware:

- The glasses font lacks some characters (`µ` micro sign, superscript `⁺`/`⁻`);
  `src/glasses/text.ts` rewrites them (`μ`, `+`, `-`) before display.
- Screens that differ only in text are sent as in-place text updates rather
  than rebuilt, so stepping and countdowns do not flicker.
