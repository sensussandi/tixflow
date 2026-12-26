# TixFlow — Visual & UI Design Direction (`DESIGN.md`)

## Brand & Tone
- **Product:** TixFlow — Event & Concert Ticketing Platform.
- **Visual Direction:** Editorial concert-poster & physical ticket-stub aesthetic. High-contrast warm paper canvas, deep ink typography, sharp structural borders, and one unmistakable vermilion accent. Confident, fast, and utility-first — built for concertgoers racing a 10-minute checkout clock and gate staff scanning QR codes on phones.
- **Copy Tone:** Direct, honest Indonesian/English UI copy. Zero hype words, zero fake stats ("99.99% uptime", "10M+ fans"), zero decorative emojis or sparkle icons.

## Color Palette (Light-First, High Contrast >= 4.5:1)
- **Canvas / Background:** `#FAFAF7` (warm paper off-white)
- **Surface / Card:** `#FFFFFF` with `1px solid #E4E2DC` border
- **Muted Surface:** `#F2F0EA` (stage diagram, secondary panels, table headers)
- **Primary Ink:** `#141413` (headings, primary buttons, body copy)
- **Secondary Ink:** `#57554F` (metadata, dates, venues — never pale unreadable grey)
- **Primary Accent (Concert Stub Vermilion):** `#D93829` (primary CTA, active countdown urgency, stage indicator), hover `#B92D20`, text on accent `#FFFFFF`
- **Semantic Seat & Check-In States (Always paired with icon/shape + aria-label, never color alone):**
  - `AVAILABLE`: `#FFFFFF` fill, `1.5px solid #141413` border, `#141413` label
  - `SELECTED`: `#D93829` fill, `#FFFFFF` check icon & bold label
  - `HELD` (locked by another buyer): `#FEF3C7` fill, `1.5px dashed #B45309` border, `#92400E` lock icon
  - `SOLD`: `#E5E3DD` fill, `#78756E` cross/dash, `cursor-not-allowed`
  - `CHECKIN_SUCCESS`: `#15803D` (deep green) on `#F0FDF4`
  - `CHECKIN_ALREADY_USED`: `#B45309` (amber) on `#FFFBEB`
  - `CHECKIN_INVALID / CANCELLED`: `#B91C1C` (red) on `#FEF2F2`

## Typography
- **Display / Headings:** `Space Grotesk` (Google Fonts via `next/font/google`) — tight tracking (`-0.02em`), crisp geometric presence.
- **Body / UI:** `Plus Jakarta Sans` — clean legibility for Indonesian & English copy.
- **Monospace / Tabular Data:** `JetBrains Mono` with `tabular-nums` for prices (`Rp 750.000`), countdown timers (`09:42`), seat codes (`A-04`), order codes, and ticket codes (`TIX-XXXX-XXXX`).

## Layout & Component Rules
- **No Generic AI Slop:** No purple/indigo gradients, no glassmorphic blobs, no floating 3-card icon-in-circle marketing fluff, no fake testimonials.
- **Storefront Landing (`/`):** Lead directly into live event discovery — clean compact header + search/filter bar + bold editorial event grid with real pricing and live remaining capacity from the API.
- **Interactive Seat Map:** Clear curved/trapezoid `STAGE / PANGGUNG` anchor at top, grouped by section/rows (`A`, `B`, `C`...), horizontal scroll/zoom friendly on mobile, crisp legend showing shape + icon + color for all 4 seat states, and sticky bottom/side order summary bar showing selected seats, quota count (`X / 4 tiket`), subtotal, and "Lanjut ke Checkout".
- **E-Ticket Cards:** Physical ticket-stub metaphor with dashed tear-line separator, crisp high-contrast QR code on pure white padding, bold `TIX-XXXX-XXXX` monospace code, and clean `@media print` stylesheet.
- **Mobile-First Tap Targets:** Minimum `40px` tap targets on mobile buttons and controls; seat buttons minimum `34px × 34px` with clean spacing.
