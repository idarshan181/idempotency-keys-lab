---
name: Idempotency keys lab
description: One charge, no matter how many retries. A worked problem on an engineer's computation pad.
colors:
  stock: "#fbfcfd"
  sheet-white: "#ffffff"
  grid: "#d6e5f3"
  grid-major: "#bcd4ea"
  ink: "#22262b"
  ink-2: "#4d555e"
  ink-3: "#6a737d"
  rule: "#22262b2e"
  rule-soft: "#22262b17"
  red-pencil: "#c8372d"
  red-tint: "#c8372d12"
  blue-pencil: "#2563b8"
  blue-tint: "#2563b80f"
typography:
  display:
    fontFamily: "Barlow Semi Condensed, Barlow, system-ui, sans-serif"
    fontSize: "56px"
    fontWeight: 700
    lineHeight: 0.9
    letterSpacing: "-0.01em"
  headline:
    fontFamily: "Barlow Semi Condensed, Barlow, system-ui, sans-serif"
    fontSize: "26px"
    fontWeight: 700
    lineHeight: 1.05
    letterSpacing: "0.005em"
  title:
    fontFamily: "Barlow Semi Condensed, Barlow, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "0.1em"
  body:
    fontFamily: "Barlow, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.45
    fontFeature: "tnum"
  cell:
    fontFamily: "Barlow, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 500
    lineHeight: 1
  label:
    fontFamily: "Barlow Semi Condensed, Barlow, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "0.08em"
  data:
    fontFamily: "JetBrains Mono, ui-monospace, monospace"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1
rounded:
  none: "0px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "20px"
  xxl: "32px"
components:
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.stock}"
    rounded: "{rounded.none}"
    padding: "0 16px"
    height: "40px"
  button-primary-hover:
    backgroundColor: "#3a4047"
  button:
    backgroundColor: "{colors.stock}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    padding: "0 16px"
    height: "40px"
  button-small:
    backgroundColor: "{colors.stock}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    padding: "0 11px"
    height: "32px"
  input:
    backgroundColor: "{colors.sheet-white}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.none}"
    padding: "0 10px"
    height: "40px"
  cell-filled:
    backgroundColor: "{colors.sheet-white}"
    textColor: "{colors.ink}"
    typography: "{typography.cell}"
    rounded: "{rounded.none}"
    padding: "0 8px"
    height: "30px"
  cell-replay:
    backgroundColor: "{colors.blue-tint}"
    textColor: "{colors.blue-pencil}"
    rounded: "{rounded.none}"
    height: "30px"
  cell-bad:
    backgroundColor: "{colors.red-tint}"
    textColor: "{colors.red-pencil}"
    rounded: "{rounded.none}"
    height: "30px"
  answer-plate:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.stock}"
    typography: "{typography.display}"
    rounded: "{rounded.none}"
    padding: "12px 20px 10px"
  panel:
    backgroundColor: "#ffffffe0"
    rounded: "{rounded.none}"
    padding: "18px 20px 20px"
---

# Design System: Idempotency keys lab

## Overview

**Creative North Star: "The Worked Problem"**

Every run of the lab is a problem worked out longhand on an engineer's computation pad. White quad stock carries a light non-repro blue grid (20px minor, 100px major) across the whole page. Graphite ink draws every panel, cell and rule. Attempts are numbered down a red margin rule (A1, A2...), each step lands in a fixed cell, and the answer, the charge count, is boxed and double-ruled the way a final result is marked on paper.

The system is dense and square. Panels are hairline-bordered sheets laid over the grid, never cards with soft corners. Colour is pencil, not decoration: graphite for everything, red pencil only where something went wrong, blue pencil only where a stored response was replayed. Condensed engineering lettering names things; mono appears only for machine data.

**Key Characteristics:**
- White quad stock with a visible blue grid under every panel.
- Graphite ink, square corners, hairline and 1.5px rules.
- Two pencils with fixed meanings: red for failure, blue for replay.
- Fixed columns of fixed-height cells; nothing reflows as events arrive.
- One reversed graphite plate per screen: the answer. The only other graphite fills are controls in their on state (Pay, a checked switch or segment) and toasts.

