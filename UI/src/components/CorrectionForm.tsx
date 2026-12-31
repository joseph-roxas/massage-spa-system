import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { longDate, parsePesos, peso } from '../lib/format';
import { Alert, Button, Field, Input } from './ui';

type DayFigures = { expectedCash: number; expectedGcash: number; countedCash: number | null; variance: number | null };
type SaleFigures = { discountType: string; amountDue: number; commissionAmount: number };

/** What a correction would do, worked out by the API; the screen never does its own sums. */
type Answer = {
  token: string;
  effect: {
    sale: { before: SaleFigures | null; after: SaleFigures | null } | null;
    move: { cash: number; gcash: number };
    day: { before: DayFigures; after: DayFigures } | null;
    onCall: { displayName: string; before: number; after: number } | null;
  };
};

/** A closed day a correction left short or over. */
export type CountCheck = { day: string; variance: number };

export const DISCOUNT_LABELS: Record<string, string> = { none: 'None', promo: 'Promo', senior: 'Senior Citizen', pwd: 'PWD', voucher: 'Voucher', unpaid: 'Unpaid cancellation', complimentary: 'Complimentary' };

export function varianceText(v: number) {
  return v === 0 ? 'none' : v > 0 ? `over ${peso(v)}` : `short ${peso(-v)}`;
}

const PREVIEW = 'correction-preview';

/** The full-width box where one correction is made. */
export function Strip({ title, children, onSubmit, onCancel, pending, disabled, note, submitLabel = 'Save', cancelLabel = 'Cancel' }: { title: string; children?: ReactNode; onSubmit: () => void; onCancel: () => void; pending: boolean; disabled?: boolean; note?: ReactNode; submitLabel?: string; cancelLabel?: string }) {
  return (
    <form
      className="rounded-md border border-teal-200 bg-white p-3"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <p className="mb-2 text-sm font-semibold text-stone-800">{title}</p>
      <div className="flex flex-wrap items-end gap-3 max-sm:[&>*]:w-full">
        {children}
        <div className="flex gap-3 max-sm:[&>*]:flex-1">
        <Button type="submit" disabled={pending || disabled}>
          {submitLabel}
        </Button>
        <Button type="button" variant="secondary" onClick={onCancel}>
          {cancelLabel}
        </Button>
        </div>
      </div>
      {note && <div className="mt-2 space-y-1 text-sm text-stone-600">{note}</div>}
    </form>
  );
}

function ReasonField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <Field label="Why">
      <div className="sm:w-64">
        <Input required minLength={3} value={value} onChange={(e) => onChange(e.target.value)} />
      </div>
    </Field>
  );
}

/**
 * One correction that moves money: shows what it will do before it is saved, asks why, then saves exactly what
 * was shown (the API refuses if the sale or day has changed since). `ready` is false until there is something to
 * preview; `saveBody` adds what only saving needs, such as a GCash reference still being typed.
 */
export function CorrectionForm({
  title,
  day,
  path,
  body,
  saveBody,
  ready = true,
  blocked = false,
  note,
  children,
  onCancel,
  onSaved,
}: {
  title: string;
  /** The Business Day being corrected. */
  day: string;
  path: string;
  body: Record<string, unknown>;
  saveBody?: (reason: string) => Record<string, unknown>;
  ready?: boolean;
  blocked?: boolean;
  note?: ReactNode;
  children?: ReactNode;
  onCancel: () => void;
  onSaved: (check: CountCheck | null) => void;
}) {
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const preview = useQuery({
    queryKey: [PREVIEW, path, body],
    queryFn: () => api<Answer>(path, { body: { ...body, preview: true } }),
    enabled: ready,
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
  const save = useMutation({
    mutationFn: () => api<Answer>(path, { body: { ...body, ...saveBody?.(reason), reason, previewed: preview.data?.token } }),
    onSuccess: ({ effect }) => {
      const variance = effect.day?.after.variance ?? 0;
      onSaved(variance !== 0 ? { day, variance } : null);
      // A correction reaches sales, the day, cash, payroll and reports, so everything on screen is read again.
      void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== PREVIEW });
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'preview_stale') void preview.refetch();
    },
  });
  const p = ready ? preview.data : undefined;
  const error = save.error ?? (ready ? preview.error : null);
  return (
    <div className="space-y-2">
      {error && <Alert>{error.message}</Alert>}
      <Strip
        title={title}
        onSubmit={() => save.mutate()}
        onCancel={onCancel}
        pending={save.isPending || preview.isFetching}
        disabled={!p || blocked}
        note={
          note || p ? (
            <>
              {note && <div>{note}</div>}
              {p && <EffectLines effect={p.effect} />}
            </>
          ) : null
        }
      >
        {children}
        <ReasonField value={reason} onChange={setReason} />
      </Strip>
    </div>
  );
}

