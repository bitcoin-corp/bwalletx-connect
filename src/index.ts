export { bindPrewarm, isFramed, DEFAULT_DISCOVER_MS, XDM_RESPONSE_TIMEOUT_MS, BWALLETX_RDNS, RDNS_EXTENSION, RDNS_MOBILE } from './discover.js';
export type { FoundWallet, FoundBy } from './discover.js';
export type { Brc100Wallet } from './wallet-like.js';
export { ANOTHER_WALLET, clearPairing, onPageWake, isAllowedReturn, hasReturnFragment } from './pair.js';
export type { PairingOptions, PairConnectionOptions, PairStorage, PairedWallet, SocketLike, SocketFactory, FoldedSignIn, ResumeOptions, ResumedPairing, ResumeConnectOptions, ResumedConnect } from './pair.js';
export { connectedAs, confirmAccount } from './same-account.js';
export type { OpenPrompt, WaitingRequest } from './open-prompt.js';
export { TOP_PAGE_NEEDED } from './device.js';
export { waitIfLocked, challengeWantsIdentityKey, foldableLogin, LOGIN_PROTOCOL } from './signin.js';
export type { Challenge, SignInAndVerifyOptions, SignInOptions, SignInResult, SignInMethod, SignInStage, SignInStatus } from './signin.js';
export { renderButton, LOGO_URL } from './button.js';
export type { ButtonOptions } from './button.js';
export { inOrder } from './in-order.js';
export { defineBwalletxSignin, buildAuthorizeUrl, signinText, markSvg, SIGNIN_TAG, SIGNIN_CSS, MENU_CSS, PENDING_NOTE, PENDING_LABEL, PENDING_LABEL_OTHER, ANOTHER_WAY_LABEL, SWITCH_NOTE, CONTINUE_OTHER_LABEL, GET_URL, WEB_WALLET_URL } from './element.js';
export type { SigninSize, SigninTheme, SigninLabel, SigninBrand, SigninState, SigninAccount, SigninMode, AuthorizeParams } from './element.js';
export { accountLabel, avatarUrlFor, lookupPaymail, shortKey, isUserRejection, signInErrorText, rememberedIdentity, rememberIdentity, IDENTITY_HINT_KEY, PAYMAIL_LOOKUP_URL, BAVATAR_URL } from './account.js';
export { defineBwalletxButton, getUrlFor, stateFor, handleLabel, dropLegacyConnectedKey, migrateConnectedKey, BUTTON_TAG, CONNECTED_KEY } from './wallet-button.js';
export type { ButtonState } from './wallet-button.js';
export { amountInSats, resolvePaymailP2P, PaymentError, BRC29_PROTOCOL, isPaymail, isIdentityKeyHex, isInsufficientFunds, NO_COINS_TEXT } from './pay.js';
export type { PayRequest, PayResult, PayOptions, PayOutput, PaySource, LegacyPayer, Brc29Remittance, BuyTokenRequest, TokenQuote, PaymentErrorCode } from './pay.js';
export { brc100Option, pairingOption, desktopOption, handcashAdapter, autoChoice, cwiIsAnnounced, isLocalDesktop, DESKTOP_OPTION_ID } from './wallets.js';
export type { WalletOption, ConnectedWallet, WalletKind, Substrate, DiscoverWalletsOptions, HandCashAdapterOptions, ConnectOptions } from './wallets.js';
export {
  isTouchDevice, qrSvg, connectWays, extensionUnavailableIn, orderConnectWays, rememberConnectWay, rememberedConnectWay,
  appPairHref, webWalletPairUrl, CONNECT_WAY_KEY, EXTENSION_URL, WEB_WALLET_PAIR_URL,
} from './modal.js';
export type { PairingModalOptions, ChooseWalletOptions, ConnectWay } from './modal.js';
export {
  BWALLETX_TYPE, decideWallet, hasBwalletX, isPresentBwalletX, otherDetected, chooserOrder, walletTypeOf, substrateOf,
  attemptFor, outcomeOf, reportAttempt,
  WALLET_CHOICE_KEY, rememberWalletChoice, rememberedWalletChoice, forgetWalletChoice, isRememberable, isExplicitPick,
  matchRemembered, needsBwalletX, tapGoesElsewhere, isLocalDesktopType, planAutoConnect, attachRemembered,
} from './choice.js';
export type {
  WalletChoice, ChoiceReason, DecideWalletOptions, ConnectAttempt, AttemptOutcome, AttemptHook, RememberedWallet, AutoConnectAction, AutoConnectPlan,
} from './choice.js';
export { toAccessError, throwIfAccessError } from './access-client.js';
export type { RequestAccessOptions, RequestAccessResult, AccessChallengeLike } from './access-client.js';
export { ACCESS_PROTOCOL, ACCESS_VERSION, AccessError, PROTOCOL_MEDIA, protocolMediaUrl, accessErrorMessage, canonicalJson, ACCESS_ERROR_STATUS } from './access.js';
export type { AccessKind, AccessRequirement, TokenRequirement, AccessChallenge, AccessResponse, HoldingProof, AccessErrorCode, AccessErrorBody } from './access.js';
export { declareWalletTheme, WALLET_THEME_META } from './theme.js';
export type { ConnectFlowOptions, ConnectFlowResult, SilentMetanetOptions } from './connect-flow.js';
export {
  METANET_TYPE, METANET_OPTION_ID, METANET_JSON_API, METANET_LABEL, METANET_NOTE, METANET_REMEMBERED_NOTE,
  NOT_YOU_LABEL, METANET_UNREACHABLE, METANET_ANSWER_MS, METANET_SILENT_MS, KNOWN_KEYS_KEY, MetanetUnreachableError,
  metanetOption, metanetOffered, inAnyFrame, knownIdentityKeys, isKnownIdentityKey, rememberKnownIdentityKey,
  warnIfNoLogout,
} from './metanet.js';
export type { MetanetOptions, SilentMetanetResult, SilentStop, FrameWindow } from './metanet.js';
// Flow entry points: the hosted seam (runtime.ts, docs/HOSTED.md).
export {
  findBwalletX, discoverBwalletX, prewarmBwalletX, pairBwalletX, restorePairing, resumeConnect, resumeReturnedPairing, signInWithBwalletX, signInAndVerify,
  connectBwalletX, pay, tip, buyToken, discoverWallets, pairingModal, pickWallet, chooseWallet, requestAccess, proveHoldings, runConnect,
  runSilentMetanet, connectMetanetDesktop, trySilentMetanet, silentAttemptUsed, claimSilentAttempt, resetSilentAttempt,
} from './flows.js';
export { configureConnect, connectRuntime } from './runtime.js';
export type { ConnectConfig, HostedConnect } from './runtime.js';
export { VERSION as CONNECT_VERSION } from './version.js';
