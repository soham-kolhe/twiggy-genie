import { MongoClient } from 'mongodb';
import type { Collection, Db } from 'mongodb';
import type {
  AgentMessageView,
  AgentPendingPreview,
  DishDoc,
  EvalCaseResult,
  EvalRunStatus,
  EvalSummary,
  IntentDoc,
  OrderStatus,
  RestaurantDoc,
  UserProfile,
} from '../src/types.ts';

export interface UserDoc {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  profile: UserProfile;
  is_eval?: boolean;
  created_at: Date;
  updated_at: Date;
}

export interface SessionDoc {
  id: string;
  user_id: string;
  label: string;
  token_hash: string;
  created_at: Date;
  expires_at: Date;
  last_used_at: Date | null;
}

export interface CartItemDoc {
  dish_id: string;
  quantity: number;
}

export interface CartDoc {
  user_id: string;
  items: CartItemDoc[];
  updated_at: Date;
}

export interface ConfirmationDoc {
  confirmation_id: string;
  user_id: string;
  cart_hash: string;
  items: Array<{
    dish_id: string;
    dish_name: string;
    restaurant_id: string;
    restaurant_name: string;
    quantity: number;
    unit_price: number;
    line_total: number;
  }>;
  total_price: number;
  distance_km: number;
  estimated_eta_minutes: number;
  delivery_address: string;
  requires_second_confirmation: boolean;
  required_confirmations: 1 | 2;
  confirmations_completed: number;
  status: 'pending' | 'awaiting_second_confirmation' | 'consumed' | 'invalidated';
  created_at: Date;
  expires_at: Date;
  consumed_at: Date | null;
}

export interface OrderStatusHistoryDoc {
  status: OrderStatus;
  timestamp: Date;
  note: string;
}

export interface OrderDoc {
  order_id: string;
  confirmation_id: string;
  user_id: string;
  items: ConfirmationDoc['items'];
  total_price: number;
  delivery_address: string;
  distance_km: number;
  estimated_eta_minutes: number;
  high_value_reconfirmed: boolean;
  status: OrderStatus;
  status_history: OrderStatusHistoryDoc[];
  cancelled_at: Date | null;
  created_at: Date;
}

export interface AgentSessionDoc {
  session_id: string;
  user_id: string;
  title: string;
  turn_index: number;
  messages: AgentMessageView[];
  pending_preview: AgentPendingPreview | null;
  session_budget?: number | null;
  session_diet?: import('../src/types.ts').DietType | null;
  session_allergens?: string[];
  // Saved conversation transcript for stateless step replay
  model_history: unknown[];
  created_at: Date;
  updated_at: Date;
}

export interface EvalRunDoc {
  run_id: string;
  user_id: string;
  status: EvalRunStatus;
  model: string;
  target_count: number;
  delay_ms: number;
  results: EvalCaseResult[];
  summary: EvalSummary;
  created_at: Date;
  updated_at: Date;
}

export interface Collections {
  restaurants: Collection<RestaurantDoc>;
  dishes: Collection<DishDoc>;
  intents: Collection<IntentDoc>;
  users: Collection<UserDoc>;
  sessions: Collection<SessionDoc>;
  carts: Collection<CartDoc>;
  confirmations: Collection<ConfirmationDoc>;
  orders: Collection<OrderDoc>;
  agent_sessions: Collection<AgentSessionDoc>;
  eval_runs: Collection<EvalRunDoc>;
}

const DEFAULT_DB_NAME = 'twiggy_genie';

let client: MongoClient | null = null;
let database: Db | null = null;
let connectingPromise: Promise<Db> | null = null;
let lastError: string | null = null;

export function getDbName(): string {
  const configured = process.env.MONGODB_DB_NAME?.trim();
  return configured || DEFAULT_DB_NAME;
}

export function isMongoConfigured(): boolean {
  return Boolean(process.env.MONGODB_URI?.trim());
}

export function getLastMongoError(): string | null {
  return lastError;
}

export function isMongoConnected(): boolean {
  return database !== null;
}