function EffectLines({ effect: { sale, move, day, onCall } }: { effect: Answer['effect'] }) {
  const { before, after } = sale ?? { before: null, after: null };
  const moved = move.cash !== 0 || move.gcash !== 0;
  return (
    <>
      {before && after && (before.amountDue !== after.amountDue || before.discountType !== after.discountType) && (
        <p>
          Price {peso(before.amountDue)} → {peso(after.amountDue)}
          {before.discountType !== after.discountType && ` · discount ${DISCOUNT_LABELS[before.discountType]} → ${DISCOUNT_LABELS[after.discountType]}`}
        </p>
      )}
      {!before && after && (
        <p>
          Price {peso(after.amountDue)}
          {after.discountType !== 'none' && ` after ${DISCOUNT_LABELS[after.discountType]}`}
        </p>
      )}
      {sale && (before?.commissionAmount ?? 0) !== (after?.commissionAmount ?? 0) && (
        <p>
          Commission {peso(before?.commissionAmount ?? 0)} → {peso(after?.commissionAmount ?? 0)}
        </p>
      )}
      {onCall && (
        <p className="font-medium text-amber-900">
          {onCall.after > 0
            ? `${onCall.displayName} was paid at Day Close, so ${peso(onCall.after)} more is owed. It waits on the Front Desk, to be paid from sales cash.`
            : onCall.after < 0
              ? `${onCall.displayName} was paid ${peso(-onCall.after)} too much at Day Close. This is only shown, not collected.`
              : `${onCall.displayName}’s on-call pay comes out right.`}
        </p>
      )}
      {day && moved && (
        <p>
          Expected cash {peso(day.before.expectedCash)} → {peso(day.after.expectedCash)}
          {move.gcash !== 0 && ` · GCash ${peso(day.before.expectedGcash)} → ${peso(day.after.expectedGcash)}`}
          {day.after.countedCash === null ? ' · not counted' : ` · counted stays ${peso(day.after.countedCash)} · variance becomes ${varianceText(day.after.variance ?? 0)}`}
        </p>
      )}
      {day && moved && !!day.after.variance && <p>If the count was typed wrong, you can correct it after saving.</p>}
      {!day && moved && (
        <p>
          {[move.cash && `${peso(Math.abs(move.cash))} ${move.cash > 0 ? 'more' : 'less'} cash`, move.gcash && `${peso(Math.abs(move.gcash))} ${move.gcash > 0 ? 'more' : 'less'} in GCash`].filter(Boolean).join(' and ')} in that
          day’s count.
        </p>
      )}
      {!moved && <p>The day’s cash and GCash don’t change.</p>}
    </>
  );
}

/** Shown after a correction left a closed day short or over. The amount is never filled in: it must be what was really counted. */
export function CountFollowUp({ check, onDone }: { check: CountCheck; onDone: () => void }) {
  const qc = useQueryClient();
  const box = useRef<HTMLDivElement>(null);
  const [counted, setCounted] = useState('');
  const [reason, setReason] = useState('');
  // In braces: newer browsers return a promise here, which React would take for a clean-up.
  useEffect(() => {
    void box.current?.scrollIntoView({ block: 'center' });
  }, []);
  const save = useMutation({
    mutationFn: () => api(`/days/${check.day}/counted`, { body: { countedCash: parsePesos(counted), reason } }),
    onSuccess: () => {
      onDone();
      void qc.invalidateQueries();
    },
  });
  return (
    <div ref={box} className="space-y-2 print:hidden">
      {save.error && <Alert>{save.error.message}</Alert>}
      <Strip
        title={`Saved. ${longDate(check.day)} now shows ${varianceText(check.variance)}.`}
        onSubmit={() => save.mutate()}
        onCancel={onDone}
        pending={save.isPending}
        disabled={parsePesos(counted) === null}
        submitLabel="Correct count"
        cancelLabel="Leave it"
        note="Only if the count was typed wrong: enter the cash that was really in the drawer at closing. Never type a count just to make the numbers match."
      >
        <Field label="Cash really counted (₱)">
          <div className="sm:w-36">
            <Input required inputMode="decimal" value={counted} onChange={(e) => setCounted(e.target.value)} />
          </div>
        </Field>
        <ReasonField value={reason} onChange={setReason} />
      </Strip>
    </div>
  );
}
