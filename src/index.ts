/**
 * @module Cashu-TS
 * * ### Useful Resources
 * - [Development Guide](https://github.com/cashubtc/cashu-ts/blob/main/docs-src/DEVELOPER.md)
 * - [Contributing](https://github.com/cashubtc/cashu-ts/blob/main/docs-src/CONTRIBUTING.md)
 * - [Examples](https://github.com/cashubtc/cashu-ts/tree/main/examples)
 */

// ==========================
// Public API Surface
// ==========================
export { Mint, type MintCallOptions } from './mint';
export { KeyChain } from './wallet/KeyChain';
export { Keyset } from './wallet/Keyset';
export { LockBuilder, type LockFamily } from './wallet/LockBuilder';
export {
  lockToNutrootOptions,
  lockToP2PKOptions,
  nutrootToLockOptions,
  p2pkToLockOptions,
  type CashuLockOptions,
} from './model/lock';
export { type SelectProofs, selectProofsRGLI, selectProofsRotating } from './wallet/SelectProofs';
export {
  serializeSwapPreview,
  deserializeSwapPreview,
  serializeMintPreview,
  deserializeMintPreview,
  serializeBatchMintPreview,
  deserializeBatchMintPreview,
  serializeMeltPreview,
  deserializeMeltPreview,
  type SerializedProof,
  type SerializedSwapPreview,
  type SerializedMintPreview,
  type SerializedMintQuote,
  type SerializedBatchMintPreview,
  type SerializedMeltPreview,
} from './wallet/previews';
export { Wallet } from './wallet/Wallet';
export { WalletCounters } from './wallet/WalletCounters';
export { WalletEvents } from './wallet/WalletEvents';
export {
  type MintMethod,
  type MintQuoteFor,
  SendBuilder,
  ReceiveBuilder,
  MintBuilder,
  MeltBuilder,
  MeltOnchainBuilder,
  WalletOps,
} from './wallet/WalletOps';

// AUTH module
export {
  OIDCAuth,
  AuthManager,
  createAuthWallet,
  type AuthProvider,
  type AuthManagerOptions,
  type TokenResponse,
  type TokenOrigin,
  type DeviceStartResponse,
  type OIDCConfig,
  type OIDCFetch,
  type OIDCAuthOptions,
} from './auth';

// Wallet/Mint types used in the public API surface
export type { CounterRange, CounterSource, OperationCounters } from './wallet/CounterSource';
export { createEphemeralCounterSource, quoteCounterKey } from './wallet/CounterSource';
export type {
  SubscribeOpts,
  CancellerLike,
  SubscriptionCanceller,
  WatchOpts,
  ProofStatesStreamOpts,
} from './wallet/WalletEvents';
export type * from './wallet/types/config';
export type * from './wallet/types/payloads';
export type * from './wallet/types/responses';
export type * from './mint/types/payloads';
export type * from './mint/types/responses';

// Shared models & primitives
export type * from './model/types/blinded';
export type { JsonRpcReqParams, RpcSubKinds } from './model/types/jsonrpc';
export type * from './model/types/keyset';
export type * from './model/types/NUT03';
export * from './model/types/NUT04';
export * from './model/types/NUT05';
export type * from './model/types/NUT06';
export * from './model/types/NUT07';
export type * from './model/types/NUT19';
export type * from './model/types/NUT23';
export type * from './model/types/NUT25';
export type { BatchMintRequest, Nut29Info } from './model/types/NUT29';
export type * from './model/types/NUT30';
export type * from './model/types/proof';
export type { Token, TokenMetadata } from './model/types/token';

