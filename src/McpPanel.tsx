import { useState } from 'react';
import { Check, Copy, Play, Terminal } from 'lucide-react';
import {
  ALLOWED_ALLERGENS,
  ALLOWED_CITIES,
  ALLOWED_DIETS,
} from './types.ts';
import type { DietType } from './types.ts';

interface McpPanelProps {
  token: string;
}

const MCP_TOOLS = [
  { name: 'search_restaurants', desc: 'Filter by cuisine, veg, price, rating, open status, and delivery ETA.' },
  { name: 'get_menu', desc: 'Load a restaurant menu by ID (e.g. R001) with diet & allergen checks.' },
  { name: 'add_to_cart', desc: 'Add a dish by ID (e.g. D0001); blocks unsafe items with reasons.' },
  { name: 'view_cart', desc: 'Inspect server-priced cart items, ETA, and ₹2,000 gate status.' },
  { name: 'preview_order', desc: 'Issue a single-use confirmation_id (5-minute TTL). Never places.' },
  { name: 'place_order', desc: 'Consume confirmation_id (called twice when total exceeds ₹2,000).' },
  { name: 'track_order', desc: 'Read order state and advance the delivery lifecycle simulator.' },
  { name: 'cancel_order', desc: 'Cancel an order in PLACED, ACCEPTED, or PREPARING state.' },
] as const;

