import { z } from 'zod';
import { MAX_TICKETS_PER_ORDER } from './presets.js';

export const userRoleSchema = z.enum(['BUYER', 'ORGANIZER']);
export const eventCategorySchema = z.enum(['CONCERT', 'FESTIVAL', 'THEATER', 'SEMINAR']);
export const venuePresetSchema = z.enum(['INTIMATE_THEATER', 'CONCERT_HALL', 'OPEN_FIELD']);
export const eventStatusSchema = z.enum(['DRAFT', 'PUBLISHED', 'SOLD_OUT', 'ENDED']);
export const tierTypeSchema = z.enum(['QUOTA', 'SEATED']);
export const seatStatusSchema = z.enum(['AVAILABLE', 'HELD', 'SOLD']);
export const orderStatusSchema = z.enum([
  'PENDING',
  'PAID',
  'CANCELLED',
  'FAILED',
  'EXPIRED',
  'LATE_PAYMENT_REVIEW',
  'RESOLVED_OFFLINE',
]);
export const ticketStatusSchema = z.enum(['VALID', 'CHECKED_IN', 'CANCELLED']);
export const paymentProviderSchema = z.enum(['simulator', 'midtrans']);

export const registerSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(255).transform((value) => value.toLowerCase()),
  password: z.string().min(8).max(128),
});

export const loginSchema = z.object({
  email: z.string().trim().email().max(255).transform((value) => value.toLowerCase()),
  password: z.string().min(1).max(128),
});

export const bannerUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .refine(
    (value) => value.startsWith('/') || /^https?:\/\//i.test(value),
    'Banner URL must be an http(s) URL or a root-relative asset path',
  );

export const eventTierInputSchema = z.object({
  zoneKey: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(100),
  type: tierTypeSchema,
  priceIdr: z.number().int().min(0),
  totalQuota: z.number().int().min(0).optional(),
  isActive: z.boolean().default(true),
  sortOrder: z.number().int().min(0).default(0),
});

export const createEventSchema = z
  .object({
    title: z.string().trim().min(3).max(160),
    slug: z
      .string()
      .trim()
      .min(3)
      .max(180)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug must be lowercase kebab-case')
      .optional(),
    description: z.string().trim().min(10).max(5000),
    category: eventCategorySchema,
    venueName: z.string().trim().min(2).max(160),
    city: z.string().trim().min(2).max(100),
    bannerUrl: bannerUrlSchema,
    startAt: z.string().datetime({ offset: true }),
    endAt: z.string().datetime({ offset: true }),
    venuePreset: venuePresetSchema,
    status: z.enum(['DRAFT', 'PUBLISHED']).default('DRAFT'),
    tiers: z.array(eventTierInputSchema).min(1),
  })
  .superRefine((data, ctx) => {
    if (Date.parse(data.endAt) <= Date.parse(data.startAt)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['endAt'],
        message: 'endAt must be after startAt',
      });
    }

    const activeTiers = data.tiers.filter((tier) => tier.isActive);
    if (activeTiers.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['tiers'],
        message: 'At least one active tier is required',
      });
    }

    data.tiers.forEach((tier, index) => {
      if (tier.isActive && tier.type === 'QUOTA' && (!tier.totalQuota || tier.totalQuota <= 0)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['tiers', index, 'totalQuota'],
          message: 'Active QUOTA tiers require totalQuota > 0',
        });
      }
      if (data.venuePreset === 'OPEN_FIELD' && tier.isActive && tier.type === 'SEATED') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['tiers', index, 'type'],
          message: 'OPEN_FIELD events only support QUOTA tiers',
        });
      }
    });
  });