## Colors

A graphite-on-white drafting palette with exactly two coloured pencils, each bound to one meaning.

### Primary
- **Graphite Ink** (ink): all text, borders, the primary button, checked switches and segments, the answer plate. The colour of the pad's own writing.

### Secondary
- **Red Pencil** (red-pencil): double charges, dropped responses (cut cells), server errors and crashes, the "down" connection state, error toasts. Its tint (red-tint) fills the bad cell and the double-charge ledger row.

### Tertiary
- **Blue Pencil** (blue-pencil): replayed responses only (`Idempotent-Replayed`), with blue-tint as the cell fill. Also the focus ring and text-field focus border, the one non-semantic use, taken because blue is the pad's own grid colour.

### Neutral
- **Quad Stock** (stock): page ground, quiet buttons, switch tracks.
- **Sheet White** (sheet-white): filled cells, inputs, sticky table headers; panels sit at 88% white (`#ffffffe0`) so the grid ghosts through.
- **Non-Repro Blue** (grid) and **Major Grid** (grid-major): the 20px and 100px quad lines. Background only, never text.
- **Graphite 2** (ink-2, 7.4:1 on stock): secondary text, column heads, labels.
- **Graphite 3** (ink-3, 4.7:1 on stock): hints, durations, quiet cells, empty state.
- **Rule** and **Soft Rule**: panel borders and table row dividers.

### Named Rules
**The Two Pencils Rule.** Red means a double charge, a dropped response or an error. Blue means a replay. Neither appears for emphasis, branding or decoration. The same holds in motion: the answer plate floods red only when a double charge lands, and blue only when a stored response is replayed. Warnings that are neither (an expiring key row) stay graphite, set in ink-2 italic. The one native exception is the faint red margin rule (`#c8372d66`) the attempt numbers hang beside, which is part of the pad itself.

**The Not By Colour Alone Rule.** Every red or blue cell also carries its status text or code (`409 · In progress`, `Server died`, `201 · C3`).

## Typography

**Display Font:** Barlow Semi Condensed (with Barlow, system-ui)
**Body Font:** Barlow (with system-ui)
**Label/Mono Font:** JetBrains Mono, for data only

**Character:** Condensed engineering lettering for everything that names a thing, plain Barlow for reading, mono only where the value is a machine string. All three are self-hosted woff2 in `viz/fonts/`; nothing is fetched at runtime. Numerals are tabular throughout.

### Hierarchy
- **Display** (700, 56px, 0.9): the charge count inside the answer plate. Nothing else. 38px on phones.
- **Headline** (700, 26px, 1.05): the sheet title in the header strip.
- **Title** (700, 15px, 0.1em, uppercase): panel names (Client, Worked steps, Ledger, Key rows). The plate word "Charges" uses the same lettering at 22px, 0.08em.
- **Body** (400, 15px/1.45): form text, notes, the answer sub-line. Buttons and switches use 500 to 600 at 15px.
- **Cell** (500, 13px, 1): text inside step cells; outcome cells step up to 600, 14px.
- **Label** (600, 12px, 0.08em, uppercase): field labels, column heads, table headers, the small suffix after a panel title. Tags and status chips use 600, 11 to 12px.
- **Data** (JetBrains Mono, 400, 13px in fields; .86em, about 12px, inside table text): idempotency keys, hashes, charge ids and their timestamps, attempt numbers (600, 15px), the run number (600, 15px), durations (11px).

### Named Rules
**The Mono Is Data Rule.** Mono sets keys, hashes, ids, timestamps, attempt and run numbers, and durations. It never sets a label, a heading or prose.

## Layout

A sheet header strip sits sticky across the top (14px 32px padding, 2px graphite bottom rule): title block, fault switches and controls, run number and live status. Below, the sheet is a three-column grid at 20px gap and 32px side padding: client 280px, worked steps flexible, ledger 340 to 400px; key rows span the full width beneath. The top row is `minmax(480px, calc(100vh - 380px))` tall so the steps and ledger scroll inside their panels.

