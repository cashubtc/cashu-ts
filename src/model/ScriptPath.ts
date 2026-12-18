import { equalBytes } from '@noble/curves/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';

import { schnorrSignDigest } from '../crypto/core';
import { hashToCurveBls } from '../crypto/curve_bls';
import { getPubKeyFromPrivKey } from '../crypto/curve_secp';
import { isBlsKeyset } from '../crypto/curves';
import {
  assertPreimageOpensLeaf,
  buildScriptPathWitness,
  enumerateLeafKeySlots,
  keyTrialCache,
  nutrootLeafHash,
  nutrootScriptDigest,
  nutrootMerklePath,
  parseNutrootLeaf,
  readDisclosedTree,
  readMinimalBE,
  selectLeafSignatures,
  selectRequiredLeafSignatures,
  slotKeysByBlindedPubkey,
  type NutrootConditionLeaf,
  type NutrootLeaf,
  verifyNutrootCommitment,
} from '../crypto/nutroot';
import {
  inputDigest,
  meltQuoteOutput,
  messageForPayload,
  readContainerFields,
  readTranscriptContainers,
} from '../crypto/transcript';
import {
  bytesToHex,
  bytesToUtf8,
  decodeBase64UrlToUint8,
  decodeUtf8Field,
  hexToBytes,
  isRecord,
  isValidHex,
  JSONInt,
  encodeUint8ToBase64Url,
} from '../utils';
import { MAX_PAYLOAD_LENGTH, NUTROOT_MAX_SLOTS } from '../utils/limits';
import { orderOutputsForPayload } from '../wallet/_internal';
import type {
  BatchMintPreview,
  MeltPreview,
  MintPreview,
  MintPreviewQuote,
  ScriptPathPlan,
  ScriptPathQuotePlan,
  SwapPreview,
} from '../wallet/types';

import { Amount, type AmountLike } from './Amount';
import { CTSError } from './Errors';
import { outputsForWire } from './OutputData';
import type { MeltQuoteBaseResponse, Proof, SerializedBlindedMessage, SpendInfo } from './types';

/**
 * Transport prefix for a serialized script path signing package.
 */
const SCRIPT_PATH_PREFIX = 'nutspA';

// NUT-00 transcript container types.
const CONTAINER_PROOF_INPUT = 0x11;
const CONTAINER_MINT_QUOTE_INPUT = 0x12;
const CONTAINER_BLINDED_OUTPUT = 0x21;
const CONTAINER_MELT_QUOTE_OUTPUT = 0x22;

/**
 * What a signing package's transaction does, for a signer to review before signing.
 *
 * @remarks
 * Outputs are blinded, so a `proof` output shows its amount and keyset but not who it pays.
 * @experimental Follows the draft signing package NUT; may change in a minor release.
 */
export type ScriptPathPackageSummary = {
  inputs: Array<
    | { type: 'proof'; amount: Amount; keysetId: string }
    | { type: 'mintQuote'; amount: Amount; quoteId: string; issued: Amount }
  >;
  outputs: Array<
    | { type: 'proof'; amount: Amount; keysetId: string }
    | { type: 'meltQuote'; amount: Amount; quoteId: string; feeIndex?: number }
  >;
};

/**
 * One input's script path spend, awaiting signatures.
 *
 * @experimental Follows the draft signing package NUT; may change in a minor release.
 */
export type ScriptPathSpendRequest = {
  /**
   * Index of the input's container in the package transcript.
   */
  input: number;
  /**
   * The input's 33-byte point secret hex, so a signer can check the leaf belongs to that input.
   */
  secret: string;
  /**
   * The serialized leaf being exercised, hex.
   */
  leaf: string;
  /**
   * Control block for the witness: internal key and merkle path.
   */
  control: { K: string; path: string[] };
  /**
   * Ephemeral `E` when the proof is receiver-keyed, so a signer holding a blinded slot key can
   * derive it. Absent for bearer and script-only proofs, whose leaf keys are verbatim.
   */
  E?: string;
  /**
   * Absolute blinding slot of each leaf key, aligned with the leaf's `keys` (NUT-28). A hint only:
   * the signer derives these first and falls back to the full slot scan if none match.
   */
  slots?: number[];
  /**
   * Signatures collected so far, hex. Grows as signers add theirs.
   */
  signatures: string[];
};

