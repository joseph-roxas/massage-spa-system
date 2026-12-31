import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ADDED_SERVICE_FREE_CANCEL_MIN } from '@spa/domain';
import { Alert, Badge, Button, Card, td, th } from '../../components/ui';
import { api } from '../../lib/api';
import { manilaTime } from '../../lib/attendance';
import { longDate } from '../../lib/format';

type Cancelled = {
  id: string;
  businessDay: string;
  guestName: string | null;
  serviceName: string;
  therapistName: string | null;
  startedAt: string | null;
  doneAt: string | null;
  cancelReason: string | null;
  ranMin: number;
};

/** Added Services the desk cancelled before payment; one that ran past the free minutes is only for a mistake, so ask the Therapist. */
export function CancelledAddedServices() {
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: ['cancelled-added'],
    queryFn: () => api<{ entries: Cancelled[] }>('/bookings/cancelled-added'),
  });
  const check = useMutation({
    mutationFn: (ids: string[]) => api('/bookings/cancelled-added/checked', { body: { ids } }),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['cancelled-added'] });
      qc.invalidateQueries({ queryKey: ['attention'] });
    },
  });
  const entries = list.data?.entries ?? [];
  if (!entries.length) return null;

  return (
    <Card
      title={`Added services cancelled by the desk (${entries.length})`}
      actions={
        <Button variant="secondary" className="h-8 px-3" disabled={check.isPending} onClick={() => check.mutate(entries.map((e) => e.id))}>
          Mark all checked
        </Button>
      }
    >
      <p className="mb-3 text-sm text-stone-600">
        The guest paid nothing for these and the therapist earns nothing. A guest may change their mind within {ADDED_SERVICE_FREE_CANCEL_MIN} minutes; one in red ran longer, so it should only
        have been a service entered by mistake. Check with the therapist.
      </p>
      {check.error && <Alert>{check.error.message}</Alert>}
      <table className="stack w-full">
        <thead>
          <tr className="border-b border-stone-200">
            <th className={th}>Day</th>
            <th className={th}>Ran</th>
            <th className={th}>Guest and service</th>
            <th className={th}>Therapist</th>
            <th className={th}>Why</th>
            <th className={th} />
          </tr>
        </thead>
        <tbody className="divide-y divide-stone-100">
          {entries.map((e) => {
            const long = e.ranMin > ADDED_SERVICE_FREE_CANCEL_MIN;
            return (
              <tr key={e.id} className={long ? 'bg-red-50' : undefined}>
                <td data-l="Day" className={`${td} whitespace-nowrap`}>{longDate(e.businessDay)}</td>
                <td data-l="Ran" className={`${td} whitespace-nowrap tabular-nums`}>
                  {e.startedAt ? (
                    <>
                      {manilaTime(e.startedAt)}–{e.doneAt ? manilaTime(e.doneAt) : '?'} · {long ? <Badge tone="red">{e.ranMin} min</Badge> : `${e.ranMin} min`}
                    </>
                  ) : (
                    'Not started'
                  )}
                </td>
                <td data-t className={td}>
                  {e.guestName || 'Walk-in guest'} · {e.serviceName}
                </td>
                <td data-l="Therapist" className={td}>{e.therapistName}</td>
                <td data-l="Why" className={td}>{e.cancelReason}</td>
                <td className={`${td} text-right`}>
                  <Button variant="secondary" className="h-8 px-3" disabled={check.isPending} onClick={() => check.mutate([e.id])}>
                    Checked
                  </Button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Card>
  );
}
