import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';

export type StaffContact = {
  id: string;
  lastName: string;
  firstName: string;
  address: string | null;
  contactNumber: string | null;
  emergencyName: string | null;
  emergencyRelationship: string | null;
  emergencyNumber: string | null;
};
type Details = { id: string; name: string; contactPerson: string | null; address: string | null; availability: string | null; notes: string | null };
/** Someone the shop buys from or calls for a service; the same records Inventory uses. */
export type VendorContact = Details & { contact: string | null; sellsItems: boolean; active: boolean };
export type Agency = Details & { purpose: string | null; phones: string | null; emergency: boolean; checkedOn: string | null };

export const useStaffContacts = () => useQuery({ queryKey: ['phonebook', 'staff'], queryFn: () => api<{ staff: StaffContact[] }>('/phonebook/staff') });
export const useVendorContacts = () => useQuery({ queryKey: ['phonebook', 'vendors'], queryFn: () => api<{ vendors: VendorContact[] }>('/phonebook/vendors') });
export const useAgencies = () => useQuery({ queryKey: ['phonebook', 'agencies'], queryFn: () => api<{ agencies: Agency[] }>('/phonebook/agencies') });

export function usePhonebookAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (req: { path: string; method?: string; body?: unknown }) => api<{ id?: string }>(req.path, { method: req.method ?? 'POST', body: req.body ?? {} }),
    onSuccess: () => {
      // Guests, Vendors and Staff are the same records the Guests page, Inventory and Settings → Staff show.
      for (const key of ['phonebook', 'guests', 'inventory']) qc.invalidateQueries({ queryKey: [key] });
      qc.invalidateQueries({ queryKey: ['settings', 'staff'] });
    },
  });
}
