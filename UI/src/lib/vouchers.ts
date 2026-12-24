import type { VoucherListFilter, VoucherSaleFilter } from '@spa/domain';
import { useQuery } from '@tanstack/react-query';
import type { Paging } from '../components/ui';
import { api } from './api';
import type { PaymentLine } from './sales';

export type VoucherStatus = 'in_shop' | 'unused' | 'redeemed' | 'used_before_golive' | 'voided';

export const VOUCHER_STATUS_LABELS: Record<VoucherStatus, string> = {
  in_shop: 'In shop, not sold',
  unused: 'Sold, unused',
  redeemed: 'Used',
  used_before_golive: 'Used before go-live',
  voided: 'Cancelled',
};

export type Voucher = {
  id: string;
  serial: string;
  cardNo: number | null;
  /** Null for a Standard card not sold yet: its Service is chosen at the sale. */
  serviceId: string | null;
  serviceName: string | null;
  isStandard: boolean;
  isFree: boolean;
  status: VoucherStatus;
  imported: boolean;
  redeemedAt: string | null;
  usedBeforeOn: string | null;
  usedBeforeNote: string | null;
  buyerName: string | null;
  soldOn: string | null;
  voidReason: string | null;
  createdAt: string;
};

export type VoucherSale = {
  id: string;
  businessDay: string;
  status: 'paid' | 'voided';
  serviceName: string;
  buyerName: string | null;
  buyerPhone: string | null;
  qtyPaid: number;
  qtyFree: number;
  unitPrice: number;
  total: number;
  createdAt: string;
  used: number;
  /** In the order used; `free` once all the paid ones were used. */
  vouchers: { serial: string; status: VoucherStatus; redeemedAt: string | null; free: boolean }[];
  payments: PaymentLine[];
};

export type Endorsement = {
  id: string;
  /** Null for Standard cards. */
  serviceId: string | null;
  serviceName: string;
  fromNo: number;
  toNo: number;
  count: number;
  firstSerial: string;
  lastSerial: string;
  endorsedOn: string;
  note: string | null;
  receivedAt: string | null;
  receiveNote: string | null;
};

/** The Bundle of a Voucher typed in at checkout. */
export type VoucherBundle = {
  buyerName: string | null;
  buyerPhone: string | null;
  soldOn: string | null;
  qtyPaid: number | null;
  vouchers: { serial: string; redeemedAt: string | null; free: boolean }[];
  thisIsFree: boolean;
};

export const useVouchers = (filter: { q?: string; status?: VoucherStatus | ''; show?: VoucherListFilter | ''; serviceId?: string; standard?: boolean }, enabled = true) =>
  useQuery({
    queryKey: ['vouchers', filter],
    queryFn: () => {
      const params = new URLSearchParams();
      if (filter.q?.trim()) params.set('q', filter.q.trim());
      if (filter.status) params.set('status', filter.status);
      if (filter.show) params.set('show', filter.show);
      if (filter.serviceId) params.set('serviceId', filter.serviceId);
      if (filter.standard) params.set('standard', '1');
      return api<{ vouchers: Voucher[] }>(`/vouchers?${params}`);
    },
    placeholderData: (prev) => prev,
    enabled,
  });

/** Stands for the Standard cards where a Service is picked. */
export const STANDARD = 'standard';

/** Unsold cards at the shop, per Service (null for Standard cards); a Service with none is left out. Also the Standard cards' code. */
export const useUnsoldCounts = () =>
  useQuery({ queryKey: ['vouchers', 'unsold-counts'], queryFn: () => api<{ counts: { serviceId: string | null; count: number }[]; standardPrefix: string }>('/vouchers/unsold-counts') });

/** Look up a card: the matching cards, a page at a time. */
export const useVoucherPage = (filter: { q: string; show: VoucherListFilter | ''; serviceId: string; page: number }) =>
  useQuery({
    queryKey: ['vouchers', 'page', filter],
    queryFn: () => {
      const params = new URLSearchParams({ page: String(filter.page) });
      if (filter.q.trim()) params.set('q', filter.q.trim());
      if (filter.show) params.set('show', filter.show);
      if (filter.serviceId === STANDARD) params.set('standard', '1');
      else if (filter.serviceId) params.set('serviceId', filter.serviceId);
      return api<{ vouchers: Voucher[] } & Paging>(`/vouchers?${params}`);
    },
    placeholderData: (prev) => prev,
  });

export const useVoucherSales = (filter: { from: string; to: string; use: VoucherSaleFilter | ''; q: string; page: number }) =>
  useQuery({
    queryKey: ['voucher-sales', filter],
    queryFn: () => {
      const params = new URLSearchParams({ from: filter.from, to: filter.to, page: String(filter.page) });
      if (filter.use) params.set('use', filter.use);
      if (filter.q.trim()) params.set('q', filter.q.trim());
      return api<{ voucherSales: VoucherSale[] } & Paging>(`/voucher-sales?${params}`);
    },
    placeholderData: (prev) => prev,
  });

export const useEndorsements = () =>
  useQuery({ queryKey: ['vouchers', 'endorsements'], queryFn: () => api<{ endorsements: Endorsement[] }>('/voucher-endorsements') });
