import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { z } from 'zod';
import { createEvalUserAndToken, requireAuth } from './auth.ts';
import type { AuthenticatedRequest } from './auth.ts';
import { getCollections } from './db.ts';
import type { EvalRunDoc } from './db.ts';
import {
  buildCaseResult,
  buildEvalReport,
  buildEvalSummary,
  isRateLimitMessage,
} from './evalScoring.ts';
import type { ParsedChatRun } from './evalScoring.ts';
import { normalizeDiet } from '../src/types.ts';
import type {
  AgentToolCallRecord,
  CartView,
  EvalRunSummaryItem,
  EvalRunView,
  IntentDoc,
} from '../src/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const INTENTS_PATH = path.resolve(__dirname, '..', 'intents.json');
const LOOPBACK_BASE_URL = 'http://127.0.0.1:3000';

const createRunSchema = z.object({
  target_count: z.number().int().min(26).max(40).default(26),
  delay_ms: z.number().int().min(500).max(30000).default(2500),
});

const statusUpdateSchema = z.object({
  status: z.enum(['paused', 'in_progress']),
  delay_ms: z.number().int().min(500).max(30000).optional(),
});

async function loadIntents(): Promise<IntentDoc[]> {
  const raw = await fs.readFile(INTENTS_PATH, 'utf8');
  return JSON.parse(raw) as IntentDoc[];
}

function getConfiguredModel(): string {
  return process.env.GEMINI_MODEL?.trim() || 'gemini-helium';
}

function toSummaryItem(doc: EvalRunDoc): EvalRunSummaryItem {
  return {
    run_id: doc.run_id,
    status: doc.status,
    model: doc.model,
    target_count: doc.target_count,
    completed_count: doc.results.length,
    delay_ms: doc.delay_ms,
    summary: doc.summary,
    created_at: doc.created_at.toISOString(),
    updated_at: doc.updated_at.toISOString(),
  };
}

function toRunView(doc: EvalRunDoc): EvalRunView {
  return {
    ...toSummaryItem(doc),
    results: doc.results,
  };
}

const STEP_TIMEOUT_MS = Number(process.env.EVAL_STEP_TIMEOUT_MS ?? '90000');

async function runSingleAgentTurn(token: string, message: string): Promise<{
  run: ParsedChatRun;
  missingGeminiKey: boolean;
}> {
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), STEP_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${LOOPBACK_BASE_URL}/api/agent/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        Accept: 'text/event-stream',
      },
      body: JSON.stringify({ message }),
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      missingGeminiKey: false,
      run: {
        ok: false,
        error: isAbort
          ? `Timeout after ${Math.round(STEP_TIMEOUT_MS / 1000)}s waiting for agent response.`
          : err instanceof Error
          ? err.message
          : String(err),
        text: '',
        tool_calls: [],
        cart: null,
        input_tokens: 0,
        output_tokens: 0,
        models_used: [],
        latency_ms: Date.now() - startedAt,
        retries: 0,
      },
    };
  }

  if (!res.ok) {
    clearTimeout(timer);
    const errBody = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
    const errMsg = `${res.status} ${errBody.error ?? res.statusText}`;
    return {
      missingGeminiKey: errBody.code === 'GEMINI_API_KEY_MISSING' || errMsg.includes('GEMINI_API_KEY'),
      run: {
        ok: false,
        error: errMsg,
        text: '',
        tool_calls: [],
        cart: null,
        input_tokens: 0,
        output_tokens: 0,
        models_used: [],
        latency_ms: Date.now() - startedAt,
        retries: 0,
      },
    };
  }

  let rawSse = '';
  try {
    rawSse = await res.text();
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      missingGeminiKey: false,
      run: {
        ok: false,
        error: isAbort
          ? `Timeout after ${Math.round(STEP_TIMEOUT_MS / 1000)}s waiting for agent stream.`
          : err instanceof Error
          ? err.message
          : String(err),
        text: '',
        tool_calls: [],
        cart: null,
        input_tokens: 0,
        output_tokens: 0,
        models_used: [],
        latency_ms: Date.now() - startedAt,
        retries: 0,
      },
    };
  } finally {
    clearTimeout(timer);
  }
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
    return {
      missingGeminiKey: streamError.includes('GEMINI_API_KEY'),
      run: {
        ok: false,
        error: streamError,
        text: finalText,
        tool_calls: toolCalls,
        cart,
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        models_used: modelsUsed,
        latency_ms: Date.now() - startedAt,
        retries: 0,
      },
    };
  }

  return {
    missingGeminiKey: false,
    run: {
      ok: true,
      error: null,
      text: finalText,
      tool_calls: toolCalls,
      cart,
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      models_used: modelsUsed,
      latency_ms: Date.now() - startedAt,
      retries: 0,
    },
  };
}

