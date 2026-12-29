# Hosted connect: always up to date

`@bwalletx/connect` is on about 150 sites. Before 0.9.6, a connect fix reached a site only when someone bumped the
package and redeployed it. The hosted channel works like Stripe.js instead: one script on `connect.bwalletx.com`, and
sites pick up compatible fixes from it within minutes, with no redeploy.

## What the script can and can't do

The hosted script is the same code as the npm package's `<script>` build (`dist/bwalletx-connect.global.js`). It only
finds the wallet, pairs with it, asks it to sign, and asks it to pay. **It never holds, sees or stores the visitor's
wallet keys.** Those stay in bWalletX (or whichever BRC-100 wallet the visitor uses), and every signature and every
payment is approved there, on the wallet's own sheet. The only key the script makes is a throwaway pairing key, which
encrypts the relay channel to the phone or the web wallet. It can't sign for the visitor or spend anything. The script
has no server and no secrets, and it uses the same browser storage as the npm build (the wallet last chosen, the
pairing session, the identity hint).

It runs with the site's own origin and privileges, as any third-party script does (Stripe.js, analytics). That is
why the deploy pipeline below is locked down.

## Files

| URL | What | Cache |
|---|---|---|
| `/<version>/connect.js` (e.g. `/0.9.6/connect.js`) | One release. Never changes. | `max-age=31536000, immutable` |
| `/<version>/connect.js.sri` | Its `sha384-…` integrity | immutable |
| `/<channel>/connect.js` (`/v0.9/connect.js`) | The version that channel serves now | `max-age=300` |
| `/canary/connect.js` | The newest release, during its soak | `max-age=300` |
| `/channels.json` | Every channel's version and SRI, and every version's SRI | `max-age=300` |

Every response is sent with `Access-Control-Allow-Origin: *`, `Cross-Origin-Resource-Policy: cross-origin`,
`X-Content-Type-Options: nosniff`, HSTS and `Referrer-Policy: no-referrer` (`cdn/vercel.json`).

**Channels.** Before 1.0, a channel is major.minor: `v0.9` takes 0.9.x fixes only. From 1.0 a channel is the major:
`v1`. A breaking change gets a new channel, so a site never receives one without a redeploy.

## How the npm package uses it

All of this lives in one module, `src/runtime.ts`. The flow entry points in `src/flows.ts` call through it. These are
`findBwalletX`, `discoverBwalletX`, `prewarmBwalletX`, `pairBwalletX`, `restorePairing`, `resumeReturnedPairing`,
`signInWithBwalletX`, `signInAndVerify`, `connectBwalletX`, `pay`, `tip`, `buyToken`, `discoverWallets`,
`pairingModal`, `pickWallet`, `chooseWallet`, `requestAccess`, `proveHoldings`, `runConnect`, `runSilentMetanet`,
`connectMetanetDesktop`, `trySilentMetanet` and the once-per-load silent-attempt flag (`silentAttemptUsed`,
`claimSilentAttempt`, `resetSilentAttempt`). Pure helpers and constants always run from the bundle. The exports
and their types are the same as before.

1. **Load once.** In a browser, one tick after import, the package adds `<script async crossorigin
   src="https://connect.bwalletx.com/v0.9/connect.js">` once per page. It never waits for the script before painting.
2. **Announce.** When it runs, the hosted script sets `window.__bwalletxConnect = { version, channel, api }`. It never
   overwrites a newer copy that is already there.
3. **Lock on the first call.** The first flow call fixes which copy the page uses for the rest of its life. It uses
   the hosted copy only if that copy has loaded, is **strictly newer** than the bundle, and is on the **same
   channel**. Otherwise it uses the bundle. With one copy per page, pairing sockets, the open sheet and the
   silent-attempt flag never split between two copies.
4. **Wait a little, never for long.** If the hosted script is still loading when the first async flow is called, the
   call waits for it, at most 1.5 s after the script was added. After that the page has locked, and no call waits
   again, so a click keeps its user activation. `pairingModal` (synchronous) and `prewarmBwalletX` (never locks)
   don't wait.
