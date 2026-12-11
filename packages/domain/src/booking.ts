import type { RotationEntry } from './rotation';

export type FlexMode = 'floor' | 'recliner';

export type RoomInfo = { id: number; isFlex: boolean; active: boolean };
export type ServiceInfo = { id: string; durationMin: number; isFootType: boolean };

/** A time range [start, end) as ISO instants. */
export type Span = { start: string; end: string };

export function overlaps(a: Span, b: Span): boolean {
  return a.start < b.end && b.start < a.end;
}

export function addMinutes(iso: string, minutes: number): string {
  return new Date(new Date(iso).getTime() + minutes * 60_000).toISOString();
}

/** How long before a named reservation its Therapist becomes Reserved. */
export const RESERVED_LEAD_MIN = 30;

/** How long a Scheduled Booking waits for its Guest before closing as a No-show. */
export const GRACE_PERIOD_MIN = 15;

/**
 * A Guest who changes their mind about an Added Service within this many minutes of its start pays nothing for it.
 * After that the desk cancels one only if it was entered by mistake, and Needs Attention shows it in red.
 */
export const ADDED_SERVICE_FREE_CANCEL_MIN = 15;

/** The time a named reservation keeps its Therapist: from when they become Reserved until its Service ends. */
export function reservationHold(scheduledAt: string, durationMin: number): Span {
  return { start: addMinutes(scheduledAt, -RESERVED_LEAD_MIN), end: addMinutes(scheduledAt, durationMin) };
}

/** A Service starting now, counted from the start of the minute: 4:00:20 is 4:00 on the desk's clock. */
export function serviceSpanFrom(now: string, durationMin: number): Span {
  const start = new Date(Math.floor(new Date(now).getTime() / 60_000) * 60_000).toISOString();
  return { start, end: addMinutes(start, durationMin) };
}

/** Whether a Service can be done in a Room set up a given way. */
export function roomFits(room: RoomInfo, service: ServiceInfo, flexMode: FlexMode | null): boolean {
  if (!room.active) return false;
  if (!room.isFlex) return flexMode === null;
  if (flexMode === null) return false;
  return flexMode === 'floor' || service.isFootType;
}

/** A Flex Room on its recliner is reset as a floor bed when the Service moves on to something that isn't for the feet. */
export function flexModeFor(room: Pick<RoomInfo, 'isFlex'>, current: FlexMode | null, service: Pick<ServiceInfo, 'isFootType'>): FlexMode | null {
  return room.isFlex && current === 'recliner' && !service.isFootType ? 'floor' : current;
}

/**
 * The Room to offer for a Service, given which Rooms are taken right now.
 * Foot-type Services go to the Flex Room's recliner first (that's what it is
 * for); everything else fills the floor-bed Rooms before using the Flex Room.
 */
export function suggestRoom(
  rooms: readonly RoomInfo[],
  occupiedRoomIds: ReadonlySet<number>,
  service: ServiceInfo,
): { roomId: number; flexMode: FlexMode | null } | null {
  const free = rooms.filter((r) => r.active && !occupiedRoomIds.has(r.id)).sort((a, b) => a.id - b.id);
  const flex = free.find((r) => r.isFlex);
  const plain = free.find((r) => !r.isFlex);
  if (service.isFootType && flex) return { roomId: flex.id, flexMode: 'recliner' };
  if (plain) return { roomId: plain.id, flexMode: null };
  if (flex) return { roomId: flex.id, flexMode: 'floor' };
  return null;
}

export type TherapistSuggestion = { staffId: string; reason: 'requested' | 'rotation' };

/**
 * Who should take this Guest now.
 *
 * A Requested Therapist wins, if they are on duty, free and not kept for
 * someone else's reservation. Otherwise it is the first free therapist in the
 * Rotation who isn't held for a Guest during this Service.
 */
export function suggestTherapist(
  rotation: readonly RotationEntry[],
  service: { span: Span },
  options: { requestedId: string | null; heldSpans: ReadonlyMap<string, readonly Span[]>; reservedSpans?: ReadonlyMap<string, readonly Span[]> },
): TherapistSuggestion | null {
  const free = (id: string) => rotation.some((r) => r.staffId === id && r.status === 'free');
  if (options.requestedId) {
    const reserved = options.reservedSpans?.get(options.requestedId) ?? [];
    return free(options.requestedId) && !reserved.some((h) => overlaps(h, service.span)) ? { staffId: options.requestedId, reason: 'requested' } : null;
  }
  for (const r of rotation) {
    if (r.status !== 'free') continue;
    const held = options.heldSpans.get(r.staffId) ?? [];
    if (held.some((h) => overlaps(h, service.span))) continue;
    return { staffId: r.staffId, reason: 'rotation' };
  }
  return null;
}

/** What a Booking needs to belong to a stay: Added Services point at the Booking they follow. */
export type StayLink = { id: string; parentBookingId: string | null; createdAt: string };

/**
 * A Guest's whole stay: the first Booking and every Added Service after it, in
 * order. A Booking with nothing added is a stay of one.
 */
export function stayOf<T extends StayLink>(rows: readonly T[], id: string): T[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  let root = byId.get(id);
  if (!root) return [];
  const seen = new Set<string>();
  while (root.parentBookingId && byId.has(root.parentBookingId) && !seen.has(root.id)) {
    seen.add(root.id);
    root = byId.get(root.parentBookingId)!;
  }
  const out: T[] = [root];
  for (let i = 0; i < out.length; i++) {
    const children = rows.filter((r) => r.parentBookingId === out[i]!.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    out.push(...children);
  }
  return out;
}
