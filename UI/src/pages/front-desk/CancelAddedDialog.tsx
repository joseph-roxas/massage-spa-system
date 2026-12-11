import { useState, type FormEvent } from 'react';
import { ADDED_SERVICE_FREE_CANCEL_MIN } from '@spa/domain';
import { Alert, Button, Field, Input } from '../../components/ui';
import { Modal } from '../../components/Modal';
import { useDeskAction } from '../../lib/front-desk';

export type CancelAdded = { id: string; serviceName: string; therapistName: string | null; startedAt: string | null; doneAt?: string | null };

/** Minutes an Added Service has run: up to its end if it is done, else up to now. */
function ranMinutes(b: CancelAdded) {
  if (!b.startedAt) return 0;
  const end = b.doneAt ? new Date(b.doneAt).getTime() : Date.now();
  return Math.max(0, Math.floor((end - new Date(b.startedAt).getTime()) / 60_000));
}

/**
 * Calls off an Added Service before it is paid: the Guest pays nothing for it and the Therapist earns nothing.
 * Past the free minutes it is only for one entered by mistake; the Super Admin sees each one on Needs Attention.
 */
export function CancelAddedDialog({ booking, onClose }: { booking: CancelAdded; onClose: () => void }) {
  const act = useDeskAction();
  const [reason, setReason] = useState('');
  const ran = ranMinutes(booking);
  const late = ran > ADDED_SERVICE_FREE_CANCEL_MIN;

  return (
    <Modal title={`Cancel added service · ${booking.serviceName}`} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          act.mutate({ path: `/bookings/${booking.id}/cancel`, body: { reason } }, { onSuccess: onClose });
        }}
      >
        <p className="text-sm text-stone-600">
          {booking.startedAt ? `Under way for ${ran} min` : 'Not started yet'}
          {booking.therapistName ? ` with ${booking.therapistName}` : ''}. The guest pays nothing for it, the therapist earns nothing for it, and the Super Admin is told.
        </p>
        {late && (
          <Alert>
            Past {ADDED_SERVICE_FREE_CANCEL_MIN} minutes: only cancel if this was entered by mistake. A guest who stops now pays the whole service.
          </Alert>
        )}
        {act.error && <Alert>{act.error.message}</Alert>}
        <Field label="Why">
          <Input required autoFocus minLength={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={late ? 'e.g. added to the wrong guest' : 'e.g. guest had to leave'} />
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Go back
          </Button>
          <Button type="submit" disabled={act.isPending || reason.trim().length < 3}>
            Cancel added service
          </Button>
        </div>
      </form>
    </Modal>
  );
}
