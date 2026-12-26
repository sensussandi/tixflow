import type {
  EventCategory,
  EventStatus,
  OrderStatus,
  SeatStatus,
  TierType,
  UserRole,
  VenuePresetKey,
} from '@tixflow/shared';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  isEphemeral: boolean;
}

export interface EventSummary {
  id: string;
  slug: string;
  title: string;
  description: string;
  category: EventCategory;
  venueName: string;
  city: string;
  bannerUrl: string;
  startAt: string;
  endAt: string;
  venuePreset: VenuePresetKey;
  isDemoProtected: boolean;
  status: EventStatus;
  minPriceIdr: number;
  totalCapacity: number;
  availableCapacity: number;
  createdAt: string;
  updatedAt: string;
}

export interface TicketTier {
  id: string;
  eventId: string;
  name: string;
  zoneKey: string;
  type: TierType;
  priceIdr: number;
  totalQuota: number;
  availableQuota: number;
  isActive: boolean;
  sortOrder: number;
}

export interface SeatView {
  id: string;
  tierId: string;
  section: string;
  rowLabel: string;
  seatNumber: number;
  effectiveStatus: SeatStatus;
}

export interface EventDetailResponse {
  event: EventSummary;
  tiers: TicketTier[];
  seats: SeatView[];
  serverTime: string;
}

export interface ActivePendingOrder {
  id: string;
  orderCode: string;
  eventId: string;
  status: OrderStatus;
  subtotalIdr: number;
  serviceFeeIdr: number;
  totalIdr: number;
  expiresAt: string;
  paymentProvider: 'simulator' | 'midtrans' | null;
  paymentRef: string | null;
  paymentUrl: string | null;
  createdAt: string;
}

export interface ActivePendingOrderResponse {
  order: ActivePendingOrder | null;
  serverTime: string;
}

export interface ReserveOrderResponse {
  orderId: string;
  orderCode: string;
  expiresAt: string;
  serverTime: string;
  subtotalIdr: number;
  serviceFeeIdr: number;
  totalIdr: number;
}

export interface SseSnapshotPayload {
  eventId: string;
  seats: SeatView[];
  tiers: TicketTier[];
  serverTime: string;
}

export interface SseSeatUpdateItem {
  id: string;
  status: SeatStatus;
}

export interface SseTierUpdateItem {
  id: string;
  availableQuota: number;
}

export interface SseUpdatePayload {
  eventId: string;
  seats: SseSeatUpdateItem[];
  tiers: SseTierUpdateItem[];
  timestamp: string;
}

export type SseConnectionState = 'connecting' | 'connected' | 'reconnecting';
