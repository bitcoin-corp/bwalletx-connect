// The <script> build: everything in index.ts as window.bWalletXConnect, and <bwalletx-signin> registered. Served as the
// hosted channel too (docs/HOSTED.md): it announces itself as window.__bwalletxConnect for the npm builds on the page.
import * as api from './index.js';
import { defineBwalletxSignin } from './element.js';
import { registerHostedCopy } from './runtime.js';
import { defineBwalletxButton } from './wallet-button.js';
export * from './index.js';
if (registerHostedCopy(api)) {
  defineBwalletxSignin();
  defineBwalletxButton();
}
