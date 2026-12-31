import { describe, expect, it } from 'vitest';
import { menuFor, phoneShortcutsFor } from './menu';
import { findGuides, type HelpGuide } from './help';

const labels = (role: Parameters<typeof menuFor>[0]) => menuFor(role).map((g) => [g.heading, g.items.map((i) => i.label)]);

describe('phoneShortcutsFor', () => {
  it('has only the pages the role may open, in a fixed order', () => {
    expect(phoneShortcutsFor('super_admin').map((i) => i.to)).toEqual(['/front-desk', '/admin/correct-sales', '/payroll', '/cash']);
    expect(phoneShortcutsFor('receptionist').map((i) => i.to)).toEqual(['/front-desk', '/payroll', '/cash']);
  });
});

describe('menuFor', () => {
  it('groups the Super Admin’s menu, Dashboard first and Help last', () => {
    expect(labels('super_admin')).toEqual([
      ['Today', ['Dashboard', 'Front Desk', 'Home Service', 'Guests', 'Vouchers', 'Cash']],
      ['Staff', ['Time Records', 'Payroll', 'Leave']],
      ['Shop', ['Inventory', 'Expenses', 'Phonebook', 'Price List']],
      ['Reports', ['Reports', 'Finance']],
      ['Owner tools', ['Correct sales', 'Paper backup', 'Settings']],
      [null, ['Help']],
    ]);
  });

  it('starts the Receptionist’s menu with Front Desk, with My Pay and no owner tools', () => {
    expect(labels('receptionist')).toEqual([
      ['Today', ['Front Desk', 'Home Service', 'Guests', 'Vouchers', 'Cash']],
      ['Staff', ['Time Records', 'Payroll', 'My Pay', 'My Leave']],
      ['Shop', ['Inventory', 'Phonebook']],
      ['Reports', ['Reports']],
      [null, ['Help']],
    ]);
  });

  it('gives the Reliever no Payroll, My Pay or My Leave', () => {
    expect(labels('reliever')).toEqual([
      ['Today', ['Front Desk', 'Home Service', 'Guests', 'Vouchers', 'Cash']],
      ['Staff', ['Time Records']],
      ['Shop', ['Inventory', 'Phonebook']],
      ['Reports', ['Reports']],
      [null, ['Help']],
    ]);
  });
});

describe('findGuides', () => {
  const guides: HelpGuide[] = [
    { id: 'close', topic: 'Daily routine', title: 'Close the day', roles: ['receptionist', 'reliever', 'super_admin'], steps: ['Record the Cash Handover first.', 'Count what is left in the drawer.'] },
    { id: 'count', topic: 'Fixing mistakes', title: 'Correct the cash count', roles: ['super_admin'], steps: ['Open Correct sales and pick the day.'] },
    { id: 'gcash', topic: 'Daily routine', title: 'Check out with GCash', roles: ['receptionist', 'super_admin'], steps: ['Type the GCash reference.'] },
  ];

  it('shows only the guides written for the role', () => {
    expect(findGuides(guides, 'reliever', '').map((g) => g.id)).toEqual(['close']);
    expect(findGuides(guides, 'super_admin', '').map((g) => g.id)).toEqual(['close', 'count', 'gcash']);
  });

  it('matches every word typed in the steps, in any order and case, including the start of a word', () => {
    expect(findGuides(guides, 'super_admin', 'DRAWER count').map((g) => g.id)).toEqual(['close']);
    expect(findGuides(guides, 'super_admin', 'hand').map((g) => g.id)).toEqual(['close']);
    expect(findGuides(guides, 'receptionist', 'gcash reference').map((g) => g.id)).toEqual(['gcash']);
    expect(findGuides(guides, 'super_admin', 'count').map((g) => g.id)).toEqual(['close', 'count']);
    expect(findGuides(guides, 'receptionist', 'correct sales')).toEqual([]);
  });
});
