import express from 'express';
import type { Response } from 'express';
import { z } from 'zod';
import { requireAuth } from './auth.ts';
import type { AuthenticatedRequest } from './auth.ts';
import {
  addCartItem,
  advanceOrderStatus,
  cancelOrder,
  clearCart,
  CommerceError,
  confirmOrder,
  getCart,
  getDishById,
  getOrderById,
  getRestaurantWithMenu,
  listOrders,
  listRestaurants,
  prepareOrder,
  removeCartItem,
  searchDishes,
  updateCartItemQuantity,
} from './commerce.ts';

const addItemSchema = z.object({
  dish_id: z.string().trim().min(1).max(32),
  quantity: z.number().int().min(1).max(50).default(1),
});

const updateItemSchema = z.object({
  quantity: z.number().int().min(0).max(50),
});

const prepareSchema = z.object({
  delivery_address: z.string().trim().min(3).max(200).optional(),
});

const confirmSchema = z.object({
  confirmation_id: z.string().trim().min(1).max(128),
});

const cancelSchema = z.object({
  reason: z.string().trim().max(200).optional(),
});

function parseOptionalNumber(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const num = Number(raw);
  return Number.isFinite(num) ? num : undefined;
}

function sendError(res: Response, err: unknown): void {
  if (err instanceof CommerceError) {
    res.status(err.status).json({
      error: err.message,
      code: err.code,
      ...(err.details ?? {}),
    });
    return;
  }
  const message = err instanceof Error ? err.message : 'Commerce request failed.';
  if (message.includes('MONGODB_URI')) {
    res.status(503).json({ error: message });
    return;
  }
  res.status(500).json({ error: 'Unable to complete commerce request.' });
}

export function createCommerceRouter(): express.Router {
  const router = express.Router();
  router.use(requireAuth);

  router.get('/restaurants', async (req: AuthenticatedRequest, res) => {
    try {
      const result = await listRestaurants({
        q: typeof req.query.q === 'string' ? req.query.q : undefined,
        city: typeof req.query.city === 'string' ? req.query.city : undefined,
        cuisine: typeof req.query.cuisine === 'string' ? req.query.cuisine : undefined,
        veg: typeof req.query.veg === 'string' ? req.query.veg : undefined,
        min_rating: parseOptionalNumber(req.query.min_rating),
        max_price: parseOptionalNumber(req.query.max_price),
        max_price_band: parseOptionalNumber(req.query.max_price_band),
        max_eta_minutes: parseOptionalNumber(req.query.max_eta_minutes),
        open_only: req.query.open_only === 'true',
        limit: parseOptionalNumber(req.query.limit),
        user_location: req.authUser?.profile,
      });
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/restaurants/:id', async (req: AuthenticatedRequest, res) => {
    try {
      const includeUnsafe = req.query.include_unsafe === 'true';
      const result = await getRestaurantWithMenu(
        req.authUser!,
        String(req.params.id ?? '').trim(),
        includeUnsafe
      );
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/dishes', async (req: AuthenticatedRequest, res) => {
    try {
      const result = await searchDishes(req.authUser!, {
        q: typeof req.query.q === 'string' ? req.query.q : undefined,
        city: typeof req.query.city === 'string' ? req.query.city : undefined,
        cuisine: typeof req.query.cuisine === 'string' ? req.query.cuisine : undefined,
        restaurant_id: typeof req.query.restaurant_id === 'string' ? req.query.restaurant_id : undefined,
        veg: typeof req.query.veg === 'string' ? req.query.veg : undefined,
        veg_type: typeof req.query.veg_type === 'string' ? req.query.veg_type : undefined,
        jain_only: req.query.jain_only === 'true',
        min_rating: parseOptionalNumber(req.query.min_rating),
        max_price: parseOptionalNumber(req.query.max_price),
        max_prep_minutes: parseOptionalNumber(req.query.max_prep_minutes),
        max_eta_minutes: parseOptionalNumber(req.query.max_eta_minutes),
        min_spice: parseOptionalNumber(req.query.min_spice),
        max_spice: parseOptionalNumber(req.query.max_spice),
        safe_only: req.query.safe_only === 'false' ? false : true,
        open_only: req.query.open_only === 'false' ? false : true,
        page: parseOptionalNumber(req.query.page),
        page_size: parseOptionalNumber(req.query.page_size),
      });
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/dishes/:id', async (req: AuthenticatedRequest, res) => {
    try {
      const dish = await getDishById(req.authUser!, String(req.params.id ?? '').trim());
      res.json({ dish });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/cart', async (req: AuthenticatedRequest, res) => {
    try {
      const cart = await getCart(req.authUser!);
      res.json(cart);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/cart/items', async (req: AuthenticatedRequest, res) => {
    const parsed = addItemSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid cart item payload.' });
      return;
    }
    try {
      const cart = await addCartItem(req.authUser!, parsed.data.dish_id, parsed.data.quantity);
      res.status(201).json(cart);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.patch('/cart/items/:dishId', async (req: AuthenticatedRequest, res) => {
    const parsed = updateItemSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid quantity.' });
      return;
    }
    try {
      const cart = await updateCartItemQuantity(
        req.authUser!,
        String(req.params.dishId ?? '').trim(),
        parsed.data.quantity
      );
      res.json(cart);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.delete('/cart/items/:dishId', async (req: AuthenticatedRequest, res) => {
    try {
      const cart = await removeCartItem(req.authUser!, String(req.params.dishId ?? '').trim());
      res.json(cart);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.delete('/cart', async (req: AuthenticatedRequest, res) => {
    try {
      const cart = await clearCart(req.authUser!);
      res.json(cart);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/order/prepare', async (req: AuthenticatedRequest, res) => {
    const parsed = prepareSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid prepare payload.' });
      return;
    }
    try {
      const result = await prepareOrder(req.authUser!, parsed.data.delivery_address);
      res.status(201).json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/order/confirm', async (req: AuthenticatedRequest, res) => {
    const parsed = confirmSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'confirmation_id is required to confirm an order.',
        code: 'CONFIRMATION_ID_REQUIRED',
      });
      return;
    }
    try {
      const result = await confirmOrder(req.authUser!, parsed.data.confirmation_id);
      res.status(result.order_placed ? 201 : 200).json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/orders', async (req: AuthenticatedRequest, res) => {
    try {
      const items = await listOrders(req.authUser!);
      res.json({ total: items.length, items });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get('/orders/:id', async (req: AuthenticatedRequest, res) => {
    try {
      const order = await getOrderById(req.authUser!, String(req.params.id ?? '').trim());
      res.json({ order });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/orders/:id/advance', async (req: AuthenticatedRequest, res) => {
    try {
      const order = await advanceOrderStatus(req.authUser!, String(req.params.id ?? '').trim());
      res.json({ order });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post('/orders/:id/cancel', async (req: AuthenticatedRequest, res) => {
    const parsed = cancelSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid cancel request.' });
      return;
    }
    try {
      const order = await cancelOrder(
        req.authUser!,
        String(req.params.id ?? '').trim(),
        parsed.data.reason
      );
      res.json({ order });
    } catch (err) {
      sendError(res, err);
    }
  });

  return router;
}
