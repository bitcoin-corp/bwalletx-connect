/**
 * A sign-in that was started here was finished in another tab, and this one shows it from the site's session. ⚠ That tab may
 * still be posting it, so the session can say who was here BEFORE for a moment: that isn't the answer. It is read again a few
 * times, and when it never changes this tab shows nobody.
 */
import { storedPairing } from './pair.js';

/** How long to wait before each reading: about 20 s in all. */
export const READ_AGAIN_MS: number[] = [50, 500, 1_000, 2_000, 3_000, 5_000, 8_000];

const same = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

export class AfterReturn {
  private was: { key: string | null; before: Promise<string | null> } | null = null;
  private before: Promise<string | null> = Promise.resolve(null);

  /** Connecting starts: what is stored now is from before it. */
  start() {
    this.before = storedPairing().then((p) => p?.channel ?? null);
  }

  /** `key`: who this page showed last, if anybody. What it returns says whether this is still waited for. */
  begin(key: string | null): () => boolean {
    const was = (this.was = { key, before: this.before });
    return () => this.was === was;
  }
  end() {
    this.was = null;
  }

  /** Is this who signed in there? Always, when nothing is waited for. */
  async accepts(key: string): Promise<boolean> {
    const was = this.was;
    if (!was) return true;
    const p = await storedPairing();
    // The new pairing says whose wallet it is. That may be the one who was here before: they did sign in again.
    const yes = p?.id && p.channel !== (await was.before) ? same(p.id, key) : !same(was.key, key);
    if (yes && this.was === was) this.was = null;
    return yes;
  }
}

/** `read` until it says yes, for as long as `alive`. */
export async function readAgain(read: () => Promise<boolean>, alive: () => boolean, steps: readonly number[] = READ_AGAIN_MS): Promise<void> {
  for (const ms of steps) {
    await new Promise((r) => setTimeout(r, ms));
    if (!alive() || (await read().catch(() => false))) return;
  }
}
