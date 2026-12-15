import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { users } from './users';

/** Government agencies and utilities the shop may need to call. Guests, Vendors and Staff have records of their own. */
export const agencies = sqliteTable('agencies', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  /** What to call them for, in plain words. */
  purpose: text('purpose'),
  contactPerson: text('contact_person'),
  address: text('address'),
  /** One or more numbers, separated by commas. */
  phones: text('phones'),
  availability: text('availability'),
  notes: text('notes'),
  /** Listed first: the ones to call when something is happening right now. */
  emergency: integer('emergency', { mode: 'boolean' }).notNull().default(false),
  /** The day someone last called and found the numbers right; null until then, and again when they change. */
  checkedOn: text('checked_on'),
  checkedBy: text('checked_by').references(() => users.id),
  createdAt: text('created_at').notNull(),
  createdBy: text('created_by').references(() => users.id),
});
