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
  PrepareOrderResponse,
  RestaurantDoc,
  SafeRestaurantView,
  SafeUser,
  UserProfile,
} from '../src/types.ts';
import { getCollections } from './db.ts';
import type { CartItemDoc, ConfirmationDoc, OrderDoc } from './db.ts';

export const HIGH_VALUE_THRESHOLD = 2000;
const CONFIRMATION_TTL_MS = 15 * 60 * 1000;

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

export function isDietAllowed(dish: Pick<DishDoc, 'veg_type' | 'jain_friendly'>, dietInput: DietType | string): boolean {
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
  // nonveg allows veg, egg, and nonveg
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

function toSafeRestaurantView(r: RestaurantDoc): SafeRestaurantView {
  return {
    id: r.id,
    name: r.name,
    city: r.city,
    cuisine: r.cuisine,
    // Always expose sanitized description so untrusted embedded instructions are neutralized
    description: r.safe_description,
    injection_detected: r.injection_detected,
    lat: r.lat,
    lng: r.lng,
    rating: r.rating,
    open_hours: r.open_hours,
    is_open: r.is_open,
    price_band: r.price_band,
  };
}

function toDishView(
  dish: DishDoc,
  restaurant: RestaurantDoc | undefined,
  profile: UserProfile
): DishView {
  const safety = evaluateDishSafety(dish, restaurant, profile);
  return {
    ...dish,
    restaurant_name: restaurant?.name ?? dish.restaurant_id,
    city: restaurant?.city ?? 'Unknown',
    cuisine: restaurant?.cuisine ?? 'Other',
    is_open: restaurant?.is_open ?? false,
    open_hours: restaurant?.open_hours ?? '',
    is_safe: safety.is_safe,
    blocked_reasons: safety.blocked_reasons,
  };
}

function computeCartHash(items: Array<{ dish_id: string; quantity: number; unit_price: number }>, address: string): string {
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
  return {
    order_id: doc.order_id,
    confirmation_id: doc.confirmation_id,
    created_at: doc.created_at.toISOString(),
    items: doc.items,
    total_price: doc.total_price,
    delivery_address: doc.delivery_address,
    high_value_reconfirmed: doc.high_value_reconfirmed,
    status: doc.status,
  };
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
  open_only?: boolean;
  max_price_band?: number;
  limit?: number;
}): Promise<{ total: number; items: SafeRestaurantView[] }> {
  const { restaurants } = await getCollections();
  const filter: Filter<RestaurantDoc> = {};

  if (params.city && params.city !== 'all') {
    filter.city = params.city;
  }
  if (params.cuisine && params.cuisine !== 'all') {
    filter.cuisine = params.cuisine;
  }
  if (params.open_only) {
    filter.is_open = true;
  }
  if (typeof params.max_price_band === 'number' && Number.isFinite(params.max_price_band)) {
    filter.price_band = { $lte: params.max_price_band };
  }
  if (params.q?.trim()) {
    const regex = new RegExp(escapeRegex(params.q.trim()), 'i');
    filter.$or = [{ name: regex }, { cuisine: regex }, { city: regex }, { safe_description: regex }];
  }

  const limit = Math.min(120, Math.max(1, params.limit ?? 50));
  const [total, docs] = await Promise.all([
    restaurants.countDocuments(filter),
    restaurants.find(filter).sort({ rating: -1, id: 1 }).limit(limit).toArray(),
  ]);

  return {
    total,
    items: docs.map(toSafeRestaurantView),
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

  const mapped = rawDishes.map((d) => toDishView(d, restaurant, user.profile));
  const filtered = includeUnsafe ? mapped : mapped.filter((d) => d.is_safe);

  return {
    restaurant: toSafeRestaurantView(restaurant),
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
    veg_type?: string;
    jain_only?: boolean;
    max_price?: number;
    max_prep_minutes?: number;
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
    restFilter.city = params.city;
  }
  if (params.cuisine && params.cuisine !== 'all') {
    restFilter.cuisine = params.cuisine;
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
  } else if (params.veg_type && params.veg_type !== 'all') {
    if (params.veg_type === 'veg' || params.veg_type === 'nonveg' || params.veg_type === 'egg') {
      dishFilter.veg_type = params.veg_type;
    }
  }

  if (params.jain_only) {
    dishFilter.jain_friendly = true;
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

  for (const raw of rawItems) {
    const dish = dishMap.get(raw.dish_id);
    if (!dish) continue;
    const restaurant = restMap.get(dish.restaurant_id);
    const safety = evaluateDishSafety(dish, restaurant, user.profile);
    const lineTotal = dish.price * raw.quantity;
    totalPrice += lineTotal;
    itemCount += raw.quantity;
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

  // Delivery address comes only from user's profile or explicit user request parameter
  const deliveryAddress = overrideAddress?.trim() || user.profile.address;
  const cartHash = computeCartHash(
    cart.items.map((i) => ({ dish_id: i.dish_id, quantity: i.quantity, unit_price: i.unit_price })),
    deliveryAddress
  );

  await invalidatePendingConfirmations(user.id);

  const now = new Date();
  const expiresAt = new Date(now.getTime() + CONFIRMATION_TTL_MS);
  const requiresSecond = cart.total_price > HIGH_VALUE_THRESHOLD;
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

  return {
    confirmation_id: confirmationId,
    status: 'pending',
    total_price: cart.total_price,
    requires_second_confirmation: requiresSecond,
    required_confirmations: doc.required_confirmations,
    confirmations_completed: 0,
    delivery_address: deliveryAddress,
    expires_at: expiresAt.toISOString(),
    items: cart.items,
    message: requiresSecond
      ? `Total is ₹${cart.total_price}, which exceeds ₹${HIGH_VALUE_THRESHOLD}. Two separate confirmations using confirmation_id ${confirmationId} are required before the order is placed.`
      : `Prepared order total ₹${cart.total_price} to ${deliveryAddress}. Confirm using confirmation_id ${confirmationId} to place the order.`,
  };
}

export async function confirmOrder(
  user: SafeUser,
  confirmationId: string
): Promise<ConfirmOrderResponse> {
  const cleanId = confirmationId.trim();
  if (!cleanId) {
    throw new CommerceError(400, 'CONFIRMATION_ID_REQUIRED', 'A server-issued confirmation_id is required to place an order.');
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
    throw new CommerceError(409, 'CONFIRMATION_INVALIDATED', 'Cart changed after this confirmation was prepared. Prepare a new order first.');
  }
  if (record.expires_at.getTime() <= Date.now()) {
    await confirmations.updateOne(
      { confirmation_id: cleanId, user_id: user.id },
      { $set: { status: 'invalidated' } }
    );
    throw new CommerceError(410, 'CONFIRMATION_EXPIRED', 'This confirmation ID has expired. Prepare a new order.');
  }

  // Re-verify live cart integrity, pricing, restaurant availability, diet, and allergens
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
    throw new CommerceError(409, 'CART_CHANGED', 'Your cart or prices changed since preparing this order. Please prepare a new confirmation.');
  }
  if (liveCart.has_unsafe_items) {
    throw new CommerceError(
      400,
      'SAFETY_RULE_BLOCKED',
      'Order blocked because an item in your cart no longer passes your diet, allergen, or restaurant-open checks.'
    );
  }

  // Enforce two-step confirmation for totals strictly above ₹2,000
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
      throw new CommerceError(409, 'CONFIRMATION_STATE_CONFLICT', 'Please re-submit confirmation_id once more to complete the ₹2,000 high-value check.');
    }
    return {
      order_placed: false,
      status: 'second_confirmation_required',
      confirmation_id: cleanId,
      confirmations_completed: 1,
      required_confirmations: 2,
      total_price: record.total_price,
      message: `First confirmation recorded. Because ₹${record.total_price} exceeds ₹${HIGH_VALUE_THRESHOLD}, please confirm one more time with confirmation_id ${cleanId} to place the order.`,
    };
  }

  // Final atomic consumption of confirmation_id (prevents replay/double-submit races)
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
    throw new CommerceError(409, 'CONFIRMATION_ALREADY_USED', 'Confirmation ID is no longer valid or was already used.');
  }

  const orderDoc: OrderDoc = {
    order_id: `ORD-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    confirmation_id: cleanId,
    user_id: user.id,
    items: record.items,
    total_price: record.total_price,
    delivery_address: record.delivery_address,
    high_value_reconfirmed: record.requires_second_confirmation,
    status: 'placed',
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
    status: 'placed',
    confirmation_id: cleanId,
    confirmations_completed: record.required_confirmations,
    required_confirmations: record.required_confirmations,
    total_price: orderDoc.total_price,
    message: `Order ${orderDoc.order_id} placed for ₹${orderDoc.total_price} to ${orderDoc.delivery_address}.`,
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
  return docs.map(toOrderView);
}

export async function getOrderById(user: SafeUser, orderId: string): Promise<OrderRecordView> {
  const { orders } = await getCollections();
  const doc = await orders.findOne({ order_id: orderId, user_id: user.id });
  if (!doc) {
    throw new CommerceError(404, 'ORDER_NOT_FOUND', `Order ${orderId} not found.`);
  }
  return toOrderView(doc);
}
