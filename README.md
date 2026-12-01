# Glowleaf Creator Outreach

Upload a roster (.xlsx, sheets `Creators` + `Invitations`); the app emails creators, negotiates within each creator's `max_fee`, escalates what only the manager can decide, and sends one summary.

## API
| Route | Purpose |
|---|---|
| `POST /api/upload` | multipart `file` (or raw xlsx body). 200 = started, 400 = file rejected (`errors[]`), nothing sent to creators |
| `POST /api/reply` | `{run_id?, invite_id, body}` simulates a creator's email reply |
| `GET /api/status?run_id=` | statuses, `done`, and the full `outbox` (every email sent) |
| `POST /api/tick` | `{run_id?, force?}` `force:true` skips the wait: 1st call sends the reminder, 2nd marks NO_RESPONSE |

Statuses: `PENDING`, `CONFIRMED`, `DECLINED`, `NO_RESPONSE`, `ESCALATED`.
Emails are recorded in the outbox (not delivered). Subjects: `[INV-001] ...`, `ESCALATION [INV-004]`, `Creator outreach summary`.

## Env vars
- `ANTHROPIC_API_KEY` (reply classifier; regex fallback if unset). Optional `ANTHROPIC_MODEL`.
- `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` (or Vercel's `KV_REST_API_URL` / `KV_REST_API_TOKEN`). In-memory if unset (local only).
- Optional `REMIND_AFTER_MIN` / `GIVEUP_AFTER_MIN` (default 30 / 30).

## Dev
`npm install && npm test`
