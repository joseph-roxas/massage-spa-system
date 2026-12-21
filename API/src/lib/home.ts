import { and, eq, inArray, ne } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import { homeHold, TOP_UP_STEP_MIN, type ServiceTurn, type Span } from '@spa/domain';
import { homeTripLines, homeTrips, homeTripStaff, services } from '@spa/db';

/** A booked Home Service keeping a Therapist: from 30 minutes before its time until their Services and the trip back are over. */
export type HomeHold = { tripId: string; therapistId: string; scheduledAt: string; contactName: string; span: Span };

/** What each booked (not yet left) trip keeps, optionally for one Therapist and leaving out one trip. */
export async function homeHolds(db: DrizzleD1Database, options: { therapistId?: string; exceptTripId?: string } = {}): Promise<HomeHold[]> {
  const rows = await db
    .select({ tripId: homeTrips.id, scheduledAt: homeTrips.scheduledAt, contactName: homeTrips.contactName, therapistId: homeTripLines.therapistId, minutes: services.durationMin, extraSteps: homeTripLines.extraSteps })
    .from(homeTripLines)
    .innerJoin(homeTrips, eq(homeTrips.id, homeTripLines.tripId))
    .innerJoin(services, eq(services.id, homeTripLines.serviceId))
    .where(
      and(
        eq(homeTrips.status, 'booked'),
        options.therapistId ? eq(homeTripLines.therapistId, options.therapistId) : undefined,
        options.exceptTripId ? ne(homeTrips.id, options.exceptTripId) : undefined,
      ),
    );
  const byKey = new Map<string, Omit<HomeHold, 'span'> & { minutes: number }>();
  for (const r of rows) {
    const key = `${r.tripId}|${r.therapistId}`;
    const minutes = r.minutes + r.extraSteps * TOP_UP_STEP_MIN;
    const seen = byKey.get(key);
    byKey.set(key, seen ? { ...seen, minutes: seen.minutes + minutes } : { tripId: r.tripId, therapistId: r.therapistId, scheduledAt: r.scheduledAt, contactName: r.contactName, minutes });
  }
  return [...byKey.values()].map(({ minutes, ...h }) => ({ ...h, span: homeHold(h.scheduledAt, minutes) }));
}

/**
 * Each Therapist's Home Service trips on Business Day `day`, as Rotation turns: out from when they left until
 * they are back. A trip costs each Therapist one place, however many Guests they served.
 */
export async function homeTurns(db: DrizzleD1Database, day: string): Promise<ServiceTurn[]> {
  const rows = await db
    .select({ staffId: homeTripStaff.staffId, leftAt: homeTripStaff.leftAt, backAt: homeTripStaff.backAt })
    .from(homeTripStaff)
    .innerJoin(homeTrips, eq(homeTrips.id, homeTripStaff.tripId))
    .where(and(eq(homeTrips.businessDay, day), inArray(homeTrips.status, ['out', 'back', 'paid', 'unpaid'])));
  return rows.map((r) => ({ staffId: r.staffId, startedAt: r.leftAt, doneAt: r.backAt }));
}
