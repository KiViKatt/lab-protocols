/**
 * Scalable reagent recipes for the JoVE 562 neuron culture (Hilgenberg and Smith,
 * doi.org/10.3791/562): the stocks, media and day-of buffers the built-in protocols in
 * jove562.ts ask for. Every amount comes from the lab's own reagent preparation checklist
 * and note cards, with the source's digits kept ("80.0 g", "0.24 g"); where the two differ
 * in wording the checklist's fuller sentence is used, and no amount differs between them.
 *
 * Recipe text is protocol text plus a "Makes:" line (left out where the source states no
 * final volume, because it adds solids or small volumes to a liquid without giving a
 * total), an "Ingredients:" list with the amount first, and braces around the amounts in a
 * step that scale with the batch. Concentrations, pH, aliquot sizes and what the paper
 * prints are not in braces; amounts that a note repeats from its step are, so both scale together.
 *
 * The source itself flags values that must be confirmed before use, and those flags are
 * kept as stop points, warnings and notes rather than resolved here: the L-cysteine amount
 * for T1 (two conflicting recipes in the paper, so it has no amount and nothing is computed
 * for it), the inferred µL units of the non-neuronal enzyme, the papain volume (by lot
 * activity), the unclear bottle rinse volume, and the preparations the checklist calculated
 * itself (0.1 N NaOH, 1 M glucose, the FDU stock).
 *
 * The two enzyme recipes have their stop point above the "Ingredients:" list, where the
 * checklist has it ("Resolve cysteine before completing tube 1", "After confirming the unit
 * correction below"): a stop that follows the list is reached with every ingredient already
 * ticked off as added. The two inferred amounts of the bottle enzyme keep their amount and
 * carry their caution in the note column (after " | "), because the glasses table cuts a
 * long name and shows the note column whole. Ingredient names are kept short enough for that
 * table for the same reason (tests/content-fixes.test.ts measures them).
 */