Worked steps use a fixed lane grid: a 52px margin for attempt numbers, four step cells (min 84px) and one wider outcome cell (min 176px, 1.5fr), 6px column gap. Columns never move as events arrive; empty cells hold their place as dashed outlines.

Layout spacing (panel padding, gaps between panels and groups) runs on 4, 8, 12, 16, 20 and 32px, echoing the 20px grid. Inside a component, optical values set by type metrics are allowed (3, 6, 7, 9, 10, 14, 18, 22, 26px: label gaps, switch gaps, the space under the plate's double rule).

Responsive: at 1240px the ledger drops below client and steps. At 1000px the switches wrap to a second header row. At 760px everything stacks to one column, the header stops sticking, the h1 drops to 22px on one line and the run number sits beside the live status without its divider, each attempt folds into two columns of cells with the outcome full width, key rows become label/value cards, and the answer rides in a fixed bar at the foot of the screen (2px graphite top rule) with the sub-line beside the plate and any double-charge note on its own line beneath.

## Elevation & Depth

Flat. Depth comes from paper: panels are near-opaque white sheets over the grid with a hairline rule border. There are no card shadows.

### Shadow Vocabulary
- **Toast lift** (`box-shadow: 0 6px 20px -8px #22262b80`): toasts only, the single element that floats above the sheet.

### Named Rules
**The Paper Not Plastic Rule.** Nothing on the sheet lifts. Hierarchy is made with rule weight (hairline, 1.5px, 2px, double rule) and the one reversed plate.

## Shapes

Every corner is square (0px): panels, buttons, inputs, switches, segments, cells, tags, toasts. Rules carry the form language: 1px hairlines for panels and table rows, 1.5px graphite for controls and section heads, 2px for the header strip, dashed for empty or pending cells and lane-group dividers. A 135deg graphite hatch (`repeating-linear-gradient(135deg, #22262b1f 0 1px, transparent 1px 5px)`) shades anything unresolved or unsafe: conflict cells, held cells, 409 outcomes, a browser resend, in-progress key rows, the unprotected switch track and badge. A takeover is not hatched: it is the step that resolves a stale lock.

**The Hatch Means Unresolved Rule.** Hatching marks a state that is not settled or not safe. Never use it as texture.

## Components

### Buttons
Drafting controls: square, ruled, no fills except the one action.
- **Shape:** square (0px), 1.5px graphite border, 40px tall, 16px side padding, Barlow 600 15px.
- **Primary:** graphite fill, stock text (Pay). One per panel. Hover `#3a4047`.
- **Default:** stock fill, graphite text and border. Hover 5% graphite wash, active 10%.
- **Quiet:** border drops to the rule colour (Reset, Clear).
- **Small:** 32px tall, 11px padding, 14px.
- **Focus:** 2px blue-pencil outline at 2px offset. Disabled at 45% opacity with a progress cursor.

### Switches and segments
- **Switch:** a square 36x20 track with a 1.5px graphite border and a square 13px thumb. Checked fills graphite and inverts the thumb. The Protected mode switch hatches its track while off.
- **Segment (Key TTL):** joined square buttons, 1.5px graphite, condensed 600 14px; the checked option fills graphite.

### Inputs / Fields
- **Style:** white fill, 1.5px border at 40% graphite, square, 40px, Barlow 500 16px. The key field sets in mono 13px.
- **Hover / Focus:** border goes full graphite on hover, blue pencil on focus.
- **Labels:** condensed uppercase label above; units in a lowercase small suffix.

### Step cells (signature)
The fixed cell every server event writes into, 30px tall, 8px padding.
- **Empty:** dashed 15% graphite outline, holds its column.
- **Filled:** solid graphite border, white fill.
- **Warn / Held:** hatched fill (conflict, 409, browser resend). A held cell (request held by the delay) also takes a dashed graphite border: waiting, not done.
- **Replay:** blue pencil border and text on blue tint, 600.
- **Bad:** red pencil border and text on red tint, 600.
- **Cut:** 1.5px dashed red border with a cut-line icon, for a dropped response or crash.
- **Quiet:** solid rule border, graphite-3 text (not charged, ignored).
- **Pending:** dashed outline with a small square marker.
- Durations sit right-aligned in mono 11px.

### Attempt margin
Attempt numbers (A1, A2...) in mono 600 15px, right-aligned in the 52px margin, request index beneath in mono 10px, beside the red margin rule. Lane groups open with a head line (Pay, key, amount, time, fault tags) and close on a dashed rule.

### Answer plate (signature)
The only reversed plate on the sheet: graphite plate, stock lettering, "CHARGES = N" in condensed 700, the number at display size. A 1.5px graphite outline at 4px offset boxes it, and a double rule sits beneath. Below it, the unique-keys line and, on a double charge, a red-pencil note sized to its text (`width: fit-content`). The favicon is the plate in miniature: an inline SVG graphite square carrying a stock `=` sign, so the tab needs no fetched asset.

### Tables
Sticky white header with a 1.5px graphite top rule and label lettering; rows divided by soft rules; ids in mono. A double-charge row turns red pencil on red tint. An expiring key row sets in ink-2 italic, not colour. An empty table shows one written row in graphite-3 (`.empty-row`), never a blank body. Status chips are square 1px graphite tags; in-progress is hatched.

### Tags and flags
Square 1px graphite outline, condensed uppercase 11 to 12px (fault tags in lane heads, the Unprotected mode flag, which is hatched with a 1.5px border).

### Status line
Run number and connection state in condensed uppercase 13px. The connection marker is a 9px square: outlined while connecting, filled graphite when live, red when down.

### Toasts
Graphite block, stock text, square, bottom right; error toasts turn red pencil. The only shadowed element.

### Motion
Motion is pencil on paper: things are written in, never slid or bounced. The shared ease is `--ease-out`, `cubic-bezier(.16, 1, .3, 1)`. Entrance fills are `backwards`, so nothing holds an end state after it draws.
- **Pencil wipe:** `@keyframes pencil` clips from `inset(0 100% 0 0)` to `inset(0 0 0 0)`, left to right, the way a hand writes. Step cells take 220ms on `--ease-out` and wipe again when overwritten. The cut cell takes 340ms.
- **Cut mark:** the cut-line icon extends from the left (`cut-in`, scaleX from .3) over 260ms after a 180ms delay.
- **Plate digit:** the charge count rewrites with the pencil wipe over 500ms on `cubic-bezier(.3, .6, .4, 1)`, only when the count changes.
- **Plate flash:** on a double charge the plate floods red pencil and decays to graphite over 900ms; the red double-note then wipes in over 400ms after a 200ms delay. On a replay the plate floods blue pencil over 900ms. Colour follows the Two Pencils Rule.
- **Pending marker:** blinks on `steps(2)` for 8 iterations, then stops; the solid square still reads pending.
- **Controls:** toasts rise 8px over 240ms, switches slide over 180ms, buttons wash over 150ms.
- **Reduced motion:** wipes and the toast rise become 120ms opacity fades; the plate colour flashes stay, so state change is still visible; the cut-in and the pending blink are removed; the switch thumb changes colour only, without sliding.

## Do's and Don'ts

### Do:
- **Do** keep the quad grid (20px / 100px) visible behind every panel.
- **Do** reserve red pencil for double charges, dropped responses and errors, and blue pencil for replays.
- **Do** pair every coloured cell or row with its status text or code.
- **Do** keep step columns fixed; fill cells in place rather than adding or reflowing them.
- **Do** keep the answer plate the single reversed graphite element on a screen.
- **Do** keep every corner square and build hierarchy from rule weight.
- **Do** set keys, hashes, ids, timestamps, attempt and run numbers in mono, and nothing else.

### Don't:
- **Don't** use rounded cards, pill chips or soft card shadows.
- **Don't** use red or blue for emphasis, links, branding or decoration.
- **Don't** add a second reversed plate or a second filled primary button in one panel.
- **Don't** use hatching as decorative texture.
- **Don't** set labels, headings or prose in mono.
- **Don't** fetch fonts or assets from a CDN; everything is self-hosted in `viz/` or inlined (the favicon).
