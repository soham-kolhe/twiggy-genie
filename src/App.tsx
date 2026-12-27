import { useCallback, useState } from 'react';
import type { FormEvent } from 'react';
import {
  Check,
  Copy,
  KeyRound,
  LogOut,
  Plug,
  ShieldCheck,
  Trash2,
  UtensilsCrossed,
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
  SafeUser,
  TokenSummary,
} from './types.ts';

export default function App() {
  const [activeTab, setActiveTab] = useState<'chat' | 'mcp' | 'commerce' | 'eval' | 'profile'>('chat');

  // Bearer token stays strictly in React memory (never persisted to localStorage)
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<SafeUser | null>(null);
  const [tokens, setTokens] = useState<TokenSummary[]>([]);
  const [newlyCreatedToken, setNewlyCreatedToken] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [authMode, setAuthMode] = useState<'register' | 'login'>('login');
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

  // Token controls
  const [tokenLabel, setTokenLabel] = useState('Claude / MCP Client');
  const [tokenBusy, setTokenBusy] = useState(false);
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

  const loadTokens = useCallback(async (activeToken: string) => {
    const res = await fetch('/api/auth/tokens', {
      headers: { Authorization: `Bearer ${activeToken}` },
    });
    if (!res.ok) return;
    const data = (await res.json()) as { items: TokenSummary[] };
    setTokens(data.items);
  }, []);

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
      setActiveTab('chat');
      await loadTokens(data.token);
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

  return (
    <div
      className={
        user
          ? 'min-h-dvh w-full overflow-x-clip bg-slate-50 text-slate-900'
          : 'min-h-dvh w-full overflow-x-clip bg-gradient-to-br from-orange-100 via-orange-50/70 to-white text-slate-900'
      }
    >
      {user && (
        <header className="w-full min-w-0 overflow-x-clip border-b border-slate-200 bg-white">
          <div className="mx-auto flex w-full max-w-6xl min-w-0 flex-wrap items-center justify-between gap-x-6 gap-y-2.5 px-4 py-3 sm:px-6 md:flex-nowrap md:py-4">
            <span className="text-lg font-semibold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
              Twiggy Genie
            </span>

            <div className="flex items-center shrink-0 md:order-3">
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-1.5 sm:px-4 sm:py-2 text-xs sm:text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-700 focus-visible:ring-offset-2"
              >
                <LogOut className="h-4 w-4" />
                Sign out
              </button>
            </div>

            <nav
              aria-label="Primary"
              className="order-3 flex w-full min-w-0 max-w-full items-center justify-start gap-x-5 overflow-x-auto border-t border-slate-100 px-0.5 pt-2.5 pb-1 text-sm [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:order-2 md:w-auto md:flex-1 md:border-t-0 md:pt-1 md:pb-1 md:gap-x-6 lg:justify-center"
            >
              {([
                ['chat', 'Genie Chat'],
                ['mcp', 'MCP'],
                ['commerce', 'Commerce'],
                ['eval', 'Eval'],
                ['profile', 'Profile'],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setActiveTab(key)}
                  className={`pb-1.5 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-700 focus-visible:ring-offset-2 ${
                    activeTab === key
                      ? 'font-medium text-slate-900 border-b-2 border-orange-700'
                      : 'border-b-2 border-transparent text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {label}
                </button>
              ))}
            </nav>
          </div>
        </header>
      )}

      {!user ? (
        <main className="mx-auto flex min-h-dvh w-full max-w-[960px] items-center justify-center px-4 py-8 sm:py-12">
          <div className="flex w-full min-w-0 flex-col items-center justify-center min-[901px]:grid min-[901px]:grid-cols-[minmax(0,1fr)_420px] min-[901px]:items-center min-[901px]:gap-14">
            <aside className="hidden min-w-0 min-[901px]:flex flex-col justify-center gap-8">
              <div className="space-y-3">
                <h2 className="text-4xl font-semibold tracking-tight text-slate-900 leading-tight text-balance">
                  Safe food ordering, built into every chat.
                </h2>
                <p className="max-w-md text-base leading-relaxed text-slate-600">
                  Tell Twiggy Genie what you feel like eating. Every dish is checked before it reaches your cart.
                </p>
              </div>

              <ul className="space-y-5">
                <li className="flex items-start gap-3.5">
                  <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-orange-100 text-orange-700">
                    <ShieldCheck className="h-5 w-5" />
                  </span>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-900">Allergy-safe</p>
                    <p className="mt-0.5 text-sm leading-snug text-slate-600">
                      Enforces your diet, allergens, and chat limits on every dish.
                    </p>
                  </div>
                </li>
                <li className="flex items-start gap-3.5">
                  <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-orange-100 text-orange-700">
                    <Check className="h-5 w-5" />
                  </span>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-900">Confirms before ordering</p>
                    <p className="mt-0.5 text-sm leading-snug text-slate-600">
                      Previews the bill and asks for confirmation before placing an order.
                    </p>
                  </div>
                </li>
                <li className="flex items-start gap-3.5">
                  <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-orange-100 text-orange-700">
                    <Plug className="h-5 w-5" />
                  </span>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-900">Works over MCP</p>
                    <p className="mt-0.5 text-sm leading-snug text-slate-600">
                      Connect your MCP client using a personal bearer token.
                    </p>
                  </div>
                </li>
              </ul>
            </aside>

            <section
              id="auth"
              aria-label="Account access"
              className="w-full max-w-[420px] min-w-0 rounded-2xl bg-white p-6 shadow-[0_12px_40px_-12px_rgba(15,23,42,0.12)] ring-1 ring-slate-900/5"
            >
              <div className="text-center">
                <div className="inline-flex items-center justify-center gap-2.5">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-orange-700 text-white">
                    <UtensilsCrossed className="h-5 w-5" />
                  </span>
                  <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
                    Twiggy Genie
                  </h1>
                </div>
                <p className="mt-2 text-sm text-slate-600">
                  Order food safely by just chatting
                </p>
              </div>

              <div
                role="tablist"
                aria-label="Sign in or register"
                className="mt-6 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={authMode === 'login'}
                  onClick={() => {
                    setAuthMode('login');
                    setAuthError(null);
                  }}
                  className={`min-h-[44px] w-full rounded-lg px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-700 ${
                    authMode === 'login'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Sign in
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={authMode === 'register'}
                  onClick={() => {
                    setAuthMode('register');
                    setAuthError(null);
                  }}
                  className={`min-h-[44px] w-full rounded-lg px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-700 ${
                    authMode === 'register'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Register
                </button>
              </div>

              {actionError && (
                <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800">
                  {actionError}
                </div>
              )}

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
                      className="mt-1.5 block min-h-[48px] w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-base text-slate-900 placeholder:text-slate-400 outline-none focus:border-orange-700 focus:ring-2 focus:ring-orange-700/15"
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
                    className="mt-1.5 block min-h-[48px] w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-base text-slate-900 placeholder:text-slate-400 outline-none focus:border-orange-700 focus:ring-2 focus:ring-orange-700/15"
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
                    className="mt-1.5 block min-h-[48px] w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-base text-slate-900 placeholder:text-slate-400 outline-none focus:border-orange-700 focus:ring-2 focus:ring-orange-700/15"
                  />
                </div>

                {authError && (
                  <p role="alert" className="text-sm text-red-700">
                    {authError}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={authBusy}
                  className="min-h-[48px] w-full rounded-xl bg-orange-700 px-4 py-3 text-base font-medium text-white hover:bg-orange-800 disabled:opacity-60 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-700 focus-visible:ring-offset-2"
                >
                  {authBusy
                    ? 'Please wait...'
                    : authMode === 'register'
                    ? 'Create account'
                    : 'Sign in'}
                </button>
              </form>
            </section>
          </div>
        </main>
      ) : (
      <main className="mx-auto w-full min-w-0 max-w-6xl px-4 py-6 sm:px-6 sm:py-8 space-y-6">
        <section className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 text-balance">
            {activeTab === 'chat'
              ? 'Genie Chat'
              : activeTab === 'mcp'
              ? 'MCP'
              : activeTab === 'commerce'
              ? 'Commerce'
              : activeTab === 'eval'
              ? 'Eval'
              : 'Profile'}
          </h1>
        </section>

        {token && activeTab === 'chat' && (
          <GenieChatPanel token={token} user={user} />
        )}

        {token && activeTab === 'mcp' && (
          <McpPanel token={token} />
        )}

        {token && activeTab === 'commerce' && (
          <CommercePanel token={token} user={user} />
        )}

        {token && activeTab === 'eval' && (
          <EvalPanel token={token} />
        )}

        {activeTab === 'profile' && (
        <>

        {actionError && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
            {actionError}
          </div>
        )}

        <section id="auth" className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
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

          <div id="tokens" className="min-w-0 lg:col-span-6 rounded-xl border border-slate-200 bg-white p-5 sm:p-6 space-y-5">
            <div>
              <div className="flex items-center gap-2">
                <KeyRound className="h-4 w-4 text-slate-500" />
                <h2 className="text-base font-semibold text-slate-900">Per-user bearer tokens</h2>
              </div>
              <p className="mt-1 text-sm text-slate-600">
                Only SHA-256 hashes are stored in MongoDB. Use a personal bearer token for the REST API and MCP clients.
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
          </div>
        </section>
        </>
        )}
      </main>
      )}
    </div>
  );
}
