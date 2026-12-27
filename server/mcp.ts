import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { SafeUser } from '../src/types.ts';
import { authenticateBearerToken } from './auth.ts';
import {
  addCartItem,
  cancelOrder,
  CommerceError,
  confirmOrder,
  getCart,
  getRestaurantWithMenu,
  listRestaurants,
  prepareOrder,
  trackOrder,
} from './commerce.ts';

const restaurantSchema = z.object({
  id: z.string(),
  name: z.string(),
  city: z.string(),
  cuisine: z.string(),
  description: z.string(),
  injection_detected: z.boolean(),
  lat: z.number(),
  lng: z.number(),
  rating: z.number(),
  open_hours: z.string(),
  is_open: z.boolean(),
  price_band: z.number(),
  distance_km: z.number(),
  travel_minutes: z.number(),
  estimated_eta_minutes: z.number(),
});

const dishSchema = z.object({
  id: z.string(),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  city: z.string(),
  cuisine: z.string(),
  name: z.string(),
  veg_type: z.enum(['veg', 'nonveg', 'egg']),
  jain_friendly: z.boolean(),
  spice_level: z.number(),
  allergens: z.array(z.string()),
  price: z.number(),
  prep_minutes: z.number(),
  travel_minutes: z.number(),
  eta_minutes: z.number(),
  distance_km: z.number(),
  rating: z.number(),
  is_open: z.boolean(),
  open_hours: z.string(),
  is_safe: z.boolean(),
  blocked_reasons: z.array(z.string()),
});

const cartItemSchema = z.object({
  dish_id: z.string(),
  dish_name: z.string(),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  city: z.string(),
  veg_type: z.enum(['veg', 'nonveg', 'egg']),
  jain_friendly: z.boolean(),
  allergens: z.array(z.string()),
  quantity: z.number(),
  unit_price: z.number(),
  line_total: z.number(),
  prep_minutes: z.number(),
  travel_minutes: z.number(),
  eta_minutes: z.number(),
  distance_km: z.number(),
  is_open: z.boolean(),
  is_safe: z.boolean(),
  blocked_reasons: z.array(z.string()),
});

const cartSchema = z.object({
  items: z.array(cartItemSchema),
  item_count: z.number(),
  total_price: z.number(),
  exceeds_2000: z.boolean(),
  estimated_eta_minutes: z.number(),
  delivery_address: z.string(),
  has_unsafe_items: z.boolean(),
  cart_hash: z.string(),
});

const orderStatusEnum = z.enum([
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED',
]);

const orderItemSchema = z.object({
  dish_id: z.string(),
  dish_name: z.string(),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  quantity: z.number(),
  unit_price: z.number(),
  line_total: z.number(),
});

const orderSchema = z.object({
  order_id: z.string(),
  confirmation_id: z.string(),
  created_at: z.string(),
  items: z.array(orderItemSchema),
  total_price: z.number(),
  delivery_address: z.string(),
  distance_km: z.number(),
  estimated_eta_minutes: z.number(),
  high_value_reconfirmed: z.boolean(),
  status: orderStatusEnum,
  status_history: z.array(
    z.object({
      status: orderStatusEnum,
      timestamp: z.string(),
      note: z.string(),
    })
  ),
  cancelled_at: z.string().nullable(),
});

export const MCP_TOOL_NAMES = [
  'search_restaurants',
  'get_menu',
  'add_to_cart',
  'view_cart',
  'preview_order',
  'place_order',
  'track_order',
  'cancel_order',
] as const;

function okResult<T extends Record<string, unknown>>(payload: T) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

function errorResult(err: unknown) {
  if (err instanceof CommerceError) {
    const payload = {
      ok: false,
      code: err.code,
      error: err.message,
      ...(err.details ?? {}),
    };
    return {
      isError: true,
      content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
    };
  }
  const message = err instanceof Error ? err.message : 'Tool execution failed.';
  return {
    isError: true,
    content: [{ type: 'text' as const, text: JSON.stringify({ ok: false, error: message }) }],
  };
}

