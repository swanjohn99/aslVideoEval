# UI Design Guide

Use this guide when proposing, reviewing, or implementing UI changes across ClipResponse.

## Audience

- **A lot of our teachers are Deaf, older, and non-technical.**
- Design for visual-first educators who benefit from clear visual structure, familiar controls, and predictable layouts rather than dense or overly clever software patterns.

## Core Principles

1. **Obvious, familiar controls over clever idioms**
   - Prefer standard form controls (clear buttons, segmented choices, checkboxes, labeled inputs) over modern SaaS idioms like hover-only actions or dashed `+` chips that morph into embedded mini-inputs.
   - Make clickable elements look unmistakably clickable, with clear borders and active states.

2. **Show current state explicitly in fixed positions**
   - Keep settings in predictable visual locations so teachers can verify an item's configuration at a glance before publishing.
   - Display default values explicitly (for example, `Unlimited` or `0 days`) instead of making users infer defaults from the absence of a tag or chip.

3. **Compact without feeling cramped**
   - Reduce unnecessary vertical sprawl and modal scrolling (avoid full-width text boxes for 1–2 digit numbers, oversized nested cards, or stacked radio lists when a clean horizontal selector fits).
   - Preserve generous click/tap targets (aim for ~36–42px control height) and comfortable breathing room so older users do not have to aim at tiny checkboxes or `×` buttons.

4. **High contrast and readable typography**
   - Keep primary labels and controls readable (generally 14px+ with strong text contrast) rather than relying on tiny low-contrast gray helper text.
   - Use unmistakable active/selected indicators (clear border + tinted fill, not subtle shadows alone) and strong keyboard focus rings.

5. **Plain language and visual cues**
   - Avoid technical jargon and cryptic abbreviations (`seconds` instead of `sec`; brief plain-English hints like `(no pausing)` when helpful).
   - Use simple, recognizable icons alongside text labels when they help scan choices quickly, without replacing clear text labels.

6. **Visual-first feedback (Deaf-friendly)**
   - Never rely on sound or audio cues alone for timers, recording status, confirmations, or errors. Every state change and alert must be clearly visible on screen.

## Shared appearance tokens

- Studio and the Classes account portal share the fixed light palette in `web/ui-palette.css`. Reuse semantic CSS custom properties for application surfaces, text, controls, focus, and status indicators instead of embedding page-specific colors.
- Keep media surfaces and overlay foregrounds independently dark and readable; do not apply the app background to video pixels. Preserve warm instruction and cool discussion accents.
- Keep layout and component behavior in their existing modules. Theme selection, account preferences, system detection and persistence are deliberately out of scope.