5. **Fall back** to the bundle when:
   - the script errors (the domain is down, the visitor is offline, the site's CSP blocks it);
   - it takes longer than 1.5 s;
   - it is the same version or older, or on another channel;
   - the code runs on a server or during SSR (window is never touched there);
   - the site opts out.

   A script that arrives after the timeout is ignored.
6. **Elements.**
   - If the npm package registers `<bwalletx-signin>` or `<bwalletx-button>` itself (`import
     '@bwalletx/connect/element'`), the page stays on the bundle.
   - `<BwalletxSignin>` in React waits for the hosted script to settle (at most 1.5 s, once per page) before
     registering the element, so the button and the provider run the same copy.
   - A hosted script that arrives after the page has settled on the bundle doesn't register elements.
   - A page coming back from the bWalletX app (`#bwx=ok…`) also stays on the bundle, because the bundle took that
     hash off the URL on import and the hosted copy never saw it.
7. **Errors.** `PaymentError`, `AccessError` and `MetanetUnreachableError` thrown by the hosted copy still pass
   `instanceof` against the package's own classes.

Server entries (`/server`, `/next`) don't import any of this and are always bundled.

### Opting out

Any one of these keeps a page on the bundle:

```ts
import { configureConnect } from '@bwalletx/connect';
configureConnect({ hosted: false }); // call it at module top level, before any flow
```

```html
<html data-bwalletx-hosted="off">
```

```sh
NEXT_PUBLIC_BWALLETX_CONNECT_HOSTED=off   # or BWALLETX_CONNECT_HOSTED=off
```

Other `configureConnect` settings:
- `host`: another https origin (for a self-hosted mirror);
- `canary: true`: staging sites take the canary channel during a soak;
- `timeoutMs`.

An explicit `hosted: true` wins over the attribute and the env flag. `connectRuntime()` says which copy a page is
running, for example `{ version: '0.9.6', channel: 'v0.9', using: 'hosted', hostedVersion: '0.9.7' }`.
Only an npm build makes that choice, so on a page with just the script `using` stays empty.

## Pinning with SRI

Script-tag sites that want no surprises can pin one version with its integrity hash. Take the hash from
`/<version>/connect.js.sri` or `/channels.json`:

```html
<script src="https://connect.bwalletx.com/0.9.6/connect.js"
        integrity="sha384-…" crossorigin="anonymous"></script>
```

A pinned page never changes, and a tampered file won't run. The trade-off is that it gets no fixes until you change
the tag. The npm loader can't use SRI on the channel file, because that file changes; a site that needs that
guarantee should opt out (`hosted: false`) and update through npm.

## Threat model

What could go wrong, and what stops it:

| Threat | Mitigation |
|---|---|
| Someone pushes a malicious script to the channel. | Only CI deploys: `publish.yml`, on a `v*` release tag, from the GitHub `connect-cdn` environment (add required reviewers there). No one deploys from a laptop. The Vercel token lives only in that environment's secrets. |
| A bad release reaches every site at once. | A release goes to `/canary/` and `/<version>/` first. The channel file stays on the live version until someone promotes it after a soak (run the workflow on the tag with `promote: <version>`). If something goes wrong, promote the previous version, and sites pick it up within 5 minutes (`max-age=300`). |
| An old file changes after people pinned it. | Versioned files are immutable. A later run takes published versions from their npm tarballs (registry-verified), never from a rebuild, so the bytes behind an immutable URL never change. Their SRI is in `channels.json`. |
| A hostile or stale CDN response breaks sites. | Each npm build only takes a copy that is newer and on its own channel. On any failure or delay it falls back to its bundled copy within 1.5 s. |
| A site's CSP doesn't allow `connect.bwalletx.com`. | The script errors and the bundle runs. Add `https://connect.bwalletx.com` to `script-src` to get updates. |
| A site enforces Trusted Types (`require-trusted-types-for 'script'`). | The browser refuses the loader's script (one violation is reported) and the bundle runs. Such a site should set `hosted: false`. |
| The page loads two copies, or loads one twice. | The first flow call locks the page to one copy. The newest copy owns `window.__bwalletxConnect` and `window.bWalletXConnect`. |
| The script reads wallet keys. | It never has them. Signing and paying happen inside the wallet, after the visitor approves. The hosted script has the same reach as the npm build it replaces, and no more. |
| MIME confusion or hotlink tricks. | `X-Content-Type-Options: nosniff`, `Content-Type: text/javascript`, HSTS. |

## Release flow

1. Bump the version, update CHANGELOG, open a PR, merge it.
2. Push tag `vX.Y.Z`. `publish.yml` then:
   - stages the version on npm;
   - builds `hosted/` (`node scripts/build-hosted.mjs --archive --keep-live`) and uploads it as the `hosted` artifact;
   - deploys it, if `HOSTED_DEPLOY` is `on` and the environment's reviewers approve. The new version lands on `/X.Y.Z/` and `/canary/`. The channel stays where it was.
3. Soak: point a staging site at canary (`configureConnect({ canary: true })`) for at least a day.
4. Promote: Actions → "Publish to npm" → Run workflow on tag `vX.Y.Z` with `promote: X.Y.Z`. This step only builds and deploys the hosted output; it doesn't publish to npm.

To check a build locally, run `pnpm build:hosted`. The output goes to `hosted/`, which is gitignored, with this
version on its channel and on canary.

## One-time setup (owner)

1. Vercel: create the project **`bwalletx-connect-cdn`** with framework preset Other, no build command and no
   install command. Add the domain **`connect.bwalletx.com`**.
2. DNS for bwalletx.com: `CNAME connect → cname.vercel-dns.com.`
3. GitHub, bitcoin-corp/bwalletx-connect → Settings → Environments: create **`connect-cdn`** and add yourself as a
   required reviewer. Add these environment secrets:
   - **`VERCEL_TOKEN`**: a token scoped to the team;
   - **`VERCEL_ORG_ID`**: the team id;
   - **`VERCEL_PROJECT_ID`**: from the project's Settings → General.
4. Settings → Variables: set **`HOSTED_DEPLOY`** = `on`.