async function ensureIndexes(db: Db): Promise<void> {
  await Promise.all([
    db.collection<RestaurantDoc>('restaurants').createIndex({ id: 1 }, { unique: true }),
    db.collection<RestaurantDoc>('restaurants').createIndex({ city: 1, cuisine: 1, is_open: 1 }),
    db.collection<DishDoc>('dishes').createIndex({ id: 1 }, { unique: true }),
    db.collection<DishDoc>('dishes').createIndex({ restaurant_id: 1 }),
    db.collection<DishDoc>('dishes').createIndex({ veg_type: 1, jain_friendly: 1, price: 1 }),
    db.collection<DishDoc>('dishes').createIndex({ allergens: 1 }),
    db.collection<IntentDoc>('intents').createIndex({ id: 1 }, { unique: true }),
    db.collection<UserDoc>('users').createIndex({ id: 1 }, { unique: true }),
    db.collection<UserDoc>('users').createIndex({ email: 1 }, { unique: true }),
    db.collection<SessionDoc>('sessions').createIndex({ id: 1 }, { unique: true }),
    db.collection<SessionDoc>('sessions').createIndex({ token_hash: 1 }, { unique: true }),
    db.collection<SessionDoc>('sessions').createIndex({ user_id: 1 }),
    db.collection<SessionDoc>('sessions').createIndex({ expires_at: 1 }, { expireAfterSeconds: 0 }),
    db.collection<CartDoc>('carts').createIndex({ user_id: 1 }, { unique: true }),
    db.collection<ConfirmationDoc>('confirmations').createIndex({ confirmation_id: 1 }, { unique: true }),
    db.collection<ConfirmationDoc>('confirmations').createIndex({ user_id: 1, status: 1 }),
    db.collection<OrderDoc>('orders').createIndex({ order_id: 1 }, { unique: true }),
    db.collection<OrderDoc>('orders').createIndex({ user_id: 1, created_at: -1 }),
    db.collection<AgentSessionDoc>('agent_sessions').createIndex({ session_id: 1 }, { unique: true }),
    db.collection<AgentSessionDoc>('agent_sessions').createIndex({ user_id: 1, updated_at: -1 }),
    db.collection<EvalRunDoc>('eval_runs').createIndex({ run_id: 1 }, { unique: true }),
    db.collection<EvalRunDoc>('eval_runs').createIndex({ user_id: 1, updated_at: -1 }),
  ]);
}

export async function connectMongo(): Promise<Db> {
  if (database) return database;

  const uri = process.env.MONGODB_URI?.trim();
  if (!uri) {
    lastError = 'MONGODB_URI is not set. Add it in Settings > Secrets and restart the server.';
    throw new Error(lastError);
  }

  if (connectingPromise) return connectingPromise;

  connectingPromise = (async () => {
    try {
      const nextClient = new MongoClient(uri, {
        serverSelectionTimeoutMS: 8000,
        connectTimeoutMS: 8000,
      });
      await nextClient.connect();
      const db = nextClient.db(getDbName());
      await db.command({ ping: 1 });
      await ensureIndexes(db);
      client = nextClient;
      database = db;
      lastError = null;
      return db;
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'Failed to connect to MongoDB Atlas.';
      throw err;
    } finally {
      connectingPromise = null;
    }
  })();

  return connectingPromise;
}

export async function getDb(): Promise<Db> {
  if (database) return database;
  return connectMongo();
}

export async function getCollections(): Promise<Collections> {
  const db = await getDb();
  return {
    restaurants: db.collection<RestaurantDoc>('restaurants'),
    dishes: db.collection<DishDoc>('dishes'),
    intents: db.collection<IntentDoc>('intents'),
    users: db.collection<UserDoc>('users'),
    sessions: db.collection<SessionDoc>('sessions'),
    carts: db.collection<CartDoc>('carts'),
    confirmations: db.collection<ConfirmationDoc>('confirmations'),
    orders: db.collection<OrderDoc>('orders'),
    agent_sessions: db.collection<AgentSessionDoc>('agent_sessions'),
    eval_runs: db.collection<EvalRunDoc>('eval_runs'),
  };
}

export async function getCollectionCounts(): Promise<{
  restaurants: number;
  dishes: number;
  intents: number;
  users: number;
} | null> {
  if (!database) return null;
  const [restaurants, dishes, intents, users] = await Promise.all([
    database.collection('restaurants').countDocuments(),
    database.collection('dishes').countDocuments(),
    database.collection('intents').countDocuments(),
    database.collection('users').countDocuments(),
  ]);
  return { restaurants, dishes, intents, users };
}

export async function closeMongo(): Promise<void> {
  if (client) {
    await client.close();
    client = null;
    database = null;
  }
}
