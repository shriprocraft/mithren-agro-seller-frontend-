// Domain types for the Seller Portal. These mirror the entities a production
// backend would expose; in this phase they are served by the mock API in api.ts.

/** Seller account status is the application status: one model, controlled by the server. */
export type SellerStatus = import('./application.js').ApplicationStatus;

export type Unit = 'g' | 'kg' | 'ml' | 'l' | 'bunch' | 'piece' | 'box';

export interface WorkingHours {
  day: 'Mon' | 'Tue' | 'Wed' | 'Thu' | 'Fri' | 'Sat' | 'Sun';
  open: string;
  close: string;
  closed: boolean;
}

export type NotificationChannel = 'email' | 'sms' | 'push';
export type NotificationTopic =
  | 'new_order'
  | 'order_update'
  | 'moderation'
  | 'settlement'
  | 'low_stock'
  | 'support';

export interface StaffMember {
  id: string;
  name: string;
  email: string;
  role: 'manager' | 'packer';
  invitedAt: string;
  active: boolean;
}

export interface Seller {
  id: string;
  shopName: string;
  slug: string;
  ownerName: string;
  email: string;
  phone: string;
  emailVerified: boolean;
  phoneVerified: boolean;
  status: SellerStatus;
  reviewMessage?: string;
  description: string;
  address: string;
  pickupAddress: string;
  serviceAreas: string[];
  productTypes: string[];
  gstin?: string;
  pan?: string;
  /** Only masked bank details ever reach the frontend. */
  bank: { accountName: string; last4: string; ifsc: string; verified: boolean };
  brandColor: string;
  bannerTagline: string;
  workingHours: WorkingHours[];
  holidays: { id: string; date: string; note: string }[];
  fulfilment: {
    autoAccept: boolean;
    acceptWindowMins: number;
    packingTimeMins: number;
    minOrderValue: number;
  };
  notifications: Record<NotificationTopic, Record<NotificationChannel, boolean>>;
  staff: StaffMember[];
  supportEmail: string;
  // Platform-controlled (read-only for the seller)
  payoutRequestsEnabled: boolean;
  joinedAt: string;
}

/** Approved sellers publish straight to approved: there is no per-product review. */
export type ProductStatus = 'draft' | 'approved' | 'inactive';
export type OrganicClaim = 'none' | 'certified' | 'in_conversion';
export type Seasonality = 'year_round' | 'seasonal';

export interface Variant {
  id: string;
  label: string;
  sku: string;
  packSize: number;
  unit: Unit;
  price: number;
  mrp?: number;
  /** Physical stock on hand. */
  stock: number;
  /** Units held by open customer orders: what customers can still buy is stock - reserved. */
  reserved?: number;
  /** Apparel and accessories only: the size this variant is sold in. */
  size?: 'S' | 'M' | 'L' | 'XL' | 'XXL' | 'Free Size';
}

export interface Product {
  id: string;
  sellerId: string;
  name: string;
  slug: string;
  description: string;
  category: string;
  /** With category "Others": the seller's own name for it, e.g. "Honey". */
  customCategory?: string;
  /** The subcategory's slug inside the category (from the Super Admin's list), e.g. "rice". */
  subcategory?: string;
  /** The seller's own product ID, e.g. MTH0090; unique within the shop. */
  productCode?: string | null;
  emoji: string;
  variants: Variant[];
  origin: string;
  seasonality: Seasonality;
  seasonMonths: number[];
  harvestDate?: string;
  packedDate?: string;
  storage: string;
  organicClaim: OrganicClaim;
  certificateId?: string;
  status: ProductStatus;
  available: boolean;
  minQty: number;
  maxQty: number;
  lowStockThreshold: number;
  archived: boolean;
  updatedAt: string;
  /** The product's id in the FastAPI catalogue (POST /api/v1/products), once it is there. */
  backendId?: string;
  /** Uploaded photos as server paths (POST /api/v1/uploads/product-image), primary first. */
  images?: string[];
  /**
   * The Super Admin Portal's review, from the backend (the seller can't change it). Customers see a
   * product only once it's approved and listed. A rejected product goes back for review when edited.
   */
  review?: { status: 'pending' | 'approved' | 'rejected'; listing: 'listed' | 'unlisted'; reason?: string };
  /** The category's product details (expiry, ingredients, fabric, manufacturer FSSAI number...), see category-details.ts. */
  details?: Record<string, string>;
}

export type AdjustmentReason =
  | 'restock'
  | 'damage'
  | 'correction'
  | 'order'
  | 'order_cancelled'
  | 'return'
  | 'csv_import'
  /** Logged on the backend: stock a product was created with, and stock changed on the product page. */
  | 'opening'
  | 'edit';

