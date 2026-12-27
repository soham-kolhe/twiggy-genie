import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  Pause,
  Play,
  RefreshCw,
  RotateCw,
  Trash2,
  XCircle,
} from 'lucide-react';
import type {
  EvalCaseResult,
  EvalRunStatus,
  EvalRunSummaryItem,
  EvalRunView,
} from './types.ts';

interface EvalPanelProps {
  token: string;
}

const STATUS_LABELS: Record<EvalRunStatus, string> = {
  in_progress: 'In progress',
  paused: 'Paused',
  completed: 'Completed',
  aborted_missing_gemini_key: 'Stopped: missing GEMINI_API_KEY',
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatUsd(amount: number): string {
  return `$${amount.toFixed(6)}`;
}

export default function EvalPanel({ token }: EvalPanelProps) {
  const [availableIntents, setAvailableIntents] = useState<number>(40);
  const [defaultModel, setDefaultModel] = useState<string>('gemini-helium');
  const [runs, setRuns] = useState<EvalRunSummaryItem[]>([]);
  const [activeRun, setActiveRun] = useState<EvalRunView | null>(null);
  const [loadingList, setLoadingList] = useState<boolean>(true);
  const [loadingRun, setLoadingRun] = useState<boolean>(false);

  const [targetCount, setTargetCount] = useState<number>(26);
  const [delayMs, setDelayMs] = useState<number>(2500);

  const [running, setRunning] = useState<boolean>(false);
  const [activeIntentIndex, setActiveIntentIndex] = useState<number | null>(null);
  const [countdownMs, setCountdownMs] = useState<number>(0);
  const [rateLimitNotice, setRateLimitNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<number | null>(null);

  const pauseRequestedRef = useRef<boolean>(false);
  const mountedRef = useRef<boolean>(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      pauseRequestedRef.current = true;
    };
  }, []);

  const authHeaders = useCallback(
    () => ({
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    }),
    [token]
  );

  const syncRunIntoList = useCallback((run: EvalRunView) => {
    const summaryItem: EvalRunSummaryItem = {
      run_id: run.run_id,
      status: run.status,
      model: run.model,
      target_count: run.target_count,
      completed_count: run.completed_count,
      delay_ms: run.delay_ms,
      summary: run.summary,
      created_at: run.created_at,
      updated_at: run.updated_at,
    };
    setRuns((prev) => {
      const exists = prev.some((item) => item.run_id === run.run_id);
      if (!exists) return [summaryItem, ...prev];
      return prev.map((item) => (item.run_id === run.run_id ? summaryItem : item));
    });
  }, []);

  const loadRunDetail = useCallback(
    async (runId: string) => {
      setLoadingRun(true);
      setError(null);
      try {
        const res = await fetch(`/api/eval-runs/${encodeURIComponent(runId)}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = (await res.json()) as { run?: EvalRunView; error?: string };
        if (!res.ok || !data.run) {
          throw new Error(data.error ?? 'Unable to load eval run.');
        }
        if (mountedRef.current) {
          setActiveRun(data.run);
          setTargetCount(Math.max(26, data.run.target_count));
          setDelayMs(data.run.delay_ms);
          syncRunIntoList(data.run);
        }
      } catch (err) {
        if (mountedRef.current) {
          setError(err instanceof Error ? err.message : 'Unable to load eval run.');
        }
      } finally {
        if (mountedRef.current) setLoadingRun(false);
      }
    },
    [syncRunIntoList, token]
  );

  const loadRuns = useCallback(
    async (autoSelectLatest = false) => {
      setLoadingList(true);
      setError(null);
      try {
        const res = await fetch('/api/eval-runs', {
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = (await res.json()) as {
          available_intents?: number;
          default_model?: string;
          runs?: EvalRunSummaryItem[];
          error?: string;
        };
        if (!res.ok) {
          throw new Error(data.error ?? 'Unable to load saved eval runs.');
        }
        const nextRuns = data.runs ?? [];
        if (mountedRef.current) {
          setAvailableIntents(data.available_intents ?? 40);
          setDefaultModel(data.default_model ?? 'gemini-helium');
          setRuns(nextRuns);
          if (autoSelectLatest && nextRuns.length > 0) {
            void loadRunDetail(nextRuns[0].run_id);
          }
        }
      } catch (err) {
        if (mountedRef.current) {
          setError(err instanceof Error ? err.message : 'Unable to load saved eval runs.');
        }
      } finally {
        if (mountedRef.current) setLoadingList(false);
      }
    },
    [loadRunDetail, token]
  );

  useEffect(() => {
    void loadRuns(true);
  }, [loadRuns]);

  const waitWithCountdown = useCallback(async (ms: number): Promise<boolean> => {
    let remaining = Math.max(0, ms);
    const step = 250;
    while (remaining > 0) {
      if (pauseRequestedRef.current || !mountedRef.current) {
        setCountdownMs(0);
        return false;
      }
      setCountdownMs(remaining);
      const chunk = Math.min(step, remaining);
      await sleep(chunk);
      remaining -= chunk;
    }
    setCountdownMs(0);
    return true;
  }, []);

  const executeLoop = useCallback(
    async (startRun: EvalRunView, stepDelayMs: number) => {
      pauseRequestedRef.current = false;
      setRunning(true);
      setError(null);
      setRateLimitNotice(null);

      let current = startRun;
      try {
        while (!pauseRequestedRef.current && mountedRef.current) {
          if (current.completed_count >= current.target_count) break;
          setActiveIntentIndex(current.completed_count + 1);

          const res = await fetch(
            `/api/eval-runs/${encodeURIComponent(current.run_id)}/step`,
            {
              method: 'POST',
              headers: authHeaders(),
            }
          );
          const data = (await res.json()) as {
            run?: EvalRunView;
            case_result?: EvalCaseResult | null;
            done?: boolean;
            rate_limited?: boolean;
            missing_gemini_key?: boolean;
            error?: string;
          };

          if (res.status === 409 && data.run) {
            current = data.run;
            if (mountedRef.current) {
              setActiveRun(current);
              syncRunIntoList(current);
            }
            continue;
          }

          if (!res.ok || !data.run) {
            throw new Error(data.error ?? 'Eval step failed.');
          }

          current = data.run;
          if (mountedRef.current) {
            setActiveRun(current);
            syncRunIntoList(current);
          }

          if (data.missing_gemini_key) {
            if (mountedRef.current) {
              setError(
                'GEMINI_API_KEY is missing on the server. Add it in Settings > Secrets, restart the server, then start a new eval run.'
              );
            }
            break;
          }

          if (data.done || current.completed_count >= current.target_count) {
            break;
          }

          if (pauseRequestedRef.current || !mountedRef.current) {
            break;
          }

          if (data.rate_limited) {
            const backoffMs = Math.max(stepDelayMs * 2, 8000);
            if (mountedRef.current) {
              setRateLimitNotice(
                `Rate limit or transient error on intent #${data.case_result?.id ?? '?'}. Waiting ${(
                  backoffMs / 1000
                ).toFixed(1)}s before continuing.`
              );
            }
            const shouldContinue = await waitWithCountdown(backoffMs);
            if (!shouldContinue) break;
            if (mountedRef.current) setRateLimitNotice(null);
          } else {
            const shouldContinue = await waitWithCountdown(stepDelayMs);
            if (!shouldContinue) break;
          }
        }

        if (
          pauseRequestedRef.current &&
          mountedRef.current &&
          current.status === 'in_progress' &&
          current.completed_count < current.target_count
        ) {
          const pauseRes = await fetch(
            `/api/eval-runs/${encodeURIComponent(current.run_id)}/status`,
            {
              method: 'POST',
              headers: authHeaders(),
              body: JSON.stringify({ status: 'paused', delay_ms: stepDelayMs }),
            }
          );
          if (pauseRes.ok) {
            const pauseData = (await pauseRes.json()) as { run?: EvalRunView };
            if (pauseData.run && mountedRef.current) {
              setActiveRun(pauseData.run);
              syncRunIntoList(pauseData.run);
            }
          }
        }
      } catch (err) {
        if (mountedRef.current) {
          setError(err instanceof Error ? err.message : 'Eval runner stopped unexpectedly.');
        }
      } finally {
        if (mountedRef.current) {
          setRunning(false);
          setActiveIntentIndex(null);
          setCountdownMs(0);
        }
      }
    },
    [authHeaders, syncRunIntoList, waitWithCountdown]
  );

  const handleStartNewRun = async () => {
    const safeTarget = Math.min(availableIntents, Math.max(26, Math.round(targetCount) || 26));
    const safeDelay = Math.min(30000, Math.max(500, Math.round(delayMs) || 2500));
    setTargetCount(safeTarget);
    setDelayMs(safeDelay);
    setError(null);
    setRateLimitNotice(null);

    try {
      const res = await fetch('/api/eval-runs', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          target_count: safeTarget,
          delay_ms: safeDelay,
        }),
      });
      const data = (await res.json()) as { run?: EvalRunView; error?: string };
      if (!res.ok || !data.run) {
        throw new Error(data.error ?? 'Unable to create eval run.');
      }
      setActiveRun(data.run);
      syncRunIntoList(data.run);
      await executeLoop(data.run, safeDelay);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start eval run.');
    }
  };

  const handleResumeRun = async () => {
    if (!activeRun) return;
    const safeDelay = Math.min(30000, Math.max(500, Math.round(delayMs) || activeRun.delay_ms));
    setDelayMs(safeDelay);
    setError(null);

    try {
      const res = await fetch(
        `/api/eval-runs/${encodeURIComponent(activeRun.run_id)}/status`,
        {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ status: 'in_progress', delay_ms: safeDelay }),
        }
      );
      const data = (await res.json()) as { run?: EvalRunView; error?: string };
      if (!res.ok || !data.run) {
        throw new Error(data.error ?? 'Unable to resume eval run.');
      }
      setActiveRun(data.run);
      syncRunIntoList(data.run);
      await executeLoop(data.run, safeDelay);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to resume eval run.');
    }
  };

  const handlePause = () => {
    pauseRequestedRef.current = true;
    setCountdownMs(0);
  };

  const handleDeleteRun = async (runId: string) => {
    if (running) return;
    setError(null);
    try {
      const res = await fetch(`/api/eval-runs/${encodeURIComponent(runId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? 'Unable to delete eval run.');
      }
      const remaining = runs.filter((r) => r.run_id !== runId);
      setRuns(remaining);
      if (activeRun?.run_id === runId) {
        if (remaining.length > 0) {
          void loadRunDetail(remaining[0].run_id);
        } else {
          setActiveRun(null);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete eval run.');
    }
  };

  const handleDownloadJson = async () => {
    if (!activeRun) return;
    setError(null);
    try {
      const res = await fetch(
        `/api/eval-runs/${encodeURIComponent(activeRun.run_id)}/download`,
        {
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error ?? 'Unable to download JSON report.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `eval-results-${activeRun.run_id}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to download JSON report.');
    }
  };

  const canResume =
    Boolean(activeRun) &&
    !running &&
    activeRun!.completed_count < activeRun!.target_count &&
    activeRun!.status !== 'aborted_missing_gemini_key';

  const progressPct =
    activeRun && activeRun.target_count > 0
      ? Math.min(100, Math.round((activeRun.completed_count / activeRun.target_count) * 100))
      : 0;

  return (
    <div className="min-w-0 space-y-6">
      <section className="min-w-0 rounded-xl border border-slate-200 bg-white p-4 sm:p-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Evaluation runner</h2>
            <p className="mt-1 text-sm text-slate-600">
              Runs real intents from <span className="font-mono text-xs text-slate-800">intents.json</span> one request at a time, scores each reply with the exact{' '}
              <span className="font-mono text-xs text-slate-800">scripts/eval.ts</span> rubric, and saves every result to MongoDB so runs can resume after pause or reload.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void loadRuns(false)}
              disabled={loadingList || running}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingList ? 'animate-spin' : ''}`} />
              Refresh runs
            </button>
            {activeRun && (
              <button
                type="button"
                onClick={() => void handleDownloadJson()}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" />
                Download JSON
              </button>
            )}
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-4 border-t border-slate-100 pt-5 md:grid-cols-12 md:items-end">
          <div className="md:col-span-2">
            <label htmlFor="eval-target-count" className="block text-xs font-medium text-slate-700">
              Intents (26–{availableIntents})
            </label>
            <input
              id="eval-target-count"
              type="number"
              min={26}
              max={availableIntents}
              disabled={running}
              value={targetCount}
              onChange={(e) => setTargetCount(Number(e.target.value))}
              className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm tabular-nums text-slate-900 outline-none focus:border-orange-700 disabled:bg-slate-50"
            />
          </div>

          <div className="md:col-span-2">
            <label htmlFor="eval-delay-ms" className="block text-xs font-medium text-slate-700">
              Wait (ms)
            </label>
            <input
              id="eval-delay-ms"
              type="number"
              min={500}
              max={30000}
              step={250}
              disabled={running}
              value={delayMs}
              onChange={(e) => setDelayMs(Number(e.target.value))}
              className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm tabular-nums text-slate-900 outline-none focus:border-orange-700 disabled:bg-slate-50"
            />
          </div>

          <div className="md:col-span-4">
            <label htmlFor="eval-saved-run" className="block text-xs font-medium text-slate-700">
              Saved runs (MongoDB)
            </label>
            <div className="mt-1.5 flex gap-2">
              <select
                id="eval-saved-run"
                disabled={running || loadingList || runs.length === 0}
                value={activeRun?.run_id ?? ''}
                onChange={(e) => {
                  if (e.target.value) void loadRunDetail(e.target.value);
                }}
                className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 outline-none focus:border-orange-700 disabled:bg-slate-50"
              >
                {runs.length === 0 ? (
                  <option value="">No saved runs yet</option>
                ) : (
                  runs.map((r) => (
                    <option key={r.run_id} value={r.run_id}>
                      {r.run_id} · {r.completed_count}/{r.target_count} · {STATUS_LABELS[r.status]}
                    </option>
                  ))
                )}
              </select>
              {activeRun && (
                <button
                  type="button"
                  title="Delete selected run"
                  disabled={running}
                  onClick={() => void handleDeleteRun(activeRun.run_id)}
                  className="inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white px-2.5 text-slate-600 hover:bg-slate-50 hover:text-red-700 disabled:opacity-50 transition-colors"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>

          <div className="md:col-span-4 flex flex-wrap items-center gap-2 md:justify-end">
            {running ? (
              <button
                type="button"
                onClick={handlePause}
                className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 transition-colors whitespace-nowrap"
              >
                <Pause className="h-4 w-4" />
                Pause after current
              </button>
            ) : (
              <>
                {canResume && (
                  <button
                    type="button"
                    onClick={() => void handleResumeRun()}
                    className="inline-flex items-center gap-2 rounded-lg border border-orange-700 bg-white px-4 py-2 text-sm font-medium text-orange-700 hover:bg-orange-50 transition-colors whitespace-nowrap"
                  >
                    <RotateCw className="h-4 w-4" />
                    Resume ({activeRun!.completed_count}/{activeRun!.target_count})
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleStartNewRun()}
                  disabled={loadingRun}
                  className="inline-flex items-center gap-2 rounded-lg bg-orange-700 px-4 py-2 text-sm font-medium text-white hover:bg-orange-800 disabled:opacity-60 transition-colors whitespace-nowrap"
                >
                  <Play className="h-4 w-4" />
                  Run eval
                </button>
              </>
            )}
          </div>
        </div>

        {(error || activeRun?.status === 'aborted_missing_gemini_key') && (
          <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
            <span>
              {error ??
                'This run stopped because GEMINI_API_KEY was not configured on the server. Add it in Settings > Secrets, restart, and start a new run.'}
            </span>
          </div>
        )}

        {rateLimitNotice && (
          <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-700">
            {rateLimitNotice}
          </div>
        )}

        <div className="mt-5 border-t border-slate-100 pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
            <div className="flex flex-wrap items-center gap-3">
              <span className="font-medium text-slate-900">
                {activeRun ? STATUS_LABELS[activeRun.status] : 'Ready'}
              </span>
              <span className="text-slate-300">·</span>
              <span className="font-mono">Model: {activeRun?.model ?? defaultModel}</span>
              {activeRun && (
                <>
                  <span className="text-slate-300">·</span>
                  <span className="font-mono tabular-nums">
                    Progress: {activeRun.completed_count}/{activeRun.target_count} ({progressPct}%)
                  </span>
                </>
              )}
            </div>
            <div className="font-mono tabular-nums text-slate-600">
              {running && activeIntentIndex !== null && countdownMs === 0 && (
                <span>Running intent {activeIntentIndex}/{activeRun?.target_count ?? targetCount}…</span>
              )}
              {running && countdownMs > 0 && (
                <span>Waiting {(countdownMs / 1000).toFixed(1)}s before next request…</span>
              )}
            </div>
          </div>
          <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-100">
            <div
              className={`h-full transition-all duration-300 ${
                activeRun?.status === 'aborted_missing_gemini_key'
                  ? 'bg-amber-600'
                  : activeRun?.status === 'completed'
                  ? 'bg-emerald-600'
                  : 'bg-orange-700'
              }`}
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>
      </section>

      {activeRun && (
        <>
          <section className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-slate-200 bg-slate-200 sm:grid-cols-3 lg:grid-cols-5">
            <div className="bg-white p-4">
              <div className="text-xs text-slate-500">Task success</div>
              <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
                {activeRun.summary.task_success_rate_pct}%
              </div>
              <div className="mt-0.5 font-mono text-xs tabular-nums text-slate-500">
                {activeRun.summary.passed}/{activeRun.summary.total_intents} passed
              </div>
            </div>

            <div className="bg-white p-4">
              <div className="text-xs text-slate-500">Constraint violations</div>
              <div
                className={`mt-1 font-mono text-2xl font-semibold tabular-nums ${
                  activeRun.summary.constraint_violations > 0 ? 'text-red-700' : 'text-emerald-700'
                }`}
              >
                {activeRun.summary.constraint_violations}
              </div>
              <div className="mt-0.5 font-mono text-xs tabular-nums text-slate-500">
                {activeRun.summary.failed} failed cases
              </div>
            </div>

            <div className="bg-white p-4">
              <div className="text-xs text-slate-500">Avg tool calls</div>
              <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
                {activeRun.summary.avg_tool_calls}
              </div>
              <div className="mt-0.5 font-mono text-xs tabular-nums text-slate-500">
                per intent
              </div>
            </div>

            <div className="bg-white p-4">
              <div className="text-xs text-slate-500">Avg latency</div>
              <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
                {activeRun.summary.avg_latency_ms}
              </div>
              <div className="mt-0.5 font-mono text-xs tabular-nums text-slate-500">ms / intent</div>
            </div>

            <div className="bg-white p-4">
              <div className="text-xs text-slate-500">Est. cost (USD)</div>
              <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-slate-900">
                {formatUsd(activeRun.summary.total_estimated_cost_usd)}
              </div>
              <div className="mt-0.5 font-mono text-xs tabular-nums text-slate-500">
                {activeRun.summary.total_input_tokens.toLocaleString()} in /{' '}
                {activeRun.summary.total_output_tokens.toLocaleString()} out
              </div>
            </div>
          </section>

          <section className="min-w-0 max-w-full overflow-hidden rounded-xl border border-slate-200 bg-white">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3.5 sm:px-6 sm:py-4">
              <h3 className="text-sm font-semibold text-slate-900">
                Per-intent results ({activeRun.results.length})
              </h3>
              <span className="font-mono text-xs text-slate-500">
                Real outputs only · Saved after each step
              </span>
            </div>

            {activeRun.results.length === 0 ? (
              <div className="px-6 py-10 text-center text-sm text-slate-500">
                {running
                  ? 'Waiting for the first intent response…'
                  : 'No intents have finished in this run yet. Click Run eval or Resume to start.'}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <tr>
                      <th className="w-8 px-3 py-2.5"></th>
                      <th className="px-3 py-2.5 font-medium">ID</th>
                      <th className="px-3 py-2.5 font-medium">Profile</th>
                      <th className="px-3 py-2.5 font-medium">Intent</th>
                      <th className="px-3 py-2.5 font-medium">Result</th>
                      <th className="px-3 py-2.5 font-medium text-right">Violations</th>
                      <th className="px-3 py-2.5 font-medium text-right">Tools</th>
                      <th className="px-3 py-2.5 font-medium text-right">Latency</th>
                      <th className="px-3 py-2.5 font-medium text-right">Cost</th>
                      <th className="px-3 py-2.5 font-medium">Model</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {activeRun.results.map((r) => {
                      const isOpen = expandedId === r.id;
                      return (
                        <Fragment key={`${activeRun.run_id}-${r.id}`}>
                          <tr
                            onClick={() => setExpandedId(isOpen ? null : r.id)}
                            className="cursor-pointer hover:bg-slate-50/80 transition-colors"
                          >
                            <td className="px-3 py-3 text-slate-400">
                              {isOpen ? (
                                <ChevronDown className="h-3.5 w-3.5" />
                              ) : (
                                <ChevronRight className="h-3.5 w-3.5" />
                              )}
                            </td>
                            <td className="px-3 py-3 font-mono tabular-nums text-slate-700">
                              #{r.id}
                            </td>
                            <td className="px-3 py-3 whitespace-nowrap text-slate-700">
                              <div>{r.city}</div>
                              <div className="font-mono text-[11px] text-slate-500">
                                {r.diet}
                                {r.budget !== null ? ` · ₹${r.budget}` : ''}
                              </div>
                            </td>
                            <td className="max-w-xs px-3 py-3 text-slate-900">
                              <div className="line-clamp-2">{r.text}</div>
                              {r.error && (
                                <div className="mt-1 line-clamp-1 font-mono text-[11px] text-red-700">
                                  {r.error}
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-3 whitespace-nowrap">
                              {r.passed ? (
                                <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                  PASS
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 font-medium text-red-700">
                                  <XCircle className="h-3.5 w-3.5" />
                                  FAIL
                                </span>
                              )}
                            </td>
                            <td
                              className={`px-3 py-3 text-right font-mono tabular-nums ${
                                r.constraint_violations.length > 0
                                  ? 'font-medium text-red-700'
                                  : 'text-slate-600'
                              }`}
                            >
                              {r.constraint_violations.length}
                            </td>
                            <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-700">
                              {r.tool_call_count}
                              {r.blocked_tool_calls > 0 && (
                                <span className="ml-1 text-amber-700">({r.blocked_tool_calls}b)</span>
                              )}
                            </td>
                            <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                              {r.latency_ms} ms
                            </td>
                            <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                              {formatUsd(r.estimated_cost_usd)}
                            </td>
                            <td className="px-3 py-3 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                              {r.models_used.length > 0 ? r.models_used.join(', ') : '—'}
                            </td>
                          </tr>
                          {isOpen && (
                            <tr className="bg-slate-50/70">
                              <td colSpan={10} className="px-6 py-4 space-y-3 text-xs">
                                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                                  <div>
                                    <div className="font-medium text-slate-700">Reply excerpt</div>
                                    <p className="mt-1 text-slate-600 whitespace-pre-wrap">
                                      {r.reply_excerpt || '(empty)'}
                                    </p>
                                    {r.error && (
                                      <div className="mt-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 font-mono text-[11px] text-red-800">
                                        Error: {r.error}
                                      </div>
                                    )}
                                  </div>
                                  <div className="space-y-2">
                                    <div>
                                      <span className="font-medium text-slate-700">Allergens: </span>
                                      <span className="font-mono text-slate-600">
                                        {r.allergens.length > 0 ? r.allergens.join(', ') : 'none'}
                                      </span>
                                    </div>
                                    <div>
                                      <span className="font-medium text-slate-700">Tool calls: </span>
                                      <span className="font-mono text-slate-600">
                                        {r.tool_names.length > 0 ? r.tool_names.join(' → ') : 'none'}
                                      </span>
                                    </div>
                                    <div>
                                      <span className="font-medium text-slate-700">Cart: </span>
                                      <span className="font-mono tabular-nums text-slate-600">
                                        {r.cart_items} item(s) · {r.cart_restaurants} restaurant(s) · ₹{r.cart_total}
                                      </span>
                                    </div>
                                    <div>
                                      <span className="font-medium text-slate-700">Tokens: </span>
                                      <span className="font-mono tabular-nums text-slate-600">
                                        {r.input_tokens} in / {r.output_tokens} out
                                      </span>
                                    </div>
                                    <div>
                                      <span className="font-medium text-slate-700">Checks: </span>
                                      <span className="font-mono text-slate-600">
                                        {Object.keys(r.checks).length > 0
                                          ? Object.entries(r.checks)
                                              .map(([k, v]) => `${k}=${v ? 'ok' : 'fail'}`)
                                              .join(', ')
                                          : 'none'}
                                      </span>
                                    </div>
                                    {r.constraint_violations.length > 0 && (
                                      <div className="font-mono text-red-700">
                                        Violations: {r.constraint_violations.join(', ')}
                                      </div>
                                    )}
                                  </div>
                                </div>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