/**
 * Everything a signer needs to satisfy one or more script path spends, and nothing else.
 *
 * @remarks
 * The transaction travels as its TLV transcript, and each spend opens its leaf to the input it
 * names. Hashlock preimages stay with the wallet that built the package until merge.
 * @experimental Follows the draft signing package NUT; may change in a minor release.
 */
export type ScriptPathSigningPackage = {
  version: 'nutspA';
  /**
   * The transaction's TLV transcript, hex (NUT-00).
   */
  transcript: string;
  spends: ScriptPathSpendRequest[];
};

function payloadTranscript(
  inputs: Proof[],
  outputs: SerializedBlindedMessage[],
  meltQuote?: { quoteId: string; amount: Amount; feeIndex?: number },
): Uint8Array {
  return messageForPayload({ inputs, outputs, ...(meltQuote && { meltQuote }) });
}

/**
 * Each spend's script digest (NUT-10), in spend order, derived from the package alone.
 */
function packageScriptDigests(pkg: ScriptPathSigningPackage): Uint8Array[] {
  const transcript = hexToBytes(pkg.transcript);
  const containers = readTranscriptContainers(transcript);
  const digest = sha256(transcript);
  return pkg.spends.map((spend) =>
    nutrootScriptDigest(inputDigest(digest, containers[spend.input]), hexToBytes(spend.leaf)),
  );
}

/**
 * The internal key `K` a proof's or quote lock's spend info conveys: `k*G` for a bearer key, else
 * the disclosed `K`.
 *
 * @remarks
 * Spend info with `E` and no `K` is refused by design: deriving `K` from `E` needs the receiver's
 * private key, and a package is built without the wallet's keys.
 */
function internalKey(info: SpendInfo | undefined): string {
  if (info?.k) {
    try {
      return bytesToHex(getPubKeyFromPrivKey(hexToBytes(info.k)));
    } catch {
      throw new CTSError('Script path package bearer key is not a valid private key');
    }
  }
  if (!info?.K) {
    // NUT-00: K travels with a disclosed tree precisely so a wallet that is not the receiver
    // can build a control block.
    throw new CTSError('Script path package needs the internal key from the spend info');
  }
  return info.K;
}

function buildPackage(
  inputs: Proof[],
  transcript: Uint8Array,
  plans: ScriptPathPlan[],
): ScriptPathSigningPackage {
  if (plans.length === 0) {
    throw new CTSError('A script path package needs at least one plan');
  }
  const spends = plans.map((plan) => {
    // Proof inputs are the transcript's first containers, in request order (NUT-00).
    const input = inputs.findIndex((p) => p.secret === plan.secret && isBlsKeyset(p.id));
    if (input < 0) {
      throw new CTSError('Script path plan names a secret not in this transaction');
    }
    const proof = inputs[input];
    const tree = proof.spend_info?.tree ?? [];
    const opening = openLeaf(tree, plan.leafIndex, () => internalKey(proof.spend_info));
    const E = proof.spend_info?.E;
    // The package carries one leaf, so only the builder, holding the whole tree, knows the slots.
    const slots = E
      ? enumerateLeafKeySlots(readDisclosedTree(tree))
          .filter((s) => s.leafIndex === plan.leafIndex)
          .map((s) => s.slot)
      : undefined;
    return {
      input,
      secret: plan.secret,
      ...opening,
      ...(E && { E, slots }),
      signatures: [],
    };
  });
  const pkg: ScriptPathSigningPackage = {
    version: SCRIPT_PATH_PREFIX,
    transcript: bytesToHex(transcript),
    spends,
  };
  // Catches what the decoder would refuse, such as two plans for one input.
  assertValidPackage(pkg);
  return pkg;
}

/**
 * A leaf of `tree` and its control block; `K` is read only once the leaf is known to exist.
 */
