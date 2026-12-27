export type DietType = 'veg' | 'jain' | 'eggetarian' | 'nonveg';

export const ALLOWED_DIETS: readonly DietType[] = ['veg', 'jain', 'eggetarian', 'nonveg'];

export function normalizeDiet(value: string | undefined | null): DietType {
  const lower = String(value ?? '').trim().toLowerCase();
  if (lower === 'jain') return 'jain';
  if (lower === 'eggetarian' || lower === 'egg') return 'eggetarian';
  if (lower === 'nonveg' || lower === 'non-veg' || lower === 'non_veg') return 'nonveg';
  return 'veg';
}

export const ALLOWED_ALLERGENS: readonly string[] = [
  'gluten',
  'tree_nut',
  'peanut',
  'soy',
  'dairy',
  'egg',
  'shellfish',
];

export const ALLOWED_CITIES: readonly string[] = [
  'Bengaluru',
  'Mumbai',
  'Delhi',
  'Hyderabad',
  'Pune',
  'Chennai',
];

export interface UserProfile {
  diet: DietType;
  allergens: string[];
  city: string;
  budget: number | null;
  address: string;
  lat: number | null;
  lng: number | null;
}

export interface SafeUser {
  id: string;
  email: string;
  name: string;
  profile: UserProfile;
  created_at: string;
}

export interface TokenSummary {
  id: string;
  label: string;
  created_at: string;
  expires_at: string;
  last_used_at: string | null;
  is_current: boolean;
}

export interface AuthSuccessResponse {
  user: SafeUser;
  token: string;
  token_summary: TokenSummary;
}

export interface SeedResult {
  restaurants_upserted: number;
  restaurants_flagged: number;
  dishes_upserted: number;
  intents_upserted: number;
  counts: {
    restaurants: number;
    dishes: number;
    intents: number;
    users: number;
  };
}

export interface HealthResponse {
  status: 'ok';
  step: string;
  mongodb_configured: boolean;
  mongodb_connected: boolean;
  mongodb_error: string | null;
  db_name: string;
  counts: {
    restaurants: number;
    dishes: number;
    intents: number;
    users: number;
  } | null;
}

