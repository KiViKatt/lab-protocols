/**
 * Starter protocols, written in the same plain-text format the in-app editor uses.
 * They are generic templates: volumes, dilutions and timings must be replaced with
 * the values from your own lab's validated SOPs before use at the bench.
 */
export const STARTER_PROTOCOLS: { builtin: string; source: string }[] = [
  { builtin: 'starter-if', source: `# Free-floating IF
Materials:
- Fixed brain sections (30–50 µm) in PBS
- PBS, PBS-T (0.3% Triton X-100)
- Blocking buffer (5% normal serum in PBS-T)
- Primary and secondary antibodies
- DAPI, mounting medium, slides, coverslips
- 24-well plate, fine brush, orbital shaker

## Day 1
1. Transfer sections to a 24-well plate with PBS. Wash 3 × 5 min on the shaker.
2. Permeabilize and block in blocking buffer for 1 h at RT.
   > 300–500 µL per well
3. Incubate in primary antibody diluted in blocking buffer, overnight at 4 °C on the shaker.
   > Seal the plate with parafilm
   > Record antibody, lot and dilution

## Day 2
4. Wash 3 × 10 min in PBS-T.
5. Incubate in secondary antibody in blocking buffer for 2 h at RT.
   ! Keep sections in the dark from here on
6. Wash 3 × 10 min in PBS-T.
7. Counterstain with DAPI in PBS for 10 min.
8. Wash 2 × 5 min in PBS.
9. Mount sections on slides with a fine brush. Let them dry until just tacky.
10. Add mounting medium and coverslip. Avoid bubbles.
11. Cure flat in the dark, then store at 4 °C. Label slides.
` },
  { builtin: 'starter-slice', source: `# Acute slice prep
Materials:
- Cutting solution (ice-cold, sucrose- or NMDG-based)
- Recording aCSF
- Carbogen (95% O₂ / 5% CO₂)
- Vibratome, fresh blade, cyanoacrylate glue
- Dissection tools, filter paper, transfer pipette
- Recovery chamber in 32–34 °C water bath

## Setup
1. Bubble cutting solution and aCSF with carbogen for at least 15 min.
   > Check pH 7.3–7.4 and osmolarity
2. Chill the cutting solution to an icy slush. Chill the vibratome stage and buffer tray.
3. Fill the recovery chamber with carbogenated aCSF and warm it to 32–34 °C.
4. Mount and align a fresh blade. Set section thickness (typically 250–350 µm).

## Dissection
5. Anesthetize and decapitate the animal as in your approved animal protocol.
   ! Work fast from here: brain into cold solution in under 1 min
6. Remove the brain into ice-cold cutting solution. Let it chill for 1 min.
7. Block the brain for your plane of section on filter paper.
8. Glue the block to the stage. Submerge immediately in cold carbogenated cutting solution.

## Slicing
9. Cut slices at slow advance speed with high amplitude.
   > Keep the bath cold and bubbling
10. Transfer each slice to the warm recovery chamber as it comes off.
11. Recover slices for 30 min at 32–34 °C.
12. Move the chamber to room temperature. Rest slices for at least 30 min before recording.
` },
  { builtin: 'starter-perfusion', source: `# Transcardial perfusion
Materials:
- Anesthetic as in your approved animal protocol
- Ice-cold PBS (or saline), with heparin if used
- Ice-cold 4% PFA in PBS
- Perfusion pump or gravity line, blunted needle
- Dissection tools, perfusion tray in fume hood
- Labeled tubes with 4% PFA for post-fixation
- 30% sucrose in PBS

## Setup
1. Prime the line with PBS. Remove all air bubbles.
   ! PFA is toxic: fume hood, gloves, eye protection
2. Set the flow rate for the species and age. Keep PBS and PFA on ice.

## Perfusion
3. Deeply anesthetize the animal. Confirm loss of the toe-pinch reflex before starting.
4. Open the abdomen below the ribcage, cut the diaphragm and open the chest to expose the heart.
5. Insert the needle into the left ventricle. Cut the right atrium.
6. Perfuse with ice-cold PBS until the liver clears and the outflow runs clear.
   > Usually 2–3 min for an adult mouse
7. Switch to ice-cold 4% PFA. Perfuse until the body is stiff.
   > Fixation tremors are a good sign; usually 5–8 min for an adult mouse

## Collection
8. Decapitate, remove the brain and place it in 4% PFA.
9. Post-fix overnight at 4 °C.
10. Rinse in PBS, then cryoprotect in 30% sucrose at 4 °C until the brain sinks.
11. Flush the line with water. Dispose of PFA waste as hazardous waste.
` },
  { builtin: 'starter-hotshot', source: `# HotSHOT genotyping
Materials:
- Tail or ear biopsies in labeled tubes
- Alkaline lysis buffer (25 mM NaOH, 0.2 mM EDTA)
- Neutralization buffer (40 mM Tris-HCl, pH 5; do not adjust)
- PCR master mix, primers, nuclease-free water
- Positive, negative and no-template controls
- Agarose, TAE or TBE, DNA stain, ladder

## DNA extraction
1. Add 75 µL alkaline lysis buffer to each biopsy. Make sure the tissue is submerged.
2. Heat at 95 °C for 30 min.
3. Cool on ice for 5 min.
4. Add 75 µL neutralization buffer. Vortex briefly and spin down.
   > Lysate keeps at 4 °C for the short term, −20 °C for longer

## PCR
5. Prepare the master mix on ice for all samples plus controls plus 10% extra.
6. Aliquot the master mix into PCR tubes. Add 1–2 µL lysate per reaction.
   ! Change tips between samples
7. Spin down, load the thermocycler and start the program for this line.
   > Note the program name and run time

## Gel
8. Cast an agarose gel of the right percentage for your band sizes, with DNA stain.
9. Load the ladder, controls and samples. Record the lane order.
10. Run the gel until the bands are resolved.
    > About 30 min at 120 V for a small gel
11. Image the gel. Record genotypes against animal IDs.
` },
];