function openLeaf(
  tree: string[],
  leafIndex: number,
  K: () => string,
): Pick<ScriptPathSpendRequest, 'leaf' | 'control'> {
  if (leafIndex < 0 || leafIndex >= tree.length) {
    throw new CTSError(`Script path plan names leaf ${leafIndex}, which is not disclosed`);
  }
  const leafHashes = tree.map((leaf) => nutrootLeafHash(hexToBytes(leaf)));
  const path = nutrootMerklePath(leafHashes, leafIndex).map((h) => bytesToHex(h));
  return { leaf: tree[leafIndex], control: { K: K(), path } };
}

type AnyMintPreview = MintPreview<MintPreviewQuote> | BatchMintPreview<MintPreviewQuote>;

/**
 * A mint preview's quote inputs in transcript order, each with the amount it issues.
 */
function mintQuoteInputs(preview: AnyMintPreview) {
  const entries =
    'quotes' in preview
      ? preview.quotes.map((quote, i) => ({ quote, amount: preview.amounts[i] }))
      : [
          {
            quote: preview.quote,
            amount: Amount.sum(preview.outputData.map((d) => Amount.from(d.blindedMessage.amount))),
          },
        ];
  return entries.map(({ quote, amount }: { quote: MintPreviewQuote; amount: Amount }, i) => {
    if (!quote.pubkey || quote.amount_issued == null) {
      throw new CTSError(`Mint quote #${i + 1} needs its lock key and amount_issued`);
    }
    return { quoteId: quote.quote, amount, lockKey: quote.pubkey, issued: quote.amount_issued };
  });
}

function mintTranscript(preview: AnyMintPreview): Uint8Array {
  const outputs = outputsForWire(preview.outputData);
  if (!outputs.every((o) => isBlsKeyset(o.id))) {
    throw new CTSError('A mint signing package needs outputs on a v3 keyset');
  }
  return messageForPayload({ mintQuotes: mintQuoteInputs(preview), outputs });
}

function createMintPackage(
  preview: AnyMintPreview,
  plans: ScriptPathQuotePlan[],
): ScriptPathSigningPackage {
  if (plans.length === 0) {
    throw new CTSError('A script path package needs at least one plan');
  }
  const quotes = mintQuoteInputs(preview);
  const spends = plans.map((plan) => {
    // A mint has no proof inputs, so quote input i is transcript container i (NUT-00).
    const input = quotes.findIndex((q) => q.quoteId === plan.quote);
    if (input < 0) {
      throw new CTSError('Script path plan names a quote not in this mint');
    }
    const spendInfo = plan.spendInfo;
    if (!isRecord(spendInfo) || !Array.isArray(spendInfo.tree)) {
      throw new CTSError('A quote script path plan needs spendInfo with its tree');
    }
    return {
      input,
      secret: quotes[input].lockKey,
      ...openLeaf(spendInfo.tree, plan.leafIndex, () => internalKey(spendInfo)),
      signatures: [],
    };
  });
  const pkg: ScriptPathSigningPackage = {
    version: SCRIPT_PATH_PREFIX,
    transcript: bytesToHex(mintTranscript(preview)),
    spends,
  };
  // Catches a tree or K that does not commit to the quote's lock key.
  assertValidPackage(pkg);
  return pkg;
}

/**
 * Outputs in the order the payload will carry them, so a package's digest matches what is sent.
 */
function orderedOutputs(preview: SwapPreview): SerializedBlindedMessage[] {
  return outputsForWire(
    orderOutputsForPayload(preview.keepOutputs ?? [], preview.sendOutputs ?? []).outputData,
  );
}

function swapTranscript(preview: SwapPreview): Uint8Array {
  return payloadTranscript(preview.inputs, orderedOutputs(preview));
}

function meltTranscript<TQuote extends Pick<MeltQuoteBaseResponse, 'quote'>>(
  preview: MeltPreview<TQuote>,
): Uint8Array {
  // The transcript commits the melt amount, so a quote without one (eg a bare id) cannot be signed.
  const amount = 'amount' in preview.quote ? (preview.quote.amount as AmountLike) : undefined;
  if (amount == null) {
    throw new CTSError('A script path melt needs the melt quote amount: pass the full quote');
  }
  return payloadTranscript(preview.inputs, outputsForWire(preview.outputData), {
    quoteId: preview.quote.quote,
    ...meltQuoteOutput({ ...preview.quote, amount }, preview.feeIndex),
  });
}