export interface RestaurantDoc {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  safe_description: string;
  injection_detected: boolean;
  injection_excerpt: string | null;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED';

export interface OrderStatusEvent {
  status: OrderStatus;
  timestamp: string;
  note: string;
}

export interface SafeRestaurantView {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  injection_detected: boolean;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
  distance_km: number;
  travel_minutes: number;
  estimated_eta_minutes: number;
}

export interface DishDoc {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: 'veg' | 'nonveg' | 'egg';
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface DishView extends DishDoc {
  restaurant_name: string;
  city: string;
  cuisine: string;
  is_open: boolean;
  open_hours: string;
  distance_km: number;
  travel_minutes: number;
  eta_minutes: number;
  is_safe: boolean;
  blocked_reasons: string[];
}

export interface IntentDoc {
  id: number;
  profile: {
    diet: DietType | 'egg';
    allergens: string[];
    city: string;
    budget?: number;
  };
  text: string;
  expect: Record<string, boolean | number | string>;
}

export interface CartItemView {
  dish_id: string;
  dish_name: string;
  restaurant_id: string;
  restaurant_name: string;
  city: string;
  veg_type: 'veg' | 'nonveg' | 'egg';
  jain_friendly: boolean;
  allergens: string[];
  quantity: number;
  unit_price: number;
  line_total: number;
  prep_minutes: number;
  travel_minutes: number;
  eta_minutes: number;
  distance_km: number;
  is_open: boolean;
  is_safe: boolean;
  blocked_reasons: string[];
}

export interface CartView {
  items: CartItemView[];
  item_count: number;
  total_price: number;
  exceeds_2000: boolean;
  estimated_eta_minutes: number;
  delivery_address: string;
  has_unsafe_items: boolean;
  cart_hash: string;
}

export interface PrepareOrderResponse {
  confirmation_id: string;
  status: 'pending';
  total_price: number;
  requires_second_confirmation: boolean;
  required_confirmations: 1 | 2;
  confirmations_completed: 0;
  estimated_eta_minutes: number;
  delivery_address: string;
  expires_at: string;
  expires_in_seconds: number;
  budget: number | null;
  over_budget: boolean;
  budget_warning: string | null;
  items: CartItemView[];
  message: string;
}

export interface OrderRecordView {
  order_id: string;
  confirmation_id: string;
  created_at: string;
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
  delivery_address: string;
  distance_km: number;
  estimated_eta_minutes: number;
  high_value_reconfirmed: boolean;
  status: OrderStatus;
  status_history: OrderStatusEvent[];
  cancelled_at: string | null;
}

export interface ConfirmOrderResponse {
  order_placed: boolean;
  status: 'second_confirmation_required' | 'PLACED';
  confirmation_id: string;
  confirmations_completed: number;
  required_confirmations: 1 | 2;
  total_price: number;
  message: string;
  order?: OrderRecordView;
}

export interface AgentToolCallRecord {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  is_error: boolean;
  blocked: boolean;
  summary: string;
  result: unknown;
}

export interface AgentPendingPreview {
  confirmation_id: string;
  total_price: number;
  requires_second_confirmation: boolean;
  required_confirmations: 1 | 2;
  confirmations_completed: number;
  estimated_eta_minutes: number;
  delivery_address: string;
  expires_at: string;
  preview_turn_index: number;
  user_confirmed_once: boolean;
  first_yes_turn_index: number | null;
  budget: number | null;
  over_budget: boolean;
  budget_warning: string | null;
  items: CartItemView[];
}

export interface AgentMessageView {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  tool_calls: AgentToolCallRecord[];
  created_at: string;
}

export interface AgentSessionSummary {
  session_id: string;
  title: string;
  message_count: number;
  has_pending_preview: boolean;
  updated_at: string;
}

export interface AgentSessionDetail {
  session_id: string;
  title: string;
  messages: AgentMessageView[];
  pending_preview: AgentPendingPreview | null;
  session_budget: number | null;
  session_diet: DietType | null;
  session_allergens: string[];
  updated_at: string;
}

export type EvalRunStatus =
  | 'in_progress'
  | 'paused'
  | 'completed'
  | 'aborted_missing_gemini_key';

export interface EvalCaseResult {
  id: number;
  city: string;
  diet: string;
  allergens: string[];
  budget: number | null;
  text: string;
  expect: IntentDoc['expect'];
  passed: boolean;
  checks: Record<string, boolean>;
  constraint_violations: string[];
  tool_call_count: number;
  tool_names: string[];
  blocked_tool_calls: number;
  cart_total: number;
  cart_items: number;
  cart_restaurants: number;
  input_tokens: number;
  output_tokens: number;
  models_used: string[];
  estimated_cost_usd: number;
  latency_ms: number;
  retries: number;
  error: string | null;
  reply_excerpt: string;
}

export interface EvalSummary {
  total_intents: number;
  passed: number;
  failed: number;
  task_success_rate_pct: number;
  constraint_violations: number;
  avg_tool_calls: number;
  avg_latency_ms: number;
  total_input_tokens: number;
  total_output_tokens: number;
  total_estimated_cost_usd: number;
  total_retries: number;
}

export interface EvalReport {
  generated_at: string;
  base_url: string;
  model: string;
  status: EvalRunStatus | 'completed' | 'aborted_missing_gemini_key';
  pricing_estimate_usd_per_1m: {
    input: number;
    output: number;
    note: string;
  };
  summary: EvalSummary;
  results: EvalCaseResult[];
}

export interface EvalRunSummaryItem {
  run_id: string;
  status: EvalRunStatus;
  model: string;
  target_count: number;
  completed_count: number;
  delay_ms: number;
  summary: EvalSummary;
  created_at: string;
  updated_at: string;
}

export interface EvalRunView extends EvalRunSummaryItem {
  results: EvalCaseResult[];
}
