/**
 * NUT-22: Hard ceiling for `bat_max_mint`, the maximum number of blind authentication tokens a
 * wallet may request in a single mint call. Values advertised by a mint above this cap are
 * clamped.
 */
export const ABSOLUTE_MAX_PER_MINT = 100;

/**
 * Cap on outputs from the `splitAmount` denomination fill. A normal split over a power-of-two
 * keyset is at most a few dozen; a coarse keyset (few, small denominations) over a large value
 * could otherwise fill millions. 8x cdk's default max_outputs (1000): clears any real mint, and a
 * request carrying that many outputs would be rejected for size anyway. Exceeding it throws.
 */
export const MAX_SPLIT_OUTPUTS = 8_192;

/**
 * NUT-29: Hard ceiling for batch-mint size, the maximum number of quote entries a wallet may
 * include in a single `prepareBatchMint` call. Values advertised by a mint above this cap are
 * clamped.
 */
export const ABSOLUTE_MAX_BATCH_SIZE = 100;

/**
 * Mint quote lookup: ceiling on the quotes one scan collects. The mint decides when a scan ends, so
 * this bounds what it can make the wallet hold. A scan that passes it throws.
 */
export const MAX_LOOKUP_QUOTES = 10_000;

/**
 * Mint quote lookup: age in seconds at which a scan signs afresh. The mint accepts a timestamp for
 * 300 seconds, so this leaves a minute for the page request and clock drift.
 */
export const LOOKUP_SIGNATURE_MAX_AGE_S = 240;

/**
 * NUT-06: Fallback for `max_array_length` when a mint advertises none. Both reference mints cap
 * request arrays at 1000 by default; half that leaves headroom for stricter operator configs.
 */
export const DEFAULT_MAX_ARRAY_LENGTH = 500;

/**
 * NUT-06: Hard ceiling for an advertised `max_array_length`. Bounds the work a mint can talk the
 * wallet into doing per request (a restore batch is one derivation and one blinded message per
 * entry). Values outside `[1, cap]` are clamped, the floor so batching loops still make progress.
 */
export const ABSOLUTE_MAX_ARRAY_LENGTH = 10_000;

/**
 * NUT-02: Hard ceiling on the number of denominations a mint-supplied keyset may carry, checked
 * before any per-key work (id derivation hashes every pubkey). Real keysets carry ~64 keys (powers
 * of two to 2^63), so 256 is ample headroom. Oversized keysets fail id verification.
 */
export const MAX_KEYSET_DENOMINATIONS = 256;

/**
 * Minimum gap between two internal snapshot repairs (`loadMint(true)` fired from inside an
 * operation). Rotations are rare, so a wallet that keeps meeting keyset ids the mint rejects is
 * being fed garbage: without this, each bad token would cost three outbound mint requests,
 * repeatably. Explicit consumer refreshes are not rate limited.
 */
export const REPAIR_COOLDOWN_MS = 60_000;

/**
 * NUT-04/05: Upper bound on the length of a mint-advertised payment `method` string we will derive
 * a default `method_name` from. Real methods are short identifiers (`bolt11`, `onchain`); a value
 * beyond this is malformed/hostile, so we skip derivation rather than run unbounded string work
 * (split/map/join) on a multi-megabyte string, which a malicious mint could use to exhaust memory.
 */
export const MAX_METHOD_LENGTH = 255;

/**
 * Upper bound on entries we process from a mint-advertised list (NUT-04/05 `methods`, NUT-21/22
 * `protected_endpoints`). Real mints advertise tens; the transport 8 MiB cap still admits ~100k
 * small records, so an unbounded map/clone/sort over them is a memory-amplification vector. Lists
 * longer than this are truncated with a warning rather than processed in full. Also caps a payment
 * request's mint list, where a longer list is rejected.
 */
export const MAX_MINT_INFO_LIST = 1_024;

/**
 * NUT-10: Cap on a serialized secret, applied when creating outputs and before parsing a received
 * proof's secret. Matches the limit mints apply when a proof is spent. Creation counts UTF-8 bytes,
 * which holds for mints that count bytes and for those that count characters; the parse-side check
 * counts UTF-16 units, which is never more.
 */
export const MAX_SECRET_LENGTH = 1024;

/**
 * NUT-11/14: Cap on a serialized witness, checked before parsing. The 64-signature cap on the
 * verify path keeps a full witness under 9 KiB, so 16 KiB leaves ample headroom.
 */
export const MAX_WITNESS_LENGTH = 16_384;

/**
 * Occupied blinding slots per secret: slot 0 plus NUT-10's 120 leaf-key cap (8 leaves of 15 keys),
 * well inside NUT-28's one index byte. Bounds every receiver-side slot scan.
 */
export const NUTROOT_MAX_SLOTS = 121;

/**
 * NUT-28: locking slots in a P2BK lock, `[data, ...pubkeys, ...refund]` at index bytes
 * `0x00..0x0A`. `data` always fills slot 0, so an HTLC lock has one fewer key to give away.
 */
export const MAX_P2BK_SLOTS = 11;

/**
 * NUT-13: the seed a wallet is built on is a BIP-39 derivation, 64 bytes, which is what every
 * wallet and mint implementation hands over. Enforced by the Wallet constructor and the derivation
 * helpers.
 */
export const SEED_BYTES = 64;

