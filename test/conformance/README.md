# Does this site connect properly?

One test for every site that uses `@bwalletx/connect`. It opens the site in a real browser and plays the wallet itself,
over the real relay.

```sh
pnpm test:site test/conformance/sites/bwriterx.json
```

It uses throwaway keys, refuses every payment and any signature that isn't a sign-in, fails if the site asks for a payment, answers a site that looks up what the wallet holds or has done (`listOutputs`, `listActions`) with an empty list, opens one browser and stops itself within 5 minutes. A site
with accounts will see a few sign-ins from new keys. Use `CHROME=/path/to/chrome` to pick the browser.

## Describe a site

| Field | What it is |
|---|---|
| `url` | The page with the Connect button |
| `connect` | Selector of the Connect button (found in any frame, and through open shadow roots) |
| `connected` | Selector that only matches once connected |
| `disconnect` | Optional. What to click to disconnect. A browser confirm box is accepted |
| `ask` | Optional. JavaScript for the page, in the frame with the Connect button, that asks the wallet for something **free** and returns a promise of the answer |
| `request` | Or: a button that asks the wallet for something **free** (never a payment) once connected |
| `requested` | With `request`: selector that only matches once the wallet has answered |
| `local` | Optional. `http://localhost:3000`: test this copy under the site's own address, before it is published |
| `getUrl`, `extensionUrl` | Optional. Where the install links go, if the site changed them |

Without `ask` or `request`, "connected" is only what the page says, and whether the wallet really answers is **not checked**.
Cases that can't run are counted at the end as not checked. They are not passes.

## What it can't show

It runs Chromium with a phone's size, touch and user agent. Whether iOS or Android really opens the wallet app, and
which browser the wallet returns to, needs a real phone. "Asleep" is a wallet that hears nothing for a while, not an app
suspended by the phone. A pass here comes before that check and doesn't replace it.
