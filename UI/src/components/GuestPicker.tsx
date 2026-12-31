import { useEffect, useRef, useState } from 'react';
import { phoneKey } from '@spa/domain';
import { Badge, Button, Checkbox, Field, Input } from './ui';
import { lastVisitLabel, useGuestMatches, useGuests, visitsLabel, type GuestListed } from '../lib/guests';

/** Who a Booking or Voucher sale is for: a picked Guest Record, a new one saved from the typed name, or just a name. */
export type GuestChoice = {
  guestId: string | null;
  guestName: string;
  guestPhone: string;
  saveGuest: boolean;
  /** The desk asked: not the saved Guest with this name or phone. */
  differentGuest?: boolean;
  /** Keep the typed phone on the picked Guest Record. */
  savePhone?: boolean;
};

export const NO_GUEST: GuestChoice = { guestId: null, guestName: '', guestPhone: '', saveGuest: true };

/** The fields a booking or sale request sends for the chosen Guest. */
export const guestBody = (g: GuestChoice) => ({ guestId: g.guestId, guestName: g.guestName, guestPhone: g.guestPhone, ...guestSaving(g) });

/** What to save: a new Guest Record, or a new phone on the picked one. */
export const guestSaving = (g: GuestChoice) => ({
  saveGuest: !g.guestId && g.saveGuest && !!g.guestName.trim(),
  differentGuest: !g.guestId && !!g.differentGuest,
  savePhone: !!g.guestId && !!g.savePhone,
});

/**
 * Typing a name or phone lists matching Guest Records to pick; otherwise the
 * typed name is saved as a new record unless the box is unticked. When a saved
 * Guest has that very name or phone, the desk must first say whether it is them.
 */
