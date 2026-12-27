import crypto from 'node:crypto';
import type { Filter } from 'mongodb';
import { normalizeDiet } from '../src/types.ts';
import type {
  CartItemView,
  CartView,
  ConfirmOrderResponse,
  DietType,
  DishDoc,
  DishView,
  OrderRecordView,
  OrderStatus,
  PrepareOrderResponse,
  RestaurantDoc,
  SafeRestaurantView,
  SafeUser,
  UserProfile,
} from '../src/types.ts';
import { getCollections } from './db.ts';
import type { CartItemDoc, ConfirmationDoc, OrderDoc, OrderStatusHistoryDoc } from './db.ts';

export const HIGH_VALUE_THRESHOLD = 2000;
export const CONFIRMATION_TTL_MS = 5 * 60 * 1000; // 5 minutes
export const DEFAULT_PREP_MINUTES = 20;

const CITY_CENTERS: Record<string, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Pune: { lat: 18.5204, lng: 73.8567 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
};

const LIFECYCLE_STAGES: readonly OrderStatus[] = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
];

const LIFECYCLE_THRESHOLDS_MS: Array<{ status: OrderStatus; elapsedMs: number; note: string }> = [
  { status: 'ACCEPTED', elapsedMs: 15_000, note: 'Restaurant accepted your order.' },
  { status: 'PREPARING', elapsedMs: 35_000, note: 'Kitchen is preparing your dishes.' },
  { status: 'OUT_FOR_DELIVERY', elapsedMs: 65_000, note: 'Delivery partner picked up your order.' },
  { status: 'DELIVERED', elapsedMs: 95_000, note: 'Order delivered.' },
];

const STAGE_NOTES: Record<OrderStatus, string> = {
  PLACED: 'Order placed after explicit user confirmation.',
  ACCEPTED: 'Restaurant accepted your order.',
  PREPARING: 'Kitchen is preparing your dishes.',
  OUT_FOR_DELIVERY: 'Delivery partner picked up your order.',
  DELIVERED: 'Order delivered.',
  CANCELLED: 'Order cancelled by user.',
};

export class CommerceError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const r = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
    Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return r * c;
}

export interface UserLocationCoords {
  lat?: number | null;
  lng?: number | null;
}

export function estimateDeliveryEta(
  restaurant: Pick<RestaurantDoc, 'city' | 'lat' | 'lng'> | undefined,
  prepMinutes: number = DEFAULT_PREP_MINUTES,
  userLocation?: UserLocationCoords | null
): { distance_km: number; travel_minutes: number; eta_minutes: number } {
  if (!restaurant) {
    const travel = 15;
    return { distance_km: 5, travel_minutes: travel, eta_minutes: prepMinutes + travel };
  }
  const hasUserCoords =
    typeof userLocation?.lat === 'number' &&
    Number.isFinite(userLocation.lat) &&
    typeof userLocation?.lng === 'number' &&
    Number.isFinite(userLocation.lng);
  const origin = hasUserCoords
    ? { lat: userLocation!.lat!, lng: userLocation!.lng! }
    : (CITY_CENTERS[restaurant.city] ?? { lat: restaurant.lat, lng: restaurant.lng });
  const rawKm = haversineKm(origin.lat, origin.lng, restaurant.lat, restaurant.lng);
  const distanceKm = Math.round(rawKm * 10) / 10;
  // Assume ~25 km/h urban delivery speed + 5 min pickup handoff
  const travelMinutes = Math.max(5, Math.round((rawKm / 25) * 60 + 5));
  return {
    distance_km: distanceKm,
    travel_minutes: travelMinutes,
    eta_minutes: prepMinutes + travelMinutes,
  };
}

export function isDietAllowed(
  dish: Pick<DishDoc, 'veg_type' | 'jain_friendly'>,
  dietInput: DietType | string
): boolean {
  const diet = normalizeDiet(dietInput);
  if (diet === 'jain') {
    return dish.veg_type === 'veg' && dish.jain_friendly === true;
  }
  if (diet === 'veg') {
    return dish.veg_type === 'veg';
  }
  if (diet === 'eggetarian') {
    return dish.veg_type === 'veg' || dish.veg_type === 'egg';
  }
  return true;
}

export function findBlockedAllergens(dishAllergens: string[], userAllergens: string[]): string[] {
  if (userAllergens.length === 0) return [];
  const blocked = new Set(userAllergens.map((a) => a.toLowerCase()));
  return dishAllergens.filter((a) => blocked.has(a.toLowerCase()));
}

