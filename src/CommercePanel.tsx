import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Minus,
  Plus,
  Search,
  ShoppingCart,
  Trash2,
} from 'lucide-react';
import { ALLOWED_CITIES } from './types.ts';
import type {
  CartView,
  ConfirmOrderResponse,
  DishView,
  OrderRecordView,
  PrepareOrderResponse,
  SafeUser,
} from './types.ts';

interface CommercePanelProps {
  token: string;
  user: SafeUser;
}

const CUISINES = [
  'South Indian',
  'North Indian',
  'Chinese',
  'Biryani',
  'Street Food',
  'Healthy',
  'Desserts',
  'Seafood',
] as const;

export default function CommercePanel({ token, user }: CommercePanelProps) {
  const [query, setQuery] = useState('');
  const [cityFilter, setCityFilter] = useState(user.profile.city);
  const [cuisineFilter, setCuisineFilter] = useState('all');
  const [minRating, setMinRating] = useState('');
  const [maxEta, setMaxEta] = useState('');
  const [maxPrice, setMaxPrice] = useState('');
  const [safeOnly, setSafeOnly] = useState(true);
  const [dishes, setDishes] = useState<DishView[]>([]);
  const [dishTotal, setDishTotal] = useState(0);
  const [loadingDishes, setLoadingDishes] = useState(false);

  const [cart, setCart] = useState<CartView | null>(null);
  const [orders, setOrders] = useState<OrderRecordView[]>([]);
  const [prepared, setPrepared] = useState<PrepareOrderResponse | null>(null);
  const [lastConfirm, setLastConfirm] = useState<ConfirmOrderResponse | null>(null);
  const [lastUsedConfirmationId, setLastUsedConfirmationId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<{
    message: string;
    reasons?: string[];
    alternatives?: DishView[];
  } | null>(null);
  const [busy, setBusy] = useState(false);

  const authHeaders = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };

  const fetchDishes = useCallback(
    async (opts?: { q?: string; city?: string; cuisine?: string; rating?: string; eta?: string; price?: string; safe?: boolean }) => {
      setLoadingDishes(true);
      try {
        const params = new URLSearchParams();
        const qVal = opts?.q ?? query;
        const cVal = opts?.city ?? cityFilter;
        const cuVal = opts?.cuisine ?? cuisineFilter;
        const rVal = opts?.rating ?? minRating;
        const eVal = opts?.eta ?? maxEta;
        const pVal = opts?.price ?? maxPrice;
        const sVal = opts?.safe ?? safeOnly;

        if (qVal.trim()) params.set('q', qVal.trim());
        if (cVal && cVal !== 'all') params.set('city', cVal);
        if (cuVal && cuVal !== 'all') params.set('cuisine', cuVal);
        if (rVal.trim()) params.set('min_rating', rVal.trim());
        if (eVal.trim()) params.set('max_eta_minutes', eVal.trim());
        if (pVal.trim()) params.set('max_price', pVal.trim());
        params.set('safe_only', String(sVal));
        params.set('page_size', '18');

        const res = await fetch(`/api/commerce/dishes?${params.toString()}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = (await res.json()) as {
          items?: DishView[];
          total?: number;
          error?: string;
        };
        if (!res.ok) throw new Error(data.error ?? 'Failed to load dishes.');
        setDishes(data.items ?? []);
        setDishTotal(data.total ?? 0);
      } catch (err) {
        setErrorBanner({
          message: err instanceof Error ? err.message : 'Failed to load dishes.',
        });
      } finally {
        setLoadingDishes(false);
      }
    },
    [token, query, cityFilter, cuisineFilter, minRating, maxEta, maxPrice, safeOnly]
  );

  const fetchCartAndOrders = useCallback(async () => {
    const [cartRes, ordersRes] = await Promise.all([
      fetch('/api/commerce/cart', { headers: { Authorization: `Bearer ${token}` } }),
      fetch('/api/commerce/orders', { headers: { Authorization: `Bearer ${token}` } }),
    ]);
    if (cartRes.ok) {
      setCart((await cartRes.json()) as CartView);
    }
    if (ordersRes.ok) {
      const ordData = (await ordersRes.json()) as { items: OrderRecordView[] };
      setOrders(ordData.items ?? []);
    }
  }, [token]);

  const handleAdvanceOrder = async (orderId: string) => {
    setBusy(true);
    setErrorBanner(null);
    try {
      const res = await fetch(`/api/commerce/orders/${encodeURIComponent(orderId)}/advance`, {
        method: 'POST',
        headers: authHeaders,
      });
      const data = (await res.json()) as { order?: OrderRecordView; error?: string };
      if (!res.ok || !data.order) {
        setErrorBanner({ message: data.error ?? 'Could not advance order.' });
        return;
      }
      setStatusMessage(`Order ${orderId} is now ${data.order.status}.`);
      await fetchCartAndOrders();
    } finally {
      setBusy(false);
    }
  };

  const handleCancelOrder = async (orderId: string) => {
    setBusy(true);
    setErrorBanner(null);
    try {
      const res = await fetch(`/api/commerce/orders/${encodeURIComponent(orderId)}/cancel`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ reason: 'Cancelled from UI' }),
      });
      const data = (await res.json()) as { order?: OrderRecordView; error?: string };
      if (!res.ok || !data.order) {
        setErrorBanner({ message: data.error ?? 'Could not cancel order.' });
        return;
      }
      setStatusMessage(`Order ${orderId} cancelled.`);
      await fetchCartAndOrders();
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    setCityFilter(user.profile.city);
    void fetchDishes({ city: user.profile.city });
    void fetchCartAndOrders();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user.profile.diet, user.profile.city, user.profile.allergens.join(','), token]);

  const handleSearch = (e: FormEvent) => {
    e.preventDefault();
    void fetchDishes();
  };

  const handleAdd = async (dishId: string, quantity = 1) => {
    setBusy(true);
    setErrorBanner(null);
    setStatusMessage(null);
    setPrepared(null);
    setLastConfirm(null);
    try {
      const res = await fetch('/api/commerce/cart/items', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ dish_id: dishId, quantity }),
      });
      const data = (await res.json()) as CartView & {
        error?: string;
        blocked_reasons?: string[];
        alternatives?: DishView[];
      };
      if (!res.ok) {
        setErrorBanner({
          message: data.error ?? 'Could not add dish.',
          reasons: data.blocked_reasons,
          alternatives: data.alternatives,
        });
        return;
      }
      setCart(data);
      setStatusMessage(`Added ${quantity} item${quantity > 1 ? 's' : ''} to cart.`);
    } catch (err) {
      setErrorBanner({ message: err instanceof Error ? err.message : 'Request failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateQty = async (dishId: string, nextQty: number) => {
    setBusy(true);
    setErrorBanner(null);
    setStatusMessage(null);
    setPrepared(null);
    setLastConfirm(null);
    try {
      const res = await fetch(`/api/commerce/cart/items/${encodeURIComponent(dishId)}`, {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({ quantity: nextQty }),
      });
      const data = (await res.json()) as CartView & { error?: string; blocked_reasons?: string[] };
      if (!res.ok) {
        setErrorBanner({
          message: data.error ?? 'Could not update cart.',
          reasons: data.blocked_reasons,
        });
        return;
      }
      setCart(data);
    } catch (err) {
      setErrorBanner({ message: err instanceof Error ? err.message : 'Request failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleClearCart = async () => {
    setBusy(true);
    setErrorBanner(null);
    setStatusMessage(null);
    setPrepared(null);
    setLastConfirm(null);
    try {
      const res = await fetch('/api/commerce/cart', {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        setCart((await res.json()) as CartView);
        setStatusMessage('Cart cleared.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handlePrepare = async () => {
    setBusy(true);
    setErrorBanner(null);
    setStatusMessage(null);
    setLastConfirm(null);
    try {
      const res = await fetch('/api/commerce/order/prepare', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({}),
      });
      const data = (await res.json()) as PrepareOrderResponse & { error?: string };
      if (!res.ok) {
        setErrorBanner({ message: data.error ?? 'Could not prepare order.' });
        return;
      }
      setPrepared(data);
      setStatusMessage(data.message);
    } catch (err) {
      setErrorBanner({ message: err instanceof Error ? err.message : 'Prepare failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleConfirm = async (confirmationId: string) => {
    setBusy(true);
    setErrorBanner(null);
    setStatusMessage(null);
    try {
      const res = await fetch('/api/commerce/order/confirm', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ confirmation_id: confirmationId }),
      });
      const data = (await res.json()) as ConfirmOrderResponse & { error?: string; code?: string };
      if (!res.ok) {
        setErrorBanner({
          message: `${res.status}${data.code ? ` ${data.code}` : ''}: ${data.error ?? 'Confirmation rejected.'}`,
        });
        return;
      }
      setLastConfirm(data);
      setStatusMessage(data.message);
      if (data.order_placed) {
        setLastUsedConfirmationId(confirmationId);
        setPrepared(null);
        await fetchCartAndOrders();
      }
    } catch (err) {
      setErrorBanner({ message: err instanceof Error ? err.message : 'Confirm failed.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-w-0 overflow-x-hidden space-y-6">
      <div className="min-w-0 rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Active safety rules</h2>
            <p className="mt-1 text-sm text-slate-600">
              Diet:{' '}
              <span className="font-medium text-slate-900">{user.profile.diet}</span>
              <span className="mx-2 text-slate-300">·</span>
              Allergens:{' '}
              <span className="font-medium text-slate-900">
                {user.profile.allergens.length ? user.profile.allergens.join(', ') : 'none'}
              </span>
              <span className="mx-2 text-slate-300">·</span>
              High-value gate:{' '}
              <span className="font-mono text-xs text-slate-900">2 confirmations above ₹2,000</span>
            </p>
          </div>
          <span className="font-mono text-xs text-slate-500 whitespace-nowrap">
            {dishTotal.toLocaleString()} matching dishes
          </span>
        </div>

        <form onSubmit={handleSearch} className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-12">
          <div className="relative col-span-2 sm:col-span-3">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search dish"
              className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 outline-none focus:border-orange-700"
            />
          </div>
          <select
            value={cityFilter}
            onChange={(e) => {
              setCityFilter(e.target.value);
              void fetchDishes({ city: e.target.value });
            }}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-900 sm:col-span-2"
          >
            <option value="all">All cities</option>
            {ALLOWED_CITIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <select
            value={cuisineFilter}
            onChange={(e) => {
              setCuisineFilter(e.target.value);
              void fetchDishes({ cuisine: e.target.value });
            }}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-900 sm:col-span-2"
          >
            <option value="all">All cuisines</option>
            {CUISINES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <input
            type="number"
            min={50}
            value={maxPrice}
            onChange={(e) => setMaxPrice(e.target.value)}
            placeholder="Max ₹"
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-mono text-sm tabular-nums text-slate-900 sm:col-span-1"
          />
          <input
            type="number"
            min={0}
            max={5}
            step={0.1}
            value={minRating}
            onChange={(e) => setMinRating(e.target.value)}
            placeholder="Min ★"
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-mono text-sm tabular-nums text-slate-900 sm:col-span-1"
          />
          <input
            type="number"
            min={10}
            value={maxEta}
            onChange={(e) => setMaxEta(e.target.value)}
            placeholder="Max ETA"
            title="Maximum delivery ETA in minutes (prep + distance travel)"
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-mono text-sm tabular-nums text-slate-900 sm:col-span-1"
          />
          <button
            type="button"
            onClick={() => {
              const next = !safeOnly;
              setSafeOnly(next);
              void fetchDishes({ safe: next });
            }}
            className={`rounded-lg border px-2 py-2 text-xs font-medium transition-colors whitespace-nowrap sm:col-span-1 ${
              safeOnly
                ? 'border-slate-300 bg-slate-100 text-slate-800'
                : 'border-amber-300 bg-amber-50 text-amber-900'
            }`}
          >
            {safeOnly ? 'Safe' : 'All'}
          </button>
          <button
            type="submit"
            disabled={loadingDishes}
            className="rounded-lg bg-slate-900 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60 transition-colors whitespace-nowrap sm:col-span-1"
          >
            Go
          </button>
        </form>
      </div>

      {errorBanner && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-900 space-y-2">
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-700" />
            <div>
              <p className="font-medium">{errorBanner.message}</p>
              {errorBanner.reasons && errorBanner.reasons.length > 0 && (
                <ul className="mt-1 list-disc pl-5 text-xs text-red-800">
                  {errorBanner.reasons.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
              )}
            </div>
          </div>
          {errorBanner.alternatives && errorBanner.alternatives.length > 0 && (
            <div className="border-t border-red-200/70 pt-2">
              <div className="text-xs font-medium text-red-900">Safe alternatives:</div>
              <div className="mt-1.5 flex flex-wrap gap-2">
                {errorBanner.alternatives.map((alt) => (
                  <button
                    key={alt.id}
                    type="button"
                    disabled={busy}
                    onClick={() => void handleAdd(alt.id, 1)}
                    className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-800 hover:bg-slate-50 transition-colors"
                  >
                    + {alt.name} · ₹{alt.price}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {statusMessage && !errorBanner && (
        <div className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" />
          <span>{statusMessage}</span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
        <div className="lg:col-span-7 overflow-hidden rounded-xl border border-slate-200 bg-white">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                <tr>
                  <th className="px-4 py-3">Dish</th>
                  <th className="px-3 py-3">Diet</th>
                  <th className="px-3 py-3 text-right">Price</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {dishes.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-8 text-center text-sm text-slate-500">
                      {loadingDishes ? 'Loading dishes...' : 'No dishes match these filters.'}
                    </td>
                  </tr>
                ) : (
                  dishes.map((dish) => (
                    <tr key={dish.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-900">{dish.name}</div>
                        <div className="text-xs text-slate-500">
                          {dish.id} · {dish.restaurant_name} ({dish.restaurant_id}) · {dish.cuisine} · {dish.rating.toFixed(1)}★ · ETA {dish.eta_minutes}m ({dish.prep_minutes}m prep + {dish.distance_km}km)
                          {dish.allergens.length > 0 ? ` · ${dish.allergens.join(', ')}` : ''}
                        </div>
                        {!dish.is_safe && (
                          <div className="mt-0.5 text-xs text-red-700">
                            Blocked: {dish.blocked_reasons[0]}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-3 text-xs text-slate-600 whitespace-nowrap">
                        {dish.veg_type}
                        {dish.jain_friendly ? ' · jain' : ''}
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-sm tabular-nums text-slate-900 whitespace-nowrap">
                        ₹{dish.price}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleAdd(dish.id, 1)}
                            className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                              dish.is_safe
                                ? 'bg-orange-700 text-white hover:bg-orange-800'
                                : 'border border-red-300 bg-white text-red-700 hover:bg-red-50'
                            }`}
                          >
                            {dish.is_safe ? 'Add' : 'Test block'}
                          </button>
                          {dish.is_safe && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleAdd(dish.id, 8)}
                              title="Add 8 to test > ₹2,000 gate"
                              className="rounded-md border border-slate-200 px-2 py-1.5 font-mono text-xs text-slate-600 hover:bg-slate-50"
                            >
                              +8
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="lg:col-span-5 space-y-6">
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <ShoppingCart className="h-4 w-4 text-slate-500" />
                <h3 className="text-base font-semibold text-slate-900">Server cart</h3>
              </div>
              {cart && cart.items.length > 0 && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleClearCart()}
                  className="text-xs font-medium text-slate-500 hover:text-red-700"
                >
                  Clear
                </button>
              )}
            </div>

            {!cart || cart.items.length === 0 ? (
              <p className="text-sm text-slate-500">Your cart is empty.</p>
            ) : (
              <>
                <div className="divide-y divide-slate-100 border-t border-slate-100">
                  {cart.items.map((item) => (
                    <div key={item.dish_id} className="flex items-center justify-between gap-3 py-3">
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium text-slate-900">
                          {item.dish_name}
                        </div>
                        <div className="text-xs text-slate-500">
                          {item.restaurant_name} · ₹{item.unit_price} each
                        </div>
                        {!item.is_safe && (
                          <div className="text-xs text-red-700">{item.blocked_reasons[0]}</div>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleUpdateQty(item.dish_id, item.quantity - 1)}
                          className="rounded border border-slate-200 p-1 text-slate-600 hover:bg-slate-50"
                          aria-label="Decrease quantity"
                        >
                          <Minus className="h-3.5 w-3.5" />
                        </button>
                        <span className="w-6 text-center font-mono text-xs tabular-nums">
                          {item.quantity}
                        </span>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleUpdateQty(item.dish_id, item.quantity + 1)}
                          className="rounded border border-slate-200 p-1 text-slate-600 hover:bg-slate-50"
                          aria-label="Increase quantity"
                        >
                          <Plus className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleUpdateQty(item.dish_id, 0)}
                          className="ml-1 rounded p-1 text-slate-400 hover:text-red-700"
                          aria-label="Remove item"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="flex items-center justify-between border-t border-slate-200 pt-3">
                  <div>
                    <div className="text-xs text-slate-500">Server-computed total</div>
                    {cart.exceeds_2000 && (
                      <div className="text-xs font-medium text-amber-800">
                        Above ₹2,000 — requires 2 confirmations
                      </div>
                    )}
                  </div>
                  <div className="font-mono text-lg font-semibold tabular-nums text-slate-900">
                    ₹{cart.total_price.toLocaleString()}
                  </div>
                </div>

                <button
                  type="button"
                  disabled={busy || cart.has_unsafe_items}
                  onClick={() => void handlePrepare()}
                  className="w-full rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50 transition-colors"
                >
                  Prepare order & get confirmation_id
                </button>
              </>
            )}

            {prepared && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3">
                <div>
                  <div className="text-xs font-medium text-slate-700">
                    Issued confirmation_id
                    {lastConfirm?.status === 'second_confirmation_required'
                      ? ' (step 1 of 2 done)'
                      : ` (0 of ${prepared.required_confirmations} done)`}
                  </div>
                  <code className="mt-1 block break-all font-mono text-xs text-slate-900">
                    {prepared.confirmation_id}
                  </code>
                </div>
                <div className="text-xs text-slate-600">
                  Address: {prepared.delivery_address} · Total: ₹{prepared.total_price.toLocaleString()}
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleConfirm(prepared.confirmation_id)}
                  className="w-full rounded-lg bg-orange-700 px-4 py-2 text-sm font-medium text-white hover:bg-orange-800 disabled:opacity-60 transition-colors"
                >
                  {lastConfirm?.status === 'second_confirmation_required'
                    ? `Confirm again to place ₹${prepared.total_price.toLocaleString()} order (2/2)`
                    : prepared.requires_second_confirmation
                    ? 'Confirm order (1/2)'
                    : 'Confirm & place order'}
                </button>
              </div>
            )}

            {lastUsedConfirmationId && !prepared && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleConfirm(lastUsedConfirmationId)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors"
              >
                Test replay of used confirmation_id (expect 409)
              </button>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base font-semibold text-slate-900">Order lifecycle</h3>
              <button
                type="button"
                onClick={() => void fetchCartAndOrders()}
                className="text-xs font-medium text-slate-600 hover:text-slate-900"
              >
                Refresh
              </button>
            </div>
            {orders.length === 0 ? (
              <p className="text-sm text-slate-500">No orders placed yet.</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {orders.map((ord) => {
                  const canAdvance = ord.status !== 'DELIVERED' && ord.status !== 'CANCELLED';
                  const canCancel =
                    ord.status === 'PLACED' ||
                    ord.status === 'ACCEPTED' ||
                    ord.status === 'PREPARING';
                  return (
                    <div key={ord.order_id} className="py-3 text-sm space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-medium text-slate-900">
                          {ord.order_id} · {ord.status}
                        </span>
                        <span className="font-mono text-sm font-semibold tabular-nums text-slate-900">
                          ₹{ord.total_price.toLocaleString()}
                        </span>
                      </div>
                      <div className="text-xs text-slate-500">
                        {ord.items.map((i) => `${i.quantity}× ${i.dish_name}`).join(', ')}
                      </div>
                      <div className="text-xs text-slate-400">
                        {ord.delivery_address} · ETA {ord.estimated_eta_minutes}m ({ord.distance_km}km)
                        {ord.high_value_reconfirmed ? ' · 2-step confirmed' : ''}
                      </div>
                      {(canAdvance || canCancel) && (
                        <div className="flex items-center gap-2 pt-1">
                          {canAdvance && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleAdvanceOrder(ord.order_id)}
                              className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                            >
                              Advance stage
                            </button>
                          )}
                          {canCancel && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleCancelOrder(ord.order_id)}
                              className="rounded border border-red-200 bg-white px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
                            >
                              Cancel order
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
