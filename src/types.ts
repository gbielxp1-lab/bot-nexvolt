export type OrderStatus =
  | "pending"
  | "paid"
  | "delivered"
  | "delivery_failed"
  | "cancelled"
  | "refunded";

export type KeyStatus = "available" | "reserved" | "delivered";

export type DeliveryStatus = "pending" | "sent" | "failed";

export interface UserRow {
  discord_id: string;
  username: string | null;
  first_seen: string;
  last_seen: string;
}

export interface ProductRow {
  id: number;
  name: string;
  description: string;
  category: string;
  image_url: string | null;
  active: number;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface VariantRow {
  id: number;
  product_id: number;
  duration_label: string;
  duration_days: number | null;
  price_cents: number;
  role_id: string | null;
  role_expires_days: number | null;
  active: number;
  created_at: string;
  updated_at: string;
}

export interface VariantWithProduct extends VariantRow {
  product_name: string;
  product_description: string;
  product_image_url: string | null;
  available_keys: number;
}

export interface KeyRow {
  id: number;
  variant_id: number;
  key_value: string;
  status: KeyStatus;
  order_id: number | null;
  added_by: string | null;
  reserved_at: string | null;
  delivered_at: string | null;
  created_at: string;
}

export interface OrderRow {
  id: number;
  public_id: string;
  user_id: string;
  variant_id: number;
  quantity: number;
  unit_price_cents: number;
  total_cents: number;
  status: OrderStatus;
  payer_email: string | null;
  mp_payment_id: string | null;
  pix_code: string | null;
  pix_qr_base64: string | null;
  guild_id: string | null;
  channel_id: string | null;
  message_id: string | null;
  expires_at: string | null;
  created_at: string;
  paid_at: string | null;
  delivered_at: string | null;
  updated_at: string;
}

export interface PaymentRow {
  id: number;
  order_id: number;
  mp_payment_id: string;
  status: string;
  status_detail: string | null;
  amount_cents: number;
  raw_payload: string | null;
  created_at: string;
  updated_at: string;
}

export interface DeliveryRow {
  id: number;
  order_id: number;
  key_id: number;
  user_id: string;
  status: DeliveryStatus;
  dm_message_id: string | null;
  last_error: string | null;
  attempts: number;
  created_at: string;
  updated_at: string;
}

export interface RoleAssignmentRow {
  id: number;
  order_id: number;
  guild_id: string;
  user_id: string;
  role_id: string;
  expires_at: string | null;
  removed: number;
  created_at: string;
}

export interface AdminLogRow {
  id: number;
  actor_id: string;
  action: string;
  details: string;
  created_at: string;
}

export interface MessageTemplateRow {
  key: string;
  title: string | null;
  description: string;
  color: string | null;
  image_url: string | null;
  thumbnail_url: string | null;
  footer: string | null;
  updated_at: string;
}

export interface OrderDetails extends OrderRow {
  product_name: string;
  duration_label: string;
  product_id: number;
  key_value: string | null;
  key_status: KeyStatus | null;
  delivery_status: DeliveryStatus | null;
  delivery_error: string | null;
}

export interface StockSummary {
  variant_id: number;
  product_name: string;
  duration_label: string;
  price_cents: number;
  available: number;
  reserved: number;
  delivered: number;
}

export interface SalesStats {
  totalOrders: number;
  paidOrders: number;
  deliveredOrders: number;
  pendingOrders: number;
  revenueCents: number;
  topProducts: Array<{ name: string; sold: number; revenueCents: number }>;
  keysAvailable: number;
  keysDelivered: number;
}

export interface PeriodRange {
  from: Date;
  to: Date;
}
