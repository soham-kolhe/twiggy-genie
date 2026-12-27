# Twiggy Genie

A full-stack safe food-ordering platform built with a single **Node.js + TypeScript** server (Express + Vite + React), **MongoDB Atlas**, a **remote MCP server** at `/mcp` (official `@modelcontextprotocol/sdk`, Streamable HTTP, per-user bearer auth), and a **streaming Gemini chat agent** (`gemini-helium` via `@google/genai`) calling the exact same 8 MCP tools.

## Live URLs

- **Shared App URL:** https://ais-pre-fcsgxybipciqyv5adun5kh-970072511985.asia-east1.run.app
- **Development App URL:** https://ais-dev-fcsgxybipciqyv5adun5kh-970072511985.asia-east1.run.app

## Required Secrets (Environment Variables)

Set these in **Settings > Secrets** (never commit secrets to code):

| Variable | Required | Purpose |
| --- | --- | --- |
| `MONGODB_URI` | Yes | MongoDB Atlas connection string |
| `MONGODB_DB_NAME` | No | Database name (defaults to `twiggy_genie`) |
| `GEMINI_API_KEY` | Yes (for Genie Chat & Eval) | Server-side Gemini API key for `@google/genai` |

On startup, the server connects to MongoDB Atlas and automatically seeds `restaurants.json` (120 restaurants), `dishes.json` (3,000 dishes), and `intents.json` (40 eval intents) when collections are empty.

## How to Get a Test Token

### Option 1: Unauthenticated eval token (no login required)

```bash
curl -sS -X POST https://ais-pre-fcsgxybipciqyv5adun5kh-970072511985.asia-east1.run.app/api/eval/token \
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

- **Endpoint:** `https://ais-pre-fcsgxybipciqyv5adun5kh-970072511985.asia-east1.run.app/mcp`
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
curl -sS -X POST https://ais-pre-fcsgxybipciqyv5adun5kh-970072511985.asia-east1.run.app/mcp \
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

- URL: `https://ais-pre-fcsgxybipciqyv5adun5kh-970072511985.asia-east1.run.app/mcp`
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
npx tsx scripts/eval.ts --base-url https://ais-pre-fcsgxybipciqyv5adun5kh-970072511985.asia-east1.run.app --limit 40 --delay-ms 2000 --out eval-results.json
```

It reports:
- Task success rate (`passed / total`)
- Constraint violations (diet, allergen, max total, multi-restaurant cart, ordered without `"yes"`)
- Average tool calls per intent
- Average latency (ms)
- Token usage & estimated cost (calculated from real tokens reported by Gemini; configurable via `EVAL_INPUT_USD_PER_1M` and `EVAL_OUTPUT_USD_PER_1M`)
- Rate-limit retries (exponential backoff on `429` / `5xx` / transient errors)

Full JSON output is saved to `eval-results.json`.

### Current Eval Results (Real Run Only)

- **Live MCP & commerce checks (`http://127.0.0.1:3000`, MongoDB Atlas connected with 120 restaurants, 3,000 dishes, 40 intents):**
  - `get_menu` on `R001`: **PASS** (22 safe dishes returned for `veg` user)
  - `add_to_cart` on `D0001`: **PASS** (`total_price: 343`)
  - Cross-restaurant `add_to_cart` (`R002` dish into `R001` cart): **PASS — blocked** (`DIFFERENT_RESTAURANT`)
  - `preview_order` with profile `budget: 200`: **PASS** (`over_budget: true`, `budget_warning: "Warning: Total ₹343 exceeds your profile budget of ₹200 by ₹143."`)
  - `extractSessionBudget` parser & `place_order` confirmation gate unit tests: **PASS**
- **End-to-end Gemini chat eval (`eval-results.json`):**
  - **Status:** `aborted_missing_gemini_key` (0/1 completed, 0 constraint violations, 465 ms)
  - **Reason:** `GEMINI_API_KEY` is not yet configured in **Settings > Secrets** on the running server, so Intent #1 returned `503 GEMINI_API_KEY_MISSING`. No synthetic or estimated results were fabricated. Once you add `GEMINI_API_KEY` in **Settings > Secrets**, run `npm run eval` to populate `eval-results.json` with real end-to-end scores.

## Scripts

- `npm run dev` — Start Express + Vite dev server on port `3000`
- `npm run build` — Build React frontend (`dist/`)
- `npm start` — Run production server (`server.ts`)
- `npm run seed` — Seed MongoDB Atlas from `restaurants.json`, `dishes.json`, `intents.json`
- `npm run eval` — Run end-to-end intent evaluation and write `eval-results.json`
- `npm run lint` — TypeScript check (`tsc --noEmit`)