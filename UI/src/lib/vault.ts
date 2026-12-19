import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';

const KEY = ['vault'] as const;

export type VaultLogLine = { id: number; at: string; what: 'viewed' | 'changed' | 'wrong_password'; who: string };

/** Whether a Vault Code is saved, since when, and whether the server has the key for one; never the code. */
export const useVault = (enabled = true) => useQuery({ queryKey: KEY, queryFn: () => api<{ updatedAt: string | null; ready: boolean }>('/vault'), enabled });

export const useVaultLog = () => useQuery({ queryKey: [...KEY, 'log'], queryFn: () => api<{ log: VaultLogLine[] }>('/vault/log') });

/** The code itself, for one's own login password. It is dropped from memory once the caller resets it. */
export function useRevealVault() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (password: string) => api<{ code: string }>('/vault/reveal', { body: { password } }),
    gcTime: 0,
    onSettled: () => qc.invalidateQueries({ queryKey: KEY }),
  });
}

export function useSaveVault() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (code: string) => api('/vault', { method: 'PUT', body: { code } }),
    gcTime: 0,
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  });
}
