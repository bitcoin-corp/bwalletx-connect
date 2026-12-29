/**
 * Tabs of one site that share a stored pairing.
 *
 * The relay keeps ONE connection for the site's side of a pairing: a second one replaces the first. So the tabs don't
 * compete for it. Whichever is connected sends for all of them, and hands each answer to the tab that asked. A tab only
 * connects when no other one says that it is connected.
 *
 * They talk over a BroadcastChannel, which only this origin's own pages can hear. Without one (an old browser) each tab
 * connects for itself, as before, and waits longer each time (pair.ts `later`).
 */
import type { PairMessage } from './protocol.js';

export type Answer = Extract<PairMessage, { t: 'res' }>;

/** A request one tab asks another to send. `until`: it is not sent after that, as the asker has moved on. */
export interface Handed {
  id: string;
  action: string;
  params: unknown;
  until: number;
  /** When the asker gives the call up. */
  by: number;
}
/**
 * 'busy': connected, and couldn't send it. 'no': nobody took it. Neither has sent it, and neither will.
 * 'unknown': it was taken, and nothing was heard after that: it may have been sent.
 */
export type HandOver = 'sent' | 'busy' | 'no' | 'unknown';

export interface TabSide {
  /** This tab holds the connection. */
  connected(): boolean;
  /** Send this for another tab. */
  send(r: Handed): Promise<'sent' | 'busy'>;
  /** An answer another tab received: true when it was ours. */
  answered(msg: Answer): boolean;
  /** The connection was let go: somebody who waits may take it. */
  free(): void;
  /** Another tab removed the pairing. */
  gone(): void;
}

type Msg =
  | { t: 'who'; from: string; n: string }
  | { t: 'here'; n: string }
  | { t: 'hand'; from: string; n: string; id: string; action: string; text: string; take: number; until: number; by: number }
  | { t: 'took'; n: string }
  | { t: 'handed'; n: string; how: 'sent' | 'busy' }
  | { t: 'res'; msg: Answer }
  | { t: 'got'; id: string }
  | { t: 'want'; ids: string[] }
  | { t: 'free' }
  | { t: 'gone' };

/** A tab that can hear answers within a few ms. One that is frozen doesn't answer, and doesn't count as connected. */
export const WHO_MS = 150;
/** How long the connected tab has to send what it was handed. */
export const HAND_MS = 6_000;
/** It takes it at once or not at all: a tab that wakes up later leaves it, as the asker has gone on. */
const TAKE_MS = 400;
/** An answer nobody has taken yet is kept this long: the tab that asked may be asleep. */
const KEEP_MS = 10 * 60_000;
const KEEP_MAX = 50;

type Heard = 'here' | 'took' | 'sent' | 'busy';

export class Tabs {
  private bus: BroadcastChannel | null = null;
  private readonly me = Math.random().toString(36).slice(2);
  private n = 0;
  private asked = new Map<string, (how: Heard) => void>();
  private kept = new Map<string, { msg: Answer; timer: ReturnType<typeof setTimeout> }>();
  private looking: Promise<boolean> | null = null;
  private wanted = false;

  /** `name`: null when no other tab can have this pairing (nothing is stored). */
  constructor(
    private name: string | null,
    private side: TabSide,
  ) {}

  get usable(): boolean {
    return this.name !== null && typeof BroadcastChannel !== 'undefined';
  }

  /** Listen while there is a reason to: a connection, a call that waits, or an answer to hand over. */
  listen(on: boolean) {
    this.wanted = on;
    if (on) this.open();
    else if (!this.kept.size && !this.asked.size) {
      this.bus?.close();
      this.bus = null;
    }
  }

  private open(): BroadcastChannel | null {
    if (this.bus || !this.usable) return this.bus;
    try {
      const bus = new BroadcastChannel(`bwalletx-pair:${this.name}`);
      (bus as { unref?: () => void }).unref?.(); // Node: never what keeps a process running
      bus.onmessage = (ev: MessageEvent) => this.hear(ev.data as Msg);
      this.bus = bus;
    } catch {
      this.name = null; // not allowed here
    }
    return this.bus;
  }

  private say(m: Msg) {
    try {
      this.open()?.postMessage(m);
    } catch {
      /* closed, or it can't be copied */
    }
    this.listen(this.wanted);
  }

