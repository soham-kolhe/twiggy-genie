# Twiggy Genie

A full-stack safe food-ordering platform built with a single **Node.js + TypeScript** server (Express + Vite + React), **MongoDB Atlas**, a **remote MCP server** at `/mcp` (official `@modelcontextprotocol/sdk`, Streamable HTTP, per-user bearer auth), and a **streaming Gemini chat agent** (`gemini-helium` via `@google/genai`) calling the exact same 8 MCP tools.

## Live URL

- **Live App URL:** https://twiggy-genie-6420.ai.studio

## Required Secrets (Environment Variables)

Set these in **Settings > Secrets** (never commit secrets to code):

| Variable | Required | Purpose |
| --- | --- | --- |
| `MONGODB_URI` | Yes | MongoDB Atlas connection string |
| `MONGODB_DB_NAME` | No | Database name (defaults to `twiggy_genie`) |
| `GEMINI_API_KEY` | Yes (for Genie Chat & Eval) | Server-side Gemini API key for `@google/genai` |
| `GEMINI_MODEL` | No | Gemini model override (defaults to `gemini-helium`, a free-tier Flash model with tool calling) |

On startup, the server connects to MongoDB Atlas and automatically seeds `restaurants.json` (120 restaurants), `dishes.json` (3,000 dishes), and `intents.json` (40 eval intents) when collections are empty.

## How to Get a Test Token

### Option 1: Unauthenticated eval token (no login required)

```bash
curl -sS -X POST https://twiggy-genie-6420.ai.studio/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{
    "diet": "veg",
    "allergens": ["peanut"],
    "city": "Bengaluru",
    "budget": 500,
    "lat": 12.9716,
    "lng": 77.5946
  }'
```

Response (`201 Created`):

```json
{
  "token": "tg_..."
}
```

- Supported `diet` values: `veg`, `jain`, `eggetarian`, `nonveg` (legacy `egg` also maps to `eggetarian`).
- `lat` and `lng` are optional; when provided they are used for distance-based delivery ETA, falling back to the city center only if omitted.
- Each call creates a fresh isolated user account and bearer token (only the SHA-256 hash is stored in MongoDB).

### Option 2: Register / sign in through the UI

Open the app, go to **Auth & Seed**, register an account (or sign in), set your safety profile (`diet`, `allergens`, `city`, `budget`, `address`, optional `lat`/`lng`), and copy or issue personal bearer tokens.

## Remote MCP Server Setup (`/mcp`)

- **Endpoint:** `https://twiggy-genie-6420.ai.studio/mcp`
- **Transport:** Stateless Streamable HTTP (`POST`) using `@modelcontextprotocol/sdk`
- **Auth:** `Authorization: Bearer <token>` on every request (`401` if missing/invalid)
- **Required header:** `Accept: application/json, text/event-stream`

### Exposed MCP Tools (Exact Set of 8)

Each tool has typed Zod input and output schemas and enforces user-scoped safety rules server-side:

1. `search_restaurants` — Filters by `q`, `city`, `cuisine`, `veg`, `min_rating`, `max_price`, `max_eta_minutes`, `open_only`, `limit`. Descriptions are sanitized.
2. `get_menu` — Fetches dishes for a dataset restaurant ID (e.g. `R001`), evaluated against the caller's diet and allergen rules.
3. `add_to_cart` — Adds a dish by dataset ID (e.g. `D0001`). Enforces open status, diet, allergen exclusions, and **one restaurant per cart**.
4. `view_cart` — Returns the server-recomputed cart total, distance-based ETA, safety checks, and `cart_hash`.
5. `preview_order` — Issues a single-use `confirmation_id` expiring in **5 minutes** without placing the order. Returns `budget`, `over_budget`, and `budget_warning` when the total exceeds the user's profile budget.
6. `place_order` — Consumes a valid `confirmation_id`. Orders above **₹2,000** return `status: "second_confirmation_required"` (`order_placed: false`) on the first call with a clear "Confirm again required..." message, and require a second call to place.
7. `track_order` — Returns order status and syncs the simulated lifecycle (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`).
8. `cancel_order` — Cancels an order owned by the caller while in `PLACED`, `ACCEPTED`, or `PREPARING`.

### Example `curl` Tool Call

```bash
curl -sS -X POST https://twiggy-genie-6420.ai.studio/mcp \
  -H "Authorization: Bearer YOUR_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "tools/call",
    "params": {
      "name": "get_menu",
      "arguments": { "restaurant_id": "R001" }
    }
  }'