export const updateEventSchema = z
  .object({
    title: z.string().trim().min(3).max(160).optional(),
    slug: z
      .string()
      .trim()
      .min(3)
      .max(180)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug must be lowercase kebab-case')
      .optional(),
    description: z.string().trim().min(10).max(5000).optional(),
    category: eventCategorySchema.optional(),
    venueName: z.string().trim().min(2).max(160).optional(),
    city: z.string().trim().min(2).max(100).optional(),
    bannerUrl: bannerUrlSchema.optional(),
    startAt: z.string().datetime({ offset: true }).optional(),
    endAt: z.string().datetime({ offset: true }).optional(),
    venuePreset: venuePresetSchema.optional(),
    status: eventStatusSchema.optional(),
    tiers: z.array(eventTierInputSchema).min(1).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.startAt && data.endAt && Date.parse(data.endAt) <= Date.parse(data.startAt)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['endAt'],
        message: 'endAt must be after startAt',
      });
    }
    if (data.tiers) {
      const seen = new Set<string>();
      data.tiers.forEach((tier, index) => {
        if (seen.has(tier.zoneKey)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['tiers', index, 'zoneKey'],
            message: `Duplicate zoneKey "${tier.zoneKey}"`,
          });
        }
        seen.add(tier.zoneKey);
      });
    }
  });

export const reserveQuotaItemSchema = z.object({
  tierId: z.string().uuid(),
  quantity: z.number().int().min(1).max(MAX_TICKETS_PER_ORDER),
});

export const reserveOrderSchema = z
  .object({
    eventId: z.string().uuid(),
    seatIds: z.array(z.string().uuid()).default([]),
    quotaItems: z.array(reserveQuotaItemSchema).default([]),
  })
  .superRefine((data, ctx) => {
    if (new Set(data.seatIds).size !== data.seatIds.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['seatIds'],
        message: 'Duplicate seatIds are not allowed',
      });
    }

    const tierIds = data.quotaItems.map((item) => item.tierId);
    if (new Set(tierIds).size !== tierIds.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['quotaItems'],
        message: 'Duplicate tierId entries in quotaItems are not allowed',
      });
    }

    const quotaTotal = data.quotaItems.reduce((sum, item) => sum + item.quantity, 0);
    const totalTickets = data.seatIds.length + quotaTotal;

    if (totalTickets < 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['seatIds'],
        message: 'Select at least 1 ticket to reserve',
      });
    } else if (totalTickets > MAX_TICKETS_PER_ORDER) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['seatIds'],
        message: `Maximum ${MAX_TICKETS_PER_ORDER} tickets per order`,
      });
    }
  });

export const checkoutPaySchema = z.object({
  contactName: z.string().trim().min(2).max(120),
  contactEmail: z.string().trim().email().max(255).transform((value) => value.toLowerCase()),
});

export const checkInVerifySchema = z
  .object({
    eventId: z.string().uuid(),
    qrPayload: z.string().trim().min(1).optional(),
    ticketCode: z.string().trim().min(1).max(32).optional(),
  })
  .superRefine((data, ctx) => {
    if (!data.qrPayload && !data.ticketCode) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['qrPayload'],
        message: 'Either qrPayload or ticketCode is required',
      });
    }
  });

export const resolveLatePaymentSchema = z.object({
  resolutionNote: z.string().trim().min(3).max(1000),
});

export type UserRole = z.infer<typeof userRoleSchema>;
export type EventCategory = z.infer<typeof eventCategorySchema>;
export type EventStatus = z.infer<typeof eventStatusSchema>;
export type SeatStatus = z.infer<typeof seatStatusSchema>;
export type OrderStatus = z.infer<typeof orderStatusSchema>;
export type TicketStatus = z.infer<typeof ticketStatusSchema>;
export type PaymentProviderName = z.infer<typeof paymentProviderSchema>;

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type EventTierInput = z.infer<typeof eventTierInputSchema>;
export type CreateEventInput = z.infer<typeof createEventSchema>;
export type UpdateEventInput = z.infer<typeof updateEventSchema>;
export type ReserveOrderInput = z.infer<typeof reserveOrderSchema>;
export type CheckoutPayInput = z.infer<typeof checkoutPaySchema>;
export type CheckInVerifyInput = z.infer<typeof checkInVerifySchema>;
export type ResolveLatePaymentInput = z.infer<typeof resolveLatePaymentSchema>;
