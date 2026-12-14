import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/** Key/value facts about the deployed database itself, e.g. schema_version. */
export const appMeta = sqliteTable('app_meta', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

/** The business's own name and logo; one row, shown before anyone logs in. */
export const branding = sqliteTable('branding', {
  id: integer('id').primaryKey(),
  businessName: text('business_name'),
  /** A small image as a data URL, shrunk in the browser. */
  logo: text('logo'),
  /** On the printed payroll summary; not shown publicly. */
  contactNumber: text('contact_number'),
  address: text('address'),
  /** Who signs a Certificate of Employment, e.g. the owner; kept here so no name is written into the code. */
  signatoryName: text('signatory_name'),
  signatoryTitle: text('signatory_title'),
  updatedAt: text('updated_at').notNull(),
  updatedBy: text('updated_by'),
});