function createSwapPackage(
  preview: SwapPreview,
  plans: ScriptPathPlan[],
): ScriptPathSigningPackage {
  return buildPackage(preview.inputs, swapTranscript(preview), plans);
}

function createMeltPackage<TQuote extends Pick<MeltQuoteBaseResponse, 'quote'>>(
  preview: MeltPreview<TQuote>,
  plans: ScriptPathPlan[],
): ScriptPathSigningPackage {
  return buildPackage(preview.inputs, meltTranscript(preview), plans);
}

function serializePackage(pkg: ScriptPathSigningPackage): string {
  const json = JSONInt.stringify(pkg) ?? '{}';
  return `${SCRIPT_PATH_PREFIX}${encodeUint8ToBase64Url(utf8ToBytes(json))}`;
}

function deserializePackage(input: string): ScriptPathSigningPackage {
  if (typeof input !== 'string' || !input.startsWith(SCRIPT_PATH_PREFIX)) {
    throw new CTSError(`Invalid signing package: must start with "${SCRIPT_PATH_PREFIX}"`);
  }
  if (input.length - SCRIPT_PATH_PREFIX.length > MAX_PAYLOAD_LENGTH) {
    throw new CTSError(`Signing package exceeds ${MAX_PAYLOAD_LENGTH} characters`);
  }
  let data: unknown;
  try {
    data = JSONInt.parse(
      bytesToUtf8(decodeBase64UrlToUint8(input.slice(SCRIPT_PATH_PREFIX.length))),
      undefined,
      { strict: true },
    );
  } catch (e) {
    throw new CTSError('Failed to parse signing package', { cause: e });
  }
  const pkg = data as ScriptPathSigningPackage;
  assertValidPackage(pkg);
  return pkg;
}

function assertValidPackage(pkg: ScriptPathSigningPackage): NutrootConditionLeaf[] {
  if (!pkg || typeof pkg !== 'object' || pkg.version !== SCRIPT_PATH_PREFIX) {
    throw new CTSError('Invalid signing package version');
  }
  if (!isValidHex(pkg.transcript) || !Array.isArray(pkg.spends) || pkg.spends.length === 0) {
    throw new CTSError('Malformed signing package');
  }
  let containers: Uint8Array[];
  try {
    containers = readTranscriptContainers(hexToBytes(pkg.transcript));
  } catch (e) {
    throw new CTSError('Signing package transcript is malformed', { cause: e });
  }
  const spent = new Set<number>();
  const leaves: NutrootConditionLeaf[] = [];
  for (const spend of pkg.spends) {
    const container = Number.isInteger(spend?.input) ? containers[spend.input] : undefined;
    // The high nibble of a container type is its section; 0x1n is an input.
    if (!container || container[0] >> 4 !== 1 || spent.has(spend.input)) {
      throw new CTSError('Signing package spend must name one unique transaction input');
    }
    spent.add(spend.input);
    assertSpendNamesInput(spend, container);
    let leaf;
    try {
      leaf = parseNutrootLeaf(hexToBytes(spend.leaf));
      if (
        !spend.control ||
        !Array.isArray(spend.control.path) ||
        !verifyNutrootCommitment(
          hexToBytes(spend.secret),
          hexToBytes(spend.control.K),
          hexToBytes(spend.leaf),
          spend.control.path.map((hash) => hexToBytes(hash)),
        )
      ) {
        throw new CTSError('commitment mismatch');
      }
    } catch (e) {
      throw new CTSError('Signing package leaf does not commit to its input secret', { cause: e });
    }
    if (leaf.type === 'commit') {
      throw new CTSError('Signing package names a commit leaf, which is not a spend path');
    }
    if (!Array.isArray(spend.signatures)) {
      throw new CTSError('Signing package signatures must be an array');
    }
    if (spend.slots !== undefined) {
      const isSlot = (s: unknown) =>
        Number.isInteger(s) && (s as number) >= 1 && (s as number) < NUTROOT_MAX_SLOTS;
      const oneSlotPerKey =
        Array.isArray(spend.slots) &&
        spend.slots.length === leaf.keys.length &&
        spend.slots.every(isSlot);
      if (!oneSlotPerKey) {
        throw new CTSError('Signing package slot hints must name one valid slot per leaf key');
      }
    }
    leaves.push(leaf);
  }
  return leaves;
}