/**
 * Upper bound on entries we process from a mint's keyset lists. `/v1/keysets` is historical: it
 * grows with every rotation and never shrinks, so this sits far above any plausible mint rather
 * than at the mint-info list cap. It only bounds the per-entry normalization work; the transport
 * byte cap still applies.
 */
export const MAX_KEYSET_LIST = 10_000;

/**
 * Upper bound on how deeply mint-advertised metadata may nest before a snapshot of it is refused.
 * Real `/v1/info` metadata nests a handful of levels; the recursive copy overflows the call stack
 * well before this is a limitation. Mirrors the parser depth caps in JSONInt and cbor.
 */
export const MAX_MINT_INFO_DEPTH = 64;

/**
 * Default cap on a response body read from a mint or auth provider, in bytes (8 MiB, >10x any
 * realistic response). Bodies over the cap fail the read rather than buffer.
 */
export const DEFAULT_MAX_RESPONSE_BYTES = 8_388_608;

/**
 * Longest delay `setTimeout` honours (2^31 - 1 ms, about 24.8 days). Provider-driven delays are
 * clamped to this before scheduling.
 */
export const MAX_TIMER_DELAY_MS = 2_147_483_647;

/**
 * Max u64 (2^64 - 1): the ceiling every Amount is held to. Enforced in the Amount constructor, so
 * arithmetic results are bounded too; muldiv helpers keep their wide intermediate in bigint and
 * only construct the divided-down result.
 */
export const U64_MAX = 2n ** 64n - 1n;

/**
 * Total array items, map entries and indefinite-length string chunks `decodeCBOR` accepts from one
 * payload.
 *
 * @remarks
 * A v4 proof with both a DLEQ and a witness costs about 9 nodes (1 array slot, the 5-entry proof
 * map, the 3-entry nested DLEQ map), so `ABSOLUTE_MAX_ARRAY_LENGTH` proofs of that shape need about
 * 90,000; this leaves headroom above that on top of the usual one-allocation-per-input-byte bound.
 */
export const MAX_CBOR_NODES = 262_144;

/**
 * Upper bound on the length of a mint URL, checked in `normalizeMintUrl` before parsing.
 *
 * Real mint URLs run to tens of characters; 2048 is the practical ceiling for URLs in general.
 */
export const MAX_MINT_URL_LENGTH = 2_048;

/**
 * Upper bound on a BOLT11 invoice's human-readable prefix, checked before the amount digits reach
 * `BigInt`.
 *
 * Real invoices need a handful of characters here; this clears them with headroom.
 */
export const MAX_BOLT11_HRP_LENGTH = 100;

/**
 * Cap on frames `WSConnection` will buffer between two drain ticks: each tick empties the whole
 * queue, so this bounds arrivals within a single tick, not messages held overall. Matches
 * {@link ABSOLUTE_MAX_ARRAY_LENGTH}, since a NUT-17 replay sends one frame per subscribed filter and
 * a full-size batch must fit in one burst without tripping the cap.
 */
export const MAX_WS_QUEUED_MESSAGES = ABSOLUTE_MAX_ARRAY_LENGTH;

/**
 * Maximum number of candidate payloads `findCashuPayload` will attempt to decode in one scan.
 * Prevents pathological input from causing excessive parsing work. Real pastes carry one payload
 * and a few near-misses, so 16 clears them; scans that exhaust the budget return null.
 */
export const MAX_PAYLOAD_DECODE_ATTEMPTS = 16;

/**
 * How much text a single `findCashuPayload` candidate may cover. The scan quantifiers are bounded
 * by it, so a hostile paste of millions of charset characters yields a capped candidate rather than
 * one huge match for the base64/CBOR decoders. {@link MAX_PAYLOAD_DECODE_ATTEMPTS} bounds how many
 * candidates are tried; this bounds what each one costs. 1 MiB holds several thousand proofs, well
 * past the largest token a wallet would hand a user, and it cannot go much higher: V8 matches a
 * bounded quantifier recursively, so a match of a few million characters overflows the stack.
 * `SigAll.deserializePackage` applies the same cap to a signing package before decoding it: about
 * 2,000 plain P2PK inputs, or 700 under a maximal 11-slot lock (data plus ten keys).
 */
export const MAX_PAYLOAD_LENGTH = 1_048_576;

/**
 * NUT-11: Upper bound on the keys in one `pubkeys` or `refund` tag, applied before any per-key
 * curve work. NUT-28 caps a lock at 11 slots (data + pubkeys + refund), enforced at build; this is
 * a work bound with headroom, not the exact slot rule. A string secret past
 * {@link MAX_SECRET_LENGTH} is rejected before it is parsed, so this only gates a pre-parsed
 * secret.
 */
export const MAX_P2PK_PUBKEYS = 16;

/**
 * NUT-11: Upper bound on untrusted witness size, applied on the verify path so per-signature work
 * stays bounded rather than scaling with input. SIG_ALL adds a signature per message variant per
 * signer, so signatures need more headroom than keys ({@link MAX_P2PK_PUBKEYS}).
 */
export const MAX_P2PK_SIGNATURES = 64;

/**
 * How deep `ConsoleLogger` recurses into structured log context to sanitize nested strings. Bounds
 * the recursion over a nested mint response object.
 */
export const MAX_LOG_CONTEXT_DEPTH = 8;
