import { formatPeso, type Centavos } from './money';

/** The parts of a Staff record and its Employment History the printouts use. */
export type PrintTerm = {
  kind: 'therapist' | 'receptionist' | 'reliever';
  therapistClass: 'regular' | 'lmt' | null;
  isOnCall: boolean;
  startsOn: string;
  endsOn: string | null;
  dailyRate: number | null;
};
export type PrintPerson = {
  firstName: string;
  middleName: string | null;
  lastName: string;
  gender: 'female' | 'male' | null;
  hireDate: string | null;
  resignedOn: string | null;
  active: boolean;
  leaveReason: 'resigned' | 'terminated' | 'other' | null;
};

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "2026-12-14" → "December 14, 2026", the way a certificate spells a date. */
export function writtenDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return `${MONTHS[m! - 1]} ${d}, ${y}`;
}

/** How the Staff profile names the last day: "Terminated", "Resigned", or plainly "Left". The COE never says why. */
export const leftLabel = (p: Pick<PrintPerson, 'leaveReason'>) => (p.leaveReason === 'terminated' ? 'Terminated' : p.leaveReason === 'resigned' ? 'Resigned' : 'Left');

/** The role as it reads on paper, e.g. "Licensed Massage Therapist". */
export function roleTitle(t: Pick<PrintTerm, 'kind' | 'therapistClass' | 'isOnCall'>): string {
  if (t.kind === 'receptionist') return 'Receptionist';
  if (t.kind === 'reliever') return 'Outside Reliever';
  const title = t.therapistClass === 'lmt' ? 'Licensed Massage Therapist' : 'Regular Therapist';
  return t.isOnCall ? `${title} (on-call)` : title;
}

/** "First Middle Last". */
export const fullName = (p: Pick<PrintPerson, 'firstName' | 'middleName' | 'lastName'>) => [p.firstName, p.middleName, p.lastName].filter(Boolean).join(' ');

/** Whole years and months from one date to another: "5 years 9 months", "1 year", "3 months", "less than a month". */
export function serviceLength(from: string, to: string): string {
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  let months = (ty! - fy!) * 12 + (tm! - fm!) - (td! < fd! ? 1 : 0);
  if (months < 1) return 'less than a month';
  const years = Math.floor(months / 12);
  months %= 12;
  const part = (n: number, word: string) => (n ? `${n} ${word}${n === 1 ? '' : 's'}` : '');
  return [part(years, 'year'), part(months, 'month')].filter(Boolean).join(' ');
}

/** The Employment History oldest first, with back-to-back rows of the same role joined into one. */
export function rolesHeld(terms: readonly PrintTerm[]): { title: string; from: string; to: string | null; term: PrintTerm }[] {
  const sorted = [...terms].sort((a, b) => a.startsOn.localeCompare(b.startsOn));
  const out: { title: string; from: string; to: string | null; term: PrintTerm }[] = [];
  for (const t of sorted) {
    const title = roleTitle(t);
    const last = out.at(-1);
    if (last && last.title === title) Object.assign(last, { to: t.endsOn, term: t });
    else out.push({ title, from: t.startsOn, to: t.endsOn, term: t });
  }
  return out;
}

/** Why a COE can't be printed yet, or null. */
export function coeProblem(p: PrintPerson): string | null {
  if (!p.hireDate) return 'Give the hire date first (Actions… → Edit).';
  if (!p.active && !p.resignedOn) return 'Give the last day worked first (Actions… → Leaving details).';
  return null;
}

const article = (title: string) => (/^[AEIOU]/.test(title) ? 'an' : 'a');

/**
 * The body of a Certificate of Employment: who, from when to when, each role held, and why it was issued.
 * Pay is left out unless `includePay`.
 */
export function coeParagraphs(input: { person: PrintPerson; terms: readonly PrintTerm[]; business: string; purpose: string; includePay: boolean }): string[] {
  const { person: p, business } = input;
  const female = p.gender === 'female';
  const male = p.gender === 'male';
  const honorific = female ? 'Ms. ' : male ? 'Mr. ' : '';
  const they = female ? 'She' : male ? 'He' : 'They';
  const their = female ? 'her' : male ? 'his' : 'their';
  const has = female || male ? 'has' : 'have';
  const working = p.active;
  const until = working ? 'the present' : writtenDate(p.resignedOn!);
  const first = `This is to certify that ${honorific}${fullName(p)} ${working ? 'has been' : 'was'} employed by ${business} from ${writtenDate(p.hireDate!)} to ${until}.`;

  const roles = rolesHeld(input.terms);
  const pieces = roles.map((r, i) => {
    const last = i === roles.length - 1;
    const from = i === 0 && p.hireDate ? p.hireDate : r.from;
    if (last && working) return roles.length === 1 ? `${has} served as ${article(r.title)} ${r.title}` : `${has} been ${article(r.title)} ${r.title} since ${writtenDate(from)}`;
    const to = last ? p.resignedOn! : r.to!;
    return `${roles.length === 1 ? 'served' : i === 0 ? 'served' : ''} as ${article(r.title)} ${r.title} from ${writtenDate(from)} to ${writtenDate(to)}`.trim();
  });
  let rolesSentence = '';
  if (pieces.length === 1) rolesSentence = `${they} ${pieces[0]}.`;
  else if (pieces.length > 1) rolesSentence = `${they} ${pieces.slice(0, -1).join(', ')}, and ${pieces.at(-1)}.`;

  const sentences = [first, rolesSentence].filter(Boolean);
  const latest = roles.at(-1)?.term;
  if (input.includePay && latest) {
    const pay =
      latest.kind === 'receptionist' && latest.dailyRate != null
        ? `a daily rate of ${formatPeso(latest.dailyRate as Centavos)}`
        : latest.kind === 'therapist'
          ? 'commission on each service'
          : 'the Minimum Wage Rate';
    sentences.push(`${their[0]!.toUpperCase()}${their.slice(1)} ${working ? 'pay is' : 'last pay was'} ${pay}.`);
  }
  const purpose = input.purpose.trim().replace(/\.$/, '');
  const closing = purpose
    ? `This certification is issued upon ${their} request for ${purpose}${/purposes?$/i.test(purpose) ? '' : ' purposes'}.`
    : `This certification is issued upon ${their} request for whatever legal purpose it may serve.`;
  return [sentences.join(' '), closing];
}

/** A certificate's standing on the Staff profile: replaced by a later one of its kind, or by its own dates. */
export function certificateNote(
  cert: { id: string; type: string; issuedOn: string | null; expiresOn: string | null; scanUrl: string | null },
  all: readonly { id: string; type: string; issuedOn: string | null; expiresOn: string | null }[],
  today: string,
): string {
  const key = (c: { issuedOn: string | null; expiresOn: string | null }) => c.issuedOn ?? c.expiresOn ?? '';
  const renewed = all.some((o) => o.id !== cert.id && o.type === cert.type && key(o) > key(cert));
  const status = renewed ? 'Renewed' : !cert.expiresOn ? 'No expiry date' : cert.expiresOn < today ? 'Expired' : 'Valid';
  return cert.scanUrl ? `${status} · scan on file` : status;
}

/** Whether a scan link can be shown as a picture on the page; a PDF or a Drive page is opened instead. */
export const isImageLink = (url: string) => /\.(jpe?g|png|webp|gif)$/i.test(url.split(/[?#]/)[0]!);
