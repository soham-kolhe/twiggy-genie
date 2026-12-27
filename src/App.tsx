import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import {
  Check,
  Copy,
  Database,
  KeyRound,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import CommercePanel from './CommercePanel.tsx';
import EvalPanel from './EvalPanel.tsx';
import GenieChatPanel from './GenieChatPanel.tsx';
import McpPanel from './McpPanel.tsx';
import {
  ALLOWED_ALLERGENS,
  ALLOWED_CITIES,
  ALLOWED_DIETS,
} from './types.ts';
import type {
  AuthSuccessResponse,
  DietType,
  HealthResponse,
  SafeUser,
  SeedResult,
  TokenSummary,
} from './types.ts';

const BUILD_STEPS = [
  { id: 1, label: 'Auth + Seed', status: 'Done' },
  { id: 2, label: 'Commerce API', status: 'Done' },
  { id: 3, label: 'MCP (/mcp)', status: 'Done' },
  { id: 4, label: 'Agent + UI', status: 'Done' },
  { id: 5, label: 'Eval Runner', status: 'Ready' },
  { id: 6, label: 'Docs', status: 'Done' },
] as const;

export default function App() {
  const [activeTab, setActiveTab] = useState<'chat' | 'mcp' | 'commerce' | 'eval' | 'auth'>('chat');
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthLoading, setHealthLoading] = useState(true);
  const [healthError, setHealthError] = useState<string | null>(null);

  // Bearer token stays strictly in React memory (never persisted to localStorage)
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<SafeUser | null>(null);
  const [tokens, setTokens] = useState<TokenSummary[]>([]);
  const [newlyCreatedToken, setNewlyCreatedToken] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [authMode, setAuthMode] = useState<'register' | 'login'>('register');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Profile editor state
  const [diet, setDiet] = useState<DietType>('veg');
  const [allergens, setAllergens] = useState<string[]>([]);
  const [city, setCity] = useState<string>('Bengaluru');
  const [budget, setBudget] = useState<string>('');
  const [address, setAddress] = useState<string>('');
  const [lat, setLat] = useState<string>('');
  const [lng, setLng] = useState<string>('');
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileMessage, setProfileMessage] = useState<string | null>(null);

  // Token & seed controls
  const [tokenLabel, setTokenLabel] = useState('Claude / MCP Client');
  const [tokenBusy, setTokenBusy] = useState(false);
  const [seedBusy, setSeedBusy] = useState(false);
  const [seedResult, setSeedResult] = useState<SeedResult | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const syncProfileForm = useCallback((nextUser: SafeUser) => {
    setDiet(nextUser.profile.diet);
    setAllergens(nextUser.profile.allergens);
    setCity(nextUser.profile.city);
    setBudget(nextUser.profile.budget !== null ? String(nextUser.profile.budget) : '');
    setAddress(nextUser.profile.address);
    setLat(nextUser.profile.lat !== null && nextUser.profile.lat !== undefined ? String(nextUser.profile.lat) : '');
    setLng(nextUser.profile.lng !== null && nextUser.profile.lng !== undefined ? String(nextUser.profile.lng) : '');
  }, []);

  const loadHealth = useCallback(async () => {
    setHealthLoading(true);
    setHealthError(null);
    try {
      const res = await fetch('/api/health');
      if (!res.ok) throw new Error('Unable to reach server health endpoint.');
      const data = (await res.json()) as HealthResponse;
      setHealth(data);
    } catch (err) {
      setHealthError(err instanceof Error ? err.message : 'Health check failed.');
    } finally {
      setHealthLoading(false);
    }
  }, []);

  const loadTokens = useCallback(async (activeToken: string) => {
    const res = await fetch('/api/auth/tokens', {
      headers: { Authorization: `Bearer ${activeToken}` },
    });
    if (!res.ok) return;
    const data = (await res.json()) as { items: TokenSummary[] };
    setTokens(data.items);
  }, []);

  useEffect(() => {
    void loadHealth();
  }, [loadHealth]);

  const handleCopy = async (value: string, key: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      setActionError('Clipboard copy failed. Select and copy the token manually.');
    }
  };

  const handleAuthSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setAuthBusy(true);
    setAuthError(null);
    setActionError(null);

    try {
      const endpoint = authMode === 'register' ? '/api/auth/register' : '/api/auth/login';
      const body =
        authMode === 'register'
          ? { name: name.trim(), email: email.trim(), password }
          : { email: email.trim(), password, label: 'Web session' };

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = (await res.json()) as AuthSuccessResponse & { error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? 'Authentication failed.');
      }

      setToken(data.token);
      setUser(data.user);
      syncProfileForm(data.user);
      setPassword('');
      setNewlyCreatedToken(data.token);
      await Promise.all([loadTokens(data.token), loadHealth()]);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = async () => {
    if (!token) return;
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
    } finally {
      setToken(null);
      setUser(null);
      setTokens([]);
      setNewlyCreatedToken(null);
      setProfileMessage(null);
      setSeedResult(null);
      setActionError(null);
    }
  };

  const handleToggleAllergen = (item: string) => {
    setAllergens((prev) =>
      prev.includes(item) ? prev.filter((a) => a !== item) : [...prev, item]
    );
  };

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setProfileBusy(true);
    setProfileMessage(null);
    setActionError(null);

    try {
      const parsedBudget = budget.trim() === '' ? null : Number.parseInt(budget.trim(), 10);
      if (parsedBudget !== null && (Number.isNaN(parsedBudget) || parsedBudget < 50)) {
        throw new Error('Budget must be blank or at least ₹50.');
      }

      const parsedLat = lat.trim() === '' ? null : Number(lat.trim());
      const parsedLng = lng.trim() === '' ? null : Number(lng.trim());
      if (parsedLat !== null && (Number.isNaN(parsedLat) || parsedLat < -90 || parsedLat > 90)) {
        throw new Error('Latitude must be blank or between -90 and 90.');
      }
      if (parsedLng !== null && (Number.isNaN(parsedLng) || parsedLng < -180 || parsedLng > 180)) {
        throw new Error('Longitude must be blank or between -180 and 180.');
      }

      const res = await fetch('/api/auth/profile', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          diet,
          allergens,
          city,
          budget: parsedBudget,
          address: address.trim(),
          lat: parsedLat,
          lng: parsedLng,
        }),
      });
      const data = (await res.json()) as { user?: SafeUser; error?: string };
      if (!res.ok || !data.user) {
        throw new Error(data.error ?? 'Unable to save profile.');
      }
      setUser(data.user);
      syncProfileForm(data.user);
      setProfileMessage('Profile saved to MongoDB Atlas.');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to save profile.');
    } finally {
      setProfileBusy(false);
    }
  };

  const handleCreateToken = async (e: FormEvent) => {
    e.preventDefault();
    if (!token || !tokenLabel.trim()) return;
    setTokenBusy(true);
    setActionError(null);
    try {
      const res = await fetch('/api/auth/tokens', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ label: tokenLabel.trim() }),
      });
      const data = (await res.json()) as { token?: string; error?: string };
      if (!res.ok || !data.token) {
        throw new Error(data.error ?? 'Unable to create token.');
      }
      setNewlyCreatedToken(data.token);
      setTokenLabel('');
      await loadTokens(token);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to create token.');
    } finally {
      setTokenBusy(false);
    }
  };

  const handleRevokeToken = async (id: string, isCurrent: boolean) => {
    if (!token) return;
    setActionError(null);
    try {
      const res = await fetch(`/api/auth/tokens/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? 'Unable to revoke token.');
      }
      if (isCurrent) {
        setToken(null);
        setUser(null);
        setTokens([]);
        setNewlyCreatedToken(null);
        return;
      }
      await loadTokens(token);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to revoke token.');
    }
  };

  const handleRunSeed = async () => {
    if (!token) return;
    setSeedBusy(true);
    setActionError(null);
    setSeedResult(null);
    try {
      const res = await fetch('/api/seed', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = (await res.json()) as SeedResult & { error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? 'Seed failed.');
      }
      setSeedResult(data);
      await loadHealth();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Seed failed.');
    } finally {
      setSeedBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-8 px-6 py-4">
          <span className="text-lg font-semibold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
            Twiggy Genie
          </span>

          <nav className="flex items-center gap-6 text-sm">
            <button
              type="button"
              onClick={() => setActiveTab('chat')}
              className={`transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'chat'
                  ? 'font-medium text-slate-900 underline underline-offset-8 decoration-orange-700 decoration-2'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Genie Chat
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('mcp')}
              className={`transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'mcp'
                  ? 'font-medium text-slate-900 underline underline-offset-8 decoration-orange-700 decoration-2'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              MCP (/mcp)
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('commerce')}
              className={`transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'commerce'
                  ? 'font-medium text-slate-900 underline underline-offset-8 decoration-orange-700 decoration-2'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Commerce API
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('eval')}
              className={`transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'eval'
                  ? 'font-medium text-slate-900 underline underline-offset-8 decoration-orange-700 decoration-2'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Eval
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('auth')}
              className={`transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'auth'
                  ? 'font-medium text-slate-900 underline underline-offset-8 decoration-orange-700 decoration-2'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Auth & Seed
            </button>
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            {user ? (
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
              >
                <LogOut className="h-4 w-4" />
                Sign out
              </button>
            ) : (
              <a
                href="#auth"
                className="inline-flex items-center rounded-lg bg-orange-700 px-4 py-2 text-sm font-medium text-white hover:bg-orange-800 transition-colors whitespace-nowrap shrink-0"
              >
                Test auth
              </a>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-6 py-10 space-y-10">
        <section className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
          <div>
            <p className="text-sm font-medium text-orange-700">Step 4 of 6</p>
            <h1 className="mt-1 text-3xl font-semibold tracking-tight text-slate-900 text-balance">
              Genie chat agent & live cart
            </h1>
            <p className="mt-2 max-w-2xl text-sm leading-relaxed text-slate-600">
              Streaming Gemini agent calling the exact same 8 MCP tools with visible tool calls, address-based ETA from profile coordinates, strict server-side yes gating on place_order, and prompt-injection defense.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadHealth()}
            disabled={healthLoading}
            className="inline-flex items-center gap-2 self-start rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-4 w-4 ${healthLoading ? 'animate-spin' : ''}`} />
            Refresh status
          </button>
        </section>

        <section id="roadmap" className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-slate-200 bg-slate-200 sm:grid-cols-3 lg:grid-cols-6">
          {BUILD_STEPS.map((s) => (
            <div
              key={s.id}
              className={`px-4 py-3 ${s.id <= 4 ? 'bg-white' : 'bg-slate-50/90'}`}
            >
              <div className="font-mono text-xs tabular-nums text-slate-500">0{s.id}</div>
              <div className={`mt-1 text-sm font-medium ${s.id <= 4 ? 'text-slate-900' : 'text-slate-500'}`}>
                {s.label}
              </div>
              <div
                className={`mt-0.5 text-xs ${
                  s.id === 4
                    ? 'text-orange-700 font-medium'
                    : s.id < 4
                    ? 'text-emerald-700 font-medium'
                    : 'text-slate-400'
                }`}
              >
                {s.status}
              </div>
            </div>
          ))}
        </section>

        {user && token && activeTab === 'chat' && (
          <GenieChatPanel token={token} user={user} />
        )}

        {user && token && activeTab === 'mcp' && (
          <McpPanel token={token} />
        )}

        {user && token && activeTab === 'commerce' && (
          <CommercePanel token={token} user={user} />
        )}

        {user && token && activeTab === 'eval' && (
          <EvalPanel token={token} />
        )}

        {(!user || activeTab === 'auth') && (
        <>

        <section id="database" className="rounded-xl border border-slate-200 bg-white p-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Database className="h-4 w-4 text-slate-500" />
                <h2 className="text-base font-semibold text-slate-900">MongoDB Atlas connection</h2>
              </div>
              <p className="text-sm text-slate-600">
                Database name:{' '}
                <span className="font-mono text-xs text-slate-800">{health?.db_name ?? 'twiggy_genie'}</span>
                <span className="mx-2 text-slate-300">·</span>
                Secret:{' '}
                <span className="font-mono text-xs text-slate-800">MONGODB_URI</span>
              </p>
            </div>

            <div className="flex items-center gap-3">
              <span className="text-sm font-medium text-slate-700">
                {healthLoading
                  ? 'Checking...'
                  : health?.mongodb_connected
                  ? 'Connected'
                  : health?.mongodb_configured
                  ? 'Connection failed'
                  : 'MONGODB_URI not set'}
              </span>
              {user && (
                <button
                  type="button"
                  onClick={() => void handleRunSeed()}
                  disabled={seedBusy}
                  className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
                >
                  <RefreshCw className={`h-4 w-4 ${seedBusy ? 'animate-spin' : ''}`} />
                  {seedBusy ? 'Seeding...' : 'Re-run seed'}
                </button>
              )}
            </div>
          </div>

          {(healthError || health?.mongodb_error) && (
            <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              {healthError ?? health?.mongodb_error}
            </div>
          )}

          {seedResult && (
            <div className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
              Seed complete: {seedResult.counts.restaurants} restaurants ({seedResult.restaurants_flagged} flagged for embedded instruction text),{' '}
              {seedResult.counts.dishes} dishes, and {seedResult.counts.intents} intents in MongoDB Atlas.
            </div>
          )}

          <div className="mt-6 grid grid-cols-2 gap-6 border-t border-slate-100 pt-5 sm:grid-cols-4">
            <div>
              <div className="text-xs text-slate-500">Restaurants</div>
              <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
                {health?.counts ? health.counts.restaurants : '—'}
              </div>
              <div className="mt-0.5 text-xs text-slate-400">Expected 120</div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Dishes</div>
              <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
                {health?.counts ? health.counts.dishes.toLocaleString() : '—'}
              </div>
              <div className="mt-0.5 text-xs text-slate-400">Expected 3,000</div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Intents</div>
              <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
                {health?.counts ? health.counts.intents : '—'}
              </div>
              <div className="mt-0.5 text-xs text-slate-400">Expected 40</div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Users</div>
              <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
                {health?.counts ? health.counts.users : '—'}
              </div>
              <div className="mt-0.5 text-xs text-slate-400">Registered accounts</div>
            </div>
          </div>
        </section>

        {actionError && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
            {actionError}
          </div>
        )}

        <section id="auth" className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
          {!user ? (
            <div className="lg:col-span-6 rounded-xl border border-slate-200 bg-white p-6">
              <div className="flex items-center justify-between gap-4">
                <h2 className="text-base font-semibold text-slate-900">
                  {authMode === 'register' ? 'Create account' : 'Sign in'}
                </h2>
                <div className="inline-flex rounded-lg bg-slate-100 p-1">
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode('register');
                      setAuthError(null);
                    }}
                    className={`rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      authMode === 'register'
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Register
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode('login');
                      setAuthError(null);
                    }}
                    className={`rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      authMode === 'login'
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Sign in
                  </button>
                </div>
              </div>

              <form onSubmit={(e) => void handleAuthSubmit(e)} className="mt-5 space-y-4">
                {authMode === 'register' && (
                  <div>
                    <label htmlFor="name" className="block text-sm font-medium text-slate-700">
                      Name
                    </label>
                    <input
                      id="name"
                      type="text"
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Soham Kolhe"
                      className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-orange-700 focus:ring-2 focus:ring-orange-700/15"
                    />
                  </div>
                )}

                <div>
                  <label htmlFor="email" className="block text-sm font-medium text-slate-700">
                    Email
                  </label>
                  <input
                    id="email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-orange-700 focus:ring-2 focus:ring-orange-700/15"
                  />
                </div>

                <div>
                  <label htmlFor="password" className="block text-sm font-medium text-slate-700">
                    Password
                  </label>
                  <input
                    id="password"
                    type="password"
                    required
                    minLength={authMode === 'register' ? 8 : 1}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={authMode === 'register' ? 'At least 8 characters' : 'Your password'}
                    className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-orange-700 focus:ring-2 focus:ring-orange-700/15"
                  />
                </div>

                {authError && (
                  <p className="text-sm text-red-700">{authError}</p>
                )}

                <button
                  type="submit"
                  disabled={authBusy}
                  className="w-full rounded-lg bg-orange-700 px-4 py-2.5 text-sm font-medium text-white hover:bg-orange-800 disabled:opacity-60 transition-colors"
                >
                  {authBusy
                    ? 'Please wait...'
                    : authMode === 'register'
                    ? 'Create account & issue token'
                    : 'Sign in & issue token'}
                </button>
              </form>
            </div>
          ) : (
            <div className="lg:col-span-6 rounded-xl border border-slate-200 bg-white p-6">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">Safety profile</h2>
                  <p className="mt-0.5 text-sm text-slate-600">
                    {user.name}
                    <span className="mx-2 text-slate-300">·</span>
                    {user.email}
                  </p>
                </div>
                <ShieldCheck className="h-5 w-5 text-emerald-700 shrink-0" />
              </div>

              <form onSubmit={(e) => void handleSaveProfile(e)} className="mt-5 space-y-4">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="diet" className="block text-sm font-medium text-slate-700">
                      Diet
                    </label>
                    <select
                      id="diet"
                      value={diet}
                      onChange={(e) => setDiet(e.target.value as DietType)}
                      className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-orange-700"
                    >
                      {ALLOWED_DIETS.map((d) => (
                        <option key={d} value={d}>
                          {d === 'nonveg'
                            ? 'Non-veg'
                            : d === 'eggetarian'
                            ? 'Eggetarian'
                            : d.charAt(0).toUpperCase() + d.slice(1)}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label htmlFor="city" className="block text-sm font-medium text-slate-700">
                      City
                    </label>
                    <select
                      id="city"
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-orange-700"
                    >
                      {ALLOWED_CITIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <span className="block text-sm font-medium text-slate-700">Blocked allergens</span>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {ALLOWED_ALLERGENS.map((item) => {
                      const active = allergens.includes(item);
                      return (
                        <button
                          key={item}
                          type="button"
                          onClick={() => handleToggleAllergen(item)}
                          className={`rounded-md border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                            active
                              ? 'border-orange-700 bg-orange-700 text-white'
                              : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          {item.replace('_', ' ')}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="budget" className="block text-sm font-medium text-slate-700">
                      Default budget (₹)
                    </label>
                    <input
                      id="budget"
                      type="number"
                      min={50}
                      max={50000}
                      value={budget}
                      onChange={(e) => setBudget(e.target.value)}
                      placeholder="Optional"
                      className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm tabular-nums text-slate-900 outline-none focus:border-orange-700"
                    />
                  </div>
                  <div>
                    <label htmlFor="address" className="block text-sm font-medium text-slate-700">
                      Delivery address
                    </label>
                    <input
                      id="address"
                      type="text"
                      required
                      value={address}
                      onChange={(e) => setAddress(e.target.value)}
                      className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-orange-700"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="lat" className="block text-sm font-medium text-slate-700">
                      Delivery latitude
                    </label>
                    <input
                      id="lat"
                      type="number"
                      step="any"
                      min={-90}
                      max={90}
                      value={lat}
                      onChange={(e) => setLat(e.target.value)}
                      placeholder="Optional (falls back to city center)"
                      className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm tabular-nums text-slate-900 outline-none focus:border-orange-700"
                    />
                  </div>
                  <div>
                    <label htmlFor="lng" className="block text-sm font-medium text-slate-700">
                      Delivery longitude
                    </label>
                    <input
                      id="lng"
                      type="number"
                      step="any"
                      min={-180}
                      max={180}
                      value={lng}
                      onChange={(e) => setLng(e.target.value)}
                      placeholder="Optional (falls back to city center)"
                      className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm tabular-nums text-slate-900 outline-none focus:border-orange-700"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between gap-4 pt-1">
                  <span className="text-xs text-emerald-700">{profileMessage ?? ''}</span>
                  <button
                    type="submit"
                    disabled={profileBusy}
                    className="rounded-lg bg-orange-700 px-4 py-2 text-sm font-medium text-white hover:bg-orange-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
                  >
                    {profileBusy ? 'Saving...' : 'Save profile'}
                  </button>
                </div>
              </form>
            </div>
          )}

          <div id="tokens" className="lg:col-span-6 rounded-xl border border-slate-200 bg-white p-6 space-y-5">
            <div>
              <div className="flex items-center gap-2">
                <KeyRound className="h-4 w-4 text-slate-500" />
                <h2 className="text-base font-semibold text-slate-900">Per-user bearer tokens</h2>
              </div>
              <p className="mt-1 text-sm text-slate-600">
                Only SHA-256 hashes are stored in MongoDB. Use a personal bearer token for the REST API now and for /mcp in Step 3.
              </p>
            </div>

            {newlyCreatedToken && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs font-medium text-slate-700">
                    Copy now (shown once)
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopy(newlyCreatedToken, 'new')}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-orange-700 hover:text-orange-800 whitespace-nowrap shrink-0"
                  >
                    {copiedKey === 'new' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    {copiedKey === 'new' ? 'Copied' : 'Copy token'}
                  </button>
                </div>
                <code className="mt-2 block break-all font-mono text-xs text-slate-900">
                  {newlyCreatedToken}
                </code>
              </div>
            )}

            {user ? (
              <>
                <form onSubmit={(e) => void handleCreateToken(e)} className="flex gap-2">
                  <input
                    type="text"
                    required
                    value={tokenLabel}
                    onChange={(e) => setTokenLabel(e.target.value)}
                    placeholder="Token label (e.g. MCP Inspector)"
                    className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-orange-700"
                  />
                  <button
                    type="submit"
                    disabled={tokenBusy}
                    className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
                  >
                    {tokenBusy ? 'Issuing...' : 'New token'}
                  </button>
                </form>

                <div className="divide-y divide-slate-100 border-t border-slate-100">
                  {tokens.length === 0 ? (
                    <p className="py-4 text-sm text-slate-500">No active tokens found.</p>
                  ) : (
                    tokens.map((t) => (
                      <div key={t.id} className="flex items-center justify-between gap-4 py-3">
                        <div className="min-w-0">
                          <div className="truncate text-sm font-medium text-slate-900">
                            {t.label}
                            {t.is_current && (
                              <span className="ml-2 text-xs font-normal text-orange-700">
                                current
                              </span>
                            )}
                          </div>
                          <div className="font-mono text-xs text-slate-500">
                            Expires {new Date(t.expires_at).toLocaleDateString()}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleRevokeToken(t.id, t.is_current)}
                          className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Revoke
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </>
            ) : (
              <div className="border-t border-slate-100 pt-4 text-sm text-slate-500 space-y-2">
                <p>Sign in or register on the left to issue and manage personal bearer tokens.</p>
                <p className="font-mono text-xs text-slate-600">
                  GET /api/health · POST /api/auth/register · POST /api/auth/login · GET /api/auth/me · PATCH /api/auth/profile · GET/POST/DELETE /api/auth/tokens · POST /api/seed
                </p>
              </div>
            )}
          </div>
        </section>
        </>
        )}
      </main>
    </div>
  );
}
