import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeDiet } from '../src/types.ts';
import type {
  AgentToolCallRecord,
  CartView,
  EvalCaseResult,
  IntentDoc,
} from '../src/types.ts';
import {
  buildCaseResult,
  buildEvalReport,
  isRateLimitMessage,
} from '../server/evalScoring.ts';
import type { ParsedChatRun } from '../server/evalScoring.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function getArg(flag: string, fallback: string): string {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && process.argv[idx + 1]) return process.argv[idx + 1];
  return fallback;
}

const BASE_URL = getArg('--base-url', process.env.BASE_URL ?? 'http://127.0.0.1:3000').replace(/\/+$/, '');
const LIMIT = Math.max(1, Number.parseInt(getArg('--limit', '26'), 10) || 26);
const DELAY_MS = Math.max(0, Number.parseInt(getArg('--delay-ms', '1500'), 10) || 1500);
const OUT_FILE = path.resolve(ROOT_DIR, getArg('--out', 'eval-results.json'));

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function mintEvalToken(profile: IntentDoc['profile']): Promise<string> {
  const res = await fetch(`${BASE_URL}/api/eval/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      diet: normalizeDiet(profile.diet),
      allergens: profile.allergens ?? [],
      city: profile.city,
      ...(typeof profile.budget === 'number' ? { budget: profile.budget } : {}),
    }),
  });
  const body = (await res.json().catch(() => ({}))) as { token?: string; error?: string };
  if (!res.ok || !body.token) {
    throw new Error(`POST /api/eval/token failed (${res.status}): ${body.error ?? 'unknown error'}`);
  }
  return body.token;
}

async function runChatWithRetry(token: string, message: string, maxAttempts = 4): Promise<ParsedChatRun> {
  const startedAt = Date.now();
  let lastError = 'Unknown error';
  let retries = 0;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0) {
      retries = attempt;
      const waitMs = 2000 * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 500);
      console.log(`    retry ${attempt}/${maxAttempts - 1} after ${waitMs}ms...`);
      await sleep(waitMs);
    }

    let res: Response;
    try {
      res = await fetch(`${BASE_URL}/api/agent/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          Accept: 'text/event-stream',
        },
        body: JSON.stringify({ message }),
      });
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      continue;
    }

    if (!res.ok) {
      const errBody = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
      lastError = `${res.status} ${errBody.error ?? res.statusText}`;
      // Do not retry missing API key error
      if (errBody.code === 'GEMINI_API_KEY_MISSING') {
        return {
          ok: false,
          error: lastError,
          text: '',
          tool_calls: [],
          cart: null,
          input_tokens: 0,
          output_tokens: 0,
          models_used: [],
          latency_ms: Date.now() - startedAt,
          retries,
        };
      }
      if (isRateLimitMessage(lastError) && attempt < maxAttempts - 1) continue;
      return {
        ok: false,
        error: lastError,
        text: '',
        tool_calls: [],
        cart: null,
        input_tokens: 0,
        output_tokens: 0,
        models_used: [],
        latency_ms: Date.now() - startedAt,
        retries,
      };
    }

    const rawSse = await res.text();
    let streamError: string | null = null;
    let finalText = '';
    let toolCalls: AgentToolCallRecord[] = [];
    let cart: CartView | null = null;
    let inputTokens = 0;
    let outputTokens = 0;
    let modelsUsed: string[] = [];

    for (const frame of rawSse.split('\n\n')) {
      let eventName = 'message';
      const dataLines: string[] = [];
      for (const line of frame.split('\n')) {
        if (line.startsWith('event:')) eventName = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
      }
      if (dataLines.length === 0) continue;
      let payload: unknown;
      try {
        payload = JSON.parse(dataLines.join('\n'));
      } catch {
        continue;
      }

      if (eventName === 'error') {
        streamError = String((payload as { error?: string }).error ?? 'SSE error');
      } else if (eventName === 'cart') {
        cart = payload as CartView;
      } else if (eventName === 'done') {
        const d = payload as {
          message?: { text?: string; tool_calls?: AgentToolCallRecord[] };
          cart?: CartView | null;
          usage?: { input_tokens?: number; output_tokens?: number; models_used?: string[] };
        };
        finalText = d.message?.text ?? '';
        toolCalls = d.message?.tool_calls ?? [];
        if (d.cart) cart = d.cart;
        inputTokens = d.usage?.input_tokens ?? 0;
        outputTokens = d.usage?.output_tokens ?? 0;
        modelsUsed = Array.isArray(d.usage?.models_used) ? d.usage.models_used : [];
      }
    }

    if (streamError) {
      lastError = streamError;
      if (isRateLimitMessage(streamError) && attempt < maxAttempts - 1) continue;
      return {
        ok: false,
        error: streamError,
        text: finalText,
        tool_calls: toolCalls,
        cart,
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        models_used: modelsUsed,
        latency_ms: Date.now() - startedAt,
        retries,
      };
    }

    return {
      ok: true,
      error: null,
      text: finalText,
      tool_calls: toolCalls,
      cart,
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      models_used: modelsUsed,
      latency_ms: Date.now() - startedAt,
      retries,
    };
  }

  return {
    ok: false,
    error: lastError,
    text: '',
    tool_calls: [],
    cart: null,
    input_tokens: 0,
    output_tokens: 0,
    models_used: [],
    latency_ms: Date.now() - startedAt,
    retries,
  };
}