/**
 * Checks a spend's secret is the one its container commits to, so the leaf it opens is that
 * input's.
 *
 * @remarks
 * A proof input commits `Y = hash_to_curve(secret)`; a mint quote input commits its lock key.
 */
function assertSpendNamesInput(spend: ScriptPathSpendRequest, container: Uint8Array): void {
  if (typeof spend.secret !== 'string' || !isValidHex(spend.secret) || spend.secret.length !== 66) {
    throw new CTSError('Signing package spend secret is malformed');
  }
  const secret = spend.secret.toLowerCase();
  const fields = readContainerFields(container);
  const field03 = bytesToHex(fields.get(0x03) ?? new Uint8Array());
  if (container[0] === CONTAINER_MINT_QUOTE_INPUT) {
    if (field03 !== secret) {
      throw new CTSError('Signing package spend secret is not its quote input lock key');
    }
    return;
  }
  const keysetId = bytesToHex(fields.get(0x02) ?? new Uint8Array());
  if (!isBlsKeyset(keysetId) || hashToCurveBls(utf8ToBytes(secret)).toHex(true) !== field03) {
    throw new CTSError('Signing package spend secret does not match its v3 input');
  }
}

function combinePackages(...pkgs: ScriptPathSigningPackage[]): ScriptPathSigningPackage {
  const [first, ...rest] = pkgs;
  if (!first) {
    throw new CTSError('combinePackages needs at least one signing package');
  }
  const leaves = assertValidPackage(first);
  const digests = packageScriptDigests(first);
  // Copies of one package differ only in their signatures.
  const shape = (pkg: ScriptPathSigningPackage) =>
    JSON.stringify([
      pkg.transcript.toLowerCase(),
      pkg.spends.map((s) => [s.input, s.secret, s.leaf, s.control, s.E, s.slots]),
    ]).toLowerCase();
  for (const pkg of rest) {
    assertValidPackage(pkg);
    if (shape(pkg) !== shape(first)) {
      throw new CTSError('combinePackages: the packages are not copies of one package');
    }
  }
  // Per spend, pool every copy's signatures and keep one valid signature per leaf key, in key order.
  const spends = first.spends.map((spend, i) => ({
    ...spend,
    signatures: selectLeafSignatures(
      leaves[i],
      digests[i],
      pkgs.flatMap((pkg) => pkg.spends[i].signatures.map((sig) => sig.toLowerCase())),
    ),
  }));
  return { ...first, spends };
}

function describePackage(pkg: ScriptPathSigningPackage): ScriptPathPackageSummary {
  assertValidPackage(pkg);
  const summary: ScriptPathPackageSummary = { inputs: [], outputs: [] };
  for (const container of readTranscriptContainers(hexToBytes(pkg.transcript))) {
    const fields = readContainerFields(container);
    const field = (type: number) => fields.get(type) ?? new Uint8Array();
    const amount = Amount.from(readMinimalBE(field(0x01)));
    // Field 02 is a keyset id on proof containers and a quote id on quote containers.
    const field02 = field(0x02);
    // Field decoding: the summary shows an id as the transcript holds it.
    const quoteId = () => decodeUtf8Field(field02);
    // NUT-00 writes a hex keyset id as bytes (version byte 0x00-0x02 first) and a legacy base64 one
    // as utf8 text (0x2B and up), so the first byte tells them apart.
    const keysetId = () => (field02[0] < 0x10 ? bytesToHex(field02) : decodeUtf8Field(field02));
    switch (container[0]) {
      case CONTAINER_PROOF_INPUT:
        summary.inputs.push({ type: 'proof', amount, keysetId: keysetId() });
        break;
      case CONTAINER_MINT_QUOTE_INPUT:
        summary.inputs.push({
          type: 'mintQuote',
          amount,
          quoteId: quoteId(),
          issued: Amount.from(readMinimalBE(field(0x04))),
        });
        break;
      case CONTAINER_BLINDED_OUTPUT:
        summary.outputs.push({ type: 'proof', amount, keysetId: keysetId() });
        break;
      case CONTAINER_MELT_QUOTE_OUTPUT: {
        const feeIndex = fields.get(0x03);
        summary.outputs.push({
          type: 'meltQuote',
          amount,
          quoteId: quoteId(),
          ...(feeIndex && { feeIndex: Number(readMinimalBE(feeIndex)) }),
        });
        break;
      }
      default:
        throw new CTSError('Signing package transcript holds an unknown container');
    }
  }
  return summary;
}

