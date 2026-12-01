# Glowleaf Creator Outreach

Upload a roster (.xlsx, sheets `Creators` + `Invitations`); the app emails creators, negotiates within each creator's `max_fee`, escalates what only the manager can decide, and sends one summary.

## API
| Route | Purpose |
|---|---|
| `POST /api/upload` | multipart `file` (or raw xlsx body). 200 = started, 400 = file rejected (`errors[]`), nothing sent to creators |
| `POST /api/reply` | `{run_id?, invite_id, body}` simulates a creator's email reply |
| `GET /api/status?run_id=` | statuses, `done`, and the full `outbox` (every email sent) |
| `POST /api/tick` | `{run_id?, force?}` `force:true` skips the wait: 1st call sends the reminder, 2nd marks NO_RESPONSE |
| `POST /api/send` | `{run_id?, invite_id, subject?, message, preview?}` personal email to one creator of the campaign (Email clients page). `preview:true` renders it without sending. Blocked for creators who opted out or were marked NO_RESPONSE; capped at 3 per creator, 30 per campaign |
| `GET /api/health` | up/down plus database round-trip time (served by the status route) |

Statuses: `PENDING`, `CONFIRMED`, `DECLINED`, `NO_RESPONSE`, `ESCALATED`.
Emails are recorded in the outbox (not delivered). Subjects: `[INV-001] ...`, `ESCALATION [INV-004]`, `Creator outreach summary`.

## Env vars
- `OPENROUTER_API_KEY` (or `ANTHROPIC_API_KEY` holding an OpenRouter key); reply classifier, regex fallback if unset. Optional `OPENROUTER_MODEL`.
- `DATABASE_URL` (Neon Postgres; Vercel's Neon integration sets it). In-memory if unset (local only).
- Real email (optional, off by default, Gmail SMTP): `GMAIL_USER` (your Gmail address) and `GMAIL_APP_PASSWORD` (16-character Google App Password). Optional `EMAIL_FROM` = display name only. Reserved test domains (example.com, .test ...) are never sent to.
- Optional `REMIND_AFTER_MIN` / `GIVEUP_AFTER_MIN` (default 30 / 30).

## Dev
`npm install && npm test`

## Deployment
Live at https://glow-leaf-skincare.vercel.app. The Vercel project is connected to this repository, so every push to `main` deploys automatically.
