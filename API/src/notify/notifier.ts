import type { Env } from '../env';

export type UserRequestNotice = {
  firstName: string;
  lastName: string;
  email: string;
};

/** `leave`: its kind in words, e.g. "Sick Leave". */
export type LeaveNotice = { name: string; day: string; leave: string };

export interface Notifier {
  userRequested(notice: UserRequestNotice): Promise<void>;
  /** The Receptionist filed leave that needs the Super Admin's approval. */
  leaveFiled(notice: LeaveNotice): Promise<void>;
}

function body(env: Env, n: UserRequestNotice): string {
  return [
    `${n.firstName} ${n.lastName} <${n.email}> asked for access to the spa system.`,
    '',
    `Review it here: ${env.APP_URL}/settings/users`,
    '',
    'Opening the link requires logging in; nothing is approved from this email.',
  ].join('\n');
}

function leaveBody(env: Env, n: LeaveNotice): string {
  return [`${n.name} filed ${n.leave} for ${n.day}.`, '', `Approve or decline it here: ${env.APP_URL}/leave`, '', 'Opening the link requires logging in; nothing is approved from this email.'].join('\n');
}

/** Used locally and whenever no email binding is configured: approvals still work in-app. */
export function consoleNotifier(env: Env): Notifier {
  return {
    async userRequested(n) {
      console.log(`[notify -> ${env.SUPER_ADMIN_EMAIL}] New User Request\n${body(env, n)}`);
    },
    async leaveFiled(n) {
      console.log(`[notify -> ${env.SUPER_ADMIN_EMAIL}] Leave to approve\n${leaveBody(env, n)}`);
    },
  };
}

/** Sends through the Cloudflare send_email binding (needs Email Routing on a domain; see ADR 0002). */
export function emailNotifier(env: Env, email: SendEmail, from: string): Notifier {
  async function send(subject: string, text: string) {
    const { EmailMessage } = await import('cloudflare:email');
    const domain = from.split('@')[1] ?? 'localhost';
    const raw = [
      `From: Spa System <${from}>`,
      `To: ${env.SUPER_ADMIN_EMAIL}`,
      `Subject: ${subject}`,
      `Message-ID: <${crypto.randomUUID()}@${domain}>`,
      `Date: ${new Date().toUTCString()}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      '',
      text,
    ].join('\r\n');
    await email.send(new EmailMessage(from, env.SUPER_ADMIN_EMAIL, raw));
  }
  return {
    userRequested: (n) => send(`New user request: ${n.firstName} ${n.lastName}`, body(env, n)),
    leaveFiled: (n) => send('Leave to approve', leaveBody(env, n)),
  };
}

export function notifierFor(env: Env): Notifier {
  return env.EMAIL && env.EMAIL_FROM
    ? emailNotifier(env, env.EMAIL, env.EMAIL_FROM)
    : consoleNotifier(env);
}