function signPackage(pkg: ScriptPathSigningPackage, privkey: string): ScriptPathSigningPackage {
  const leaves = assertValidPackage(pkg);
  const digests = packageScriptDigests(pkg);
  const pub = bytesToHex(getPubKeyFromPrivKey(hexToBytes(privkey)));
  const cache = keyTrialCache();
  const spends = pkg.spends.map((spend, i) => {
    const leaf = leaves[i];
    const keys: string[] = [];
    if (leaf.keys.some((key) => key.slice(-64) === pub.slice(-64))) {
      keys.push(privkey.toLowerCase());
    }
    if (spend.E !== undefined) {
      // A wrong slot hint fails to match and falls back to a scan of every slot; a hint that matches
      // skips that scan, so a tampered hint can at worst withhold a signature.
      const matches = (slots: number | number[]) => {
        const blinded = slotKeysByBlindedPubkey(spend.E!, privkey, slots, cache);
        return leaf.keys.flatMap((key) => blinded.get(key)?.secretKey ?? []);
      };
      const hinted = spend.slots ? matches(spend.slots) : [];
      keys.push(...(hinted.length > 0 ? hinted : matches(NUTROOT_MAX_SLOTS - 1)));
    }
    if (keys.length === 0) return spend;
    const added = keys.map((k) => schnorrSignDigest(digests[i], k));
    return { ...spend, signatures: [...new Set([...spend.signatures, ...added])] };
  });
  return { ...pkg, spends };
}

function mergeSwapPackage(
  pkg: ScriptPathSigningPackage,
  preview: SwapPreview,
  plans?: ScriptPathPlan[],
): SwapPreview {
  assertValidPackage(pkg);
  assertMatches(pkg, swapTranscript(preview));
  return { ...preview, inputs: applyWitnesses(pkg, preview.inputs, plans) };
}

function mergeMeltPackage<TQuote extends Pick<MeltQuoteBaseResponse, 'quote'>>(
  pkg: ScriptPathSigningPackage,
  preview: MeltPreview<TQuote>,
  plans?: ScriptPathPlan[],
): MeltPreview<TQuote> {
  assertValidPackage(pkg);
  assertMatches(pkg, meltTranscript(preview));
  return { ...preview, inputs: applyWitnesses(pkg, preview.inputs, plans) };
}

function mergeMintPackage<T extends AnyMintPreview>(
  pkg: ScriptPathSigningPackage,
  preview: T,
  plans: ScriptPathQuotePlan[] = [],
): T {
  assertValidPackage(pkg);
  assertMatches(pkg, mintTranscript(preview));
  const digests = packageScriptDigests(pkg);
  const quotes = mintQuoteInputs(preview);
  const preimages = new Map(plans.map((p) => [p.quote, p.preimage]));
  const witnesses = pkg.spends.map((spend, i) =>
    openingWitness(spend, digests[i], preimages.get(quotes[spend.input].quoteId)),
  );
  if ('quotes' in preview) {
    const signatures = [...(preview.signatures ?? quotes.map(() => null))];
    pkg.spends.forEach((spend, i) => (signatures[spend.input] = witnesses[i]));
    return { ...preview, signatures };
  }
  return { ...preview, signature: witnesses[0] };
}

