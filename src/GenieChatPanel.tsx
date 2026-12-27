import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import {
  ChevronDown,
  ChevronRight,
  MapPin,
  Minus,
  Plus,
  RefreshCw,
  Send,
  ShieldAlert,
  ShoppingBag,
  Sparkles,
  Trash2,
  Wrench,
} from 'lucide-react';
import type {
  AgentMessageView,
  AgentPendingPreview,
  AgentSessionDetail,
  AgentSessionSummary,
  AgentToolCallRecord,
  CartView,
  DietType,
  SafeUser,
} from './types.ts';

interface GenieChatPanelProps {
  token: string;
  user: SafeUser;
}

const STARTER_PROMPTS = [
  'Order me something good',
  'Find veg South Indian near me',
  'Show menu for R001 and add D0001',
  'Preview my order',
];

function renderSafeFormattedText(text: string) {
  // Safe React rendering for basic **bold** and `code` spans without HTML injection
  const lines = text.split('\n');
  return lines.map((line, lineIdx) => {
    const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
    return (
      <span key={lineIdx}>
        {parts.map((part, idx) => {
          if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
            return (
              <strong key={idx} className="font-semibold text-slate-900">
                {part.slice(2, -2)}
              </strong>
            );
          }
          if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
            return (
              <code
                key={idx}
                className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[12px] text-slate-800"
              >
                {part.slice(1, -1)}
              </code>
            );
          }
          return <span key={idx}>{part}</span>;
        })}
        {lineIdx < lines.length - 1 && <br />}
      </span>
    );
  });
}

