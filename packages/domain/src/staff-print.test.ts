import { describe, expect, it } from 'vitest';
import { certificateNote, coeParagraphs, coeProblem, isImageLink, leftLabel, rolesHeld, serviceLength, writtenDate, type PrintPerson, type PrintTerm } from './staff-print';

const term = (t: Partial<PrintTerm> & Pick<PrintTerm, 'kind' | 'startsOn' | 'endsOn'>): PrintTerm => ({ therapistClass: null, isOnCall: false, dailyRate: null, ...t });
const ana: PrintPerson = { firstName: 'Ana', middleName: 'Reyes', lastName: 'Santos', gender: 'female', hireDate: '2021-03-03', resignedOn: null, active: true, leaveReason: null };
const history = [
  term({ kind: 'receptionist', startsOn: '2026-12-14', endsOn: null, dailyRate: 60000 }),
  term({ kind: 'therapist', therapistClass: 'lmt', startsOn: '2024-06-01', endsOn: '2026-12-13' }),
  term({ kind: 'therapist', therapistClass: 'regular', startsOn: '2021-03-03', endsOn: '2024-05-31' }),
];

describe('staff printouts', () => {
  it('spells dates and lengths of service the way a certificate does', () => {
    expect(writtenDate('2026-12-14')).toBe('December 14, 2026');
    expect(serviceLength('2021-03-03', '2026-12-14')).toBe('5 years 9 months');
    expect(serviceLength('2025-12-14', '2026-12-14')).toBe('1 year');
    expect(serviceLength('2026-12-01', '2026-12-14')).toBe('less than a month');
  });

  it('lists the roles held oldest first, joining back-to-back rows of the same role', () => {
    const split = [term({ kind: 'therapist', therapistClass: 'regular', startsOn: '2020-01-01', endsOn: '2020-06-30' }), term({ kind: 'therapist', therapistClass: 'regular', startsOn: '2020-07-01', endsOn: null })];
    expect(rolesHeld(split).map((r) => [r.title, r.from, r.to])).toEqual([['Regular Therapist', '2020-01-01', null]]);
    expect(rolesHeld(history).map((r) => r.title)).toEqual(['Regular Therapist', 'Licensed Massage Therapist', 'Receptionist']);
  });

  it('writes a COE for someone still working, each role with its dates, pay only when asked', () => {
    const [body, closing] = coeParagraphs({ person: ana, terms: history, business: 'Test Spa', purpose: 'bank loan application', includePay: false });
    expect(body).toBe(
      'This is to certify that Ms. Ana Reyes Santos has been employed by Test Spa from March 3, 2021 to the present. She served as a Regular Therapist from March 3, 2021 to May 31, 2024, as a Licensed Massage Therapist from June 1, 2024 to December 13, 2026, and has been a Receptionist since December 14, 2026.',
    );
    expect(closing).toBe('This certification is issued upon her request for bank loan application purposes.');
    const [withPay] = coeParagraphs({ person: ana, terms: history, business: 'Test Spa', purpose: '', includePay: true });
    expect(withPay).toMatch(/Her pay is a daily rate of ₱600\.00\.$/);
  });

  it('writes a COE for someone who has left, to their resign date', () => {
    const left: PrintPerson = { ...ana, firstName: 'Ben', middleName: null, lastName: 'Cruz', gender: 'male', active: false, resignedOn: '2025-08-15' };
    const [body, closing] = coeParagraphs({ person: left, terms: [term({ kind: 'therapist', therapistClass: 'regular', startsOn: '2021-03-03', endsOn: null })], business: 'Test Spa', purpose: '', includePay: true });
    expect(body).toBe('This is to certify that Mr. Ben Cruz was employed by Test Spa from March 3, 2021 to August 15, 2025. He served as a Regular Therapist from March 3, 2021 to August 15, 2025. His last pay was commission on each service.');
    expect(closing).toBe('This certification is issued upon his request for whatever legal purpose it may serve.');
    expect(coeProblem({ ...left, resignedOn: null })).toMatch(/last day worked/);
    expect(coeProblem(ana)).toBeNull();
    expect(leftLabel(left)).toBe('Left');
    expect(leftLabel({ leaveReason: 'terminated' })).toBe('Terminated');
    // The COE never gives the reason for leaving.
    const fired = coeParagraphs({ person: { ...left, leaveReason: 'terminated' }, terms: [], business: 'Test Spa', purpose: '', includePay: false });
    expect(fired.join(' ')).not.toMatch(/terminat/i);
  });

  it('marks an older certificate Renewed, notes a scan on file, and tells images from other links', () => {
    const certs = [
      { id: 'a', type: 'doh', issuedOn: '2023-02-10', expiresOn: '2026-02-09', scanUrl: null },
      { id: 'b', type: 'doh', issuedOn: '2026-02-10', expiresOn: '2029-02-09', scanUrl: 'https://x.test/b.JPG' },
      { id: 'c', type: 'nc2', issuedOn: '2020-08-20', expiresOn: '2025-08-19', scanUrl: null },
    ];
    expect(certs.map((c) => certificateNote(c, certs, '2026-12-14'))).toEqual(['Renewed', 'Valid · scan on file', 'Expired']);
    expect(isImageLink('https://x.test/b.JPG?raw=1')).toBe(true);
    expect(isImageLink('https://drive.google.com/file/d/abc/view')).toBe(false);
  });
});