export default function McpPanel({ token }: McpPanelProps) {
  const [selectedTool, setSelectedTool] = useState<(typeof MCP_TOOLS)[number]['name']>('get_menu');
  const [argsJson, setArgsJson] = useState('{\n  "restaurant_id": "R001"\n}');
  const [responseText, setResponseText] = useState<string>('');
  const [running, setRunning] = useState(false);
  const [copied, setCopied] = useState(false);

  // Eval token quick tester
  const [evalDiet, setEvalDiet] = useState<DietType>('veg');
  const [evalCity, setEvalCity] = useState('Bengaluru');
  const [evalAllergen, setEvalAllergen] = useState('peanut');
  const [evalBudget, setEvalBudget] = useState('300');
  const [evalOutput, setEvalOutput] = useState('');

  const defaultArgs: Record<(typeof MCP_TOOLS)[number]['name'], string> = {
    search_restaurants: '{\n  "city": "Bengaluru",\n  "cuisine": "South Indian",\n  "min_rating": 4.0,\n  "max_eta_minutes": 45\n}',
    get_menu: '{\n  "restaurant_id": "R001"\n}',
    add_to_cart: '{\n  "dish_id": "D0001",\n  "quantity": 1\n}',
    view_cart: '{}',
    preview_order: '{}',
    place_order: '{\n  "confirmation_id": "cfm_paste_from_preview"\n}',
    track_order: '{\n  "order_id": "ORD-PASTE"\n}',
    cancel_order: '{\n  "order_id": "ORD-PASTE",\n  "reason": "Testing cancel"\n}',
  };

  const handleSelectTool = (tool: (typeof MCP_TOOLS)[number]['name']) => {
    setSelectedTool(tool);
    setArgsJson(defaultArgs[tool]);
  };

  const handleCallTool = async () => {
    setRunning(true);
    setResponseText('');
    try {
      const parsedArgs = JSON.parse(argsJson || '{}') as Record<string, unknown>;
      const res = await fetch('/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: selectedTool, arguments: parsedArgs },
        }),
      });
      const text = await res.text();
      setResponseText(`HTTP ${res.status}\n${text}`);
    } catch (err) {
      setResponseText(err instanceof Error ? err.message : 'Request failed.');
    } finally {
      setRunning(false);
    }
  };

  const handleListTools = async () => {
    setRunning(true);
    setResponseText('');
    try {
      const res = await fetch('/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/list',
          params: {},
        }),
      });
      const text = await res.text();
      setResponseText(`HTTP ${res.status}\n${text}`);
    } finally {
      setRunning(false);
    }
  };

  const handleCreateEvalToken = async () => {
    setEvalOutput('');
    const res = await fetch('/api/eval/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        diet: evalDiet,
        allergens: evalAllergen === 'none' ? [] : [evalAllergen],
        city: evalCity,
        budget: evalBudget.trim() ? Number.parseInt(evalBudget.trim(), 10) : null,
      }),
    });
    const text = await res.text();
    setEvalOutput(`HTTP ${res.status}\n${text}`);
  };

  const curlSnippet = `curl -X POST "${window.location.origin}/mcp" \\
  -H "Authorization: Bearer ${token}" \\
  -H "Content-Type: application/json" \\
  -H "Accept: application/json, text/event-stream" \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_menu","arguments":{"restaurant_id":"R001"}}}'`;

  const handleCopy = async () => {
    await navigator.clipboard.writeText(curlSnippet);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="min-w-0 space-y-6">
      <div className="min-w-0 rounded-xl border border-slate-200 bg-white p-4 sm:p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-slate-900">Remote MCP endpoint</h2>
            <p className="mt-1 text-sm text-slate-600 break-words">
              <code className="break-all font-mono text-xs text-slate-900">POST {window.location.origin}/mcp</code>
              <span className="mx-2 text-slate-300">·</span>
              Streamable HTTP
              <span className="mx-2 text-slate-300">·</span>
              Per-user Bearer token
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleListTools()}
              disabled={running}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              Test tools/list
            </button>
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap"
            >
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? 'Copied curl' : 'Copy curl'}
            </button>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="lg:col-span-5 divide-y divide-slate-100 border-t border-slate-100">
            {MCP_TOOLS.map((tool) => (
              <button
                key={tool.name}
                type="button"
                onClick={() => handleSelectTool(tool.name)}
                className={`w-full px-2 py-2.5 text-left transition-colors ${
                  selectedTool === tool.name ? 'bg-orange-50/70' : 'hover:bg-slate-50'
                }`}
              >
                <div className={`font-mono text-xs font-semibold ${selectedTool === tool.name ? 'text-orange-800' : 'text-slate-900'}`}>
                  {tool.name}
                </div>
                <div className="mt-0.5 text-xs text-slate-500">{tool.desc}</div>
              </button>
            ))}
          </div>

          <div className="min-w-0 lg:col-span-7 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-xs font-medium text-slate-700 break-all">
                tools/call → {selectedTool}
              </span>
              <button
                type="button"
                onClick={() => void handleCallTool()}
                disabled={running}
                className="inline-flex items-center gap-1.5 rounded-lg bg-orange-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-orange-800 disabled:opacity-60"
              >
                <Play className="h-3.5 w-3.5" />
                {running ? 'Calling...' : 'Call tool'}
              </button>
            </div>
            <textarea
              rows={6}
              value={argsJson}
              onChange={(e) => setArgsJson(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-slate-50 p-3 font-mono text-xs text-slate-900 outline-none focus:border-orange-700"
            />
            {responseText && (
              <pre className="max-h-80 overflow-auto rounded-lg border border-slate-200 bg-slate-900 p-3 font-mono text-xs text-slate-100 whitespace-pre-wrap break-all">
                {responseText}
              </pre>
            )}
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
        <div className="flex items-center gap-2">
          <Terminal className="h-4 w-4 text-slate-500" />
          <h3 className="text-base font-semibold text-slate-900">
            Eval token mint (POST /api/eval/token)
          </h3>
        </div>
        <p className="text-sm text-slate-600">
          Creates a fresh isolated user with the requested profile and returns <code className="font-mono text-xs">{'{"token"}'}</code> with no login required.
        </p>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <select
            value={evalDiet}
            onChange={(e) => setEvalDiet(e.target.value as DietType)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
          >
            {ALLOWED_DIETS.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
          <select
            value={evalAllergen}
            onChange={(e) => setEvalAllergen(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
          >
            <option value="none">No allergen</option>
            {ALLOWED_ALLERGENS.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
          <select
            value={evalCity}
            onChange={(e) => setEvalCity(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
          >
            {ALLOWED_CITIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <input
            type="number"
            value={evalBudget}
            onChange={(e) => setEvalBudget(e.target.value)}
            placeholder="Budget ₹"
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm tabular-nums"
          />
          <button
            type="button"
            onClick={() => void handleCreateEvalToken()}
            className="col-span-2 sm:col-span-1 rounded-lg bg-slate-900 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800 whitespace-nowrap"
          >
            Mint token
          </button>
        </div>
        {evalOutput && (
          <pre className="overflow-auto rounded-lg border border-slate-200 bg-slate-900 p-3 font-mono text-xs text-slate-100 whitespace-pre-wrap break-all">
            {evalOutput}
          </pre>
        )}
      </div>
    </div>
  );
}