// Crypto
export {
  signMintQuote,
  verifyMintQuoteSignature,
  signMintQuoteLookup,
  verifyMintQuoteLookupSignature,
} from './crypto/NUT20';
export { mintQuoteLookupDigest, type MintQuoteLookup } from './crypto/transcript';
export { mnemonicToSeedSync } from './crypto/bip39';
export {
  type PrivKey,
  type DigestInput,
  type BlindSignature,
  type RawBlindedMessage,
  type DLEQ,
  type ProofDLEQ,
  type UnblindedSignature,
  sha256,
  taggedHash,
  computeMessageDigest,
  schnorrSignDigest,
  schnorrSignMessage,
  schnorrVerifyMessage,
  schnorrVerifyDigest,
  findSigningKey,
  getValidSigners,
  meetsSignerThreshold,
} from './crypto/core';
export {
  type G1Point,
  type G2Point,
  BLS_HASH_TO_CURVE_DST,
  BLS_FR_ORDER,
  BLS_FP_ORDER,
  hashToCurveBls,
  isNutrootSecret,
  assertNutrootSecret,
  pointFromHexG1,
  pointFromHexG2,
  getG2PubKeyFromPrivKey,
  createRandomBlsSecretKey,
  blindMessageBls,
  unblindSignatureBls,
  constructUnblindedSignatureBls,
  createBlindSignatureBls,
  verifyUnblindedSignatureBls,
  batchVerifyUnblindedSignatureBls,
} from './crypto/curve_bls';
export {
  hashToCurve,
  hash_e,
  pointFromBytes,
  pointFromHex,
  normalizeSecpPubkey,
  isValidSecpPubkey,
  getPubKeyFromPrivKey,
  normalizeXOnlySecretKey,
  createRandomSecretKey,
  createBlindSignature,
  createRandomRawBlindedMessage,
  blindMessage,
  unblindSignature,
  constructUnblindedSignature,
} from './crypto/curve_secp';
export {
  type CurvePoint,
  asSecpPoint,
  asBlsG1Point,
  pointFromHexAuto,
  pointToHex,
  isBlsKeyset,
  hashToCurveHex,
  getKeysetIdInt,
} from './crypto/curves';
export {
  type RawMintKeys,
  type SerializedMintKeys,
  type Enumerate,
  type IntRange,
  type KeysetPair,
  serializeMintKeys,
  deserializeMintKeys,
  createNewMintKeys,
  verifyUnblindedSignature,
} from './crypto/NUT01';
export {
  type SecretKind,
  type SecretData,
  type Secret,
  type SpendingConditionsBase,
  createSecret,
  parseSecret,
  assertSecretKind,
  getSecretKind,
  getSecretData,
  getDataField,
  getTags,
  hasTag,
  getTag,
  getTagScalar,
  getTagInt,
} from './crypto/NUT10';
export {
  SigFlags,
  type SigFlag,
  type LockState,
  type P2PKSpendingPath,
  type P2PKTag,
  type LockConditions,
  type P2PKOptions,
  type P2PKPathInfo,
  type P2PKVerificationResult,
  createP2PKsecret,
  parseP2PKSecret,
  p2pkOptionsToPRNut10,
  getP2PKExpectedWitnessPubkeys,
  getP2PKSigFlag,
  getP2PKWitnessSignatures,
  signP2PKProofs,
  signP2PKProof,
  hasP2PKSignedProof,
  verifyP2PKSpendingConditions,
  isP2PKSpendAuthorised,
  maybeDeriveP2BKPrivateKeys,
} from './crypto/NUT11';
export { verifyDLEQProof, verifyDLEQProof_reblind, createDLEQProof } from './crypto/NUT12';
export {
  type Bip32KeyPurpose,
  type DerivedSecretAndBlindingFactor,
  findLegacyDerivationCollisions,
  deriveSecretAndBlindingFactor,
  deriveKeyPair,
  createKeyPairDeriver,
  DERIVATION_TYPE,
  deriveNumsOffset,
  deriveLeafKey,
  deriveQuoteLockKey,
  recoverNutrootLeafKeys,
  recoverNutrootSecretKeys,
} from './crypto/NUT13';
export {
  createHTLCsecret,
  parseHTLCSecret,
  createHTLCHash,
  verifyHTLCHash,
  verifyHTLCSpendingConditions,
  isHTLCSpendAuthorised,
  getHTLCWitnessPreimage,
  attachHTLCPreimage,
} from './crypto/NUT14';
export {
  MINT_BACKUP_KIND,
  MINT_BACKUP_D_TAG,
  type MintBackupPayload,
  deriveMintBackupKeys,
  buildMintBackupPayload,
  parseMintBackupPayload,
} from './crypto/NUT27';
export {
  deriveP2BKBlindedPubkeys,
  deriveP2BKBlindedPubkeyAtSlot,
  deriveP2BKSecretKeys,
  deriveP2BKSecretKey,
  deriveP2BKSlotSecretKeyCandidates,
} from './crypto/NUT28';