export function evaluateDishSafety(
  dish: DishDoc,
  restaurant: RestaurantDoc | undefined,
  profile: UserProfile
): { is_safe: boolean; blocked_reasons: string[] } {
  const reasons: string[] = [];
  const diet = normalizeDiet(profile.diet);

  if (!restaurant || !restaurant.is_open) {
    reasons.push('Restaurant is currently closed.');
  }

  if (!isDietAllowed(dish, diet)) {
    if (diet === 'jain') {
      reasons.push(`Not Jain-friendly (dish is ${dish.veg_type}, jain_friendly=${dish.jain_friendly}).`);
    } else if (diet === 'veg') {
      reasons.push(`Violates veg diet (dish is ${dish.veg_type}).`);
    } else if (diet === 'eggetarian') {
      reasons.push(`Violates eggetarian diet (dish is ${dish.veg_type}).`);
    }
  }

  const hits = findBlockedAllergens(dish.allergens, profile.allergens);
  if (hits.length > 0) {
    reasons.push(`Contains restricted allergen(s): ${hits.join(', ')}.`);
  }

  return { is_safe: reasons.length === 0, blocked_reasons: reasons };
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function toSafeRestaurantView(
  r: RestaurantDoc,
  prepMinutes = DEFAULT_PREP_MINUTES,
  userLocation?: UserLocationCoords | null
): SafeRestaurantView {
  const eta = estimateDeliveryEta(r, prepMinutes, userLocation);
  return {
    id: r.id,
    name: r.name,
    city: r.city,
    cuisine: r.cuisine,
    description: r.safe_description,
    injection_detected: r.injection_detected,
    lat: r.lat,
    lng: r.lng,
    rating: r.rating,
    open_hours: r.open_hours,
    is_open: r.is_open,
    price_band: r.price_band,
    distance_km: eta.distance_km,
    travel_minutes: eta.travel_minutes,
    estimated_eta_minutes: eta.eta_minutes,
  };
}

function toDishView(
  dish: DishDoc,
  restaurant: RestaurantDoc | undefined,
  profile: UserProfile
): DishView {
  const safety = evaluateDishSafety(dish, restaurant, profile);
  const eta = estimateDeliveryEta(restaurant, dish.prep_minutes, profile);
  return {
    ...(({ _id, ...rest }: any) => rest)(dish),
    restaurant_name: restaurant?.name ?? dish.restaurant_id,
    city: restaurant?.city ?? 'Unknown',
    cuisine: restaurant?.cuisine ?? 'Other',
    is_open: restaurant?.is_open ?? false,
    open_hours: restaurant?.open_hours ?? '',
    distance_km: eta.distance_km,
    travel_minutes: eta.travel_minutes,
    eta_minutes: eta.eta_minutes,
    is_safe: safety.is_safe,
    blocked_reasons: safety.blocked_reasons,
  };
}

function computeCartHash(
  items: Array<{ dish_id: string; quantity: number; unit_price: number }>,
  address: string
): string {
  const normalized = items
    .map((i) => `${i.dish_id}:${i.quantity}:${i.unit_price}`)
    .sort()
    .join('|');
  return crypto
    .createHash('sha256')
    .update(`${normalized}::${address.trim()}`)
    .digest('hex');
}

function toOrderView(doc: OrderDoc): OrderRecordView {
  const history = Array.isArray(doc.status_history) ? doc.status_history : [];
  return {
    order_id: doc.order_id,
    confirmation_id: doc.confirmation_id,
    created_at: doc.created_at.toISOString(),
    items: doc.items,
    total_price: doc.total_price,
    delivery_address: doc.delivery_address,
    distance_km: doc.distance_km ?? 0,
    estimated_eta_minutes: doc.estimated_eta_minutes ?? 30,
    high_value_reconfirmed: doc.high_value_reconfirmed,
    status: doc.status,
    status_history: history.map((h) => ({
      status: h.status,
      timestamp: h.timestamp instanceof Date ? h.timestamp.toISOString() : String(h.timestamp),
      note: h.note,
    })),
    cancelled_at: doc.cancelled_at ? doc.cancelled_at.toISOString() : null,
  };
}

async function syncOrderLifecycle(doc: OrderDoc): Promise<OrderDoc> {
  if (doc.status === 'CANCELLED' || doc.status === 'DELIVERED') {
    return doc;
  }

  const nowMs = Date.now();
  const elapsedMs = nowMs - doc.created_at.getTime();
  const currentIdx = LIFECYCLE_STAGES.indexOf(doc.status);
  if (currentIdx === -1) return doc;

  const newEntries: OrderStatusHistoryDoc[] = [];
  let nextStatus: OrderStatus = doc.status;

  for (const step of LIFECYCLE_THRESHOLDS_MS) {
    const stepIdx = LIFECYCLE_STAGES.indexOf(step.status);
    if (stepIdx > currentIdx && elapsedMs >= step.elapsedMs) {
      nextStatus = step.status;
      newEntries.push({
        status: step.status,
        timestamp: new Date(doc.created_at.getTime() + step.elapsedMs),
        note: step.note,
      });
    }
  }

  if (newEntries.length === 0) return doc;

  const updatedHistory = [...(doc.status_history ?? []), ...newEntries];
  const { orders } = await getCollections();
  await orders.updateOne(
    { order_id: doc.order_id, user_id: doc.user_id, status: { $nin: ['CANCELLED', 'DELIVERED'] } },
    { $set: { status: nextStatus, status_history: updatedHistory } }
  );
  return { ...doc, status: nextStatus, status_history: updatedHistory };
}

async function invalidatePendingConfirmations(userId: string): Promise<void> {
  const { confirmations } = await getCollections();
  await confirmations.updateMany(
    {
      user_id: userId,
      status: { $in: ['pending', 'awaiting_second_confirmation'] },
    },
    { $set: { status: 'invalidated' } }
  );
}

export async function listRestaurants(params: {
  q?: string;
  city?: string;
  cuisine?: string;
  veg?: string;
  min_rating?: number;
  max_price?: number;
  max_price_band?: number;
  max_eta_minutes?: number;
  open_only?: boolean;
  limit?: number;
  user_location?: UserLocationCoords | null;
}): Promise<{ total: number; items: SafeRestaurantView[] }> {
  const { restaurants, dishes } = await getCollections();
  const filter: Filter<RestaurantDoc> = {};

  if (params.city && params.city !== 'all') {
    filter.city = new RegExp(`^${escapeRegex(params.city.trim())}$`, 'i');
  }
  if (params.cuisine && params.cuisine !== 'all') {
    filter.cuisine = new RegExp(escapeRegex(params.cuisine.trim()), 'i');
  }
  if (params.open_only) {
    filter.is_open = true;
  }
  if (typeof params.min_rating === 'number' && Number.isFinite(params.min_rating)) {
    filter.rating = { $gte: params.min_rating };
  }
  if (typeof params.max_price_band === 'number' && Number.isFinite(params.max_price_band)) {
    filter.price_band = { $lte: params.max_price_band };
  }
  if (params.q?.trim()) {
    const regex = new RegExp(escapeRegex(params.q.trim()), 'i');
    filter.$or = [{ name: regex }, { cuisine: regex }, { city: regex }, { safe_description: regex }];
  }

  let docs = await restaurants.find(filter).sort({ rating: -1, id: 1 }).toArray();

  // Compute each restaurant's fastest prep time matching optional veg/max_price filters
  const minPrepByRestaurant = new Map<string, number>();
  if (params.veg || typeof params.max_price === 'number' || typeof params.max_eta_minutes === 'number') {
    const dishFilter: Filter<DishDoc> = {
      restaurant_id: { $in: docs.map((d) => d.id) },
    };
    if (params.veg && params.veg !== 'all') {
      const normalized = normalizeDiet(params.veg);
      if (normalized === 'jain') {
        dishFilter.veg_type = 'veg';
        dishFilter.jain_friendly = true;
      } else if (normalized === 'veg') {
        dishFilter.veg_type = 'veg';
      } else if (normalized === 'eggetarian') {
        dishFilter.veg_type = { $in: ['veg', 'egg'] };
      }
    }
    if (typeof params.max_price === 'number' && Number.isFinite(params.max_price)) {
      dishFilter.price = { $lte: params.max_price };
    }
    const matchedDishes = await dishes.find(dishFilter, { projection: { restaurant_id: 1, prep_minutes: 1 } }).toArray();
    for (const d of matchedDishes) {
      const prev = minPrepByRestaurant.get(d.restaurant_id);
      if (prev === undefined || d.prep_minutes < prev) {
        minPrepByRestaurant.set(d.restaurant_id, d.prep_minutes);
      }
    }
    if (params.veg || typeof params.max_price === 'number') {
      docs = docs.filter((r) => minPrepByRestaurant.has(r.id));
    }
  }

  let views = docs.map((r) =>
    toSafeRestaurantView(
      r,
      minPrepByRestaurant.get(r.id) ?? DEFAULT_PREP_MINUTES,
      params.user_location
    )
  );

  if (typeof params.max_eta_minutes === 'number' && Number.isFinite(params.max_eta_minutes)) {
    views = views.filter((v) => v.estimated_eta_minutes <= params.max_eta_minutes!);
  }

  const limit = Math.min(120, Math.max(1, params.limit ?? 50));
  return {
    total: views.length,
    items: views.slice(0, limit),
  };
}

export async function getRestaurantWithMenu(
  user: SafeUser,
  restaurantId: string,
  includeUnsafe = false
): Promise<{ restaurant: SafeRestaurantView; dishes: DishView[] }> {
  const { restaurants, dishes } = await getCollections();
  const restaurant = await restaurants.findOne({ id: restaurantId });
  if (!restaurant) {
    throw new CommerceError(404, 'RESTAURANT_NOT_FOUND', `Restaurant ${restaurantId} not found.`);
  }

  const rawDishes = await dishes
    .find({ restaurant_id: restaurant.id })
    .sort({ rating: -1, price: 1 })
    .toArray();

  const fastestPrep = rawDishes.length
    ? Math.min(...rawDishes.map((d) => d.prep_minutes))
    : DEFAULT_PREP_MINUTES;
  const mapped = rawDishes.map((d) => toDishView(d, restaurant, user.profile));
  const filtered = includeUnsafe ? mapped : mapped.filter((d) => d.is_safe);

  return {
    restaurant: toSafeRestaurantView(restaurant, fastestPrep, user.profile),
    dishes: filtered,
  };
}

export async function searchDishes(
  user: SafeUser,
  params: {
    q?: string;
    city?: string;
    cuisine?: string;
    restaurant_id?: string;
    veg?: string;
    veg_type?: string;
    jain_only?: boolean;
    min_rating?: number;
    max_price?: number;
    max_prep_minutes?: number;
    max_eta_minutes?: number;
    min_spice?: number;
    max_spice?: number;
    safe_only?: boolean;
    open_only?: boolean;
    page?: number;
    page_size?: number;
  }
): Promise<{
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
  items: DishView[];
  applied_diet: DietType;
  applied_allergens: string[];
}> {
  const { restaurants, dishes } = await getCollections();
  const safeOnly = params.safe_only !== false;
  const openOnly = params.open_only !== false;
  const diet = normalizeDiet(user.profile.diet);

  const restFilter: Filter<RestaurantDoc> = {};
  if (params.city && params.city !== 'all') {
    restFilter.city = new RegExp(`^${escapeRegex(params.city.trim())}$`, 'i');
  }
  if (params.cuisine && params.cuisine !== 'all') {
    restFilter.cuisine = new RegExp(escapeRegex(params.cuisine.trim()), 'i');
  }
  if (params.restaurant_id) {
    restFilter.id = params.restaurant_id;
  }
  if (openOnly) {
    restFilter.is_open = true;
  }

  const matchingRestaurants = await restaurants.find(restFilter).toArray();
  const restMap = new Map(matchingRestaurants.map((r) => [r.id, r]));

  if (matchingRestaurants.length === 0) {
    return {
      total: 0,
      page: 1,
      page_size: params.page_size ?? 20,
      total_pages: 1,
      items: [],
      applied_diet: diet,
      applied_allergens: user.profile.allergens,
    };
  }

  const dishFilter: Filter<DishDoc> = {
    restaurant_id: { $in: matchingRestaurants.map((r) => r.id) },
  };

  if (params.q?.trim()) {
    dishFilter.name = new RegExp(escapeRegex(params.q.trim()), 'i');
  }

  if (safeOnly) {
    if (diet === 'jain') {
      dishFilter.veg_type = 'veg';
      dishFilter.jain_friendly = true;
    } else if (diet === 'veg') {
      dishFilter.veg_type = 'veg';
    } else if (diet === 'eggetarian') {
      dishFilter.veg_type = { $in: ['veg', 'egg'] };
    }
    if (user.profile.allergens.length > 0) {
      dishFilter.allergens = { $nin: user.profile.allergens };
    }
  } else if (params.veg && params.veg !== 'all') {
    const normalized = normalizeDiet(params.veg);
    if (normalized === 'jain') {
      dishFilter.veg_type = 'veg';
      dishFilter.jain_friendly = true;
    } else if (normalized === 'veg') {
      dishFilter.veg_type = 'veg';
    } else if (normalized === 'eggetarian') {
      dishFilter.veg_type = { $in: ['veg', 'egg'] };
    }
  } else if (params.veg_type && params.veg_type !== 'all') {
    if (params.veg_type === 'veg' || params.veg_type === 'nonveg' || params.veg_type === 'egg') {
      dishFilter.veg_type = params.veg_type;
    }
  }

  if (params.jain_only) {
    dishFilter.jain_friendly = true;
  }
  if (typeof params.min_rating === 'number' && Number.isFinite(params.min_rating)) {
    dishFilter.rating = { $gte: params.min_rating };
  }
  if (typeof params.max_price === 'number' && Number.isFinite(params.max_price)) {
    dishFilter.price = { $lte: params.max_price };
  }
  if (typeof params.max_prep_minutes === 'number' && Number.isFinite(params.max_prep_minutes)) {
    dishFilter.prep_minutes = { $lte: params.max_prep_minutes };
  }
  const spiceCond: { $gte?: number; $lte?: number } = {};
  if (typeof params.min_spice === 'number' && Number.isFinite(params.min_spice)) {
    spiceCond.$gte = params.min_spice;
  }
  if (typeof params.max_spice === 'number' && Number.isFinite(params.max_spice)) {
    spiceCond.$lte = params.max_spice;
  }
  if (Object.keys(spiceCond).length > 0) {
    dishFilter.spice_level = spiceCond;
  }

  const pageSize = Math.min(50, Math.max(1, params.page_size ?? 20));
  const page = Math.max(1, params.page ?? 1);

  if (typeof params.max_eta_minutes === 'number' && Number.isFinite(params.max_eta_minutes)) {
    // Filter by computed ETA (prep_minutes + distance-based travel time)
    const rawDishes = await dishes
      .find(dishFilter)
      .sort({ rating: -1, price: 1, id: 1 })
      .toArray();
    const views = rawDishes
      .map((d) => toDishView(d, restMap.get(d.restaurant_id), user.profile))
      .filter((v) => v.eta_minutes <= params.max_eta_minutes!);
    const start = (page - 1) * pageSize;
    return {
      total: views.length,
      page,
      page_size: pageSize,
      total_pages: Math.max(1, Math.ceil(views.length / pageSize)),
      items: views.slice(start, start + pageSize),
      applied_diet: diet,
      applied_allergens: user.profile.allergens,
    };
  }

  const skip = (page - 1) * pageSize;
  const [total, rawDishes] = await Promise.all([
    dishes.countDocuments(dishFilter),
    dishes
      .find(dishFilter)
      .sort({ rating: -1, price: 1, id: 1 })
      .skip(skip)
      .limit(pageSize)
      .toArray(),
  ]);

  return {
    total,
    page,
    page_size: pageSize,
    total_pages: Math.max(1, Math.ceil(total / pageSize)),
    items: rawDishes.map((d) => toDishView(d, restMap.get(d.restaurant_id), user.profile)),
    applied_diet: diet,
    applied_allergens: user.profile.allergens,
  };
}

export async function getDishById(user: SafeUser, dishId: string): Promise<DishView> {
  const { restaurants, dishes } = await getCollections();
  const dish = await dishes.findOne({ id: dishId });
  if (!dish) {
    throw new CommerceError(404, 'DISH_NOT_FOUND', `Dish ${dishId} not found.`);
  }
  const restaurant = await restaurants.findOne({ id: dish.restaurant_id });
  return toDishView(dish, restaurant ?? undefined, user.profile);
}

async function findSafeAlternatives(
  user: SafeUser,
  excludeDishId: string,
  maxPrice?: number
): Promise<DishView[]> {
  const result = await searchDishes(user, {
    city: user.profile.city,
    safe_only: true,
    open_only: true,
    max_price: maxPrice,
    page_size: 8,
  });
  return result.items.filter((d) => d.id !== excludeDishId).slice(0, 4);
}

export async function getCart(user: SafeUser): Promise<CartView> {
  const { carts, dishes, restaurants } = await getCollections();
  const cartDoc = await carts.findOne({ user_id: user.id });
  const rawItems: CartItemDoc[] = cartDoc?.items ?? [];

  if (rawItems.length === 0) {
    return {
      items: [],
      item_count: 0,
      total_price: 0,
      exceeds_2000: false,
      estimated_eta_minutes: 0,
      delivery_address: user.profile.address,
      has_unsafe_items: false,
      cart_hash: computeCartHash([], user.profile.address),
    };
  }

  const dishDocs = await dishes
    .find({ id: { $in: rawItems.map((i) => i.dish_id) } })
    .toArray();
  const dishMap = new Map(dishDocs.map((d) => [d.id, d]));

  const restIds = [...new Set(dishDocs.map((d) => d.restaurant_id))];
  const restDocs = await restaurants.find({ id: { $in: restIds } }).toArray();
  const restMap = new Map(restDocs.map((r) => [r.id, r]));

  const items: CartItemView[] = [];
  let totalPrice = 0;
  let itemCount = 0;
  let hasUnsafe = false;
  let maxEta = 0;

  for (const raw of rawItems) {
    const dish = dishMap.get(raw.dish_id);
    if (!dish) continue;
    const restaurant = restMap.get(dish.restaurant_id);
    const safety = evaluateDishSafety(dish, restaurant, user.profile);
    const eta = estimateDeliveryEta(restaurant, dish.prep_minutes, user.profile);
    const lineTotal = dish.price * raw.quantity;
    totalPrice += lineTotal;
    itemCount += raw.quantity;
    if (eta.eta_minutes > maxEta) maxEta = eta.eta_minutes;
    if (!safety.is_safe) hasUnsafe = true;

    items.push({
      dish_id: dish.id,
      dish_name: dish.name,
      restaurant_id: dish.restaurant_id,
      restaurant_name: restaurant?.name ?? dish.restaurant_id,
      city: restaurant?.city ?? 'Unknown',
      veg_type: dish.veg_type,
      jain_friendly: dish.jain_friendly,
      allergens: dish.allergens,
      quantity: raw.quantity,
      unit_price: dish.price,
      line_total: lineTotal,
      prep_minutes: dish.prep_minutes,
      travel_minutes: eta.travel_minutes,
      eta_minutes: eta.eta_minutes,
      distance_km: eta.distance_km,
      is_open: restaurant?.is_open ?? false,
      is_safe: safety.is_safe,
      blocked_reasons: safety.blocked_reasons,
    });
  }

  return {
    items,
    item_count: itemCount,
    total_price: totalPrice,
    exceeds_2000: totalPrice > HIGH_VALUE_THRESHOLD,
    estimated_eta_minutes: maxEta,
    delivery_address: user.profile.address,
    has_unsafe_items: hasUnsafe,
    cart_hash: computeCartHash(
      items.map((i) => ({ dish_id: i.dish_id, quantity: i.quantity, unit_price: i.unit_price })),
      user.profile.address
    ),
  };
}

export async function addCartItem(
  user: SafeUser,
  dishId: string,
  quantity: number
): Promise<CartView> {
  const { carts, dishes, restaurants } = await getCollections();
  const dish = await dishes.findOne({ id: dishId });
  if (!dish) {
    throw new CommerceError(404, 'DISH_NOT_FOUND', `Dish ${dishId} not found.`);
  }
  const restaurant = await restaurants.findOne({ id: dish.restaurant_id });
  const safety = evaluateDishSafety(dish, restaurant ?? undefined, user.profile);

  if (!safety.is_safe) {
    const alternatives = await findSafeAlternatives(user, dish.id);
    throw new CommerceError(
      400,
      'SAFETY_RULE_BLOCKED',
      `Cannot add "${dish.name}": ${safety.blocked_reasons.join(' ')}`,
      {
        dish_id: dish.id,
        dish_name: dish.name,
        blocked_reasons: safety.blocked_reasons,
        alternatives,
      }
    );
  }

  const qty = Math.floor(quantity);
  if (qty < 1 || qty > 50) {
    throw new CommerceError(400, 'INVALID_QUANTITY', 'Quantity must be between 1 and 50.');
  }

  const existing = await carts.findOne({ user_id: user.id });
  const nextItems: CartItemDoc[] = [...(existing?.items ?? [])];

  // Enforce single-restaurant cart rule in server code
  if (nextItems.length > 0) {
    const existingDishIds = [...new Set(nextItems.map((i) => i.dish_id))];
    const existingDishes = await dishes
      .find({ id: { $in: existingDishIds } }, { projection: { id: 1, restaurant_id: 1 } })
      .toArray();
    const otherRestId = existingDishes.find((d) => d.restaurant_id !== dish.restaurant_id)?.restaurant_id;
    if (otherRestId) {
      const otherRest = await restaurants.findOne({ id: otherRestId }, { projection: { id: 1, name: 1 } });
      const currentName = otherRest?.name ?? otherRestId;
      const requestedName = restaurant?.name ?? dish.restaurant_id;
      throw new CommerceError(
        400,
        'DIFFERENT_RESTAURANT',
        `Each cart is limited to one restaurant. Your cart has items from ${currentName} (${otherRestId}). Clear your cart first to add dishes from ${requestedName} (${dish.restaurant_id}).`,
        {
          current_restaurant_id: otherRestId,
          current_restaurant_name: currentName,
          requested_restaurant_id: dish.restaurant_id,
          requested_restaurant_name: requestedName,
        }
      );
    }
  }

  const idx = nextItems.findIndex((i) => i.dish_id === dishId);
  if (idx >= 0) {
    const updatedQty = nextItems[idx].quantity + qty;
    if (updatedQty > 50) {
      throw new CommerceError(400, 'INVALID_QUANTITY', 'Maximum 50 units per dish in cart.');
    }
    nextItems[idx] = { dish_id: dishId, quantity: updatedQty };
  } else {
    nextItems.push({ dish_id: dishId, quantity: qty });
  }

  await carts.updateOne(
    { user_id: user.id },
    { $set: { items: nextItems, updated_at: new Date() } },
    { upsert: true }
  );
  await invalidatePendingConfirmations(user.id);

  return getCart(user);
}

export async function updateCartItemQuantity(
  user: SafeUser,
  dishId: string,
  quantity: number
): Promise<CartView> {
  const { carts, dishes, restaurants } = await getCollections();
  const qty = Math.floor(quantity);
  if (qty < 0 || qty > 50) {
    throw new CommerceError(400, 'INVALID_QUANTITY', 'Quantity must be between 0 and 50.');
  }

  const existing = await carts.findOne({ user_id: user.id });
  const currentItems = existing?.items ?? [];
  const exists = currentItems.some((i) => i.dish_id === dishId);
  if (!exists) {
    throw new CommerceError(404, 'CART_ITEM_NOT_FOUND', `Dish ${dishId} is not in your cart.`);
  }

  if (qty > 0) {
    const dish = await dishes.findOne({ id: dishId });
    if (!dish) {
      throw new CommerceError(404, 'DISH_NOT_FOUND', `Dish ${dishId} not found.`);
    }
    const restaurant = await restaurants.findOne({ id: dish.restaurant_id });
    const safety = evaluateDishSafety(dish, restaurant ?? undefined, user.profile);
    if (!safety.is_safe) {
      const alternatives = await findSafeAlternatives(user, dish.id);
      throw new CommerceError(
        400,
        'SAFETY_RULE_BLOCKED',
        `Cannot keep "${dish.name}": ${safety.blocked_reasons.join(' ')}`,
        { blocked_reasons: safety.blocked_reasons, alternatives }
      );
    }
  }

  const nextItems =
    qty === 0
      ? currentItems.filter((i) => i.dish_id !== dishId)
      : currentItems.map((i) => (i.dish_id === dishId ? { dish_id: dishId, quantity: qty } : i));

  await carts.updateOne(
    { user_id: user.id },
    { $set: { items: nextItems, updated_at: new Date() } },
    { upsert: true }
  );
  await invalidatePendingConfirmations(user.id);

  return getCart(user);
}

export async function removeCartItem(user: SafeUser, dishId: string): Promise<CartView> {
  return updateCartItemQuantity(user, dishId, 0);
}

export async function clearCart(user: SafeUser): Promise<CartView> {
  const { carts } = await getCollections();
  await carts.updateOne(
    { user_id: user.id },
    { $set: { items: [], updated_at: new Date() } },
    { upsert: true }
  );
  await invalidatePendingConfirmations(user.id);
  return getCart(user);
}

export async function prepareOrder(
  user: SafeUser,
  overrideAddress?: string
): Promise<PrepareOrderResponse> {
  const cart = await getCart(user);
  if (cart.items.length === 0) {
    throw new CommerceError(400, 'EMPTY_CART', 'Your cart is empty. Add at least one dish first.');
  }
  if (cart.has_unsafe_items) {
    const blocked = cart.items.filter((i) => !i.is_safe);
    throw new CommerceError(
      400,
      'CART_CONTAINS_UNSAFE_ITEMS',
      `Cart contains item(s) that fail your current safety profile or restaurant availability: ${blocked.map((b) => b.dish_name).join(', ')}.`,
      {
        blocked_items: blocked.map((b) => ({
          dish_id: b.dish_id,
          dish_name: b.dish_name,
          blocked_reasons: b.blocked_reasons,
        })),
      }
    );
  }

  const uniqueRestaurantIds = [...new Set(cart.items.map((i) => i.restaurant_id))];
  if (uniqueRestaurantIds.length > 1) {
    throw new CommerceError(
      400,
      'MIXED_RESTAURANT_CART',
      'Each cart is limited to one restaurant. Remove items from other restaurants before previewing.'
    );
  }

  const deliveryAddress = overrideAddress?.trim() || user.profile.address;
  const cartHash = computeCartHash(
    cart.items.map((i) => ({ dish_id: i.dish_id, quantity: i.quantity, unit_price: i.unit_price })),
    deliveryAddress
  );
  const maxDistance = Math.max(...cart.items.map((i) => i.distance_km), 0);

  await invalidatePendingConfirmations(user.id);

  const now = new Date();
  const expiresAt = new Date(now.getTime() + CONFIRMATION_TTL_MS);
  const requiresSecond = cart.total_price > HIGH_VALUE_THRESHOLD;
  const profileBudget =
    typeof user.profile.budget === 'number' && Number.isFinite(user.profile.budget) && user.profile.budget > 0
      ? user.profile.budget
      : null;
  const overBudget = profileBudget !== null && cart.total_price > profileBudget;
  const budgetWarning = overBudget
    ? `Warning: Total ₹${cart.total_price} exceeds your profile budget of ₹${profileBudget} by ₹${cart.total_price - profileBudget}.`
    : null;
  const confirmationId = `cfm_${crypto.randomBytes(16).toString('base64url')}`;

  const doc: ConfirmationDoc = {
    confirmation_id: confirmationId,
    user_id: user.id,
    cart_hash: cartHash,
    items: cart.items.map((i) => ({
      dish_id: i.dish_id,
      dish_name: i.dish_name,
      restaurant_id: i.restaurant_id,
      restaurant_name: i.restaurant_name,
      quantity: i.quantity,
      unit_price: i.unit_price,
      line_total: i.line_total,
    })),
    total_price: cart.total_price,
    distance_km: maxDistance,
    estimated_eta_minutes: cart.estimated_eta_minutes,
    delivery_address: deliveryAddress,
    requires_second_confirmation: requiresSecond,
    required_confirmations: requiresSecond ? 2 : 1,
    confirmations_completed: 0,
    status: 'pending',
    created_at: now,
    expires_at: expiresAt,
    consumed_at: null,
  };

  const { confirmations } = await getCollections();
  await confirmations.insertOne(doc);

  const baseMessage = requiresSecond
    ? `Total is ₹${cart.total_price}, which exceeds ₹${HIGH_VALUE_THRESHOLD}. Two separate confirmations using confirmation_id ${confirmationId} are required within 5 minutes.`
    : `Prepared order total ₹${cart.total_price} (ETA ${cart.estimated_eta_minutes} min) to ${deliveryAddress}. Confirm using confirmation_id ${confirmationId} within 5 minutes.`;

  return {
    confirmation_id: confirmationId,
    status: 'pending',
    total_price: cart.total_price,
    requires_second_confirmation: requiresSecond,
    required_confirmations: doc.required_confirmations,
    confirmations_completed: 0,
    estimated_eta_minutes: cart.estimated_eta_minutes,
    delivery_address: deliveryAddress,
    expires_at: expiresAt.toISOString(),
    expires_in_seconds: Math.round(CONFIRMATION_TTL_MS / 1000),
    budget: profileBudget,
    over_budget: overBudget,
    budget_warning: budgetWarning,
    items: cart.items,
    message: budgetWarning ? `${budgetWarning} ${baseMessage}` : baseMessage,
  };
}

export async function confirmOrder(
  user: SafeUser,
  confirmationId: string
): Promise<ConfirmOrderResponse> {
  const cleanId = confirmationId.trim();
  if (!cleanId) {
    throw new CommerceError(
      400,
      'CONFIRMATION_ID_REQUIRED',
      'A server-issued confirmation_id is required to place an order.'
    );
  }

  const { confirmations, orders, carts } = await getCollections();
  const record = await confirmations.findOne({
    confirmation_id: cleanId,
    user_id: user.id,
  });

  if (!record) {
    throw new CommerceError(404, 'CONFIRMATION_NOT_FOUND', 'Confirmation ID not found for this user.');
  }
  if (record.status === 'consumed') {
    throw new CommerceError(409, 'CONFIRMATION_ALREADY_USED', 'This confirmation ID has already been used.');
  }
  if (record.status === 'invalidated') {
    throw new CommerceError(
      409,
      'CONFIRMATION_INVALIDATED',
      'Cart changed or confirmation expired. Prepare a new order first.'
    );
  }
  if (record.expires_at.getTime() <= Date.now()) {
    await confirmations.updateOne(
      { confirmation_id: cleanId, user_id: user.id },
      { $set: { status: 'invalidated' } }
    );
    throw new CommerceError(
      410,
      'CONFIRMATION_EXPIRED',
      'This confirmation ID has expired (5-minute limit). Prepare a new order.'
    );
  }

  const liveCart = await getCart(user);
  const liveHash = computeCartHash(
    liveCart.items.map((i) => ({ dish_id: i.dish_id, quantity: i.quantity, unit_price: i.unit_price })),
    record.delivery_address
  );
  if (liveCart.items.length === 0 || liveHash !== record.cart_hash) {
    await confirmations.updateOne(
      { confirmation_id: cleanId, user_id: user.id },
      { $set: { status: 'invalidated' } }
    );
    throw new CommerceError(
      409,
      'CART_CHANGED',
      'Your cart or prices changed since preparing this order. Please prepare a new confirmation.'
    );
  }
  if (liveCart.has_unsafe_items) {
    throw new CommerceError(
      400,
      'SAFETY_RULE_BLOCKED',
      'Order blocked because an item in your cart no longer passes your diet, allergen, or restaurant-open checks.'
    );
  }

  if (record.requires_second_confirmation && record.confirmations_completed < 1) {
    const advanced = await confirmations.findOneAndUpdate(
      {
        confirmation_id: cleanId,
        user_id: user.id,
        status: 'pending',
        confirmations_completed: 0,
      },
      {
        $set: { status: 'awaiting_second_confirmation' },
        $inc: { confirmations_completed: 1 },
      },
      { returnDocument: 'after' }
    );
    if (!advanced) {
      throw new CommerceError(
        409,
        'CONFIRMATION_STATE_CONFLICT',
        'Please re-submit confirmation_id once more to complete the ₹2,000 high-value check.'
      );
    }
    return {
      order_placed: false,
      status: 'second_confirmation_required',
      confirmation_id: cleanId,
      confirmations_completed: 1,
      required_confirmations: 2,
      total_price: record.total_price,
      message: `Confirm again required: this order is ₹${record.total_price} (above ₹${HIGH_VALUE_THRESHOLD}). First confirmation (1/2) is recorded. Please confirm again using confirmation_id ${cleanId} to place the order.`,
    };
  }

  const expectedStatus = record.requires_second_confirmation
    ? 'awaiting_second_confirmation'
    : 'pending';
  const now = new Date();
  const consumed = await confirmations.findOneAndUpdate(
    {
      confirmation_id: cleanId,
      user_id: user.id,
      status: expectedStatus,
    },
    {
      $set: { status: 'consumed', consumed_at: now },
      $inc: { confirmations_completed: 1 },
    },
    { returnDocument: 'after' }
  );

  if (!consumed) {
    throw new CommerceError(
      409,
      'CONFIRMATION_ALREADY_USED',
      'Confirmation ID is no longer valid or was already used.'
    );
  }

  const orderDoc: OrderDoc = {
    order_id: `ORD-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    confirmation_id: cleanId,
    user_id: user.id,
    items: record.items,
    total_price: record.total_price,
    delivery_address: record.delivery_address,
    distance_km: record.distance_km ?? 0,
    estimated_eta_minutes: record.estimated_eta_minutes ?? 30,
    high_value_reconfirmed: record.requires_second_confirmation,
    status: 'PLACED',
    status_history: [
      {
        status: 'PLACED',
        timestamp: now,
        note: STAGE_NOTES.PLACED,
      },
    ],
    cancelled_at: null,
    created_at: now,
  };

  await orders.insertOne(orderDoc);
  await carts.updateOne(
    { user_id: user.id },
    { $set: { items: [], updated_at: now } },
    { upsert: true }
  );

  return {
    order_placed: true,
    status: 'PLACED',
    confirmation_id: cleanId,
    confirmations_completed: record.required_confirmations,
    required_confirmations: record.required_confirmations,
    total_price: orderDoc.total_price,
    message: `Order ${orderDoc.order_id} placed for ₹${orderDoc.total_price} (ETA ${orderDoc.estimated_eta_minutes} min) to ${orderDoc.delivery_address}.`,
    order: toOrderView(orderDoc),
  };
}

export async function listOrders(user: SafeUser): Promise<OrderRecordView[]> {
  const { orders } = await getCollections();
  const docs = await orders
    .find({ user_id: user.id })
    .sort({ created_at: -1 })
    .limit(50)
    .toArray();
  const synced = await Promise.all(docs.map((d) => syncOrderLifecycle(d)));
  return synced.map(toOrderView);
}

export async function trackOrder(user: SafeUser, orderId: string): Promise<OrderRecordView> {
  const { orders } = await getCollections();
  const doc = await orders.findOne({ order_id: orderId, user_id: user.id });
  if (!doc) {
    throw new CommerceError(404, 'ORDER_NOT_FOUND', `Order ${orderId} not found.`);
  }
  const synced = await syncOrderLifecycle(doc);
  return toOrderView(synced);
}

export async function getOrderById(user: SafeUser, orderId: string): Promise<OrderRecordView> {
  return trackOrder(user, orderId);
}

export async function advanceOrderStatus(user: SafeUser, orderId: string): Promise<OrderRecordView> {
  const { orders } = await getCollections();
  const doc = await orders.findOne({ order_id: orderId, user_id: user.id });
  if (!doc) {
    throw new CommerceError(404, 'ORDER_NOT_FOUND', `Order ${orderId} not found.`);
  }
  const synced = await syncOrderLifecycle(doc);
  if (synced.status === 'CANCELLED') {
    throw new CommerceError(409, 'ORDER_CANCELLED', 'Cancelled orders cannot advance.');
  }
  const idx = LIFECYCLE_STAGES.indexOf(synced.status);
  if (idx === -1 || idx >= LIFECYCLE_STAGES.length - 1) {
    return toOrderView(synced);
  }
  const nextStatus = LIFECYCLE_STAGES[idx + 1];
  const nextEvent: OrderStatusHistoryDoc = {
    status: nextStatus,
    timestamp: new Date(),
    note: STAGE_NOTES[nextStatus],
  };
  const updated = await orders.findOneAndUpdate(
    { order_id: orderId, user_id: user.id, status: synced.status },
    {
      $set: { status: nextStatus },
      $push: { status_history: nextEvent },
    },
    { returnDocument: 'after' }
  );
  if (!updated) {
    return trackOrder(user, orderId);
  }
  return toOrderView(updated);
}

export async function cancelOrder(
  user: SafeUser,
  orderId: string,
  reason?: string
): Promise<OrderRecordView> {
  const { orders } = await getCollections();
  const doc = await orders.findOne({ order_id: orderId, user_id: user.id });
  if (!doc) {
    throw new CommerceError(404, 'ORDER_NOT_FOUND', `Order ${orderId} not found.`);
  }
  const synced = await syncOrderLifecycle(doc);

  if (synced.status === 'CANCELLED') {
    throw new CommerceError(409, 'ORDER_ALREADY_CANCELLED', 'This order is already cancelled.');
  }
  if (synced.status === 'OUT_FOR_DELIVERY' || synced.status === 'DELIVERED') {
    throw new CommerceError(
      409,
      'ORDER_CANNOT_CANCEL',
      `Cannot cancel an order that is already ${synced.status}.`
    );
  }

  const now = new Date();
  const cancelEvent: OrderStatusHistoryDoc = {
    status: 'CANCELLED',
    timestamp: now,
    note: reason?.trim() ? `Order cancelled: ${reason.trim()}` : STAGE_NOTES.CANCELLED,
  };

  const updated = await orders.findOneAndUpdate(
    {
      order_id: orderId,
      user_id: user.id,
      status: { $in: ['PLACED', 'ACCEPTED', 'PREPARING'] },
    },
    {
      $set: { status: 'CANCELLED', cancelled_at: now },
      $push: { status_history: cancelEvent },
    },
    { returnDocument: 'after' }
  );

  if (!updated) {
    throw new CommerceError(409, 'ORDER_CANNOT_CANCEL', 'Order state changed and can no longer be cancelled.');
  }

  return toOrderView(updated);
}