export const RECIPES_562: { builtin: string; source: string }[] = [
  {
    builtin: 'recipe562-ds-a',
    source: `# DS stock A
Makes: 500 mL
Ingredients:
- 80.0 g NaCl
- 4.0 g KCl
- 0.24 g Na2HPO4 anhydrous
- 0.30 g KH2PO4 anhydrous
- Ultrapure water
1. Dissolve all four salts in approximately {400 mL} ultrapure water: {80.0 g} NaCl, {4.0 g} KCl, {0.24 g} Na2HPO4 anhydrous and {0.30 g} KH2PO4 anhydrous.
   > Use cell-culture-grade water with low endotoxin. Use autoclaved ddH2O only from a validated supply.
2. Bring to {500 mL} final volume; mix, transfer to an autoclavable bottle, and autoclave.
3. Label DS stock A, date and initials; store at 4 °C.
   > This stock is used at a 1:20 dilution.
`,
  },
  {
    builtin: 'recipe562-ds-b',
    source: `# DS stock B
Makes: 250 mL
Ingredients:
- 20.97 g HEPES free acid
- Ultrapure water
1. Dissolve {20.97 g} HEPES free acid in approximately {200 mL} ultrapure water.
   ! Verified correction: H3375 has a molecular weight of 238.30 g/mol, not the printed 283.3.
   > This recipe makes approximately 352 mM stock and 9.86 mM HEPES in working DS.
2. Bring to {250 mL} final volume; mix, transfer to an autoclavable bottle, and autoclave.
3. Label DS stock B, date and initials; store at 4 °C.
`,
  },
  {
    builtin: 'recipe562-ds',
    source: `# Working dissecting solution, DS
Makes: 500 mL
Ingredients:
- 400 mL ultrapure water to start
- 25 mL DS stock A
- 14 mL DS stock B
- 3.0 g D-glucose
- 7.5 g sucrose
- NaOH 1 N, to adjust to pH 7.4
1. Combine {400 mL} ultrapure water to start + {25 mL} stock A + {14 mL} stock B + {3.0 g} D-glucose + {7.5 g} sucrose. Dissolve and mix.
   > Prepare stocks A and B first, then prepare working DS.
2. Adjust to pH 7.4 with 1 N NaOH.
3. Add water to {500 mL} final volume. Autoclave in a suitable bottle; label and store at 4 °C.
   > Calculated final concentrations: NaCl 136.9 mM; KCl 5.36 mM; Na2HPO4 0.169 mM; KH2PO4 0.220 mM; HEPES 9.86 mM; glucose 33.3 mM; sucrose 43.8 mM.
   > The paper does not specify a shelf life for DS.
4. Have a cold aliquot ready for dissection and washing on the culture day.
`,
  },
  {
    builtin: 'recipe562-pdl-stock',
    source: `# Poly-D-lysine stock
Makes: 10 mL
Ingredients:
- 10 mg poly-D-lysine
- Sterile water
1. Prepare 1 mg/mL PDL in sterile water; for example, dissolve {10 mg} to {10 mL} final volume.
   > Use sterile technique for solutions that contact cells.
2. Dispense 1 mL aliquots; label and store at -20 °C for up to 3 months. [-]
`,
  },
  {
    builtin: 'recipe562-pdl-working',
    source: `# PDL working solution 100 µg/mL
Makes: 10 mL
Ingredients:
- 1 mL PDL stock, 1 mg/mL
- 9 mL sterile water
1. Thaw {1 mL} of 1 mg/mL stock. Keep the thawed stock on ice during preparation.
   > Use sterile technique for solutions that contact cells.
2. For coating, mix {1 mL} stock + {9 mL} sterile water.
   > Working concentration: 0.1 mg/mL or 100 µg/mL.
   > Coating one full 24-well plate requires 7.2 mL working PDL, excluding handling losses.
`,
  },
  {
    builtin: 'recipe562-apv',
    source: `# APV stock, about 5 mM
Ingredients:
- 10 mg APV
- 10 mL sterile water
1. Dissolve {10 mg} APV in {10 mL} sterile water. Mix well.
   > This is approximately 5.07 mM, called 5 mM in the paper.
   > Use sterile technique for solutions that contact cells.
2. Dispense 180 µL aliquots; label and store at -20 °C.
   > One aliquot covers the 160 µL used in a neuronal preparation.
   > No frozen shelf life is given for APV or BSA/inhibitor. Use lab expiry for APV and BSA/TI.
`,
  },
  {
    builtin: 'recipe562-bsa-ti',
    source: `# BSA / trypsin inhibitor stock
Ingredients:
- 1 g bovine serum albumin (BSA)
- 1 g trypsin inhibitor
- 10 mL DS
- NaOH 1 N, to adjust to pH 7.4
1. Dissolve {1 g} BSA + {1 g} trypsin inhibitor in {10 mL} DS, as written in the paper.
   > The nominal stock concentration is approximately 100 mg/mL of each protein; the source adds proteins to 10 mL DS rather than specifying 10 mL final volume.
   > Use sterile technique for solutions that contact cells.
2. Adjust to pH 7.4 with 1 N NaOH.
3. Sterilize through a 0.2 µm syringe filter.
4. Dispense 400 µL aliquots; label and store at -20 °C.
   > One aliquot covers the 380 µL used in a neuronal preparation.
   > No frozen shelf life is given for APV or BSA/inhibitor. Use lab expiry for APV and BSA/TI.
`,
  },
  {
    builtin: 'recipe562-naoh',
    source: `# 0.1 N NaOH
Makes: 10 mL
Ingredients:
- 1 mL NaOH 1 N
- 9 mL water
1. Calculated 0.1 N dilution: add {1 mL} of 1 N NaOH to {9 mL} water.
   > Prepare and handle under the lab procedure for sterile cell-culture solutions.
2. Label concentration and date. Label 0.1 N for enzyme.
   > 1 N NaOH for pH adjustment. 0.1 N NaOH for enzyme.
`,
  },
  {
    builtin: 'recipe562-agar',
    source: `# Mounting agar
Ingredients:
- 4 g Bacto Agar
- 100 mL sterile water
1. Dissolve {4 g} Bacto Agar in {100 mL} sterile water (the published recipe, labeled 4%). Heat as needed to dissolve and keep the prepared agar at 4 °C.
   > For an exact 4% w/v preparation, use {4 g} and bring to {100 mL} final volume. This final-volume convention is a calculated clarification of the paper recipe.
2. When needed, melt the agar in a microwave, pour into a 35-mm dish, and allow to cool and set before cutting a mounting block.
`,
  },
  {
    builtin: 'recipe562-nbm-b27',
    source: `# NBM/B27 medium
Makes: 510 mL
Ingredients:
- 10 mL B27 supplement 50x
- 500 mL Neurobasal medium
1. Thaw classic B27 overnight at 4 °C. Work aseptically.
2. Under sterile conditions, add {10 mL} B27 50x to {500 mL} Neurobasal; mix gently. Total {510 mL}.
   > Volume clarification: this is the literal paper recipe: {510 mL} total at approximately 0.98x B27. Exactly 1x would be {10 mL} B27 + {490 mL} basal medium. Record any change rather than silently switching formulations.
   > The checklist adds the B27 to one 500-mL Neurobasal bottle.
3. Make 40 mL aliquots, label and store at 4 °C. Protect from light.
   > The paper gives no prepared-medium shelf life. Plan to use within 1 week based on Gibco guidance.
4. Have warm medium ready for the neuronal culture day.
`,
  },
  {
    builtin: 'recipe562-glucose',
    source: `# 1 M glucose in MEM
Makes: 10 mL
Ingredients:
- 1.802 g D-glucose
- MEM with Earle salts, without L-glutamine
1. Calculated 1 M stock: dissolve {1.802 g} D-glucose in MEM and bring to {10 mL} final volume with MEM.
   > The paper states 1.8 g per 10 mL MEM. The final-volume calculation above avoids volume ambiguity and gives the intended approximately 1 M concentration.
2. Prepare a sterile stock for cell culture using the lab procedure.
`,
  },
  {
    builtin: 'recipe562-mem-serum',
    source: `# MEM / serum medium
Makes: 500 mL
Ingredients:
- 435 mL MEM with Earle salts, without L-glutamine
- 5 mL penicillin streptomycin stock, per paper
- 10 mL glucose stock, 1 M
- 50 mL FBS or the specified bovine calf serum
1. Starting with a {500 mL} MEM bottle, remove {65 mL} to keep {435 mL}; reserve {10 mL} of the removed MEM to prepare glucose stock.
2. Add {5 mL} penicillin streptomycin stock, {10 mL} of 1 M glucose stock and {50 mL} FBS or the specified bovine calf serum. Mix gently. Total {500 mL}.
   > Use the specified commercial antibiotic formulation; the paper gives a volume rather than a final antibiotic activity.
   > The paper does not specify serum heat treatment or an additional glutamine supplement.
   > This is 10% serum, with approximately 20 mM glucose added above the basal MEM glucose.
3. Aliquot, label and store at 4 °C per lab expiry. Keep separate from NBM/B27.
`,
  },
  {
    builtin: 'recipe562-t1',
    source: `# T1 papain enzyme solution
1. STOP: resolve L-cysteine before completing tube 1. Confirm the amount with a validated lab SOP or the authors before making the enzyme mixture.
   ! The paper does not resolve which neuronal formulation is intended. Neuronal enzyme recipe on p 3: 0.8 mg in 100 µL, 8 mg/mL implied. Separate cysteine stock on p 4: 0.6 mg in 200 µL, 3 mg/mL implied.
   ! A 100-µL aliquot of the page 4 stock contains only 0.3 mg, not 0.8 mg.
   > Record the confirmed cysteine stock, addition and total cysteine, with the reference or approver. Hold T1 if unconfirmed.
2. Calculate papain volume from the actual lot activity: volume in mL = {50 U} / activity in U per mL. If the certificate gives U/mg and mg/mL, multiply them first.
   ! Papain LS003126 is a suspension; obtain the lot activity rather than assigning a fixed µL amount.
   > Multiply mL by 1000 for µL.
   > Store the supplied suspension at 2-8 °C and do not freeze it.
Ingredients:
- 5 mL DS
- 50 U papain
- 50 µL APV stock
- 7 µL NaOH 0.1 N
- Confirmed L-cysteine addition, per SOP
3. Combine {5 mL} DS + {50 U} papain + {50 µL} APV stock + {7 µL} of 0.1 N NaOH, plus the confirmed cysteine addition.
   ! The source lists 100 µL cysteine containing 0.8 mg, but this conflicts with its stock recipe. Add fresh L-cysteine per SOP.
   > The paper enzyme recipe gives about 10 U/mL, not exactly 10 U/mL after additions.
   > Prepare on the culture day. Use fresh working solutions.
4. Leave tube 1 at room temperature until clear. Hold if still cloudy. Keep T1 separate from ice.
5. Filter through a 0.2 µm filter on a 5-mL syringe into a sterile dish before use.
   > Filter just before use.
`,
  },
  {
    builtin: 'recipe562-high',
    source: `# High inhibitor wash, tubes T2-T3
Makes: 3.33 mL
Ingredients:
- 3 mL DS
- 300 µL BSA/inhibitor stock
- 30 µL APV stock
1. Mix gently: {3 mL} DS + {300 µL} BSA/inhibitor stock + {30 µL} APV stock. Avoid bubbles.
   > Prepare on the culture day. Use fresh working solutions.
2. Dispense {1.5 mL} into each of two tubes. Keep on ice. Total mix is {3.33 mL}; {0.33 mL} remains.
   > T2 HIGH 1 gets {1.5 mL}. T3 HIGH 2 gets {1.5 mL}.
`,
  },
  {
    builtin: 'recipe562-low',
    source: `# Low inhibitor wash, tubes T4-T6
Makes: 8.16 mL
Ingredients:
- 8 mL DS
- 80 µL BSA/inhibitor stock
- 80 µL APV stock
1. Mix gently: {8 mL} DS + {80 µL} BSA/inhibitor stock + {80 µL} APV stock. Avoid bubbles.
   > Prepare on the culture day. Use fresh working solutions.
2. Dispense {2.6 mL} into each of three tubes. Keep on ice. Total mix is {8.16 mL}; {0.36 mL} remains.
   > T4 LOW 1 gets {2.6 mL}. T5 LOW 2 gets {2.6 mL}. T6 LOW 3 gets {2.6 mL}.
`,
  },
  {
    builtin: 'recipe562-pdl-bottles',
    source: `# PDL for four culture bottles
Makes: 30 mL
Ingredients:
- 3 mL PDL stock, 1 mg/mL
- 27 mL sterile water
1. Prepare {30 mL} working PDL from {3 mL} of 1 mg/mL PDL stock plus {27 mL} sterile water.
   > That is {3} of the 1-mL stock aliquots.
2. Coat the first bottle for 1 min, then transfer the same PDL successively through the other three bottles, 1 min each. [1m x4]
3. Rinse all four bottles twice with sterile water.
   ! The paper specifies 150-mL washes but does not clearly state whether that amount is per bottle; confirm the wash volume in the lab SOP.
`,
  },
  {
    builtin: 'recipe562-bottle-enzyme',
    source: `# Non-neuronal enzyme solution for bottles
1. STOP: bottles only. Check JoVE p4 unit errors: {150 µL} DS and {7 µL} NaOH are inferred. Confirm both against SOP before use.
   ! Unit correction inferred: page 4 prints 150 mL and 7 mL. Those amounts cannot fit the stated tubes. µL is inferred from tube capacity and the neuronal recipe.
Ingredients:
- 0.8 mg L-cysteine
- 150 µL DS, to dissolve the cysteine | confirm vs SOP
- 5 mL DS
- 50 U papain
- 7 µL NaOH 0.1 N | confirm vs SOP
2. After confirming the unit correction, dissolve {0.8 mg} L-cysteine in {150 µL} DS. Mix well. This branch supplies {0.8 mg} cysteine in total.
   > It does not resolve the neuronal stock conflict.
3. Combine with {5 mL} DS, {50 U} papain by lot and {7 µL} of 0.1 N NaOH. Keep separate from T1.
4. Sterile filter the enzyme solution through 0.2 µm.
`,
  },
  {
    builtin: 'recipe562-fdu',
    source: `# FDU stock 5 mM, optional
Makes: 10 mL
Ingredients:
- 12.31 mg FDU
- Sterile water
1. For a 5 mM stock, dissolve {12.31 mg} FDU in sterile water and bring to {10 mL} final volume using molecular weight 246.2 g/mol.
   ! This stock is a calculated preparation, not a recipe from the paper. JoVE specifies only 5 µM final FDU at culture day 3-5 if needed.
   > Only if glial suppression is in your approved plan.
2. Sterile filter through 0.2 µm and protect from light.
3. Prepare this calculated FDU stock fresh or follow validated lab storage.
   > Manufacturer stability information for a different stock concentration is not an established expiry for this 5 mM preparation.
   > For 5 µM final, use a 1:1000 final dilution: for example, 1 µL stock + 999 µL medium. Calculate the dose for the entire culture volume, including existing medium, before adding.
`,
  },
];
