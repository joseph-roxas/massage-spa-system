/** Quantities are whole units of the Item's unit of measure (1 gal, 1 pack of 50, 1 roll…). */

export const PO_STATUSES = ['requested', 'approved', 'partially_received', 'received', 'cancelled'] as const;
export type PoStatus = (typeof PO_STATUSES)[number];

const sum = (xs: readonly { qty: number }[]) => xs.reduce((s, x) => s + x.qty, 0);

/** On hand = everything received (including the opening count) less everything taken out. */
export function onHand(stockIns: readonly { qty: number }[], stockOuts: readonly { qty: number }[]): number {
  return sum(stockIns) - sum(stockOuts);
}

/** Low once on hand falls to the reorder level. A level of 0 never warns. */
export function isLowStock(qty: number, reorderLevel: number): boolean {
  return reorderLevel > 0 && qty <= reorderLevel;
}

export function stockOutProblem(qty: number, available: number): string | null {
  if (qty > available) return available > 0 ? `Only ${available} on hand.` : 'None on hand.';
  return null;
}

export type ItemKind = 'consumable' | 'reusable' | 'equipment';

/**
 * Where an Item's stock is. Storage holds purchases until the Super Admin
 * sends them; a Turnover is in transit until the Shop receives it, and any
 * shortfall stays counted in Storage. Shop Stock is only what was received.
 * A Return goes the other way: gone from the Shop once sent, in Storage once
 * the Super Admin receives it, and any shortfall is the Shop's again.
 */
export function stockLevels(m: {
  storageIns: number;
  shopIns: number;
  /** Turnovers sent and not yet received. */
  inTransit: number;
  /** Quantity actually received from Turnovers. */
  received: number;
  storageOuts: number;
  shopOuts: number;
  /** Returns sent and not yet received. */
  returning?: number;
  /** Quantity actually received from Returns. */
  returned?: number;
}): { storage: number; inTransit: number; shop: number; returning: number } {
  const { returning = 0, returned = 0 } = m;
  return {
    storage: m.storageIns - m.inTransit - m.received - m.storageOuts + returned,
    inTransit: m.inTransit,
    shop: m.shopIns + m.received - m.shopOuts - returning - returned,
    returning,
  };
}

/** Discard is for Reusable Supplies and Equipment at the Shop; a Consumable counts as used once Received. */
export function discardProblem(itemKind: ItemKind, qty: number, available: number): string | null {
  if (itemKind === 'consumable') return 'Consumables count as used once the shop receives them.';
  if (qty > available) return available > 0 ? `Only ${available} at the shop.` : 'None at the shop.';
  return null;
}

/**
 * The Receptionist returns only Reusable Supplies and Equipment. The Super Admin may also take back a
 * Consumable received by mistake, once its Use is removed.
 */
export function returnProblem(itemKind: ItemKind, qty: number, available: number, isOwner: boolean): string | null {
  if (itemKind === 'consumable' && !isOwner) return 'Consumables count as used once received. Ask the owner.';
  if (qty > available) return available > 0 ? `Only ${available} at the shop.` : 'None at the shop.';
  return null;
}

/** The Super Admin can send only what Storage has. */
export function turnoverProblem(qty: number, inStorage: number): string | null {
  if (qty > inStorage) return inStorage > 0 ? `Only ${inStorage} in storage. Record the purchase first.` : 'None in storage. Record the purchase first.';
  return null;
}

/** A Turnover or a Return: up to what was sent; less is a shortfall. */
export function receiveTurnoverProblem(receivedQty: number, sentQty: number): string | null {
  if (receivedQty > sentQty) return `Only ${sentQty} were sent.`;
  return null;
}

export type PoLine = { id: string; qty: number; received: number };

/** A delivery may not bring more of a line than is still to come. */
export function receiveProblem(lines: readonly PoLine[], delivery: readonly { lineId: string; qty: number }[]): string | null {
  if (!delivery.some((d) => d.qty > 0)) return 'Enter at least one quantity received.';
  for (const d of delivery) {
    const line = lines.find((l) => l.id === d.lineId);
    if (!line) return 'That line is not on this order.';
    if (d.qty > line.qty - line.received) return `Only ${line.qty - line.received} still to come on a line.`;
  }
  return null;
}

/** After a delivery: received once every line is complete, otherwise partially received. */
export function statusAfterDelivery(lines: readonly PoLine[]): PoStatus {
  return lines.every((l) => l.received >= l.qty) ? 'received' : 'partially_received';
}

/** Which moves an order may make from its current status. */
export function poCan(status: PoStatus, action: 'approve' | 'receive' | 'cancel'): boolean {
  switch (action) {
    case 'approve':
      return status === 'requested';
    case 'receive':
      return status === 'approved' || status === 'partially_received';
    case 'cancel':
      return status === 'requested' || status === 'approved' || status === 'partially_received';
  }
}
