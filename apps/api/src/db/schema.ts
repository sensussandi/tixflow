import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

export const userRoleEnum = pgEnum('user_role', ['BUYER', 'ORGANIZER']);
export const eventCategoryEnum = pgEnum('event_category', [
  'CONCERT',
  'FESTIVAL',
  'THEATER',
  'SEMINAR',
]);
export const venuePresetEnum = pgEnum('venue_preset', [
  'INTIMATE_THEATER',
  'CONCERT_HALL',
  'OPEN_FIELD',
]);
export const eventStatusEnum = pgEnum('event_status', [
  'DRAFT',
  'PUBLISHED',
  'SOLD_OUT',
  'ENDED',
]);
export const tierTypeEnum = pgEnum('tier_type', ['QUOTA', 'SEATED']);
export const seatStatusEnum = pgEnum('seat_status', ['AVAILABLE', 'HELD', 'SOLD']);
export const orderStatusEnum = pgEnum('order_status', [
  'PENDING',
  'PAID',
  'CANCELLED',
  'FAILED',
  'EXPIRED',
  'LATE_PAYMENT_REVIEW',
  'RESOLVED_OFFLINE',
]);
export const ticketStatusEnum = pgEnum('ticket_status', [
  'VALID',
  'CHECKED_IN',
  'CANCELLED',
]);
export const paymentProviderEnum = pgEnum('payment_provider', ['simulator', 'midtrans']);

export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: varchar('name', { length: 120 }).notNull(),
    email: varchar('email', { length: 255 }).notNull(),
    passwordHash: text('password_hash').notNull(),
    role: userRoleEnum('role').notNull().default('BUYER'),
    isEphemeral: boolean('is_ephemeral').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique('users_email_unique').on(table.email)],
);

export const events = pgTable(
  'events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizerId: uuid('organizer_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    slug: varchar('slug', { length: 180 }).notNull(),
    title: varchar('title', { length: 160 }).notNull(),
    description: text('description').notNull(),
    category: eventCategoryEnum('category').notNull(),
    venueName: varchar('venue_name', { length: 160 }).notNull(),
    city: varchar('city', { length: 100 }).notNull(),
    bannerUrl: text('banner_url').notNull(),
    startAt: timestamp('start_at', { withTimezone: true }).notNull(),
    endAt: timestamp('end_at', { withTimezone: true }).notNull(),
    venuePreset: venuePresetEnum('venue_preset').notNull(),
    isDemoProtected: boolean('is_demo_protected').notNull().default(false),
    status: eventStatusEnum('status').notNull().default('DRAFT'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('events_slug_unique').on(table.slug),
    index('events_status_start_at_idx').on(table.status, table.startAt),
    check('events_end_after_start_check', sql`${table.endAt} > ${table.startAt}`),
  ],
);

export const ticketTiers = pgTable(
  'ticket_tiers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 100 }).notNull(),
    zoneKey: varchar('zone_key', { length: 64 }).notNull(),
    type: tierTypeEnum('type').notNull(),
    priceIdr: integer('price_idr').notNull(),
    totalQuota: integer('total_quota').notNull(),
    availableQuota: integer('available_quota').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (table) => [
    unique('ticket_tiers_event_zone_unique').on(table.eventId, table.zoneKey),
    check('ticket_tiers_price_non_negative', sql`${table.priceIdr} >= 0`),
    check('ticket_tiers_total_quota_non_negative', sql`${table.totalQuota} >= 0`),
    check('ticket_tiers_available_quota_non_negative', sql`${table.availableQuota} >= 0`),
    check('ticket_tiers_available_lte_total', sql`${table.availableQuota} <= ${table.totalQuota}`),
  ],
);