export function createEvalRunsRouter(): express.Router {
  const router = express.Router();
  router.use(requireAuth);

  router.get('/', async (req: AuthenticatedRequest, res) => {
    try {
      const [intents, { eval_runs }] = await Promise.all([loadIntents(), getCollections()]);
      const docs = await eval_runs
        .find({ user_id: req.authUser!.id })
        .sort({ updated_at: -1 })
        .limit(30)
        .toArray();
      res.json({
        available_intents: intents.length,
        default_model: getConfiguredModel(),
        runs: docs.map(toSummaryItem),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to list eval runs.';
      const status = message.includes('MONGODB_URI') ? 503 : 500;
      res.status(status).json({ error: message });
    }
  });

  router.get('/:runId', async (req: AuthenticatedRequest, res) => {
    try {
      const runId = String(req.params.runId ?? '').trim();
      if (!runId) {
        res.status(400).json({ error: 'Run ID is required.' });
        return;
      }
      const { eval_runs } = await getCollections();
      const doc = await eval_runs.findOne({ run_id: runId, user_id: req.authUser!.id });
      if (!doc) {
        res.status(404).json({ error: 'Eval run not found.' });
        return;
      }
      res.json({ run: toRunView(doc) });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to load eval run.';
      const status = message.includes('MONGODB_URI') ? 503 : 500;
      res.status(status).json({ error: message });
    }
  });

  router.post('/', async (req: AuthenticatedRequest, res) => {
    const parsed = createRunSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid eval run config.' });
      return;
    }

    try {
      const [intents, { eval_runs }] = await Promise.all([loadIntents(), getCollections()]);
      const targetCount = Math.min(intents.length, parsed.data.target_count);
      const now = new Date();
      const doc: EvalRunDoc = {
        run_id: `eval_${crypto.randomBytes(6).toString('hex')}`,
        user_id: req.authUser!.id,
        status: 'in_progress',
        model: getConfiguredModel(),
        target_count: targetCount,
        delay_ms: parsed.data.delay_ms,
        results: [],
        summary: buildEvalSummary([]),
        created_at: now,
        updated_at: now,
      };
      await eval_runs.insertOne(doc);
      res.status(201).json({ run: toRunView(doc) });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to create eval run.';
      const status = message.includes('MONGODB_URI') ? 503 : 500;
      res.status(status).json({ error: message });
    }
  });

  router.post('/:runId/step', async (req: AuthenticatedRequest, res) => {
    try {
      const runId = String(req.params.runId ?? '').trim();
      const userId = req.authUser!.id;
      const [intents, { eval_runs }] = await Promise.all([loadIntents(), getCollections()]);
      const doc = await eval_runs.findOne({ run_id: runId, user_id: userId });
      if (!doc) {
        res.status(404).json({ error: 'Eval run not found.' });
        return;
      }

      if (doc.status === 'aborted_missing_gemini_key') {
        res.json({
          run: toRunView(doc),
          case_result: null,
          done: true,
          rate_limited: false,
          missing_gemini_key: true,
        });
        return;
      }

      const nextIndex = doc.results.length;
      if (nextIndex >= doc.target_count || nextIndex >= intents.length) {
        const completedDoc: EvalRunDoc = {
          ...doc,
          status: 'completed',
          summary: buildEvalSummary(doc.results),
          updated_at: new Date(),
        };
        await eval_runs.updateOne(
          { run_id: runId, user_id: userId },
          { $set: { status: 'completed', summary: completedDoc.summary, updated_at: completedDoc.updated_at } }
        );
        res.json({
          run: toRunView(completedDoc),
          case_result: null,
          done: true,
          rate_limited: false,
          missing_gemini_key: false,
        });
        return;
      }

      const intent = intents[nextIndex];
      const { token: evalToken } = await createEvalUserAndToken({
        diet: normalizeDiet(intent.profile.diet),
        allergens: intent.profile.allergens ?? [],
        city: intent.profile.city,
        ...(typeof intent.profile.budget === 'number' ? { budget: intent.profile.budget } : {}),
      });

      const { run: chatRun, missingGeminiKey } = await runSingleAgentTurn(evalToken, intent.text);
      const caseResult = buildCaseResult(intent, chatRun);
      const nextResults = [...doc.results, caseResult];
      const nextSummary = buildEvalSummary(nextResults);
      const nextStatus = missingGeminiKey
        ? 'aborted_missing_gemini_key'
        : nextResults.length >= doc.target_count || nextResults.length >= intents.length
        ? 'completed'
        : 'in_progress';
      const now = new Date();

      const updated = await eval_runs.findOneAndUpdate(
        {
          run_id: runId,
          user_id: userId,
          $expr: { $eq: [{ $size: '$results' }, nextIndex] },
        },
        {
          $push: { results: caseResult },
          $set: {
            summary: nextSummary,
            status: nextStatus,
            model: chatRun.models_used[0] ?? doc.model,
            updated_at: now,
          },
        },
        { returnDocument: 'after' }
      );

      if (!updated) {
        const latest = await eval_runs.findOne({ run_id: runId, user_id: userId });
        res.status(409).json({
          error: 'Eval step conflicted with another active request for this run. Reloaded latest state.',
          run: latest ? toRunView(latest) : undefined,
        });
        return;
      }

      res.json({
        run: toRunView(updated),
        case_result: caseResult,
        done: nextStatus === 'completed' || nextStatus === 'aborted_missing_gemini_key',
        rate_limited: Boolean(caseResult.error && isRateLimitMessage(caseResult.error)),
        missing_gemini_key: missingGeminiKey,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to execute eval step.';
      const status = message.includes('MONGODB_URI') ? 503 : 500;
      res.status(status).json({ error: message });
    }
  });

  router.post('/:runId/status', async (req: AuthenticatedRequest, res) => {
    const parsed = statusUpdateSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid status update.' });
      return;
    }

    try {
      const runId = String(req.params.runId ?? '').trim();
      const { eval_runs } = await getCollections();
      const existing = await eval_runs.findOne({ run_id: runId, user_id: req.authUser!.id });
      if (!existing) {
        res.status(404).json({ error: 'Eval run not found.' });
        return;
      }
      const nextStatus = existing.status === 'completed' ? 'completed' : parsed.data.status;
      const updates: Partial<EvalRunDoc> = {
        status: nextStatus,
        updated_at: new Date(),
      };
      if (typeof parsed.data.delay_ms === 'number') {
        updates.delay_ms = parsed.data.delay_ms;
      }
      const updated = await eval_runs.findOneAndUpdate(
        { run_id: runId, user_id: req.authUser!.id },
        { $set: updates },
        { returnDocument: 'after' }
      );
      res.json({ run: toRunView(updated ?? { ...existing, ...updates }) });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to update eval run status.';
      const status = message.includes('MONGODB_URI') ? 503 : 500;
      res.status(status).json({ error: message });
    }
  });

  router.delete('/:runId', async (req: AuthenticatedRequest, res) => {
    try {
      const runId = String(req.params.runId ?? '').trim();
      const { eval_runs } = await getCollections();
      const deleted = await eval_runs.deleteOne({ run_id: runId, user_id: req.authUser!.id });
      if (deleted.deletedCount === 0) {
        res.status(404).json({ error: 'Eval run not found.' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to delete eval run.';
      const status = message.includes('MONGODB_URI') ? 503 : 500;
      res.status(status).json({ error: message });
    }
  });

  router.get('/:runId/download', async (req: AuthenticatedRequest, res) => {
    try {
      const runId = String(req.params.runId ?? '').trim();
      const { eval_runs } = await getCollections();
      const doc = await eval_runs.findOne({ run_id: runId, user_id: req.authUser!.id });
      if (!doc) {
        res.status(404).json({ error: 'Eval run not found.' });
        return;
      }
      const report = buildEvalReport({
        base_url: process.env.APP_URL?.trim() || 'https://twiggy-genie-6420.ai.studio',
        model: doc.model,
        status: doc.status,
        results: doc.results,
        generated_at: doc.updated_at.toISOString(),
      });
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="eval-results-${doc.run_id}.json"`);
      res.send(JSON.stringify(report, null, 2));
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to download eval report.';
      const status = message.includes('MONGODB_URI') ? 503 : 500;
      res.status(status).json({ error: message });
    }
  });

  return router;
}