export function createUserMcpServer(user: SafeUser): McpServer {
  const server = new McpServer({
    name: 'twiggy-genie',
    version: '1.0.0',
  });

  server.registerTool(
    'search_restaurants',
    {
      title: 'Search Restaurants',
      description:
        'Search restaurants with cuisine, veg/diet, max price, min rating, open status, and delivery ETA filters (prep + distance travel). Descriptions are sanitized.',
      inputSchema: {
        q: z.string().optional().describe('Search keyword matching name, cuisine, or description.'),
        city: z.string().optional().describe('City name (defaults to caller profile city if omitted).'),
        cuisine: z.string().optional().describe('Cuisine name, e.g. South Indian, Chinese, Biryani.'),
        veg: z.enum(['veg', 'jain', 'eggetarian', 'egg', 'nonveg', 'all']).optional(),
        min_rating: z.number().min(0).max(5).optional(),
        max_price: z.number().min(1).optional(),
        max_eta_minutes: z.number().min(5).optional(),
        open_only: z.boolean().optional(),
        limit: z.number().int().min(1).max(120).optional(),
      },
      outputSchema: {
        total: z.number(),
        items: z.array(restaurantSchema),
      },
    },
    async (args) => {
      try {
        const result = await listRestaurants({
          q: args.q,
          city: args.city ?? user.profile.city,
          cuisine: args.cuisine,
          veg: args.veg,
          min_rating: args.min_rating,
          max_price: args.max_price,
          max_eta_minutes: args.max_eta_minutes,
          open_only: args.open_only ?? true,
          limit: args.limit ?? 20,
          user_location: user.profile,
        });
        return okResult(result);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'get_menu',
    {
      title: 'Get Restaurant Menu',
      description:
        'Fetch menu dishes for a restaurant ID (for example R001), evaluated against the authenticated user diet and allergen rules.',
      inputSchema: {
        restaurant_id: z.string().min(1).describe('Dataset restaurant ID such as R001.'),
        include_unsafe: z.boolean().optional().describe('Set true to also view blocked dishes and their reasons.'),
      },
      outputSchema: {
        restaurant: restaurantSchema,
        dishes: z.array(dishSchema),
      },
    },
    async (args) => {
      try {
        const result = await getRestaurantWithMenu(user, args.restaurant_id, args.include_unsafe ?? false);
        return okResult(result);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'add_to_cart',
    {
      title: 'Add Dish to Cart',
      description:
        'Add a dish by dataset ID (for example D0001) to the authenticated user cart. Enforces open status, diet (veg/jain/eggetarian/nonveg), and allergen exclusions.',
      inputSchema: {
        dish_id: z.string().min(1).describe('Dataset dish ID such as D0001.'),
        quantity: z.number().int().min(1).max(50).optional().describe('Number of units (default 1).'),
      },
      outputSchema: cartSchema,
    },
    async (args) => {
      try {
        const cart = await addCartItem(user, args.dish_id, args.quantity ?? 1);
        return okResult({ ...cart });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'view_cart',
    {
      title: 'View Cart',
      description: 'Return the authenticated user cart with server-recomputed prices, ETA, and safety checks.',
      inputSchema: {},
      outputSchema: cartSchema,
    },
    async () => {
      try {
        const cart = await getCart(user);
        return okResult({ ...cart });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'preview_order',
    {
      title: 'Preview Order',
      description:
        'Validate cart and issue a single-use confirmation_id (expires in 5 minutes). Flags over_budget with a warning if the total exceeds the user profile budget. Does NOT place the order. Totals above ₹2,000 require two place_order calls.',
      inputSchema: {
        delivery_address: z.string().min(3).max(200).optional(),
      },
      outputSchema: {
        confirmation_id: z.string(),
        status: z.literal('pending'),
        total_price: z.number(),
        requires_second_confirmation: z.boolean(),
        required_confirmations: z.union([z.literal(1), z.literal(2)]),
        confirmations_completed: z.literal(0),
        estimated_eta_minutes: z.number(),
        delivery_address: z.string(),
        expires_at: z.string(),
        expires_in_seconds: z.number(),
        budget: z.number().nullable(),
        over_budget: z.boolean(),
        budget_warning: z.string().nullable(),
        items: z.array(cartItemSchema),
        message: z.string(),
      },
    },
    async (args) => {
      try {
        const result = await prepareOrder(user, args.delivery_address);
        return okResult({ ...result });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'place_order',
    {
      title: 'Place Order',
      description:
        'Confirm and place an order using a valid confirmation_id from preview_order. For totals above ₹2,000, the first call records confirmation 1/2 and returns second_confirmation_required; call again with the same confirmation_id to place.',
      inputSchema: {
        confirmation_id: z.string().min(1).describe('Server-issued confirmation_id from preview_order.'),
      },
      outputSchema: {
        order_placed: z.boolean(),
        status: z.enum(['second_confirmation_required', 'PLACED']),
        confirmation_id: z.string(),
        confirmations_completed: z.number(),
        required_confirmations: z.union([z.literal(1), z.literal(2)]),
        total_price: z.number(),
        message: z.string(),
        order: orderSchema.optional(),
      },
    },
    async (args) => {
      try {
        const result = await confirmOrder(user, args.confirmation_id);
        return okResult({ ...result });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'track_order',
    {
      title: 'Track Order',
      description:
        'Track an order belonging to the authenticated user and sync its simulated lifecycle (PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED).',
      inputSchema: {
        order_id: z.string().min(1).describe('Order ID returned by place_order.'),
      },
      outputSchema: orderSchema,
    },
    async (args) => {
      try {
        const order = await trackOrder(user, args.order_id);
        return okResult({ ...order });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'cancel_order',
    {
      title: 'Cancel Order',
      description:
        'Cancel an order owned by the authenticated user if it is still in PLACED, ACCEPTED, or PREPARING status.',
      inputSchema: {
        order_id: z.string().min(1),
        reason: z.string().max(200).optional(),
      },
      outputSchema: orderSchema,
    },
    async (args) => {
      try {
        const order = await cancelOrder(user, args.order_id, args.reason);
        return okResult({ ...order });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  return server;
}

export async function handleMcpRequest(req: Request, res: Response): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({
        jsonrpc: '2.0',
        error: { code: -32001, message: 'Missing Authorization: Bearer token.' },
        id: null,
      });
      return;
    }

    const token = authHeader.slice('Bearer '.length).trim();
    const auth = token ? await authenticateBearerToken(token) : null;
    if (!auth) {
      res.status(401).json({
        jsonrpc: '2.0',
        error: { code: -32001, message: 'Invalid or expired bearer token.' },
        id: null,
      });
      return;
    }

    if (req.method === 'GET' || req.method === 'DELETE') {
      res.status(405).json({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Stateless Streamable HTTP MCP endpoint accepts POST requests.' },
        id: null,
      });
      return;
    }

    const server = createUserMcpServer(auth.user);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });

    res.on('close', () => {
      void transport.close();
      void server.close();
    });

    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'MCP request failed.';
    if (!res.headersSent) {
      const status = message.includes('MONGODB_URI') ? 503 : 500;
      res.status(status).json({
        jsonrpc: '2.0',
        error: { code: -32603, message },
        id: null,
      });
    }
  }
}