export interface InventoryAdjustment {
  id: string;
  sellerId: string;
  productId: string;
  variantId: string;
  delta: number;
  resultingStock: number;
  reason: AdjustmentReason;
  note: string;
  actor: string;
  at: string;
}

export type OrderStatus =
  | 'awaiting_confirmation'
  | 'accepted'
  | 'packed'
  /** Older orders only: the seller used to mark "ready for pickup"; the delivery partner now collects packed orders. */
  | 'ready_for_pickup'
  /** Set by the delivery partner from here on. */
  | 'picked_up'
  | 'in_transit'
  | 'delivered'
  | 'rejected'
  | 'cancelled'
  | 'return_requested'
  | 'returned';

export type PaymentStatus = 'paid' | 'cod_pending' | 'refunded' | 'partially_refunded' | 'refund_pending';

export interface OrderItem {
  productId: string;
  variantId: string;
  name: string;
  variantLabel: string;
  sku: string;
  qty: number;
  unitPrice: number;
  unavailable?: boolean;
}

export interface StatusEvent {
  status: OrderStatus;
  at: string;
  actor: string;
  note?: string;
}

export interface SubOrder {
  id: string;
  /** Delivery, from the delivery partner (read-only for the seller). */
  delivery?: {
    status: 'assigned' | 'picked_up' | 'out_for_delivery' | 'delivered' | 'cancelled' | null;
    partner?: { name: string; phone: string; assignedAt: string };
    /** While an approved order waits for a partner: what is happening. */
    note?: string;
  };
  parentOrderId: string;
  sellerId: string;
  placedAt: string;
  deliverySlot: string;
  /** Minimum fulfilment info only. Full address is revealed after acceptance. */
  customer: { firstName: string; area: string; phoneMasked: string; address: string; instructions?: string };
  items: OrderItem[];
  discountAllocation: number;
  deliveryAdjustment: number;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  paymentMethod: 'online' | 'cod';
  history: StatusEvent[];
  reason?: string;
  /** Count only. Other sellers' details are never exposed. */
  otherSellerCount: number;
  /** Set when the order comes from the FastAPI backend (its UUID). */
  backendId?: string;
}

export type SettlementState = 'pending' | 'eligible' | 'processing' | 'paid' | 'failed' | 'reversed';

export interface LedgerEntry {
  id: string;
  sellerId: string;
  subOrderId: string;
  date: string;
  gross: number;
  discount: number;
  commissionRate: number;
  commission: number;
  deliveryAdjustment: number;
  refund: number;
  hold: number;
  net: number;
  state: SettlementState;
  settlementId?: string;
}

export interface Settlement {
  id: string;
  sellerId: string;
  periodStart: string;
  periodEnd: string;
  amount: number;
  entryIds: string[];
  state: SettlementState;
  method: 'manual' | 'automated';
  /** Required before a settlement can be shown as paid. */
  reference?: string;
  initiatedAt: string;
  paidAt?: string;
  failureReason?: string;
}

export interface PayoutRequest {
  id: string;
  sellerId: string;
  amount: number;
  requestedAt: string;
  state: 'requested' | 'approved' | 'rejected' | 'paid';
  note?: string;
}

export interface Review {
  id: string;
  sellerId: string;
  productId: string;
  subOrderId: string;
  rating: number;
  title: string;
  body: string;
  customerFirstName: string;
  date: string;
  reply?: { body: string; at: string };
  reported?: boolean;
  /** Set for reviews from the backend, whose productId is not a portal product id. */
  productName?: string;
  /** false when subOrderId is the customer application's order number, which the portal cannot open. */
  orderInPortal?: boolean;
}

export type DocumentType =
  | 'pan'
  | 'gst'
  | 'bank_proof'
  | 'address_proof'
  | 'fssai'
  | 'fertilizer_licence'
  | 'organic_cert'
  | 'business_registration'
  | 'organic_evidence'
  | 'logo'
  | 'additional';

export interface SellerDocument {
  id: string;
  sellerId: string;
  type: DocumentType;
  fileName: string;
  mimeType: string;
  sizeKb: number;
  uploadedAt: string;
  status: 'pending' | 'approved' | 'rejected';
  reviewerNote?: string;
  expiresAt?: string;
  certBody?: string;
  certNumber?: string;
  certScope?: string;
}

export interface AppNotification {
  id: string;
  sellerId: string;
  /** new_review comes from the backend only (customers' reviews), like new_order. */
  topic: NotificationTopic | 'new_review';
  title: string;
  body: string;
  at: string;
  read: boolean;
  link?: string;
}

export interface CommissionRule {
  category: string;
  ratePct: number;
}