  private hear(m: Msg) {
    if (!m || typeof m !== 'object') return;
    if (m.t === 'who') {
      if (this.side.connected()) this.say({ t: 'here', n: m.n });
    } else if (m.t === 'here') this.asked.get(m.n)?.('here');
    else if (m.t === 'took') this.asked.get(m.n)?.('took');
    else if (m.t === 'handed') this.asked.get(m.n)?.(m.how);
    else if (m.t === 'hand') {
      if (!this.side.connected() || Date.now() > Math.min(m.take, m.until)) return;
      let params: unknown;
      try {
        params = JSON.parse(m.text);
      } catch {
        return;
      }
      this.say({ t: 'took', n: m.n });
      void this.side.send({ id: m.id, action: m.action, params, until: m.until, by: m.by }).then(
        (how) => this.say({ t: 'handed', n: m.n, how }),
        () => this.say({ t: 'handed', n: m.n, how: 'busy' }),
      );
    } else if (m.t === 'res') {
      if (this.side.answered(m.msg)) this.say({ t: 'got', id: m.msg.id });
    } else if (m.t === 'got') this.drop(m.id);
    else if (m.t === 'want') {
      for (const id of m.ids) {
        const k = this.kept.get(id);
        if (k) this.say({ t: 'res', msg: k.msg });
      }
    } else if (m.t === 'free') this.side.free();
    else if (m.t === 'gone') this.side.gone();
  }

  /** `ms`: how long for a first word; `then`: how much longer once it was taken. */
  private ask(m: (n: string) => Msg, ms: number, then = 0): Promise<Heard | null> {
    if (!this.open()) return Promise.resolve(null);
    const n = `${this.me}-${++this.n}`;
    return new Promise((resolve) => {
      let last: Heard | null = null;
      const done = () => {
        clearTimeout(timer);
        this.asked.delete(n);
        resolve(last);
        this.listen(this.wanted);
      };
      let timer = setTimeout(done, ms);
      this.asked.set(n, (how) => {
        last = how;
        if (how !== 'took') return done();
        clearTimeout(timer);
        timer = setTimeout(done, then);
      });
      this.say(m(n));
    });
  }

  /** Is another tab connected, and awake? */
  another(): Promise<boolean> {
    return (this.looking ??= this.ask((n) => ({ t: 'who', from: this.me, n }), WHO_MS)
      .then((how) => how === 'here')
      .finally(() => (this.looking = null)));
  }

  /**
   * Ask the connected tab to send this: before `by`, when the call ends here, and soon. Whoever took it either says what
   * became of it, or it isn't known.
   */
  async hand(r: Omit<Handed, 'until'>): Promise<HandOver> {
    const now = Date.now();
    const until = Math.min(now + HAND_MS, r.by);
    const text = JSON.stringify(r.params ?? {});
    const how = await this.ask(
      (n) => ({ t: 'hand', from: this.me, n, id: r.id, action: r.action, text, take: now + TAKE_MS, until, by: r.by }),
      TAKE_MS + 200,
      Math.max(0, until - now) + 500,
    );
    return how === 'sent' || how === 'busy' ? how : how === 'took' ? 'unknown' : 'no';
  }

  /** An answer for a call this tab didn't make: hand it over, and keep it until it is taken. */
  pass(msg: Answer) {
    if (!this.usable) return;
    this.drop(msg.id);
    if (this.kept.size >= KEEP_MAX) this.drop(this.kept.keys().next().value!);
    const timer = setTimeout(() => this.drop(msg.id), KEEP_MS);
    (timer as { unref?: () => void }).unref?.();
    this.kept.set(msg.id, { msg, timer });
    this.say({ t: 'res', msg });
  }

  private drop(id: string) {
    const k = this.kept.get(id);
    if (!k) return;
    clearTimeout(k.timer);
    this.kept.delete(id);
    this.listen(this.wanted);
  }

  /** Did an answer to one of these come while this tab couldn't hear it? */
  want(ids: string[]) {
    if (ids.length) this.say({ t: 'want', ids });
  }
  free() {
    if (this.bus) this.say({ t: 'free' });
  }
  gone() {
    this.say({ t: 'gone' });
  }
}