export const orders = pgTable(
  'orders',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderCode: varchar('order_code', { length: 32 }).notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'restrict' }),
    contactName: varchar('contact_name', { length: 120 }).notNull(),
    contactEmail: varchar('contact_email', { length: 255 }).notNull(),
    subtotalIdr: integer('subtotal_idr').notNull(),
    serviceFeeIdr: integer('service_fee_idr').notNull(),
    totalIdr: integer('total_idr').notNull(),
    status: orderStatusEnum('status').notNull().default('PENDING'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    paymentProvider: paymentProviderEnum('payment_provider'),
    paymentRef: varchar('payment_ref', { length: 128 }),
    paymentUrl: text('payment_url'),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    resolutionNote: text('resolution_note'),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('orders_order_code_unique').on(table.orderCode),
    // Enforces anti-hoarding rule: at most one active PENDING order per buyer per event.
    uniqueIndex('orders_one_pending_per_user_event')
      .on(table.userId, table.eventId)
      .where(sql`${table.status} = 'PENDING'`),
    index('orders_status_expires_at_idx').on(table.status, table.expiresAt),
    check(
      'orders_amounts_non_negative',
      sql`${table.subtotalIdr} >= 0 AND ${table.serviceFeeIdr} >= 0 AND ${table.totalIdr} >= 0`,
    ),
  ],
);

export const seats = pgTable(
  'seats',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    tierId: uuid('tier_id')
      .notNull()
      .references(() => ticketTiers.id, { onDelete: 'cascade' }),
    section: varchar('section', { length: 32 }).notNull(),
    rowLabel: varchar('row_label', { length: 8 }).notNull(),
    seatNumber: integer('seat_number').notNull(),
    status: seatStatusEnum('status').notNull().default('AVAILABLE'),
    heldByOrderId: uuid('held_by_order_id').references(() => orders.id, {
      onDelete: 'set null',
    }),
    heldUntil: timestamp('held_until', { withTimezone: true }),
    version: integer('version').notNull().default(0),
  },
  (table) => [
    unique('seats_event_section_row_number_unique').on(
      table.eventId,
      table.section,
      table.rowLabel,
      table.seatNumber,
    ),
    index('seats_event_status_idx').on(table.eventId, table.status),
    check('seats_seat_number_positive', sql`${table.seatNumber} > 0`),
  ],
);

export const orderItems = pgTable(
  'order_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    tierId: uuid('tier_id')
      .notNull()
      .references(() => ticketTiers.id, { onDelete: 'restrict' }),
    seatId: uuid('seat_id').references(() => seats.id, { onDelete: 'restrict' }),
    quantity: integer('quantity').notNull(),
    unitPriceIdr: integer('unit_price_idr').notNull(),
  },
  (table) => [
    check('order_items_quantity_positive', sql`${table.quantity} > 0`),
    check('order_items_unit_price_non_negative', sql`${table.unitPriceIdr} >= 0`),
  ],
);

export const tickets = pgTable(
  'tickets',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'restrict' }),
    tierId: uuid('tier_id')
      .notNull()
      .references(() => ticketTiers.id, { onDelete: 'restrict' }),
    seatId: uuid('seat_id').references(() => seats.id, { onDelete: 'restrict' }),
    ownerName: varchar('owner_name', { length: 120 }).notNull(),
    ownerEmail: varchar('owner_email', { length: 255 }).notNull(),
    ticketCode: varchar('ticket_code', { length: 32 }).notNull(),
    qrSignature: text('qr_signature').notNull(),
    status: ticketStatusEnum('status').notNull().default('VALID'),
    checkedInAt: timestamp('checked_in_at', { withTimezone: true }),
    checkedInBy: uuid('checked_in_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  },
  (table) => [
    unique('tickets_ticket_code_unique').on(table.ticketCode),
    index('tickets_event_status_idx').on(table.eventId, table.status),
  ],
);

export const paymentWebhookLogs = pgTable(
  'payment_webhook_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    provider: paymentProviderEnum('provider').notNull(),
    idempotencyKey: varchar('idempotency_key', { length: 255 }).notNull(),
    orderId: uuid('order_id').references(() => orders.id, { onDelete: 'set null' }),
    eventType: varchar('event_type', { length: 64 }).notNull(),
    payloadJson: jsonb('payload_json').notNull(),
    processedAt: timestamp('processed_at', { withTimezone: true }).notNull().defaultNow(),
    resultStatus: varchar('result_status', { length: 64 }).notNull(),
  },
  (table) => [
    unique('payment_webhook_logs_provider_idempotency_unique').on(
      table.provider,
      table.idempotencyKey,
    ),
  ],
);