/**
 * A spend's witness from the package alone: its own leaf and control block, plus the preimage.
 */
function openingWitness(
  spend: ScriptPathSpendRequest,
  digest: Uint8Array,
  preimage?: string,
): string {
  const leaf = parseNutrootLeaf(hexToBytes(spend.leaf));
  if (leaf.type === 'hashlock' && preimage === undefined) {
    throw new CTSError(
      'A hashlock spend needs its preimage at merge: pass the plans the package was created with',
    );
  }
  assertPreimageOpensLeaf(leaf, preimage);
  const signatures = selectRequiredLeafSignatures(leaf, digest, spend.signatures);
  return JSON.stringify({
    leaf: spend.leaf,
    // Rebuilt, not copied: the package is untrusted and a strict decoder refuses extra fields.
    control: { K: spend.control.K, path: spend.control.path },
    signatures,
    ...(preimage !== undefined && { preimage }),
  });
}

function assertMatches(pkg: ScriptPathSigningPackage, expected: Uint8Array): void {
  if (!equalBytes(expected, hexToBytes(pkg.transcript))) {
    throw new CTSError(
      'Signing package does not match this transaction: its inputs, outputs or their order moved since it was created',
    );
  }
}

/**
 * A spend's witness, built from its input's spend info and the package's signatures.
 */
function spendWitness(
  spend: ScriptPathSpendRequest,
  proof: Proof,
  digest: Uint8Array,
  preimage?: string,
): string {
  const tree = proof.spend_info?.tree ?? [];
  const wanted = spend.leaf.toLowerCase();
  const leafIndex = tree.findIndex((leaf) => leaf.toLowerCase() === wanted);
  if (leafIndex < 0) {
    throw new CTSError('Signing package leaf is not in its input proof spend info');
  }
  const leaf = parseNutrootLeaf(hexToBytes(spend.leaf));
  if (leaf.type === 'hashlock' && preimage === undefined) {
    throw new CTSError(
      'A hashlock spend needs its preimage at merge: pass the plans the package was created with',
    );
  }
  const signatures = selectRequiredLeafSignatures(leaf, digest, spend.signatures);
  return buildScriptPathWitness(
    tree,
    leafIndex,
    internalKey(proof.spend_info),
    signatures,
    preimage,
  );
}

function applyWitnesses(
  pkg: ScriptPathSigningPackage,
  inputs: Proof[],
  plans: ScriptPathPlan[] = [],
): Proof[] {
  const digests = packageScriptDigests(pkg);
  const preimages = new Map(plans.map((p) => [p.secret, p.preimage]));
  const witnessed = [...inputs];
  pkg.spends.forEach((spend, i) => {
    const proof = inputs[spend.input];
    if (!proof || !isBlsKeyset(proof.id)) {
      throw new CTSError('Signing package spend does not name a v3 proof input');
    }
    const witness = spendWitness(spend, proof, digests[i], preimages.get(proof.secret));
    witnessed[spend.input] = { ...proof, witness };
  });
  return witnessed;
}

/**
 * The {@link ScriptPath} surface.
 *
 * @experimental Follows the draft signing package NUT; may change in a minor release.
 */