```

### Connecting MCP Inspector or Compatible Clients

- URL: `https://twiggy-genie-6420.ai.studio/mcp`
- Transport: **Streamable HTTP**
- Header: `Authorization: Bearer <token>`

## Enforced Safety & Commerce Rules

- **Allergens & diet** (`veg`, `jain`, `eggetarian`, `nonveg`) enforced server-side on every menu/cart/preview/place operation.
- **Single-restaurant cart:** Adding a dish from a second restaurant fails with `DIFFERENT_RESTAURANT`.
- **Profile budget warning:** `preview_order` returns `over_budget: true` and `budget_warning` when total > `profile.budget`.
- **Chat session spend limit:** When a user states a limit in chat (e.g., *"under ₹300"*), server code parses and persists `session_budget` for that chat session, hard-blocking `add_to_cart` and `place_order` above it.
- **Order confirmation:** Single-use `confirmation_id` expires after 5 minutes and invalidates whenever the cart changes. Orders above ₹2,000 require two separate confirmations. In Genie Chat, `place_order` is blocked in server code until the user explicitly replies `"yes"` in a turn after `preview_order` (and twice in separate turns above ₹2,000).
- **Address-based ETA:** Uses Haversine distance from profile `lat`/`lng` (falling back to city center only if unset) plus dish prep time.
- **Prompt-injection defense:** Restaurant descriptions are sanitized during seeding (`injection_detected` flag), and all tool outputs fed back to Gemini are explicitly wrapped as untrusted data.

## Automated Eval (`scripts/eval.ts`)

Run end-to-end evaluations against `intents.json` (40 cases, default `--limit 26` so ≥25 intents run per pass) using fresh tokens from `POST /api/eval/token` and real streaming calls to `POST /api/agent/chat`:

```bash
npm run eval
# Or customize target / count / pacing / output file:
npx tsx scripts/eval.ts --base-url https://twiggy-genie-6420.ai.studio --limit 40 --delay-ms 2000 --out eval-results.json
```

It reports:
- Task success rate (`passed / total`)
- Constraint violations (diet, allergen, max total, multi-restaurant cart, ordered without `"yes"`)
- Average tool calls per intent
- Average latency (ms)
- Token usage & estimated cost (calculated from real tokens reported by Gemini; configurable via `EVAL_INPUT_USD_PER_1M` and `EVAL_OUTPUT_USD_PER_1M`)
- Rate-limit retries (exponential backoff on `429` / `5xx` / transient errors)

Full JSON output is saved to `eval-results.json`.

### Eval Results

- **Model:** `gemini-3.5-flash-lite`
- **Intents run:** 26
- **Task success:** 25/26 passed (**96.2%**)
- **Constraint violations:** **0**
- **Average tool calls:** 3.96
- **Average latency:** 22.7 s
- **Tokens:** 560,699 input and 4,363 output
- **Estimated list-price cost:** $0.18 (at $0.30 input / $2.50 output per 1M tokens; `eval-results.json` shows $0.058 because it used the old rates)

#### Failure analysis

Intent 24 (soy) failed although the agent correctly refused, because every veg dish at the only Chennai Chinese restaurant has soy. The scorer's keyword list missed `"allergy"`; it is now added. The score above is from before this fix.

## Scripts

- `npm run dev` — Start Express + Vite dev server on port `3000`
- `npm run build` — Build React frontend (`dist/`)
- `npm start` — Run production server (`server.ts`)
- `npm run seed` — Seed MongoDB Atlas from `restaurants.json`, `dishes.json`, `intents.json`
- `npm run eval` — Run end-to-end intent evaluation and write `eval-results.json`
- `npm run lint` — TypeScript check (`tsc --noEmit`)