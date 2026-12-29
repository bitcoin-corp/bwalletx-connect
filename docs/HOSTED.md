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

1. Bump the version, update CHANGELOG, and add the release to the list: `pnpm build:hosted && node scripts/hosted-list.mjs add`. Commit
   `cdn/releases.json` with it, open a PR, merge it. CI fails if the version isn't in the list, or if the build isn't the one that is.
2. Push tag `vX.Y.Z`, from the main branch. (A pre-release such as `0.9.12-beta.1` can go to npm by hand, but is never hosted: the build leaves it out.)
   `publish.yml` stops here if the build isn't in the list, on the tag and on the main branch. Then it:
   - stages the version on npm;
   - builds `hosted/` (`node scripts/build-hosted.mjs --archive --keep-live`) and uploads it as the `hosted` artifact;
   - deploys it, if `HOSTED_DEPLOY` is `on` and the environment's reviewers approve. The new version lands on `/X.Y.Z/` and `/canary/`. The channel stays where it was.
3. Soak: point a staging site at canary (`configureConnect({ canary: true })`) for at least a day.
4. Say it first: `node scripts/hosted-list.mjs promote X.Y.Z`, committed to the main branch. Otherwise the promotion stops, and the watcher
   would call it an alarm. Then promote: Actions → "Publish to npm" → Run workflow on the newest release tag, with `promote: X.Y.Z`.
   Always the newest tag: canary gets that tag's version, so an older one would set canary back. This step only builds and deploys the hosted output; it doesn't publish to npm.
   Once it is out, `node scripts/hosted-list.mjs settle` and commit that too.

To check a build locally, run `pnpm build:hosted`. The output goes to `hosted/`, which is gitignored, with this
version on its channel and on canary.

## The watcher

`scripts/check-hosted.mjs` fetches every version, every channel and `channels.json`, and compares them with **`cdn/releases.json`**: each
version's hash, and which version each channel may serve now. It asks for each channel four times: as two browsers on two of our pages, with the `Origin` and
`Referer` such a page sends, as a plain script tag, and as a script. The pages and browsers are picked anew each run. `connect.js.map` is **not** compared: a browser
only fetches it with its developer tools open, and never runs it.

| What it finds | What it says |
|---|---|
| A file that was never released, a channel on a version it wasn't given, a wrong content type, any redirect, a missing file, a wrong certificate, or a `channels.json` that names something else | **ALARM** (ends with 1) |
| An answer of an odd type or size, or one that can't be read without an error | **ALARM** too |
| No answer, or 403, 408, 425, 429 or 5xx, after three tries, or not done in 6 minutes | WARNING (ends with 3), and after an hour it is told like an alarm |
| A release that is in the list and isn't out yet | a note |

A hosted file is the npm package's `dist/bwalletx-connect.global.js` with one line changed: the address of its source map (`served` in
`build-hosted.mjs`). So its hash isn't npm's, and anybody can work it out from the npm package. The build gives the same bytes on
every machine, which is why a release can be in the list before its tag exists.

**Whoever controls the host must never be able to stop the alarm.** What is found is printed at once, nothing the host answers is trusted to have the right
type or size or to end, and a check that crashes or never ends counts as an alarm.

### What it can't see

**No watcher rules out a host that picks who to lie to.** Whoever controls the host sees every request, and can serve the bad file only to some visitors: one
country, one site, one in a thousand, or anybody whose address isn't GitHub's or whose connection doesn't look like Node's. An OK means that this check, from this
machine, got the right files. So:

- The second machine matters. It should be on an ordinary connection (a home or an office), not in a data centre, and its address shouldn't be published.
- If one person reports a wrong file and the watcher says OK, believe the person. Keep the file they got.
- What really protects a site is a version pinned with `integrity`, and what protects the channel is who can deploy ("Settings to have").

It runs in two places, so neither has to be trusted alone:

- **GitHub:** `.github/workflows/hosted-watch.yml`, about every 15 minutes, once the repo variable `HOSTED_WATCH` is `on`. An alarm fails the run,
  opens an issue, and sends a message if the secret `HOSTED_ALERT_URL` (an ntfy topic's address) is set. Put it, and `HOSTED_ALERT_TOKEN`, in an
  environment called **`hosted-watch`** that takes only the `main` branch. As plain repo secrets, a workflow on any branch could read them. GitHub can start scheduled runs late,
  and stops them after 60 days without activity in the repo.
- **Any other machine with cron and Node 22:** `scripts/watch-hosted.sh` with `check-hosted.mjs` beside it. It sends the same message, repeats
  it every hour, also when the host stops answering after an alarm, and says when the list itself changed, because whoever could deploy might try to change the list too. Keep
  its copy of the two scripts there; don't fetch them each time.

The ntfy topic: anybody who knows an open topic's name can read it, fill it with noise, or send a false all-clear. Reserve the name with an ntfy account, let nobody else read or
write, and give each of the two places its own access token (`HOSTED_ALERT_TOKEN` on GitHub, `ALERT_TOKEN` on the other machine).

By hand, from anywhere: `node scripts/check-hosted.mjs`.

## If the alarm goes off

**The kill switch: take `connect.bwalletx.com` away.** It is safe to press. Sites that use the npm package go on with their own copy, at most
1.5 seconds later. A site that loads the script by itself, with no package, loses its Connect button until the address is back.

1. **Look, for one minute.** Run `node scripts/check-hosted.mjs`. If it only says WARNING, nothing wrong was served: wait.
   If a channel serves an older or newer version **that is in the list**, somebody promoted without committing it first: ask, and go to step 5.
   An OK by hand doesn't take back an alarm: the check asks as other visitors each time ("What it can't see"). Look at the `seen:` lines of the alarm.
2. **A file that was never released, or a redirect: switch it off now.** Don't look for the reason first.
   - Vercel → project `bwalletx-connect-cdn` → Settings → Domains → `connect.bwalletx.com` → Remove.
   - **There is no quick second way.** bwalletx.com's DNS is at Vercel too (`ns1.vercel-dns.com`, `ns2.vercel-dns.com`), so changing a record needs the same sign-in. There is
     also no `connect` record to delete: any name under bwalletx.com leads to Vercel, and the domain on the project is what decides.
   - Without Vercel, only the registrar is left: IONOS → bwalletx.com → name servers → another DNS provider. That is slow (hours, up to two days) and takes **all of
     bwalletx.com** down, the web wallet, paymail and mail with it, until every record is made again there. Do it only if Vercel itself is lost, and ask Vercel's support at the same time.
   - So keep a second way into Vercel ready ("Settings to have").
3. **Check that it's off:** `curl -I https://connect.bwalletx.com/v0.9/connect.js` must not answer 200. Browsers may use a copy they
   already have for up to 5 more minutes. One loaded from a version's own address (`/0.9.9/…`) can stay for up to a year, so tell the sites that pin a
   version without `integrity`.
4. **Shut the door.**
   - GitHub → Settings → Variables: set `HOSTED_DEPLOY` to `off`.
   - Vercel → Account Settings → Tokens: delete the deploy token. Look at the project's Deployments for one that no release run made, and
     write down who made it. Keep the served file and the logs.
   - Look at the repo's tags, workflow runs and recent commits, and at who is in the Vercel team.
5. **Put back a good one.** With a new token in the `connect-cdn` environment and `HOSTED_DEPLOY` on again: Actions → "Publish to npm" → Run workflow
   on the newest release tag, with `promote:` the version in `now` in `cdn/releases.json` (the first, if there are two). That is what sites had before somebody else changed it, so the
   list stays as it is. It takes every file from npm's own packages again.
6. **Put the address back** (Vercel → Domains → Add), run the check until it says OK, and write down what happened in an issue.

If the wrong file came from a release of ours, not from a stranger, step 5 alone is enough, with a version from `before` in place of `now`. Commit it first (`node scripts/hosted-list.mjs promote X.Y.Z`,
and `settle` once it is out; then take the bad version out of `before`), or the watcher calls it an alarm. Sites follow within 5 minutes.

## Who and what can change what is served

From what this repository shows:

- **A release run** (`publish.yml`): a `v*` tag, or "Run workflow" on one, by anybody who may write to this repo, **and** an approval on the
  `connect-cdn` environment. It is the only intended way.
- **Repo admins:** they can change the environment, its reviewers, its secrets, the workflow and `HOSTED_DEPLOY`.
- **Anybody in the Vercel team who may deploy to `bwalletx-connect-cdn`, and any Vercel token that covers it:** straight from a computer, with no
  tag and no approval. This repo can't show who or how many they are. Vercel's team page and token page can.
- **Anybody who can change bwalletx.com's DNS:** they can point `connect` somewhere else. The DNS is at Vercel, so that is the same team, and the IONOS account, which says whose name servers count.
- **What the release run itself runs:** the pinned actions, the packages in the lockfile, and the `vercel` command line at a fixed version.
- **npm:** each later run takes older versions from npm. npm doesn't let a published version change, and the run stops if its bytes aren't the ones in the list.

### Settings to have

Only an owner can change these, and the watcher is no replacement for them.

- [ ] Vercel: only the people who must be able to deploy are in the team, and nobody else has access to this project.
- [ ] Vercel: everybody in the team must have two-factor sign-in.
- [ ] Vercel: a second way in, because the kill switch needs it: the owner's recovery codes on paper, and a second owner of the team with a sign-in of their own.
- [ ] IONOS: the owner has the sign-in at hand, with two-factor sign-in on.
- [ ] Vercel: the deploy token covers one team, has an end date, and is stored only in the `connect-cdn` environment; every other token that could deploy is deleted.
- [ ] Vercel: the project isn't connected to a Git repository, so a push alone can never deploy it.
- [ ] GitHub: the `connect-cdn` environment has a reviewer who isn't the person who started the run ("Prevent self-review").
- [ ] GitHub: administrators can't skip that review.
- [ ] GitHub: the environment takes only `v*` tags, and a tag rule says who may create, move or delete them.
- [ ] GitHub: the main branch is protected, so the list of releases changes only through a reviewed pull request.
- [ ] GitHub: the `hosted-watch` environment takes only the `main` branch, and holds `HOSTED_ALERT_URL` and `HOSTED_ALERT_TOKEN`. Make it before `HOSTED_WATCH` is `on`: GitHub makes a missing one by itself, with no limits.
- [ ] ntfy: the topic is reserved, and only its tokens can read or write it.
- [ ] GitHub: two-factor sign-in for everybody, and as few people as possible.

## One-time setup (owner)

1. Vercel: create the project **`bwalletx-connect-cdn`** with framework preset Other, no build command and no
   install command. Add the domain **`connect.bwalletx.com`**.
2. DNS: nothing to add. bwalletx.com's name servers are Vercel's, so adding the domain in step 1 is all it takes.
3. GitHub, bitcoin-corp/bwalletx-connect → Settings → Environments: create **`connect-cdn`** and add yourself as a
   required reviewer. Add these environment secrets:
   - **`VERCEL_TOKEN`**: a token scoped to the team;
   - **`VERCEL_ORG_ID`**: the team id;
   - **`VERCEL_PROJECT_ID`**: from the project's Settings → General.
4. Settings → Variables: set **`HOSTED_DEPLOY`** = `on`.
