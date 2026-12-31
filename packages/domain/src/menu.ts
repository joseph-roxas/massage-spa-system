import { can, type Capability, type Role } from './permissions';

export type MenuItem = { to: string; label: string; capability?: Capability; hideFor?: readonly Role[] };
export type MenuGroup = { heading: string | null; items: MenuItem[] };

const FRONT_DESK_ROLES: readonly Role[] = ['receptionist', 'reliever'];

/**
 * The side menu, in groups under small headings. Each entry appears only for roles that hold its capability,
 * and not for the roles it is hidden from. Help has no heading and sits last for everyone.
 */
const MENU: { heading: string | null; items: MenuItem[] }[] = [
  {
    heading: 'Today',
    items: [
      { to: '/', label: 'Dashboard', capability: 'reports.all' },
      { to: '/front-desk', label: 'Front Desk' },
      { to: '/home-service', label: 'Home Service', capability: 'bookings.manage' },
      { to: '/guests', label: 'Guests', capability: 'bookings.manage' },
      { to: '/vouchers', label: 'Vouchers', capability: 'sales.manage' },
      { to: '/cash', label: 'Cash', capability: 'cashouts.record' },
    ],
  },
  {
    heading: 'Staff',
    items: [
      { to: '/dtr', label: 'Time Records', capability: 'dtr.correct.therapist' },
      { to: '/payroll', label: 'Payroll', capability: 'payroll.therapist.generate' },
      { to: '/leave', label: 'Leave', capability: 'leave.approve' },
      // The Super Admin holds every capability but has no payslips of her own.
      { to: '/my-pay', label: 'My Pay', capability: 'payroll.view_own', hideFor: ['super_admin'] },
      { to: '/my-leave', label: 'My Leave', capability: 'leave.file', hideFor: ['super_admin'] },
    ],
  },
  {
    heading: 'Shop',
    items: [
      { to: '/inventory', label: 'Inventory', capability: 'inventory.stock_out' },
      { to: '/expenses', label: 'Expenses', capability: 'expenses.manage' },
      { to: '/phonebook', label: 'Phonebook', capability: 'phonebook.use' },
      { to: '/price-list', label: 'Price List', hideFor: FRONT_DESK_ROLES },
    ],
  },
  {
    heading: 'Reports',
    items: [
      { to: '/reports', label: 'Reports', capability: 'reports.daily' },
      { to: '/finance', label: 'Finance', capability: 'reports.all' },
    ],
  },
  {
    heading: 'Owner tools',
    items: [
      { to: '/admin/correct-sales', label: 'Correct sales', capability: 'day.reopen' },
      { to: '/paper-sheet', label: 'Paper backup', capability: 'bookings.manage', hideFor: FRONT_DESK_ROLES },
      // Users and Hidden pages (Go-live, Nov 2–8 entry, This year's records) are tabs in it.
      { to: '/settings', label: 'Settings', capability: 'settings.manage' },
    ],
  },
  { heading: null, items: [{ to: '/help', label: 'Help' }] },
];

/** The menu one role sees: its groups in order, each with only the pages it may open; empty groups are left out. */
export function menuFor(role: Role): MenuGroup[] {
  return MENU.map((g) => ({
    heading: g.heading,
    items: g.items.filter((i) => (!i.capability || can(role, i.capability)) && !i.hideFor?.includes(role)),
  })).filter((g) => g.items.length > 0);
}

/** The pages most often needed away from the shop: big buttons at the top of the menu on a phone. */
const PHONE_SHORTCUTS: readonly string[] = ['/front-desk', '/admin/correct-sales', '/payroll', '/cash'];

/** The shortcuts one role may open, in their fixed order. */
export function phoneShortcutsFor(role: Role): MenuItem[] {
  const items = menuFor(role).flatMap((g) => g.items);
  return PHONE_SHORTCUTS.flatMap((to) => items.filter((i) => i.to === to));
}