export function GuestPicker({
  value,
  onChange,
  nameLabel = 'Guest name',
  required,
  phoneRequired,
  onPicked,
}: {
  value: GuestChoice;
  onChange: (g: GuestChoice) => void;
  nameLabel?: string;
  required?: boolean;
  /** A Home Service needs a number to call. */
  phoneRequired?: boolean;
  /** A saved Guest Record was picked, with all it holds (such as the address). */
  onPicked?: (g: GuestListed) => void;
}) {
  const [picked, setPicked] = useState<GuestListed | null>(null);
  const [focused, setFocused] = useState(false);
  const term = value.guestName.trim().length >= 2 ? value.guestName.trim() : value.guestPhone.trim().length >= 3 ? value.guestPhone.trim() : '';
  const matches = useGuests(term, !value.guestId && term !== '');
  const found = (matches.data?.guests ?? []).slice(0, 6);
  const [name, phone] = [value.guestName.trim(), value.guestPhone.trim()];
  const asking = !value.guestId && name.length >= 2 && !value.differentGuest;
  const same = useGuestMatches(name, phone, asking);
  const sameFound = asking ? (same.data?.guests ?? []) : [];
  // Holds the form until the question is answered: a new record is only saved once it is known to be someone else.
  const nameBox = useRef<HTMLDivElement>(null);
  const hold = !asking || !value.saveGuest ? '' : sameFound.length ? 'Is this the same guest? Answer below first.' : same.isPending ? 'Checking the saved guests. Try again in a moment.' : '';
  useEffect(() => nameBox.current?.querySelector('input')?.setCustomValidity(hold), [hold]);

  const pick = (g: GuestListed) => {
    // A full phone typed for a Guest saved with another, or none, is kept for this booking and can be saved.
    const typed = phoneKey(phone) && phoneKey(phone) !== phoneKey(g.phone) ? phone : null;
    setPicked(g);
    onChange({ guestId: g.id, guestName: g.name, guestPhone: typed ?? g.phone ?? '', saveGuest: false, differentGuest: false, savePhone: !!typed && !g.phone });
    onPicked?.(g);
  };

  if (value.guestId && picked) {
    return (
      <div className="space-y-2 rounded-md border border-teal-200 bg-teal-50/60 px-3 py-2 text-sm">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="font-medium">
              {picked.name} {picked.isRegular && <Badge tone="teal">Regular</Badge>} {picked.unpaidFlagAt && <Badge tone="red">Unpaid cancellation</Badge>}
            </p>
            {picked.unpaidFlagAt && <p className="text-xs text-red-700">Did not pay for a home service: {picked.unpaidFlagNote}</p>}
            <p className="text-xs text-stone-600">
              {[picked.phone, visitsLabel(picked), picked.statutoryIdMasked && `ID ${picked.statutoryIdMasked}`].filter(Boolean).join(' · ')}
            </p>
          </div>
          <button
            type="button"
            className="text-xs text-stone-500 underline"
            onClick={() => {
              setPicked(null);
              onChange({ ...value, guestId: null, saveGuest: true, savePhone: false });
            }}
          >
            Change
          </button>
        </div>
        {phoneKey(phone) && phoneKey(phone) !== phoneKey(picked.phone) && (
          <Checkbox label={`Save ${phone} as their phone number${picked.phone ? ` instead of ${picked.phone}` : ''}`} checked={!!value.savePhone} onChange={(e) => onChange({ ...value, savePhone: e.target.checked })} />
        )}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div ref={nameBox} className="relative grid sm:grid-cols-2 gap-3">
        <Field label={nameLabel}>
          <Input
            required={required}
            value={value.guestName}
            autoComplete="off"
            onFocus={() => setFocused(true)}
            onBlur={() => setTimeout(() => setFocused(false), 150)}
            // The list would cover the question the form is held for.
            onInvalid={() => setTimeout(() => setFocused(false))}
            onChange={(e) => onChange({ ...value, guestName: e.target.value, differentGuest: false })}
          />
        </Field>
        <Field label={phoneRequired ? 'Phone' : 'Phone (optional)'}>
          <Input
            required={phoneRequired}
            inputMode="tel"
            value={value.guestPhone}
            autoComplete="off"
            onFocus={() => setFocused(true)}
            onBlur={() => setTimeout(() => setFocused(false), 150)}
            onChange={(e) => onChange({ ...value, guestPhone: e.target.value, differentGuest: false })}
          />
        </Field>
        {focused && found.length > 0 && (
          <ul className="absolute left-0 right-0 top-full z-10 mt-1 divide-y divide-stone-100 overflow-hidden rounded-md border border-stone-200 bg-white text-sm shadow-lg">
            {found.map((g) => (
              <li key={g.id}>
                <button
                  type="button"
                  className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left hover:bg-teal-50"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(g)}
                >
                  <span>
                    <span className="font-medium">{g.name}</span>
                    {g.phone && <span className="text-stone-500"> · {g.phone}</span>}
                  </span>
                  <span className="text-xs text-stone-500">
                    {g.unpaidFlagAt && <Badge tone="red">Unpaid cancellation</Badge>} {g.isRegular && <Badge tone="teal">Regular</Badge>} {visitsLabel(g)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {sameFound.length > 0 && (
        <div role="group" aria-label="Is this the same guest?" className="space-y-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm">
          <p className="font-medium">Is this the same guest?</p>
          <p className="text-xs text-stone-600">Check the phone number, or ask when they last came.</p>
          <ul className="max-h-56 divide-y divide-amber-200 overflow-y-auto">
            {sameFound.map((g) => (
              <li key={g.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>
                  <span className="font-medium">{g.name}</span> {g.unpaidFlagAt && <Badge tone="red">Unpaid cancellation</Badge>} {g.isRegular && <Badge tone="teal">Regular</Badge>}
                  <span className="block text-xs text-stone-600">
                    {[g.phone ? `${g.phone}${g.same.phone ? ' (same number)' : ''}` : 'no phone saved', lastVisitLabel(g)].join(' · ')}
                  </span>
                </span>
                <Button type="button" variant="secondary" className="h-8" onClick={() => pick(g)}>
                  Yes, same guest
                </Button>
              </li>
            ))}
          </ul>
          <Button type="button" variant="secondary" className="h-8" onClick={() => onChange({ ...value, differentGuest: true })}>
            No, a different guest
          </Button>
        </div>
      )}
      {value.guestName.trim() && (
        <Checkbox label="Save as a new Guest Record" checked={value.saveGuest} onChange={(e) => onChange({ ...value, saveGuest: e.target.checked })} />
      )}
    </div>
  );
}
