# CRM Pro brand guidelines

## What the product is
A CRM for small businesses to track leads, customers, invoices, follow-ups and complaints in one place.

## Voice
Plain, calm and specific. Short sentences. Say what the product does and for whom.
Avoid hype words such as "supercharge", "seamless", "unlock" and "magic". No exclamation marks in interface text.

## Color
| Role | Value | Use |
|---|---|---|
| Accent | `#2563eb` (`--p2`) | Primary buttons, selection, the one number that matters |
| Accent light | `#38bdf8` (`--p`) | Charts, small highlights, dark theme accent |
| Ink | `#0f172a` | Primary text |
| Muted | `#64748b` | Secondary text |
| Line | `#e2ebf5` | Hairline borders |
| Surface | `#ffffff` on `#f1f6fb` | Cards and page background |

Rules: one accent in the chrome, no gradients on buttons or surfaces, no colored glows or shadows.

## Typography
Instrument Sans for everything (400 and 500, 600 for rare emphasis). Sentence case labels. No all-caps tracked labels.

## Iconography
Line icons, 16 or 18px, 1.5 stroke. No emoji in interface text.

## Motion
Short entrance and feedback motion only. No pulsing or breathing animations.

## Logo
`public/logo-mark.webp`. Keep the existing mark. Do not recolor it.

## Tokens
CSS variables in `public/style.css` under `:root` and `html[data-theme]`. Add new colors there, not inline.
