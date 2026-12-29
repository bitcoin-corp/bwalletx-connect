import { InvokableWalletBase, Random, Utils, validateWalletResult, WalletError, walletErrors, XDM } from '@bsv/sdk';

type Call = Parameters<InvokableWalletBase['invoke']>[0];
type Failure = { status: 'error'; description: string; code: number; errorCode?: unknown; class?: unknown };
type Reply = { status: 'success'; result: unknown } | Failure;

const MAX_PENDING = 1024;
const word = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 64;

/** The parent's answer to this call, in the shape @bsv/sdk's XDM takes, or null. */
function replyTo(data: unknown, id: string): Reply | null {
  const r = data as Record<string, unknown> | null;
  if (typeof r !== 'object' || r === null || r.type !== 'CWI' || r.isInvocation !== false || r.id !== id) return null;
  if (r.status === 'success') return r as unknown as Reply;
  const { description, code } = r;
  return r.status === 'error' && typeof description === 'string' && Utils.toArray(description, 'utf8').length <= 4096 && Number.isSafeInteger(code) && (code as number) >= 1 && (code as number) <= 255
    ? (r as unknown as Reply)
    : null;
}

/** With the wallet's own code and words when it gave its code; otherwise as @bsv/sdk words it. */
function failure({ description, code, errorCode, class: kind }: Failure): Error {
  const known = code >= walletErrors.unsupportedAction && code <= walletErrors.abortRefused;
  const e = new WalletError(known || word(errorCode) ? description : 'Wallet operation failed', known ? code : walletErrors.unknownError);
  return Object.assign(e, word(errorCode) && { code: errorCode }, word(kind) && { class: kind });
}

/**
 * The parent frame's wallet over BRC-100 XDM. As @bsv/sdk's own XDM with an exact origin, which drops the code that
 * bWalletX sends beside the SDK's number (`errorCode`), and the words with it: a site then can't tell a No from a payment
 * that may have been sent. ⚠ An answer counts only as a trusted message from window.parent, at exactly `origin`, with the
 * call's own id.
 */
export class FrameWallet extends InvokableWalletBase {
  private pendingInvocations = 0;
  constructor(
    private readonly origin: string,
    private readonly responseTimeout: number,
  ) {
    super();
    new XDM(origin, responseTimeout); // its checks of the page and of the timeout
  }

  protected override async invokeRaw(call: Call, args: unknown, request: unknown): Promise<unknown> {
    if (this.pendingInvocations >= MAX_PENDING) throw new Error('XDM wallet pending invocation limit reached.');
    const id = Utils.toBase64(Random(12));
    this.pendingInvocations++;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let hear: ((e: MessageEvent) => void) | undefined;
    try {
      const reply = await new Promise<Reply>((resolve, reject) => {
        hear = (e) => {
          if (!e.isTrusted || e.source !== window.parent || e.origin !== this.origin) return;
          const r = replyTo(e.data, id);
          if (r) resolve(r);
        };
        window.addEventListener('message', hear);
        timer = setTimeout(() => reject(new Error('XDM wallet response timed out.')), this.responseTimeout);
        window.parent.postMessage({ type: 'CWI', isInvocation: true, id, call, args }, this.origin);
      });
      if (reply.status === 'error') throw failure(reply);
      return validateWalletResult(call, reply.result, request);
    } finally {
      this.pendingInvocations--;
      clearTimeout(timer);
      if (hear) window.removeEventListener('message', hear);
    }
  }
}