function ToolCallsList({
  calls,
  defaultExpanded,
}: {
  calls: AgentToolCallRecord[];
  defaultExpanded?: boolean;
}) {
  const [openMap, setOpenMap] = useState<Record<string, boolean>>({});
  if (calls.length === 0) return null;

  return (
    <div className="mt-3 space-y-1.5 border-t border-slate-100 pt-2.5">
      <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
        <Wrench className="h-3 w-3" />
        Tool calls ({calls.length})
      </div>
      {calls.map((call, idx) => {
        const key = call.id || `${call.name}-${idx}`;
        const expanded = openMap[key] ?? Boolean(defaultExpanded && idx === calls.length - 1);
        return (
          <div
            key={key}
            className={`rounded-lg border text-xs ${
              call.blocked
                ? 'border-amber-200 bg-amber-50/70'
                : call.is_error
                ? 'border-red-200 bg-red-50/60'
                : 'border-slate-200 bg-slate-50/80'
            }`}
          >
            <button
              type="button"
              onClick={() => setOpenMap((prev) => ({ ...prev, [key]: !expanded }))}
              className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left"
            >
              <div className="flex min-w-0 items-center gap-2">
                {expanded ? (
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                )}
                <code className="font-mono font-medium text-slate-900">{call.name}</code>
                <span className="truncate text-slate-600">{call.summary}</span>
              </div>
              <span
                className={`shrink-0 font-mono text-[10px] font-medium uppercase ${
                  call.blocked
                    ? 'text-amber-800'
                    : call.is_error
                    ? 'text-red-700'
                    : 'text-emerald-700'
                }`}
              >
                {call.blocked ? 'blocked' : call.is_error ? 'error' : 'ok'}
              </span>
            </button>
            {expanded && (
              <div className="space-y-2 border-t border-slate-200/70 px-3 py-2 font-mono text-[11px] text-slate-700">
                <div>
                  <div className="mb-1 text-[10px] font-sans font-medium uppercase tracking-wide text-slate-500">
                    Arguments
                  </div>
                  <pre className="max-h-32 overflow-auto rounded bg-white p-2 border border-slate-200 whitespace-pre-wrap break-all">
                    {JSON.stringify(call.arguments, null, 2)}
                  </pre>
                </div>
                {call.result !== undefined && (
                  <div>
                    <div className="mb-1 text-[10px] font-sans font-medium uppercase tracking-wide text-slate-500">
                      Result
                    </div>
                    <pre className="max-h-48 overflow-auto rounded bg-white p-2 border border-slate-200 whitespace-pre-wrap break-all">
                      {JSON.stringify(call.result, null, 2)}
                    </pre>
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export default function GenieChatPanel({ token, user }: GenieChatPanelProps) {
  const [sessions, setSessions] = useState<AgentSessionSummary[]>([]);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [sessionBudget, setSessionBudget] = useState<number | null>(null);
  const [sessionDiet, setSessionDiet] = useState<DietType | null>(null);
  const [sessionAllergens, setSessionAllergens] = useState<string[]>([]);
  const [messages, setMessages] = useState<AgentMessageView[]>([]);
  const [pendingPreview, setPendingPreview] = useState<AgentPendingPreview | null>(null);

  const [streaming, setStreaming] = useState(false);
  const [streamText, setStreamText] = useState('');
  const [streamTools, setStreamTools] = useState<AgentToolCallRecord[]>([]);
  const [input, setInput] = useState('');
  const [chatError, setChatError] = useState<string | null>(null);

  const [cart, setCart] = useState<CartView | null>(null);
  const [cartBusy, setCartBusy] = useState(false);
  const [cartError, setCartError] = useState<string | null>(null);

  const endRef = useRef<HTMLDivElement | null>(null);

  const scrollToBottom = useCallback(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, []);

  useEffect(() => {
    scrollToBottom();
  }, [messages, streamText, streamTools, scrollToBottom]);

  const loadCart = useCallback(async () => {
    try {
      const res = await fetch('/api/commerce/cart', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return;
      const data = (await res.json()) as CartView;
      setCart(data);
    } catch {
      // Ignore transient load error
    }
  }, [token]);

  const loadSessions = useCallback(async () => {
    try {
      const res = await fetch('/api/agent/sessions', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return;
      const data = (await res.json()) as { items: AgentSessionSummary[] };
      setSessions(data.items);
    } catch {
      // Ignore transient load error
    }
  }, [token]);

  const selectSession = useCallback(
    async (id: string) => {
      setChatError(null);
      try {
        const res = await fetch(`/api/agent/sessions/${encodeURIComponent(id)}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) return;
        const data = (await res.json()) as AgentSessionDetail;
        setSessionId(data.session_id);
        setSessionBudget(data.session_budget ?? null);
        setSessionDiet(data.session_diet ?? null);
        setSessionAllergens(data.session_allergens ?? []);
        setMessages(data.messages);
        setPendingPreview(data.pending_preview);
      } catch {
        setChatError('Unable to load selected chat session.');
      }
    },
    [token]
  );

  useEffect(() => {
    void loadCart();
    void loadSessions();
  }, [loadCart, loadSessions]);

  const handleNewChat = () => {
    if (streaming) return;
    setSessionId(null);
    setSessionBudget(null);
    setSessionDiet(null);
    setSessionAllergens([]);
    setMessages([]);
    setPendingPreview(null);
    setStreamText('');
    setStreamTools([]);
    setChatError(null);
  };

  const handleUpdateQty = async (dishId: string, nextQty: number) => {
    setCartBusy(true);
    setCartError(null);
    try {
      const res =
        nextQty <= 0
          ? await fetch(`/api/commerce/cart/items/${encodeURIComponent(dishId)}`, {
              method: 'DELETE',
              headers: { Authorization: `Bearer ${token}` },
            })
          : await fetch(`/api/commerce/cart/items/${encodeURIComponent(dishId)}`, {
              method: 'PATCH',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
              },
              body: JSON.stringify({ quantity: nextQty }),
            });
      const data = (await res.json()) as CartView & { error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? 'Unable to update cart.');
      }
      setCart(data);
      // Editing cart invalidates any pending preview
      setPendingPreview(null);
    } catch (err) {
      setCartError(err instanceof Error ? err.message : 'Unable to update cart.');
    } finally {
      setCartBusy(false);
    }
  };

  const handleClearCart = async () => {
    setCartBusy(true);
    setCartError(null);
    try {
      const res = await fetch('/api/commerce/cart', {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = (await res.json()) as CartView & { error?: string };
      if (!res.ok) throw new Error(data.error ?? 'Unable to clear cart.');
      setCart(data);
      setPendingPreview(null);
    } catch (err) {
      setCartError(err instanceof Error ? err.message : 'Unable to clear cart.');
    } finally {
      setCartBusy(false);
    }
  };

  const sendMessage = async (rawText: string) => {
    const trimmed = rawText.trim();
    if (!trimmed || streaming) return;

    setChatError(null);
    setInput('');
    setStreaming(true);
    setStreamText('');
    setStreamTools([]);

    const optimisticUserMsg: AgentMessageView = {
      id: `local_${Date.now()}`,
      role: 'user',
      text: trimmed,
      tool_calls: [],
      created_at: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticUserMsg]);

    try {
      const res = await fetch('/api/agent/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          Accept: 'text/event-stream',
        },
        body: JSON.stringify({
          session_id: sessionId ?? undefined,
          message: trimmed,
        }),
      });

      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error ?? `Chat request failed (${res.status}).`);
      }

      if (!res.body) {
        throw new Error('Streaming response unavailable.');
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const frames = buffer.split('\n\n');
        buffer = frames.pop() ?? '';

        for (const frame of frames) {
          let eventName = 'message';
          const dataLines: string[] = [];
          for (const line of frame.split('\n')) {
            if (line.startsWith('event:')) {
              eventName = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              dataLines.push(line.slice(5).trim());
            }
          }
          if (dataLines.length === 0) continue;
          const rawJson = dataLines.join('\n');
          let payload: unknown;
          try {
            payload = JSON.parse(rawJson);
          } catch {
            continue;
          }

          if (eventName === 'session') {
            const p = payload as {
              session_id: string;
              session_budget?: number | null;
              session_diet?: DietType | null;
              session_allergens?: string[];
            };
            setSessionId(p.session_id);
            if (p.session_budget !== undefined) setSessionBudget(p.session_budget);
            if (p.session_diet !== undefined) setSessionDiet(p.session_diet);
            if (p.session_allergens !== undefined) setSessionAllergens(p.session_allergens);
          } else if (eventName === 'text_delta') {
            const p = payload as { text: string };
            setStreamText((prev) => prev + p.text);
          } else if (eventName === 'tool_call') {
            const p = payload as {
              id: string;
              name: string;
              arguments: Record<string, unknown>;
              blocked?: boolean;
            };
            setStreamTools((prev) => [
              ...prev,
              {
                id: p.id,
                name: p.name,
                arguments: p.arguments,
                is_error: false,
                blocked: Boolean(p.blocked),
                summary: p.blocked ? 'Checking confirmation rule...' : 'Running...',
                result: undefined,
              },
            ]);
          } else if (eventName === 'tool_result') {
            const p = payload as AgentToolCallRecord;
            setStreamTools((prev) => {
              const idx = prev.findIndex((item) => item.id === p.id);
              if (idx === -1) return [...prev, p];
              const next = [...prev];
              next[idx] = p;
              return next;
            });
          } else if (eventName === 'cart') {
            setCart(payload as CartView);
          } else if (eventName === 'preview') {
            setPendingPreview(payload as AgentPendingPreview | null);
          } else if (eventName === 'done') {
            const p = payload as {
              session_id: string;
              session_budget?: number | null;
              session_diet?: DietType | null;
              session_allergens?: string[];
              message: AgentMessageView;
              pending_preview: AgentPendingPreview | null;
              cart: CartView | null;
            };
            setSessionId(p.session_id);
            if (p.session_budget !== undefined) setSessionBudget(p.session_budget);
            if (p.session_diet !== undefined) setSessionDiet(p.session_diet);
            if (p.session_allergens !== undefined) setSessionAllergens(p.session_allergens);
            setMessages((prev) => [...prev, p.message]);
            setPendingPreview(p.pending_preview);
            if (p.cart) setCart(p.cart);
            setStreamText('');
            setStreamTools([]);
            void loadSessions();
          } else if (eventName === 'error') {
            const p = payload as { error?: string };
            setChatError(p.error ?? 'Chat error occurred.');
          }
        }
      }
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Unable to reach Genie chat.');
    } finally {
      setStreaming(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void sendMessage(input);
  };

  const hasCoords =
    typeof user.profile.lat === 'number' && typeof user.profile.lng === 'number';

  return (
    <div className="grid min-w-0 grid-cols-1 gap-5 lg:grid-cols-12 items-start">
      {/* Left: Streaming Genie Chat */}
      <section className="min-w-0 lg:col-span-8 flex flex-col rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 sm:px-5 sm:py-3.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <Sparkles className="h-4 w-4 text-orange-700 shrink-0" />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-slate-900">Genie assistant</h2>
              <p className="text-xs text-slate-500">
                Calls the 8 MCP tools live · Always previews and waits for your yes
              </p>
            </div>
          </div>

          <div className="flex min-w-0 items-center gap-2">
            {sessions.length > 0 && (
              <select
                aria-label="Past chat sessions"
                value={sessionId ?? ''}
                onChange={(e) => {
                  const nextId = e.target.value;
                  if (!nextId) handleNewChat();
                  else void selectSession(nextId);
                }}
                disabled={streaming}
                className="min-w-0 max-w-full sm:max-w-[180px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700 outline-none focus:border-orange-700"
              >
                <option value="">Current chat</option>
                {sessions.map((s) => (
                  <option key={s.session_id} value={s.session_id}>
                    {s.title}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              onClick={handleNewChat}
              disabled={streaming}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              New chat
            </button>
          </div>
        </div>

        {/* Messages */}
        <div className="h-[420px] sm:h-[520px] overflow-y-auto px-4 py-4 sm:px-5 sm:py-5 space-y-4 bg-slate-50/50">
          {messages.length === 0 && !streaming && (
            <div className="flex h-full flex-col items-center justify-center text-center px-4">
              <Sparkles className="h-7 w-7 text-orange-700/80" />
              <h3 className="mt-3 text-base font-semibold text-slate-900">
                What would you like to eat in {user.profile.city}?
              </h3>
              <p className="mt-1 max-w-md text-sm text-slate-600">
                Genie checks your {user.profile.diet} diet, allergen exclusions, open restaurants, and distance-based ETA before suggesting anything.
              </p>
              <div className="mt-5 flex flex-wrap justify-center gap-2">
                {STARTER_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => void sendMessage(prompt)}
                    className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:border-orange-700 hover:text-orange-800 transition-colors"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((msg) => (
            <div
              key={msg.id}
              className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
            >
              <div
                className={`min-w-0 max-w-full sm:max-w-[88%] rounded-xl px-4 py-3 text-sm leading-relaxed break-words ${
                  msg.role === 'user'
                    ? 'bg-slate-900 text-white'
                    : 'w-full border border-slate-200 bg-white text-slate-800'
                }`}
              >
                {msg.role === 'user' ? (
                  <p className="whitespace-pre-wrap">{msg.text}</p>
                ) : (
                  <>
                    <div className="whitespace-pre-wrap">
                      {renderSafeFormattedText(msg.text)}
                    </div>
                    <ToolCallsList calls={msg.tool_calls} />
                  </>
                )}
              </div>
            </div>
          ))}

          {streaming && (
            <div className="flex justify-start">
              <div className="min-w-0 w-full sm:max-w-[88%] rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm leading-relaxed text-slate-800 break-words">
                {streamText ? (
                  <div className="whitespace-pre-wrap">
                    {renderSafeFormattedText(streamText)}
                  </div>
                ) : (
                  <p className="text-slate-500">Thinking and checking tools...</p>
                )}
                <ToolCallsList calls={streamTools} defaultExpanded />
              </div>
            </div>
          )}

          <div ref={endRef} />
        </div>

        {/* Active Preview Consent Bar */}
        {pendingPreview && (
          <div className="border-t border-orange-200 bg-orange-50/70 px-5 py-3.5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-xs font-semibold text-orange-900">
                  <ShieldAlert className="h-4 w-4 text-orange-700 shrink-0" />
                  {pendingPreview.user_confirmed_once
                    ? 'High-value order (> ₹2,000): confirm again (1/2 recorded)'
                    : pendingPreview.requires_second_confirmation
                    ? 'Preview ready (> ₹2,000: requires 2 separate confirmations)'
                    : 'Preview ready — waiting for your yes'}
                </div>
                <p className="mt-1 font-mono text-xs text-slate-700 tabular-nums">
                  ₹{pendingPreview.total_price} · ETA {pendingPreview.estimated_eta_minutes} min ·{' '}
                  {pendingPreview.confirmation_id}
                </p>
                {pendingPreview.over_budget && pendingPreview.budget_warning && (
                  <p className="mt-1 text-xs font-medium text-red-700">
                    {pendingPreview.budget_warning}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={streaming}
                  onClick={() => void sendMessage('Wait, let me edit the cart first')}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  Edit cart
                </button>
                <button
                  type="button"
                  disabled={streaming}
                  onClick={() => void sendMessage('yes')}
                  className="rounded-lg bg-orange-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-orange-800 disabled:opacity-50"
                >
                  {pendingPreview.user_confirmed_once ? 'Yes, confirm again' : 'Yes, place order'}
                </button>
              </div>
            </div>
          </div>
        )}

        {chatError && (
          <div className="border-t border-red-200 bg-red-50 px-5 py-2.5 text-xs text-red-800">
            {chatError}
          </div>
        )}

        {/* Composer */}
        <form
          onSubmit={handleSubmit}
          className="flex items-center gap-2 border-t border-slate-200 bg-white px-4 py-3"
        >
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            disabled={streaming}
            placeholder="Ask Genie to search, add dishes, preview, or reply yes to place..."
            className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-orange-700 focus:ring-2 focus:ring-orange-700/15 disabled:bg-slate-50"
          />
          <button
            type="submit"
            disabled={streaming || !input.trim()}
            className="inline-flex items-center gap-2 rounded-lg bg-orange-700 px-4 py-2 text-sm font-medium text-white hover:bg-orange-800 disabled:opacity-50 transition-colors shrink-0"
          >
            <Send className="h-4 w-4" />
            Send
          </button>
        </form>
      </section>

      {/* Right: Live Cart Panel */}
      <aside className="min-w-0 lg:col-span-4 rounded-xl border border-slate-200 bg-white p-4 sm:p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShoppingBag className="h-4 w-4 text-slate-600" />
            <h2 className="text-sm font-semibold text-slate-900">Live cart</h2>
          </div>
          <button
            type="button"
            onClick={() => void loadCart()}
            disabled={cartBusy}
            className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50"
          >
            <RefreshCw className={`h-3 w-3 ${cartBusy ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        {/* Active Safety & ETA Origin Context */}
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-700 space-y-1">
          {(() => {
            const dietRank: Record<DietType, number> = {
              nonveg: 0,
              eggetarian: 1,
              veg: 2,
              jain: 3,
            };
            const effectiveDiet: DietType =
              sessionDiet && dietRank[sessionDiet] > dietRank[user.profile.diet]
                ? sessionDiet
                : user.profile.diet;
            const effectiveAllergens = [
              ...new Set([...user.profile.allergens, ...sessionAllergens]),
            ];
            return (
              <>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">Diet</span>
                  <span className="font-medium text-slate-900 capitalize">{effectiveDiet}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">Allergens</span>
                  <span className="font-medium text-slate-900 text-right">
                    {effectiveAllergens.length > 0
                      ? effectiveAllergens.map((a) => a.replace('_', ' ')).join(', ')
                      : 'None'}
                  </span>
                </div>
              </>
            );
          })()}
          <div className="flex items-center justify-between gap-2 pt-0.5 border-t border-slate-200/80">
            <span className="inline-flex items-center gap-1 text-slate-500">
              <MapPin className="h-3 w-3" />
              ETA origin
            </span>
            <span className="font-mono text-[11px] text-slate-800 text-right">
              {hasCoords
                ? `${user.profile.lat!.toFixed(4)}, ${user.profile.lng!.toFixed(4)}`
                : `${user.profile.city} center`}
            </span>
          </div>
          {sessionDiet && (
            <div className="flex items-center justify-between gap-2 pt-0.5 border-t border-slate-200/80">
              <span className="text-slate-500">Chat diet</span>
              <span className="font-medium text-orange-800 capitalize">{sessionDiet}</span>
            </div>
          )}
          {sessionAllergens.length > 0 && (
            <div className="flex items-center justify-between gap-2 pt-0.5 border-t border-slate-200/80">
              <span className="text-slate-500">Chat allergens</span>
              <span className="font-medium text-orange-800 text-right">
                {sessionAllergens.map((a) => a.replace('_', ' ')).join(', ')}
              </span>
            </div>
          )}
          {sessionBudget !== null && (
            <div className="flex items-center justify-between gap-2 pt-0.5 border-t border-slate-200/80">
              <span className="text-slate-500">Chat budget limit</span>
              <span className="font-mono text-[11px] font-medium text-orange-800 tabular-nums">
                ≤ ₹{sessionBudget}
              </span>
            </div>
          )}
        </div>

        {cartError && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
            {cartError}
          </div>
        )}

        {!cart || cart.items.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-200 px-4 py-8 text-center text-sm text-slate-500">
            Your cart is empty. Ask Genie to search restaurants and add safe dishes.
          </div>
        ) : (
          <>
            <div className="divide-y divide-slate-100 border-t border-b border-slate-100">
              {cart.items.map((item) => (
                <div key={item.dish_id} className="py-3 space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-slate-900 truncate">
                        {item.dish_name}
                      </div>
                      <div className="text-xs text-slate-500 truncate">
                        {item.restaurant_name} ·{' '}
                        <span className="font-mono">{item.dish_id}</span>
                      </div>
                    </div>
                    <div className="font-mono text-sm font-medium tabular-nums text-slate-900 shrink-0">
                      ₹{item.line_total}
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-[11px] font-mono text-slate-500 tabular-nums">
                      ₹{item.unit_price} each · {item.distance_km} km · {item.eta_minutes}m
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        aria-label={`Decrease quantity of ${item.dish_name}`}
                        disabled={cartBusy}
                        onClick={() => void handleUpdateQty(item.dish_id, item.quantity - 1)}
                        className="rounded border border-slate-200 p-1 text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                      >
                        <Minus className="h-3 w-3" />
                      </button>
                      <span className="w-6 text-center font-mono text-xs tabular-nums text-slate-900">
                        {item.quantity}
                      </span>
                      <button
                        type="button"
                        aria-label={`Increase quantity of ${item.dish_name}`}
                        disabled={cartBusy}
                        onClick={() => void handleUpdateQty(item.dish_id, item.quantity + 1)}
                        className="rounded border border-slate-200 p-1 text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                      >
                        <Plus className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove ${item.dish_name}`}
                        disabled={cartBusy}
                        onClick={() => void handleUpdateQty(item.dish_id, 0)}
                        className="ml-1 rounded border border-slate-200 p-1 text-slate-500 hover:bg-red-50 hover:text-red-700 disabled:opacity-50"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className="space-y-1.5 text-sm">
              <div className="flex items-center justify-between text-slate-600">
                <span>Estimated ETA</span>
                <span className="font-mono tabular-nums text-slate-900">
                  {cart.estimated_eta_minutes} min
                </span>
              </div>
              <div className="flex items-center justify-between font-semibold text-slate-900">
                <span>Total ({cart.item_count} items)</span>
                <span className="font-mono text-base tabular-nums">₹{cart.total_price}</span>
              </div>
              {cart.exceeds_2000 && (
                <p className="rounded-md bg-amber-50 border border-amber-200 px-2.5 py-1.5 text-xs text-amber-900">
                  Above ₹2,000: server requires two separate &quot;yes&quot; confirmations.
                </p>
              )}
            </div>

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                disabled={streaming || cartBusy}
                onClick={() => void sendMessage('Preview my order')}
                className="flex-1 rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                Preview in chat
              </button>
              <button
                type="button"
                disabled={cartBusy || streaming}
                onClick={() => void handleClearCart()}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Clear
              </button>
            </div>
          </>
        )}
      </aside>
    </div>
  );
}
