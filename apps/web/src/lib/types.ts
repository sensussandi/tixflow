import type {
  EventCategory,
  EventStatus,
  OrderStatus,
  PaymentProviderName,
  SeatStatus,
  TicketStatus,
  TierType,
  UserRole,
  VenuePresetKey,
} from '@tixflow/shared';

export type {
  EventCategory,
  EventStatus,
  OrderStatus,
  PaymentProviderName,
  SeatStatus,
  TicketStatus,
  TierType,
  UserRole,
  VenuePresetKey,
};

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

export interface OrderDetailItem {
  id: string;
  tierId: string;
  tierName: string;
  tierType: TierType;
  seatId: string | null;
  seatLabel: string | null;
  section: string | null;
  rowLabel: string | null;
  seatNumber: number | null;
  quantity: number;
  unitPriceIdr: number;
}

export interface OrderDetailEvent {
  id: string;
  slug: string;
  title: string;
  venueName: string;
  city: string;
  startAt: string;
  endAt: string;
  bannerUrl: string;
}

export interface OrderDetail {
  id: string;
  orderCode: string;
  eventId: string;
  event: OrderDetailEvent | null;
  status: OrderStatus;
  subtotalIdr: number;
  serviceFeeIdr: number;
  totalIdr: number;
  expiresAt: string;
  serverTime: string;
  contactName: string;
  contactEmail: string;
  paymentProvider: PaymentProviderName | null;
  paymentRef: string | null;
  paymentUrl: string | null;
  paidAt: string | null;
  createdAt: string;
  items: OrderDetailItem[];
}

export interface CheckoutPayResponse {
  orderId: string;
  paymentProvider: PaymentProviderName;
  paymentRef: string;
  paymentUrl: string;
}

export interface CancelOrderResponse {
  orderId: string;
  orderCode: string;
  status: 'CANCELLED';
}

export interface SimulatorSession {
  orderId: string;
  orderCode: string;
  totalIdr: number;
  status: OrderStatus;
  expiresAt: string;
  contactName: string;
  contactEmail: string;
  paymentRef: string | null;
  lastProviderEventId: string | null;
}

export type SimulatorAction = 'success' | 'failed' | 'expired' | 'duplicate';

export interface SimulatorTriggerResponse {
  webhookStatus: string;
  idempotent: boolean;
  orderStatus: OrderStatus | null;
  providerEventId: string;
}

export interface UserTicketItem {
  id: string;
  orderId: string;
  orderCode: string;
  eventId: string;
  event: {
    title: string;
    slug: string;
    venueName: string;
    city: string;
    startAt: string;
    bannerUrl: string;
  };
  tier: {
    name: string;
    type: TierType;
  };
  seat: {
    section: string;
    rowLabel: string;
    seatNumber: number;
  } | null;
  seatLabel: string | null;
  ticketCode: string;
  qrPayload: string;
  ownerName: string;
  ownerEmail: string;
  status: TicketStatus;
  checkedInAt: string | null;
  cancelledAt: string | null;
}

export interface OrganizerEventKpi extends EventSummary {
  soldCount: number;
  capacity: number;
  confirmedGrossRevenueIdr: number;
  checkedInCount: number;
  latePaymentReviewCount: number;
}

export interface OrganizerTierBreakdown extends TicketTier {
  soldCount: number;
  heldCount: number;
}

export interface OrganizerOrderItem {
  id: string;
  orderCode: string;
  userId: string;
  contactName: string;
  contactEmail: string;
  subtotalIdr: number;
  serviceFeeIdr: number;
  totalIdr: number;
  status: OrderStatus;
  paymentProvider: PaymentProviderName | null;
  paymentRef: string | null;
  expiresAt: string;
  paidAt: string | null;
  resolutionNote: string | null;
  resolvedAt: string | null;
  createdAt: string;
}

export interface OrganizerAttendeeTicket {
  id: string;
  orderId: string;
  tierId: string;
  tierName: string;
  seatId: string | null;
  section: string | null;
  rowLabel: string | null;
  seatNumber: number | null;
  ownerName: string;
  ownerEmail: string;
  ticketCode: string;
  status: TicketStatus;
  checkedInAt: string | null;
  checkedInBy: string | null;
  cancelledAt: string | null;
}

export interface OrganizerEventDetailResponse {
  event: OrganizerEventKpi;
  tiers: OrganizerTierBreakdown[];
  orders: OrganizerOrderItem[];
  tickets: OrganizerAttendeeTicket[];
}

export interface CheckInTicketSummary {
  id: string;
  ticketCode: string;
  ownerName: string;
  ownerEmail: string;
  tierName: string;
  seatLabel: string | null;
  checkedInAt: string | null;
  cancelledAt?: string | null;
}

export type CheckInVerifyResponse =
  | {
      status: 'SUCCESS';
      ticket: CheckInTicketSummary;
    }
  | {
      status: 'ALREADY_USED';
      checkedInAt: string | null;
      ticket: CheckInTicketSummary;
    }
  | {
      status: 'CANCELLED';
      ticket: CheckInTicketSummary;
    }
  | {
      status: 'INVALID';
      message: string;
    };