export type ScriptPathApi = {
  /**
   * Builds a signing package for a swap preview's script path plans.
   */
  createSwapPackage(preview: SwapPreview, plans: ScriptPathPlan[]): ScriptPathSigningPackage;
  /**
   * Builds a signing package for a melt preview's script path plans.
   */
  createMeltPackage<TQuote extends Pick<MeltQuoteBaseResponse, 'quote'>>(
    preview: MeltPreview<TQuote>,
    plans: ScriptPathPlan[],
  ): ScriptPathSigningPackage;
  /**
   * Builds a signing package for a mint preview's locked quotes.
   *
   * @remarks
   * Prepare the mint with `config.deferQuoteSignatures`: `prepareMint` then leaves `signature`
   * unset, and `prepareBatchMint` leaves `null` for each quote it holds no key for.
   */
  createMintPackage(
    preview: MintPreview<MintPreviewQuote> | BatchMintPreview<MintPreviewQuote>,
    plans: ScriptPathQuotePlan[],
  ): ScriptPathSigningPackage;
  /**
   * Writes the package's quote witnesses into the mint preview it came from, as each quote's
   * `signature`.
   *
   * @remarks
   * Refuses if the preview moved since the package was created, as
   * {@link ScriptPathApi.mergeSwapPackage} does. `plans` supply any hashlock preimage.
   */
  mergeMintPackage<T extends MintPreview<MintPreviewQuote> | BatchMintPreview<MintPreviewQuote>>(
    pkg: ScriptPathSigningPackage,
    preview: T,
    plans?: ScriptPathQuotePlan[],
  ): T;
  /**
   * Serializes a package to its `nutspA...` transport string.
   */
  serializePackage(pkg: ScriptPathSigningPackage): string;
  /**
   * Parses a transport string and fully validates it: digest, commitments, spend shape.
   */
  deserializePackage(input: string): ScriptPathSigningPackage;
  /**
   * Combines copies of one package signed by different signers into one.
   *
   * @remarks
   * Keeps one valid signature per leaf key. Lets signers sign in parallel instead of in turn.
   * @throws If the packages are not copies of one package, eg built from different previews.
   */
  combinePackages(...pkgs: ScriptPathSigningPackage[]): ScriptPathSigningPackage;
  /**
   * What the package's transaction does: its inputs and outputs, for a signer to review.
   *
   * @remarks
   * Read from the transcript the signatures cover, so it shows exactly what a signer authorizes.
   */
  describePackage(pkg: ScriptPathSigningPackage): ScriptPathPackageSummary;
  /**
   * Signs every spend in the package whose leaf names a key derived from `privkey`.
   *
   * @remarks
   * Handles both forms a leaf key takes: verbatim, and blinded at a NUT-28 slot, which needs the
   * package's `E` to derive. Signatures are deduplicated, so signing twice is harmless.
   * @returns The package with any new signatures appended. Signs nothing if no leaf names the key.
   */
  signPackage(pkg: ScriptPathSigningPackage, privkey: string): ScriptPathSigningPackage;
  /**
   * Injects the package's witnesses into the swap preview it came from.
   *
   * @remarks
   * Recomputes the digest from the preview and refuses if it moved: a package signed against one
   * set of outputs cannot be spent against another, and output order is part of that. `plans` are
   * the ones the package was created with: a hashlock leaf takes its preimage from there, since the
   * package never carries it.
   * @throws If the package does not belong to this preview, a spend is short of its leaf's
   *   signature threshold, or a hashlock spend has no preimage in `plans`.
   */
  mergeSwapPackage(
    pkg: ScriptPathSigningPackage,
    preview: SwapPreview,
    plans?: ScriptPathPlan[],
  ): SwapPreview;
  /**
   * Melt counterpart of {@link ScriptPathApi.mergeSwapPackage}.
   */
  mergeMeltPackage<TQuote extends Pick<MeltQuoteBaseResponse, 'quote'>>(
    pkg: ScriptPathSigningPackage,
    preview: MeltPreview<TQuote>,
    plans?: ScriptPathPlan[],
  ): MeltPreview<TQuote>;
};

/**
 * Out-of-band signing for script path spends (draft signing package NUT).
 *
 * @remarks
 * Create a package from a preview, send it to whoever holds the keys, merge the signatures back,
 * then complete. The transaction is not in flight while signing happens, so the ceremony can
 * outlive the process: use this where a co-signer is a person or another device, and the `cosign`
 * hook on {@link ScriptPathPlan} where it is a service answering in seconds.
 * @experimental Follows the draft signing package NUT; may change in a minor release.
 */
export const ScriptPath: ScriptPathApi = {
  createSwapPackage,
  createMeltPackage,
  createMintPackage,
  serializePackage,
  deserializePackage,
  describePackage,
  signPackage,
  combinePackages,
  mergeSwapPackage,
  mergeMeltPackage,
  mergeMintPackage,
};

export type { NutrootLeaf };
