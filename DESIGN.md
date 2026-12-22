# Design: Manas Hostel portal

The locked system. Every Hallmark run reads this first and every screen shares it. Change it on purpose; the file is the rule.

## System
- Genre: playful
- Shape: app screen (boarder, SMC, canteen staff and admin screens; no marketing pages)
- Theme: Sticker, colourway `sheet`, with system faces in place of Bowlby One SC and Sofia Sans (NFR-03 budget)
- Axes: light/display-heavy/chromatic-magenta · posture: full-palette

## Tokens
`src/app/globals.css` `:root` is the source of truth (tokens, base and components live in that one file so the 50 KB boarder budget test measures all of it). The roles:
```css
:root {
  --color-paper: oklch(95.7% 0.013 82);  --color-paper-2: oklch(92.8% 0.021 79);  --color-paper-3: oklch(99.4% 0.007 89);
  --color-ink: oklch(21% 0.011 81);  --color-ink-2: oklch(30% 0.013 78);  --color-muted: oklch(47% 0.017 64);  --color-rule: oklch(84% 0.02 80);
  --color-accent: oklch(56% 0.225 2);  --color-accent-2: oklch(87.6% 0.179 119);  --color-accent-ink: oklch(99.5% 0.003 82);  --color-focus: var(--color-accent);
  --color-error: oklch(50% 0.19 27);  --color-error-bg: oklch(95% 0.03 27);
  --font-display: "Arial Black", "Segoe UI Black", system-ui, sans-serif;  --font-body: system-ui, "Segoe UI", Roboto, sans-serif;
  --radius-card: 18px;  --radius-input: 12px;  --radius-pill: 999px;  --shadow-card: 4px 5px 0 var(--color-ink);
}
```
Spacing `--space-2xs` to `--space-2xl` (4px scale), type `--text-xs` to `--text-3xl` (ratio 1.2), `--dur-micro`, `--ease-out`.

## Rules every screen follows
- `globals.css` stays under 20,000 bytes (`tests/complaint-submission.test.ts`, NFR-03), so it is written compact, one rule per line. Reuse a class before adding one.
- No inline colour, font or literal px spacing: use a class below, or `style={{ gap: "var(--space-sm)" }}` with tokens only. No `#hex`, no `rgba(...)` in TSX.
- Copy in sentence case. Never an ALL-CAPS label, tag, button or table head (h1/h2 are uppercased by CSS). Never a dash (— or –) in copy: use a comma, colon or full stop. Never an arrow glued to a link label ("NEXT →" becomes "Next page"). Never a middle dot joining meta. Never an emoji as an icon. Never `[ERROR]`, `[OK]` bracket tokens: the alert's own `<strong>` carries it.
- Strings a test asserts stay byte-for-byte (grep `tests/` before changing any string in a file).
- One primary (`btn btn-primary`) per screen; everything else `btn`, `btn-ink`, `btn-danger` or `btn-quiet`.
- Every `<button>` has an explicit `type`.

## Classes
- Shell: `<TopBar area links current logout />` from `@/components/TopBar`, then `<main id="main" className="page"><div className="wrap [wrap-s|wrap-m]">`. `.page-head` (h1 + `<p>` sub + actions), `.stack`, `.stack-l`, `.row`, `.between`, `.end`, `.grid` (auto cards), `.split` (main + 360px aside), `.actions`.
- Surfaces: `.card` (raised die-cut: white edge, hard ink shadow; for the objects a screen is about), `.panel` (flat paper-2 group), `.card-head` (title row with dashed rule), `.rule` (dashed divider), `.empty` (dashed empty state with one action), `.fill-pink`, `.fill-lime`, `.fill-ink`.
- Controls: `.btn` (ghost pill, 48px), `.btn-primary` (pink, white ring, hard shadow), `.btn-ink`, `.btn-danger`, `.btn-quiet` (text), `.btn-sm` (36px), `.btn-block`.
- Forms: `.form` (column), `.field` (label + control + `.hint`), `.label`, `.counter`, `.seg` (radio chips: `<label><input type="radio"/>Text</label>`), `.honeypot`. Inputs, selects and textareas are styled bare.
- Feedback: `.alert` + `.alert-error` / `.alert-success`, first `<strong>` is the title. `.tag` + `.tag-lime` (marks: counts, live, open), `.tag-pink` (acts), `.tag-ink` (current state), `.tag-error`.
- Data: `.table-wrap > table` (heads sentence case, horizontal dashed rules, no outer border), `td.num`, `.kv` (`<dl>` of facts), `.stats > .stat` (`<dt>` label, `<dd>` figure), `.figure` (display numerals), `.lines` (receipt rows with `.amt`), `.total`, `.pagination` + `.page-link`, `.mono` (ids, codes).
- Dialog: `.scrim > .dialog.card`.
- Food: `.cats` (sticky category chips), `.menu-sec`, `.dish` (+ `.is-out`), `.portions`, `.portion`, `.qty` (− input +), `.cart-bar` (`.count`, `.figure`, button), `.track` (`<ol>` order tracker, `li.is-done` / `.is-now` / `.is-stop`).
- Utilities: `.muted`, `.small`, `.strong`, `.right`, `.nowrap`, `.num`, `.visually-hidden`.
- Room cleaning (`src/app/cleaning.css`, `.cl-` only): `.card.fill-lime.cl-ticket.stack` (the room ticket, tilted a degree) with `.figure.cl-room` (the room key); the current booking is a `.card.stack` with `.figure.cl-when` (the slot) over a three-step `.track` (Booked, Cleaning, Approve); `.cl-pick` on a slot fieldset makes the slot board (a chip grid, the chosen slot a tilted pink sticker).
- Cleaner (`src/app/cleaner/cleaner.css`): `.cl-days` (sticky day strip), `details.cl-item[data-s=<status>]` (die-cut checklist row: room in display type, `.cl-time` under it, a status disc: ring booked, pink active, lime tick done, faint ring ended), actions in `.cl-body` at 56px.
- Pantry (`src/app/pantry/pantry.css`, `.pa-` only): `.card.pa-live.fill-pink` (the live ticket, tilted, focus ring in ink) with `.figure.pa-ref` above a dashed tear line; Available is `.card.fill-lime`; `.card.pa-ended` is the dashed stub with the ref struck through. Staff screens show the ref as `.mono.big`.
- Route budgets (`tests/bundle-performance.test.ts`): `/cleaning` and `/pantry` sit within about 10 bytes of their 50 KB limit (font + globals.css + route CSS + route files). Any more boarder styling there must free bytes first; reuse `.figure`, `.track`, `.fill-*` before writing a rule.

## Controls
- Primary: pink fill, white 4px ring, hard 4px 5px ink shadow, pill, 48px; presses onto its shadow.
- Secondary: transparent pill with a 2px inset ink rule, same height.

## Motion
- Character: brisk sticker physics. Hover lifts a clickable raised surface, press pushes it onto its shadow, `--dur-micro` on `--ease-out`; transform and opacity only; nothing on scroll; reduced motion ends everything at once.

## Exports
`src/app/globals.css` in this project.