// Core Utils
export {
  splitAmount,
  getKeysetAmounts,
  hasCorrespondingKey,
  hexToNumber,
  numberToHexPadded64,
  getEncodedToken,
  getDecodedToken,
  getTokenMetadata,
  type CashuPayloadKind,
  findCashuPayload,
  type DeriveKeysetIdOptions,
  deriveKeysetId,
  isBlsProof,
  type NutrootSpendInfoShape,
  classifyNutrootSpendInfo,
  sortProofsById,
  normalizeMintUrl,
  sumProofs,
  normalizeProofAmounts,
  serializeProofs,
  deserializeProofs,
  decodePaymentRequest,
  stripDleq,
  getEncodedTokenBinary,
  getDecodedTokenBinary,
} from './utils/core';
export * from './utils/verifyProofs';
export { JSONInt, type JSONIntApi } from './utils/JSONInt';
// Public byte conversion is intentionally limited to strict hex codecs.
export { bytesToHex, hexToBytes } from './utils/hex';

// Payment request facade (tests rely on these at top level)
export {
  PaymentRequest,
  PaymentRequestBuilder,
  type PaymentRequestOptions,
} from './model/PaymentRequest';
export { PaymentRequestTransportType } from './wallet/types';
export type {
  PaymentRequestPayload,
  PaymentRequestTransport,
  RawPaymentRequest,
  RawSupportedMethod,
  SupportedMethod,
  RawTransport,
  NUT10Option,
  RawNUT10Option,
  NutrootRequestOption,
  RawNutrootOption,
} from './wallet/types';

// Logging & errors
export { type LogLevel, ConsoleLogger, type Logger } from './logger';
export { MintErrorCode } from './model/ErrorCodes';
export {
  AmountError,
  AmountWithUnitError,
  CallerAbortError,
  CTSError,
  hasMintErrorCode,
  isAlreadyIssuedError,
  isAuthError,
  isMintOperationError,
  isPaymentFailedError,
  isPendingError,
  isProofsAlreadySpentError,
  isQuoteExpiredError,
  isQuoteNotPaidError,
  MeltChangeError,
  MintOperationError,
  NetworkError,
  HttpResponseError,
  RateLimitError,
  StaleKeysetError,
  InvalidScalarError,
  UncancellableReadError,
  UnknownKeysetError,
} from './model/Errors';

// Low-level helpers/types that appear in public surfaces
export { Amount, AmountWithUnit, type AmountLike } from './model/Amount';
export { OutputData } from './model/OutputData';
export type { OutputDataLike, OutputDataFactory, SerializedOutputData } from './model/OutputData';
export type { OutputDataCreator } from './model/OutputDataCreator';
export { MintInfo } from './model/MintInfo';
export {
  WSConnection,
  createRequestLimiter,
  injectWebSocketImpl,
  setGlobalRequestOptions,
  type RequestLimiterOptions,
} from './transport';
export type {
  RequestFn,
  RequestFetch,
  RequestArgs,
  RequestLimiter,
  RequestLimiterInfo,
  RequestOptions,
  ResponseMeta,
  WSCloseEvent,
} from './transport';
export {
  SigAll,
  type SigAllApi,
  type SigAllDigests,
  type SigAllSigningPackage,
} from './model/SigAll';
export {
  CashuNip07,
  type CashuNip07Api,
  type Nip07Like,
  type Nip07SignedHash,
} from './model/CashuNip07';
export {
  ScriptPath,
  type ScriptPathApi,
  type ScriptPathSigningPackage,
  type ScriptPathPackageSummary,
  type ScriptPathSpendRequest,
} from './model/ScriptPath';
export {
  buildNutrootSecret,
  deriveReceiverKeyedSecret,
  verifyNutrootSpendInfo,
  parseNutrootLeaf,
  parseNutrootLeafHex,
  serializeNutrootLeaf,
  serializeNutrootLeafHex,
  nutrootScriptDigest,
  NUTROOT_LEAF_TYPE,
  isConditionLeaf,
  NUTROOT_NUMS_KEY,
  type NutrootLeaf,
  type NutrootUnknownLeaf,
  type NutrootConditionLeaf,
  type NutrootCommitLeaf,
  type NutrootOptions,
} from './crypto/nutroot';
