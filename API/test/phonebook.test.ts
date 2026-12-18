import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { businessDayOf } from '@spa/domain';
import { loggedIn, PERSON, type Client } from './helpers';

async function json<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

describe('Phonebook', () => {
  let admin: Client;
  let desk: Client;
  beforeEach(async () => {
    admin = await loggedIn('super_admin');
    desk = await loggedIn('receptionist');
  });

  it('shows the desk active staff contacts only, and nothing else of their record', async () => {
    const person = { ...PERSON, kind: 'therapist', therapistClass: 'regular', sssNo: '00-0000000-0', address: 'Test Street', contactNumber: '0917 000 0002', emergencyName: 'Ana Test', emergencyRelationship: 'Mother', emergencyNumber: '0917 000 0003' };
    const { id } = await json<{ id: string }>(await admin.post('/settings/staff', { ...person, firstName: 'Ella', lastName: 'Cruz', displayName: 'Ella C' }));
    const list = async () => (await json<{ staff: Record<string, unknown>[] }>(await desk.get('/phonebook/staff'))).staff.find((s) => s.id === id);
    expect(await list()).toEqual({ id, lastName: 'Cruz', firstName: 'Ella', address: 'Test Street', contactNumber: '0917 000 0002', emergencyName: 'Ana Test', emergencyRelationship: 'Mother', emergencyNumber: '0917 000 0003' });
    expect((await desk.get('/settings/staff')).status).toBe(403);
    await admin.post(`/settings/staff/${id}/leave`, { reason: 'resigned', lastDay: PERSON.hireDate });
    expect(await list()).toBeUndefined();
  });

  it('lets the desk correct how to reach a staff member, never their name', async () => {
    const { id } = await json<{ id: string }>(await admin.post('/settings/staff', { ...PERSON, kind: 'therapist', therapistClass: 'regular', firstName: 'Lia', lastName: 'Ramos', displayName: 'Lia R', contactNumber: '0917 000 0005' }));
    const find = async () => (await json<{ staff: Record<string, unknown>[] }>(await desk.get('/phonebook/staff'))).staff.find((s) => s.id === id);
    const fix = { address: 'New Street', contactNumber: '0917 000 0006', emergencyName: 'Ben Test', emergencyRelationship: 'Brother', emergencyNumber: '0917 000 0007' };
    expect((await desk.send('PATCH', `/phonebook/staff/${id}`, fix)).status).toBe(200);
    expect(await find()).toEqual({ id, lastName: 'Ramos', firstName: 'Lia', ...fix });
    // Clearing a box clears it; the name is never taken here.
    expect((await desk.send('PATCH', `/phonebook/staff/${id}`, { address: '' })).status).toBe(200);
    expect(await find()).toMatchObject({ address: null });
    expect((await desk.send('PATCH', `/phonebook/staff/${id}`, { firstName: 'Other' })).status).toBe(400);
    expect((await desk.send('PATCH', `/phonebook/staff/${id}`, { dailyRate: 1 })).status).toBe(400);
    expect((await admin.send('PATCH', `/phonebook/staff/${id}`, { contactNumber: '0917 000 0008' })).status).toBe(200);
    // It is the Staff record itself, and the change is audited.
    const record = await env.DB.prepare(`SELECT first_name, contact_number FROM staff WHERE id = ?`).bind(id).first();
    expect(record).toEqual({ first_name: 'Lia', contact_number: '0917 000 0008' });
    const audited = await env.DB.prepare(`SELECT count(*) AS n FROM audit_log WHERE action = 'staff.contacts_update' AND entity_id = ?`).bind(id).first<{ n: number }>();
    expect(audited?.n).toBe(3);
    await admin.post(`/settings/staff/${id}/leave`, { reason: 'resigned', lastDay: PERSON.hireDate });
    expect((await desk.send('PATCH', `/phonebook/staff/${id}`, { address: 'Gone' })).status).toBe(404);
  });

  it('lets the desk add and edit vendors, and only the owner hide or delete them', async () => {
    const { id } = await json<{ id: string }>(await desk.post('/phonebook/vendors', { name: 'Cool Air Repair', contact: '0917 000 0004', availability: 'Mon–Sat' }));
    expect((await desk.post('/phonebook/vendors', { name: 'cool air repair' })).status).toBe(409);
    expect((await desk.send('PATCH', `/phonebook/vendors/${id}`, { notes: 'Ask for a quote first' })).status).toBe(200);
    type V = { id: string; notes: string | null; sellsItems: boolean };
    const find = async (who: Client) => (await json<{ vendors: V[] }>(await who.get('/phonebook/vendors'))).vendors.find((v) => v.id === id);
    expect(await find(desk)).toMatchObject({ notes: 'Ask for a quote first', sellsItems: false });
    expect((await desk.post(`/phonebook/vendors/${id}/hidden`, { hidden: true })).status).toBe(403);
    expect((await desk.send('DELETE', `/phonebook/vendors/${id}`)).status).toBe(403);
    expect((await admin.post(`/phonebook/vendors/${id}/hidden`, { hidden: true })).status).toBe(200);
    expect(await find(desk)).toBeUndefined();
    expect(await find(admin)).toBeDefined();
    expect((await admin.send('DELETE', `/phonebook/vendors/${id}`)).status).toBe(200);
    expect(await find(admin)).toBeUndefined();
  });

  it('keeps a vendor with purchases', async () => {
    const { id } = await json<{ id: string }>(await admin.post('/inventory/vendors', { name: 'Oil Supplier Test' }));
    const { id: itemId } = await json<{ id: string }>(await admin.post('/inventory/items', { name: 'Phonebook oil', unit: 'gal', reorderLevel: 0 }));
    expect((await admin.post('/inventory/stock-ins', { itemId, vendorId: id, qty: 1, unitPrice: 10000, purchaseDate: businessDayOf(new Date()) })).status).toBe(201);
    expect((await admin.send('DELETE', `/phonebook/vendors/${id}`)).status).toBe(409);
  });

  it('starts with the agencies unchecked, and new numbers need checking again', async () => {
    type A = { id: string; phones: string | null; checkedOn: string | null };
    const list = async () => (await json<{ agencies: A[] }>(await desk.get('/phonebook/agencies'))).agencies;
    const fire = async () => (await list()).find((a) => a.id === 'agency-fire')!;
    expect((await list()).length).toBeGreaterThanOrEqual(17);
    expect((await fire()).checkedOn).toBeNull();
    expect((await desk.post('/phonebook/agencies/agency-fire/checked', { checked: true })).status).toBe(200);
    expect((await fire()).checkedOn).toBe(businessDayOf(new Date()));
    await desk.send('PATCH', '/phonebook/agencies/agency-fire', { notes: 'Ask for the inspector' });
    expect((await fire()).checkedOn).not.toBeNull();
    await desk.send('PATCH', '/phonebook/agencies/agency-fire', { phones: '(032) 000-0000' });
    expect((await fire()).checkedOn).toBeNull();
    expect((await desk.send('DELETE', '/phonebook/agencies/agency-fire')).status).toBe(403);
    expect((await admin.send('DELETE', '/phonebook/agencies/agency-fire')).status).toBe(200);
  });

  it('keeps a Guest’s address, and deletes only a Guest with nothing on record', async () => {
    const { id } = await json<{ id: string }>(await desk.post('/guests', { name: 'phone guest', phone: '0917 000 0005', address: 'Test Road' }));
    const { guest } = await json<{ guest: { address: string } }>(await desk.get(`/guests/${id}`));
    expect(guest.address).toBe('Test Road');
    expect((await desk.send('DELETE', `/guests/${id}`)).status).toBe(403);
    // A record another was merged into stays.
    const { id: dup } = await json<{ id: string }>(await desk.post('/guests', { name: 'phone guest two' }));
    expect((await admin.post(`/guests/${dup}/merge`, { intoId: id })).status).toBe(200);
    expect((await admin.send('DELETE', `/guests/${id}`)).status).toBe(409);
    const { id: lone } = await json<{ id: string }>(await desk.post('/guests', { name: 'Lone Guest' }));
    expect((await admin.send('DELETE', `/guests/${lone}`)).status).toBe(200);
    expect((await admin.get(`/guests/${lone}`)).status).toBe(404);
  });
});
