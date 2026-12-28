/**
 * Mouse cortical neuron culture after Hilgenberg and Smith, JoVE 562 (doi.org/10.3791/562),
 * as written up in the lab's own note cards and reagent checklist. The card codes (08.1 …)
 * are kept because the cards refer to each other by number.
 *
 * Changes from the cards: units are typeset (µL, µm, °C), the card that explained the
 * plain-text unit spellings now explains the timers instead, and timers, the rinse tally
 * and the stop points are marked up. Amounts and wording are otherwise as supplied; the
 * cards themselves say where a value has to be confirmed against the lab SOP first.
 */
export const JOVE_562: { builtin: string; source: string }[] = [
  {
    builtin: 'jove562-plan',
    source: `# Neurons · Plan + reagents
Materials:
- Sodium chloride (Sigma S9625)
- Potassium chloride (Sigma P4504)
- Na2HPO4 anhydrous (Sigma S0876)
- KH2PO4 anhydrous (Sigma P5379)
- HEPES free acid (Sigma H3375)
- D-glucose (Sigma G8270)
- Sucrose (Sigma S0389)
- NaOH 1 N (Fisher SS266-1)
- Poly-D-lysine (Sigma P7280)
- Neurobasal medium (Gibco 21103-049)
- B27 supplement 50x (Gibco 17504-044)
- Papain suspension (Worthington LS003126)
- L-cysteine (Sigma C7755)
- APV or AP5 (Sigma A5282)
- Bovine serum albumin (Sigma A7030)
- Trypsin inhibitor (Sigma T9253)
- Bacto Agar (Difco 0140-01)
- Ultrapure water and ethanol
- MEM with Earle salts, without L-glutamine (Gibco 11090-081)
- Penicillin streptomycin (Gibco 15070-063)
- Fetal bovine serum (Gibco 16140-071) or calf serum (Omega BC-04)
- FDU, optional (Sigma F0503)

## 00 Plan the run
00.1  JoVE 562 / MOUSE CORTEX
One 24-well plate assumed.
Warner 64-0703, 15 mm glass.
Follow approved lab SOPs.

00.2  CONDITIONED MEDIUM
Need cNBM/B27 on day 1.
If making it, plan to start
10-14 days before plating.
See separate notes 30-36.

00.3  BEFORE STARTING
Resolve L-cysteine for T1.
Check papain U/mL by lot.
Confirm 15 mm cell dose,
drop size and fill volume.

00.4  ON THE GLASSES
Tap starts a step's timer.
Timers keep running as you
move through the steps.
Keep a lab timer as backup.

## 01 Water and DS A
01.1  WATER CHECK
Use cell-culture-grade water
with low endotoxin.
Use autoclaved ddH2O only
from a validated supply.

01.2  DS STOCK A / SALTS
80.0 g NaCl + 4.0 g KCl
0.24 g Na2HPO4, anhydrous
0.30 g KH2PO4, anhydrous

01.3  DS STOCK A / 500 mL
Dissolve all four salts in
400 mL ultrafiltered water.
Bring to 500 mL with water.
Autoclave. Label. Store 4 °C.

## 02 DS B and working DS
02.1  DS STOCK B / 250 mL
20.97 g HEPES free acid
in 200 mL ultrafiltered water.
Bring to 250 mL with water.
Autoclave. Label. Store 4 °C.

02.2  DISSECTING SOLUTION / DS
400 mL ultrafiltered water
25 mL stock A + 14 mL stock B
3.0 g D-glucose
7.5 g sucrose

02.3  WORKING DS / 500 mL
Dissolve. Use 1 N NaOH
to adjust to pH 7.4.
Bring to 500 mL with water.
Autoclave. Label. Store 4 °C.

## 03 Frozen stocks
03.1  POLY-D-LYSINE / PDL
1 mg/mL in sterile water.
Dispense 1 mL per vial.
Store at -20 °C up to 3 months.

03.2  APV / ABOUT 5 mM
Dissolve 10 mg in 10 mL
sterile water. Mix well.
180 µL per vial at -20 °C.

03.3  BSA/TI STOCK
1 g bovine serum albumin
1 g trypsin inhibitor
Dissolve both in 10 mL DS.
Set pH 7.4 with 1 N NaOH.

03.4  BSA/TI / FINISH
Filter through 0.2 µm.
400 µL per vial at -20 °C.
Label all stocks. Use lab
expiry for APV and BSA/TI.

## 04 Agar and NaOH
04.1  MOUNTING AGAR
Dissolve 4 g Bacto Agar
in 100 mL sterile water.
Store at 4 °C.

04.2  BEFORE MOUNTING
Melt agar in the microwave.
Pour into a 35 mm dish.
Let cool and set.
Cut a block for the slicer.

04.3  NaOH / CALCULATED
For 10 mL of 0.1 N NaOH,
add 1 mL of 1 N NaOH
to 9 mL water per lab SOP.
Label 0.1 N for enzyme.

04.4  CHECK BOTTLE LABEL
1 N NaOH for pH adjustment.
0.1 N NaOH for enzyme.
Have 70% ethanol ready.

## 05 Fresh NBM B27
05.1  BEFORE MIXING
Thaw classic B27 overnight
at 4 °C. Work aseptically.
NBM means Neurobasal medium.

05.2  JoVE NBM/B27 RECIPE
Add 10 mL of 50x B27
to 500 mL Neurobasal.
Mix gently. Total 510 mL.
Dispense 40 mL aliquots.

05.3  FRESH MEDIUM
Label and store at 4 °C.
Protect from light.
Plan to use within 1 week
based on Gibco guidance.

05.4  KEEP SEPARATE
cNBM/B27 is conditioned.
Use lab storage and expiry
for the conditioned medium.
See notes 30-36 if making it.
`,
  },
  {
    builtin: 'jove562-glass',
    source: `# Neurons · Day -1 glass

## 06 Day -1 glass
06.1  GLASS CHECK
Warner CS-15R / 64-0703
15 mm round, No. 1
Check fit in your plate.

06.2  CLEAN BEFORE COATING
Use the lab's validated
neuronal glass cleaning SOP.
Rinse and sterilize per SOP.
Ensure no solvent remains.

06.3  SET IN WELLS
Use sterile forceps.
Seat one slip flat per well.
JoVE used 12 mm glass.
Confirm your 15 mm method.

06.4  CHECK SURFACE PREP
JoVE 562 does not prescribe
an acid wash or a bake.
Test attachment in a pilot.

## 07 Day -1 coat
07.1  PDL / ASEPTIC PREP
Thaw 1 mL of 1 mg/mL stock.
Keep thawed PDL on ice.
Mix with 9 mL sterile
ultrafiltered water.

07.2  PDL / 100 µg/mL
24-well adaptation
Use 300 µL per whole well.
24 wells take 7.2 mL
plus handling losses.

07.3  CHECK THE GLASS
Cover the full top surface.
Keep glass flat, bubble-free.
Leave covered overnight
at room temperature.

07.4  BEFORE YOU LEAVE
Check DS and NBM/B27.
Confirm cNBM/B27 for day 1.
Next morning start at 08.
`,
  },
  {
    builtin: 'jove562-day0',
    source: `# Neurons · Day 0 isolation
Materials:
- PDL-coated plates or sterile coverslips, 35-mm and 60-mm dishes, sterile water, cold DS and the prepared buffers
- Sterile 15-mL and 50-mL tubes, aliquot tubes, glass Pasteur pipettes, 5-, 10- and 25-mL pipettes, 5-mL syringes, filters and micropipette tips
- Tissue-culture hood, dissection microscope, vibrating microtome and blade, scissors, forceps, spatulas, razor, filter-paper disks, agar block and superglue
- Pulled glass needles and trituration pipettes with decreasing bores
- Access to a 37 °C and 5% CO2 incubator, ice, autoclave, refrigerator and freezer
- Warm NBM/B27 for plating; conditioned NBM/B27 ready for the next day

## 08 Day 0 checks
08.1  STOP / T1 L-CYSTEINE
JoVE recipes conflict.
Verify stock, mg and µL by SOP
before mixing or collecting.

08.2  CHECK 15 mm PLAN
Fill in 11 and 19 per SOP.
Check cell dose and volumes.
Verify papain lot U/mL.
Confirm day 1 cNBM/B27.

08.3  BEFORE GLOVING
Wear required eye protection.
Have a lab timer ready.

08.4  START ASEPTIC WORK
Check hood and microscope.
Set incubator to 37 °C, 5% CO2.
Stage cold DS, ice and media.
Use clean hands for controls.

## 09 Rinse and set up
09.1  AFTER OVERNIGHT PDL [x5]
Aspirate PDL aseptically.
Rinse with sterile water.
Aspirate after each rinse.
Count 5 rinses total.

09.2  DRY THE GLASS
Remove all rinse water.
Let slips dry completely
in the hood. Cover plate.

09.3  DISSECTION TOOLS
Sterile forceps, scissors,
spatulas and razor.
Let any ethanol dry off.
Set out pulled glass needles.

09.4  CHECK SUPPLIES
Pulled pipettes, wide to fine.
Sterile Pasteur pipettes.
5 mL syringe, 0.2 µm filter.
35 mm and 60 mm dishes.

## 10 Tubes and washes
10.1  LABEL SIX 15 mL TUBES
T1  Papain enzyme
T2  HIGH 1     T3  HIGH 2
T4  LOW 1      T5  LOW 2
T6  LOW 3

10.2  RESERVE DS
Set aside a 10 mL DS wash.
Extra cold DS for slicer,
60 mm collection dish and
35 mm slice dish marked DS 2.

10.3  THAW ONE VIAL EACH
APV, about 5 mM / 180 µL
BSA/TI stock / 400 µL
Use fresh working solutions.
TI means trypsin inhibitor.

## 11 T1 enzyme
11.1  STOP / VERIFY CYSTEINE
SOP stock ____ mg/mL
Use ____ µL for ____ mg.
Hold T1 if unconfirmed.

11.2  PAPAIN / CHECK LOT
Lot ____ U/mL. Use ____ µL.
50 U / lot U/mL gives mL.
Multiply mL by 1000 for µL.

11.3  T1 / START WITH 5 mL DS
Add fresh L-cysteine per SOP.
Add 7 µL of 0.1 N NaOH.
Add 50 µL of 5 mM APV.
Add 50 U papain.

11.4  T1 / WAIT FOR CLEAR
Keep at room temperature.
Hold if still cloudy.
Filter just before use.
Keep T1 separate from ice.

## 12 T2 to T6 inhibitors
12.1  HIGH / MIX ONCE
3 mL DS
300 µL BSA/TI stock
30 µL of 5 mM APV
Mix gently. Avoid bubbles.

12.2  HIGH / SPLIT
T2 HIGH 1 gets 1.5 mL.
T3 HIGH 2 gets 1.5 mL.
Keep both tubes on ice.

12.3  LOW / MIX ONCE
8 mL DS
80 µL BSA/TI stock
80 µL of 5 mM APV
Mix gently. Avoid bubbles.

12.4  LOW / SPLIT
T4 LOW 1 gets 2.6 mL.
T5 LOW 2 gets 2.6 mL.
T6 LOW 3 gets 2.6 mL.
Keep T2 through T6 on ice.

## 13 Mount the brain
13.1  BEFORE COLLECTION
Verify T1 is clear.
Check T2 to T6 on ice.
Stage sterile slicer blade.
Glue agar block to support.

13.2  COLD COLLECTION DISH
60 mm dish, Whatman disk
and cold DS. Check animal SOP.

13.3  E17-18 OR POSTNATAL
Collect brain per animal SOP.
Place on disk in cold DS.
Remove cerebellum with
a sterile razor blade.

13.4  MOUNT ON SUPPORT
Lift with a spatula.
Drain on filter paper.
Glue with caudal side up,
ventral side facing agar.

## 14 Slice and dissect
14.1  VIBRASLICER / COLD DS
Fill chamber. Check settings.
JoVE speed dial 8-9.
Start at olfactory bulb.

14.2  CORONAL SECTIONS
Start with 200-400 µm cuts.
At cortex switch to 600 µm.
Move slices to 35 mm DS 2
with a wide glass pipette.

14.3  UNDER THE MICROSCOPE
Use pulled glass needles.
Isolate cortex. Peel meninges.
Separate cortical rind from
the thalamocortical tract.

14.4  CUT THE RIND
Cut into 0.5-1 mm pieces.
Check T1 is clear.
Stage a sterile 35 mm dish.

## 15 Digest 30 min
15.1  FILTER T1
Only use clear enzyme.
Fit a 0.2 µm syringe filter.
Filter into the sterile
35 mm enzyme dish.

15.2  DIGEST / 30 MIN [30m]
Move cortex into enzyme.
Incubate at 37 °C for 30 min.
Set timer. Record end time.

15.3  DURING DIGESTION
Clean hood, slicer and tools.
Put 5 mL warm NBM/B27
in a clean 60 mm dish.
Stage the 10 mL DS wash.

15.4  LINE UP WASHES
DS first, then T2 to T6.
Two HIGH, then three LOW.
Neurons settle by gravity.
Do not centrifuge here.

## 16 DS and high washes
16.1  AFTER 30 MIN DIGEST [1m]
Transfer tissue to 10 mL DS.
Let settle for 1 min.
Move tissue to T2 next.

16.2  T2 / HIGH 1 OF 2 [2-3m]
Transfer tissue to T2.
Swirl gently.
Let settle for 2-3 min.
Next is T3 HIGH.

16.3  T3 / HIGH 2 OF 2 [2-3m]
Transfer tissue to T3.
Swirl gently.
Let settle for 2-3 min.
Next is T4 LOW.

## 17 Low washes
17.1  T4 / LOW 1 OF 3 [2-3m]
Transfer tissue to T4.
Swirl gently.
Let settle for 2-3 min.
Next is T5 LOW.

17.2  T5 / LOW 2 OF 3 [2-3m]
Transfer tissue to T5.
Swirl gently.
Let settle for 2-3 min.
Next is T6 LOW.

17.3  T6 / LOW 3 OF 3 [2-3m]
Transfer tissue to T6.
Swirl gently.
Let settle for 2-3 min.
Next is warm NBM/B27.

## 18 Dissociate gently
18.1  AFTER T6
Move tissue to the 60 mm dish
with 5 mL warm NBM/B27.
Remove debris under the
dissection microscope.

18.2  TRITURATE GENTLY
Use pulled glass pipettes.
Start with the widest bore.
Pass each piece gently.
Progress to narrower bores.

18.3  COLLECT CELLS
Transfer to a 15 mL tube
with remaining NBM/B27.
Use planned 15 mm density.
Include the dish medium.

18.4  BEFORE PLATING
Mix gently. Let big pieces
settle by gravity.
Check cell density per SOP.

## 19 Plate on 15 mm
19.1  STOP / CHECK 15 mm DOSE
____ cells in ____ µL per slip
Final ____ mL per well.
Hold if unconfirmed.

19.2  PLATE ON GLASS
Check glass is dry and flat.
Place the confirmed cell
suspension drop on each slip.
Keep plate level.

19.3  ATTACH / 60 MIN [60m]
Incubate at 37 °C, 5% CO2.
Set a timer for 1 hour.
Wait before flooding wells.

19.4  AFTER 1 HOUR
Gently add warm NBM/B27
to the planned well volume.
Label plate and record time.
Return to 37 °C, 5% CO2.
`,
  },
  {
    builtin: 'jove562-feeds',
    source: `# Neurons · Feeding

## 20 Day 1 feed
20.1  NEXT DAY / 24 WELLS
Check attachment and wells.
Use conditioned NBM/B27.
Confirm identity and expiry.
Verify well capacity.

20.2  DAY 1 / ADD
Add 0.5 mL cNBM/B27 per well.
Keep existing medium in place.
Allow 12 mL plus losses.
Return to 37 °C, 5% CO2.

20.3  RECORD
Log feed date and plate ID.
Schedule the next exchange
in 2-3 days.
Use note 21 for later feeds.

## 21 Later feeds
21.1  EVERY 2-3 DAYS
Check culture and feed log.
Use fresh conditioned NBM/B27.
Check label and expiry.

21.2  REPLACE / PER WELL
Remove 0.5 mL medium.
Add 0.5 mL cNBM/B27.
Return to 37 °C, 5% CO2.
Log next feed in 2-3 days.

21.3  OPTIONAL / DAYS 3-5
Only if glial suppression
is in your approved plan.
JoVE target is 5 µM FDU final.
Use full well volume for dose.
`,
  },
  {
    builtin: 'jove562-cnbm',
    source: `# Neurons · Conditioned medium
Materials:
- Three P0-P3 mouse brains
- Four suitable culture bottles
- MEM/serum medium
- NBM/B27
- Cold DS
- PDL stock, 3 × 1 mL aliquots

## 30 Conditioned medium
30.1  NON-NEURONAL CULTURE
Skip 30-36 if cNBM/B27
is already available.
Allow 10-14 days as a plan
before neuron plating.

30.2  SEPARATE CULTURE CLOCK
JoVE uses 3 P0-P3 brains
for 4 Nunc culture bottles.
Confirm vessel and rotor.
Use approved animal SOP.

30.3  BEFORE STARTING
Check note 33 and lab fills.
Plan 401 mL MEM/serum now,
400 mL for the first feed
plus losses and later feeds.

## 31 MEM and serum
31.1  MEM / NON-NEURONAL
Use MEM with Earle's salts,
without L-glutamine.
Keep 435 mL of 500 mL.
Reserve MEM for glucose.

31.2  1 M GLUCOSE / CALCULATED
Dissolve 1.802 g D-glucose
in MEM. Bring to 10 mL
final volume with MEM.
Use sterile lab procedure.

31.3  MIX / 500 mL TOTAL
435 mL MEM
5 mL Pen/Strep 15070-063
10 mL of 1 M glucose
50 mL FBS or calf serum

31.4  FINISH
Mix gently. Label aliquots.
Store at 4 °C per lab expiry.
Keep separate from NBM/B27.

## 32 Coat four bottles
32.1  BOTTLES ONLY
3 mL of 1 mg/mL PDL stock
plus 27 mL sterile water.
Mix to get 30 mL working PDL.

32.2  COAT EACH FOR 1 MIN [1m x4]
Cover growth surfaces in #1.
Transfer the same 30 mL
to #2, then #3, then #4.
Allow 1 min in each bottle.

32.3  RINSE TWICE
Use sterile water per SOP.
JoVE's 150 mL is unclear
per bottle versus whole set.
Confirm before rinsing.

## 33 Bottle enzyme check
33.1  STOP / BOTTLES ONLY
Check JoVE p4 unit errors.
150 µL DS and 7 µL NaOH
are inferred. Confirm both
against SOP before use.

33.2  IF CONFIRMED / BOTTLES
Dissolve 0.8 mg L-cysteine
in 150 µL DS. Mix well.
Transfer all into 5 mL DS.

33.3  IF CONFIRMED / BOTTLES
Add 50 U papain by lot.
Add 7 µL of 0.1 N NaOH.
Keep separate from T1.

33.4  STAGE BOTTLE WASHES
Label three 15 mL tubes.
Add 10 mL DS to each.
Dry tools after 70% ethanol.

## 34 Bottle tissue
34.1  NON-NEURONAL ONLY
Collect per animal SOP.
Put 3 P0-P3 brains in
cold DS in a 35 mm dish.
Chop to fit glass pipette.

34.2  BOTTLE DIGEST [30m]
Pipette off DS.
Filter enzyme, 0.2 µm.
Add enzyme to tissue.
37 °C, CO2-free for 30 min.

34.3  BOTTLES / WASH 1 [-]
Move tissue to DS tube 1.
Minimize enzyme carryover.
Spin per validated rotor SOP.
JoVE used 1500 rpm for 30 sec.

34.4  BOTTLE WASHES 2 AND 3
Repeat in DS tubes 2 and 3.
Spin each time. Keep tissue.

## 35 Plate four bottles
35.1  NON-NEURONAL ONLY
Put 38 mL MEM/serum
in a sterile 50 mL tube.
Put 3 mL MEM/serum
in a 35 mm dish.

35.2  DISSOCIATE
Move tissue to the dish.
Triturate gently with P1000.
Transfer suspension to
the 38 mL tube and mix.

35.3  EACH OF 4 BOTTLES
Stand bottles upright to fill.
Add 90 mL MEM/serum
and 10 mL cell suspension
to each coated bottle.

35.4  START BOTTLE DAY 0
Label as non-neuronal.
Add date and initials.
Incubate at 37 °C, 5% CO2.

## 36 Collect cNBM B27
36.1  BOTTLE DAY 3 OR 4
Replace all growth medium
with 100 mL warm MEM/serum
per bottle.

36.2  BOTTLE DAYS 7-10
Check for confluence.
When confluent, change to
NBM/B27 at lab fill volume.
Condition overnight.

36.3  NEXT DAY / COLLECT
Filter cNBM/B27 at 0.22 µm.
Aliquot 40 mL. Date and label.
Use lab storage and expiry.
Return bottles to MEM/serum.

36.4  REPEAT
After 2-3 days in MEM/serum,
switch to NBM/B27 again.
Collect the following day.
Repeat for about 2 weeks.
`,
  },
];
