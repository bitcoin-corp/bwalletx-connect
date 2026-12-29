# Does this site connect properly?

One test for every site that uses `@bwalletx/connect`. It opens the site in a real browser and plays the wallet itself,
over the real relay.

```sh
pnpm test:site test/conformance/sites/bwriterx.json
```

It uses throwaway keys, never pays or asks for a payment, opens one browser and stops itself within 5 minutes. A site
with accounts will see a few sign-ins from new keys. Use `CHROME=/path/to/chrome` to pick the browser.

## Describe a site

| Field | What it is |
|---|---|
| `url` | The page with the Connect button |
| `connect` | Selector of the Connect button (found in any frame, and through open shadow roots) |
| `connected` | Selector that only matches once connected |
| `disconnect` | Optional. What to click to disconnect. A browser confirm box is accepted |
| `request` | Optional. A button that asks the wallet for something **free** (never a payment) once connected |
| `requested` | With `request`: selector that only matches once the wallet has answered |
| `local` | Optional. `http://localhost:3000`: test this copy under the site's own address, before it is published |

A case that can't run without an optional field is reported as **skipped**, not passed.

## What it can't show

It runs Chromium with a phone's size, touch and user agent. Whether iOS or Android really opens the wallet app, and
which browser the wallet returns to, needs a real phone. "Asleep" is a wallet that hears nothing for a while, not an app
suspended by the phone. A pass here comes before that check and doesn't replace it.