async function main() {
  const intentsPath = path.join(ROOT_DIR, 'intents.json');
  const allIntents = JSON.parse(await fs.readFile(intentsPath, 'utf8')) as IntentDoc[];
  const selected = allIntents.slice(0, Math.min(allIntents.length, LIMIT));

  console.log(`Twiggy Genie Eval — running ${selected.length}/${allIntents.length} intents against ${BASE_URL}`);
  console.log(`Delay between intents: ${DELAY_MS}ms | Output file: ${OUT_FILE}\n`);

  const results: EvalCaseResult[] = [];
  let abortedForMissingKey = false;

  for (let i = 0; i < selected.length; i++) {
    const intent = selected[i];
    if (i > 0 && DELAY_MS > 0) await sleep(DELAY_MS);

    process.stdout.write(`[${i + 1}/${selected.length}] Intent #${intent.id} (${intent.profile.city}, ${intent.profile.diet}): `);
    const token = await mintEvalToken(intent.profile);
    const run = await runChatWithRetry(token, intent.text);

    const evaluated = buildCaseResult(intent, run);
    results.push(evaluated);

    if (!run.ok && run.error?.includes('GEMINI_API_KEY')) {
      console.log(`ABORTED — ${run.error}`);
      abortedForMissingKey = true;
      break;
    }

    console.log(
      `${evaluated.passed ? 'PASS' : 'FAIL'} | tools=${evaluated.tool_call_count} | ${evaluated.latency_ms}ms | violations=${evaluated.constraint_violations.length}${evaluated.error ? ` | err=${evaluated.error}` : ''}`
    );
  }

  const report = buildEvalReport({
    base_url: BASE_URL,
    model: process.env.GEMINI_MODEL?.trim() || 'gemini-helium',
    status: abortedForMissingKey ? 'aborted_missing_gemini_key' : 'completed',
    results,
  });

  await fs.writeFile(OUT_FILE, JSON.stringify(report, null, 2), 'utf8');

  console.log('\n--- Eval Summary ---');
  console.log(`Status:                ${report.status}`);
  console.log(`Task success:          ${report.summary.passed}/${report.summary.total_intents} (${report.summary.task_success_rate_pct}%)`);
  console.log(`Constraint violations: ${report.summary.constraint_violations}`);
  console.log(`Avg tool calls:        ${report.summary.avg_tool_calls}`);
  console.log(`Avg latency:           ${report.summary.avg_latency_ms} ms`);
  console.log(`Tokens (in / out):     ${report.summary.total_input_tokens} / ${report.summary.total_output_tokens}`);
  console.log(`Estimated total cost:  $${report.summary.total_estimated_cost_usd.toFixed(6)}`);
  console.log(`Rate-limit retries:    ${report.summary.total_retries}`);
  console.log(`Saved full report to:  ${OUT_FILE}`);

  if (abortedForMissingKey) process.exit(2);
}

main().catch((err) => {
  console.error('Eval failed:', err);
  process.exit(1);
});
