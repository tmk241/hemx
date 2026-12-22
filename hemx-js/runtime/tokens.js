/**
 * An unguessable name: one per enhanced POST attempt, which its resend reuses,
 * and one per marked history entry.
 */
export function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
