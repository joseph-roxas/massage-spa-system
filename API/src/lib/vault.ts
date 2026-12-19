/**
 * The Vault Code is kept encrypted (AES-GCM) under the VAULT_KEY Worker secret, so the database
 * and its copies never hold it in readable form.
 */
const MIN_KEY_LENGTH = 32;

const toB64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromB64 = (b64: string) => Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));

export const vaultReady = (secret: string | undefined): secret is string => !!secret && secret.length >= MIN_KEY_LENGTH;

async function keyFrom(secret: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
  return crypto.subtle.importKey('raw', digest, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function encryptCode(secret: string, code: string): Promise<{ cipher: string; iv: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await keyFrom(secret), new TextEncoder().encode(code));
  return { cipher: toB64(new Uint8Array(cipher)), iv: toB64(iv) };
}

/** The code, or null when it was saved under another key. */
export async function decryptCode(secret: string, saved: { cipher: string; iv: string }): Promise<string | null> {
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(saved.iv) }, await keyFrom(secret), fromB64(saved.cipher));
    return new TextDecoder().decode(plain);
  } catch {
    return null;
  }
}
