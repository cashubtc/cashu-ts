# Changelog

## [5.0.0](https://github.com/cashubtc/cashu-ts/compare/v5.0.0-rc.16...v5.0.0) (2027-01-02)


### ⚠ BREAKING CHANGES

* **payment-request:** choose the payload form from kv alone ([#1801](https://github.com/cashubtc/cashu-ts/issues/1801))
* **errors:** stop CallerAbortError extending NetworkError ([#1768](https://github.com/cashubtc/cashu-ts/issues/1768))
* **payment-request:** send NUT-18 payloads as a serialized token ([#1751](https://github.com/cashubtc/cashu-ts/issues/1751))
* **wallet:** refuse options a Mint instance would drop ([#1761](https://github.com/cashubtc/cashu-ts/issues/1761))

### Features

* add classifyMintError to tell a mint refusal from no answer ([#1767](https://github.com/cashubtc/cashu-ts/issues/1767)) ([c2645bc](https://github.com/cashubtc/cashu-ts/commit/c2645bcebbba8f798bee8df4522338b2052703a7))
* export normalizeMintQuoteUpdate for NUT-17 mint quote frames ([#1763](https://github.com/cashubtc/cashu-ts/issues/1763)) ([9208ff1](https://github.com/cashubtc/cashu-ts/commit/9208ff1b77dc0e27f5cda5862bfeb4d9450c9464))
* **payment-request:** add the keyset version (kv) to payment requests ([#1798](https://github.com/cashubtc/cashu-ts/issues/1798)) ([41e470d](https://github.com/cashubtc/cashu-ts/commit/41e470d40c401ecab2d79c38d4a018ad39d45a28))
* **payment-request:** send NUT-18 payloads as a serialized token ([#1751](https://github.com/cashubtc/cashu-ts/issues/1751)) ([b4b51a8](https://github.com/cashubtc/cashu-ts/commit/b4b51a8548c7fbc2b9760ed1c6d2631e23f159ca))
* **transport:** accept a request limiter per mint instance ([#1759](https://github.com/cashubtc/cashu-ts/issues/1759)) ([15e9b72](https://github.com/cashubtc/cashu-ts/commit/15e9b72450836d7385030880a5c7e40eaef1a722))
* **transport:** pass response metadata to the limiter release ([#1762](https://github.com/cashubtc/cashu-ts/issues/1762)) ([019fa6c](https://github.com/cashubtc/cashu-ts/commit/019fa6cefd700dff20db92afb64b116a77f8f92c))


### Bug Fixes

* **deps:** bump the noble-scure group with 2 updates ([#1807](https://github.com/cashubtc/cashu-ts/issues/1807)) ([23594de](https://github.com/cashubtc/cashu-ts/commit/23594de27c7f3ab1aea60a99aad5136bd72421ff))
* **errors:** stop CallerAbortError extending NetworkError ([#1768](https://github.com/cashubtc/cashu-ts/issues/1768)) ([452d339](https://github.com/cashubtc/cashu-ts/commit/452d339e492eb8ad147996e55a1f15c9ac708dae))
* **events:** track polled proof states by Y instead of secret ([#1777](https://github.com/cashubtc/cashu-ts/issues/1777)) ([2d8b286](https://github.com/cashubtc/cashu-ts/commit/2d8b28687595abdf12cfed4ae9f2d7ca62352ebb))
* **mint:** null an unusable mint quote updated_at or expiry ([#1764](https://github.com/cashubtc/cashu-ts/issues/1764)) ([dd5bdef](https://github.com/cashubtc/cashu-ts/commit/dd5bdef0d55c404a82ffac461ef0176e35574f12))
* **mint:** reject a proof state entry outside NUT-07 ([#1781](https://github.com/cashubtc/cashu-ts/issues/1781)) ([dfe81af](https://github.com/cashubtc/cashu-ts/commit/dfe81af754331fba957c7afabe34fa14e77978db))
* **payment-request:** accept npub nostr targets when encoding creqB ([#1771](https://github.com/cashubtc/cashu-ts/issues/1771)) ([f701a20](https://github.com/cashubtc/cashu-ts/commit/f701a207aaf58cf2d0285dbcc79b4086efc8ebf9))
* **payment-request:** choose the payload form from kv alone ([#1801](https://github.com/cashubtc/cashu-ts/issues/1801)) ([13abc0a](https://github.com/cashubtc/cashu-ts/commit/13abc0a95b19adbecaa97506a4619d9821fcec50))
* **payment-request:** keep the legacy NUT-18 payload as the default for pre-v3 proofs ([#1765](https://github.com/cashubtc/cashu-ts/issues/1765)) ([5fcded9](https://github.com/cashubtc/cashu-ts/commit/5fcded9f139fbaca8dbd9317656cb1d82d516595))
* **transport:** allow reconnect after a WebSocket constructor throws ([#1774](https://github.com/cashubtc/cashu-ts/issues/1774)) ([8570093](https://github.com/cashubtc/cashu-ts/commit/85700935e4487c30cb00a46f3d117d476b20b2fc))
* **transport:** keep the NUT-19 retry window across clock changes ([#1773](https://github.com/cashubtc/cashu-ts/issues/1773)) ([e618d7a](https://github.com/cashubtc/cashu-ts/commit/e618d7aa41ae9a3ec12d9945f48c3d18646557ea))
* **transport:** stop NUT-19 retries when the cache window expires ([#1769](https://github.com/cashubtc/cashu-ts/issues/1769)) ([f1ed31f](https://github.com/cashubtc/cashu-ts/commit/f1ed31f795cdde90cfaf94e31103a40b72f035d2))
* **wallet:** keep a close-match selection covering the target after a swap ([#1793](https://github.com/cashubtc/cashu-ts/issues/1793)) ([760aa62](https://github.com/cashubtc/cashu-ts/commit/760aa627f3be5389c4457080af4913b0ddff9705))
* **wallet:** refuse options a Mint instance would drop ([#1761](https://github.com/cashubtc/cashu-ts/issues/1761)) ([41bcbb5](https://github.com/cashubtc/cashu-ts/commit/41bcbb5eb34aa629a1d58b08c273186b1ccd9a05))

## [5.0.0-rc.16](https://github.com/cashubtc/cashu-ts/compare/v5.0.0-rc.15...v5.0.0-rc.16) (2026-12-19)


### ⚠ BREAKING CHANGES

* **crypto:** name the nutroot helpers for what they serve ([#1758](https://github.com/cashubtc/cashu-ts/issues/1758))
* **wallet:** plainer errors for apps, Infinity for no other spender ([#1745](https://github.com/cashubtc/cashu-ts/issues/1745))
* rename LockConditions to P2PKConditions, drop DERIVATION_TYPE export ([#1735](https://github.com/cashubtc/cashu-ts/issues/1735))
* **wallet:** isPaymentRequestSatisfied becomes assertPaymentRequestSatisfied ([#1733](https://github.com/cashubtc/cashu-ts/issues/1733))
* **crypto:** buildNutrootSecret takes numsOffset, not u ([#1732](https://github.com/cashubtc/cashu-ts/issues/1732))
* **crypto:** name the BIP-32 key pair helpers for their path ([#1730](https://github.com/cashubtc/cashu-ts/issues/1730))
* **wallet:** loadMint takes its signal in one options object ([#1729](https://github.com/cashubtc/cashu-ts/issues/1729))
* **wallet:** clearer field names on the spendOptions result ([#1728](https://github.com/cashubtc/cashu-ts/issues/1728))
* **model:** rename the CashuNip07 callback factories to quoteSigner and cosigner ([#1727](https://github.com/cashubtc/cashu-ts/issues/1727))
* **model:** remove the experimental SIG_ALL signing package ([#1712](https://github.com/cashubtc/cashu-ts/issues/1712))
* **wallet:** drop the unused SendResponse.serialized field ([#1706](https://github.com/cashubtc/cashu-ts/issues/1706))
* **mint:** require the lock key on BOLT12 and onchain mint quotes ([#1705](https://github.com/cashubtc/cashu-ts/issues/1705))
* **wallet:** drop the pre-amendment mint quote message ([#1703](https://github.com/cashubtc/cashu-ts/issues/1703))
* **mint:** getKeys takes its options second ([#1701](https://github.com/cashubtc/cashu-ts/issues/1701))
* **wallet:** payment request check takes one options object ([#1700](https://github.com/cashubtc/cashu-ts/issues/1700))
* **wallet:** melt quote amountMsat moves into options ([#1694](https://github.com/cashubtc/cashu-ts/issues/1694))
* **wallet:** bolt11 mint quote description moves into options ([#1691](https://github.com/cashubtc/cashu-ts/issues/1691))
* **wallet:** validate and validateLock throw the first refusal ([#1684](https://github.com/cashubtc/cashu-ts/issues/1684))
* **utils:** verify option require becomes requireDleq ([#1683](https://github.com/cashubtc/cashu-ts/issues/1683))
* **wallet:** reference nip60 signer is a factory ([#1675](https://github.com/cashubtc/cashu-ts/issues/1675))
* list the entry point exports explicitly ([#1674](https://github.com/cashubtc/cashu-ts/issues/1674))
* **wallet:** payment request lock takes an only option ([#1673](https://github.com/cashubtc/cashu-ts/issues/1673))
* **crypto:** return spend info from buildNutrootSecret ([#1672](https://github.com/cashubtc/cashu-ts/issues/1672))
* **wallet:** every mint method takes the quote key in config ([#1669](https://github.com/cashubtc/cashu-ts/issues/1669))
* **crypto:** return hex from the NUT-13 key helpers ([#1671](https://github.com/cashubtc/cashu-ts/issues/1671))
* **wallet:** complete steps take one options object ([#1670](https://github.com/cashubtc/cashu-ts/issues/1670))
* **wallet:** clearer CashuNip07 names, slimmer SendBuilder constructor ([#1663](https://github.com/cashubtc/cashu-ts/issues/1663))
* **crypto:** buildNutrootSecret takes u as hex ([#1664](https://github.com/cashubtc/cashu-ts/issues/1664))
* **wallet:** build locked outputs through createLockedData ([#1662](https://github.com/cashubtc/cashu-ts/issues/1662))
* **crypto:** verifyNutrootSpendInfo returns void and takes SpendInfo ([#1658](https://github.com/cashubtc/cashu-ts/issues/1658))
* **wallet:** rename LockOptions to CashuLockOptions ([#1659](https://github.com/cashubtc/cashu-ts/issues/1659))
* **model:** remove ScriptPath.witnessFor ([#1648](https://github.com/cashubtc/cashu-ts/issues/1648))
* **model:** rename extract*Package to create*Package ([#1645](https://github.com/cashubtc/cashu-ts/issues/1645))
* **wallet:** rename signingPackage to deferQuoteSignatures ([#1643](https://github.com/cashubtc/cashu-ts/issues/1643))
* **wallet:** carry the melt fee index on the preview ([#1642](https://github.com/cashubtc/cashu-ts/issues/1642))
* **payment-request:** make the builder's lock() explicit about which options it writes ([#1636](https://github.com/cashubtc/cashu-ts/issues/1636))
* **wallet:** name the key option privkey on the inspection calls ([#1634](https://github.com/cashubtc/cashu-ts/issues/1634))
* **nutroot:** export the tree helpers the docs name, rename the recover helpers ([#1632](https://github.com/cashubtc/cashu-ts/issues/1632))
* **wallet:** report an unknown nutroot leaf as a value ([#1627](https://github.com/cashubtc/cashu-ts/issues/1627))
* **wallet:** rename the spend option types ([#1626](https://github.com/cashubtc/cashu-ts/issues/1626))
* **nutroot:** rename the nutroot option types ([#1625](https://github.com/cashubtc/cashu-ts/issues/1625))
* **nutroot:** rename the secret checks, add MintInfo.supportsNutrootLeaf ([#1624](https://github.com/cashubtc/cashu-ts/issues/1624))
* **nutroot:** make the condition leaf a discriminated union ([#1621](https://github.com/cashubtc/cashu-ts/issues/1621))
* **errors:** make StaleKeysetError a MintOperationError ([#1622](https://github.com/cashubtc/cashu-ts/issues/1622))
* **wallet:** report soleSpenderUntil in spend options ([#1620](https://github.com/cashubtc/cashu-ts/issues/1620))
* **wallet:** remove ScriptPathPlan.extraKeys ([#1618](https://github.com/cashubtc/cashu-ts/issues/1618))
* **nutroot:** witnessFor arranges signatures like a merge ([#1598](https://github.com/cashubtc/cashu-ts/issues/1598))

### Features

* **crypto:** export deriveReceiverKeyedSecret ([#1666](https://github.com/cashubtc/cashu-ts/issues/1666)) ([c5c86c0](https://github.com/cashubtc/cashu-ts/commit/c5c86c04919a2c3f534bda986c049d2e0153c78d))
* **model:** combine signing packages signed in parallel ([#1646](https://github.com/cashubtc/cashu-ts/issues/1646)) ([5a9109a](https://github.com/cashubtc/cashu-ts/commit/5a9109a659097add6ebd2a3aeafb41ea9ba11481))
* **model:** describe what a signing package's transaction does ([#1647](https://github.com/cashubtc/cashu-ts/issues/1647)) ([a36a76e](https://github.com/cashubtc/cashu-ts/commit/a36a76e25251855ca7f163963fa83d9bbfde7bd1))
* **model:** expose the NUT-06 demo flag on MintInfo ([#1557](https://github.com/cashubtc/cashu-ts/issues/1557)) ([6785f15](https://github.com/cashubtc/cashu-ts/commit/6785f158a8a709d9b8b780367b3604df0b1f8512))
* **nutroot:** export nutrootScriptDigest ([#1641](https://github.com/cashubtc/cashu-ts/issues/1641)) ([fce6944](https://github.com/cashubtc/cashu-ts/commit/fce6944010683c5a922ad5790ba6f4b5ac0ecbca))
* **nutroot:** export the tree helpers the docs name, rename the recover helpers ([#1632](https://github.com/cashubtc/cashu-ts/issues/1632)) ([c2253df](https://github.com/cashubtc/cashu-ts/commit/c2253df9ec8fb889ccbb8e324473bbc78ac249b7))
* **transport:** add a request limiter hook for mint request limits ([#1651](https://github.com/cashubtc/cashu-ts/issues/1651)) ([67d4406](https://github.com/cashubtc/cashu-ts/commit/67d4406ff01fdf6f26be19b37044ddb184d42ab7))
* **transport:** add createRequestLimiter ([#1654](https://github.com/cashubtc/cashu-ts/issues/1654)) ([5b92fa7](https://github.com/cashubtc/cashu-ts/commit/5b92fa7e84325bef628ffb4953e09f190213b72b))
* **wallet:** add a scriptOnly lock option ([#1623](https://github.com/cashubtc/cashu-ts/issues/1623)) ([0b622fe](https://github.com/cashubtc/cashu-ts/commit/0b622fe6fc904bb18b8658b2ffa834c585a71919))
* **wallet:** add scope, derivation and counter range options to recoverQuoteLockKey ([#1596](https://github.com/cashubtc/cashu-ts/issues/1596)) ([b21c288](https://github.com/cashubtc/cashu-ts/commit/b21c2884c660b46710beaabf75279dff4d974f7f))
* **wallet:** add validateLock, a pre-flight check that knows the mint ([#1631](https://github.com/cashubtc/cashu-ts/issues/1631)) ([f86b0d1](https://github.com/cashubtc/cashu-ts/commit/f86b0d1f108d6ebe9453b2ca240a8e2e4d135a03))
* **wallet:** avoid a just-opened after leaf when planning a script path ([#1657](https://github.com/cashubtc/cashu-ts/issues/1657)) ([ac87721](https://github.com/cashubtc/cashu-ts/commit/ac87721f44cb92d7df622324ea51276ac1fe33fa))
* **wallet:** offline send builders take { requireDleq } ([#1731](https://github.com/cashubtc/cashu-ts/issues/1731)) ([b1e2592](https://github.com/cashubtc/cashu-ts/commit/b1e2592e24088328cc5acbe99b4703bd0a8229c7))
* **wallet:** open v3 hashlock leaves with the preimage option ([#1630](https://github.com/cashubtc/cashu-ts/issues/1630)) ([1323e7e](https://github.com/cashubtc/cashu-ts/commit/1323e7e79b5ae9ee71bbfe02e6580c218c3c385f))
* **wallet:** report an unknown nutroot leaf as a value ([#1627](https://github.com/cashubtc/cashu-ts/issues/1627)) ([4d160e4](https://github.com/cashubtc/cashu-ts/commit/4d160e4e8e8cf0512d80684f22b78b54c0940ee4))


### Bug Fixes

* **auth:** keep ensureCAT from returning a newer session's token ([#1753](https://github.com/cashubtc/cashu-ts/issues/1753)) ([822395c](https://github.com/cashubtc/cashu-ts/commit/822395cf4638544c3faffdea7dd74fc77d5e289e))
* **auth:** read the discovery URL scheme from the parsed URL ([#1723](https://github.com/cashubtc/cashu-ts/issues/1723)) ([a334b32](https://github.com/cashubtc/cashu-ts/commit/a334b32810cef4b31d1ccdc48bc2927631ed557d))
* **crypto:** check a key disclosed beside E when no tree is sent ([#1696](https://github.com/cashubtc/cashu-ts/issues/1696)) ([1551a44](https://github.com/cashubtc/cashu-ts/commit/1551a44f40c9247a8ca13449e7c5b0bb29f9425a))
* **crypto:** check pubkeys in createP2PKsecret and createHTLCsecret ([#1680](https://github.com/cashubtc/cashu-ts/issues/1680)) ([ae80b00](https://github.com/cashubtc/cashu-ts/commit/ae80b009ff6a269e019bb1b538b910488f5c32d5))
* **crypto:** recover a receiver-keyed key from its empty tweak ([#1697](https://github.com/cashubtc/cashu-ts/issues/1697)) ([41fa8b4](https://github.com/cashubtc/cashu-ts/commit/41fa8b41dc9f3123901416f80066a9f668d39c98))
* **crypto:** refuse a repeated output or melt quote in a transaction ([#1595](https://github.com/cashubtc/cashu-ts/issues/1595)) ([5bcede7](https://github.com/cashubtc/cashu-ts/commit/5bcede7d52396f7d7caa44d3e8f6faf4cf0ed0d4))
* **crypto:** reject uncompressed BLS12-381 points in pointFromHexG1 and pointFromHexG2 ([#1588](https://github.com/cashubtc/cashu-ts/issues/1588)) ([eb1f77a](https://github.com/cashubtc/cashu-ts/commit/eb1f77a34b7422d605675140d091ec58cdd977b2))
* **crypto:** scan nutroot secret keys up to maxCounter inclusive ([#1704](https://github.com/cashubtc/cashu-ts/issues/1704)) ([ed94042](https://github.com/cashubtc/cashu-ts/commit/ed94042620b206358fae1a3a70a913f0ab54edf0))
* **deps:** bump the noble-scure group with 4 updates ([#1717](https://github.com/cashubtc/cashu-ts/issues/1717)) ([33edeeb](https://github.com/cashubtc/cashu-ts/commit/33edeebeb9640ade3385e79d7982ab15c2b2abcb))
* **events:** decide mint quote paid from its accounting, not state ([#1755](https://github.com/cashubtc/cashu-ts/issues/1755)) ([bc924a8](https://github.com/cashubtc/cashu-ts/commit/bc924a8524e9a820d541b572ee2f9c49df7a9d9c))
* **events:** end the paid-wait subscription when the wait times out ([#1747](https://github.com/cashubtc/cashu-ts/issues/1747)) ([a7d838a](https://github.com/cashubtc/cashu-ts/commit/a7d838afefb4332801612985e0b8e8eb6391168d))
* **events:** skip mint quote updates older than one already delivered ([#1756](https://github.com/cashubtc/cashu-ts/issues/1756)) ([f0afb4f](https://github.com/cashubtc/cashu-ts/commit/f0afb4f5781b0b67e8dc1779893bba94da52cef9))
* **events:** skip the first poll when onMode aborts the watch ([#1741](https://github.com/cashubtc/cashu-ts/issues/1741)) ([4a3f8ce](https://github.com/cashubtc/cashu-ts/commit/4a3f8ce1b0e66e47e277246dee281a31e8c459c3))
* **events:** skip the first WebSocket update when onMode cancels ([#1743](https://github.com/cashubtc/cashu-ts/issues/1743)) ([1674665](https://github.com/cashubtc/cashu-ts/commit/16746655273218f5f0a6fbd05fd8e4b7cb4edcd4))
* **events:** stop delivering polled updates when a callback cancels the watch ([#1742](https://github.com/cashubtc/cashu-ts/issues/1742)) ([845024a](https://github.com/cashubtc/cashu-ts/commit/845024a78f71030fc421158837424eec407982b5))
* **events:** stop every onceAnyMintPaid watch when the race ends ([#1746](https://github.com/cashubtc/cashu-ts/issues/1746)) ([c77a97e](https://github.com/cashubtc/cashu-ts/commit/c77a97e6b8794771bc6fbfa98f5027ed54563fa9))
* **events:** stop polling when onceAnyMintPaid is cancelled during setup ([#1740](https://github.com/cashubtc/cashu-ts/issues/1740)) ([7d811d4](https://github.com/cashubtc/cashu-ts/commit/7d811d4a23a7ad22126a0a2d6b78daac4a6b3f6c))
* keep an oidc-only logger, an endpoint query and an empty blindKeys list ([#1715](https://github.com/cashubtc/cashu-ts/issues/1715)) ([de39ee5](https://github.com/cashubtc/cashu-ts/commit/de39ee5ff0df07652868a565dec606b54f19b384))
* **keyset:** refuse uppercase hex in v3 keyset keys ([#1577](https://github.com/cashubtc/cashu-ts/issues/1577)) ([6dedb66](https://github.com/cashubtc/cashu-ts/commit/6dedb667f1163a98257e9e78885126b0b082e979))
* **melt:** refuse an amountless bolt11 melt quote without an amount ([#1752](https://github.com/cashubtc/cashu-ts/issues/1752)) ([ef470e0](https://github.com/cashubtc/cashu-ts/commit/ef470e08ba7e9b8b54297f777a2cc85b393d4a70))
* **mint:** check the NUT-20 lock echo in Mint.createMintQuote ([#1754](https://github.com/cashubtc/cashu-ts/issues/1754)) ([ba87221](https://github.com/cashubtc/cashu-ts/commit/ba872216bc41a5a6d97419acfffee0c8319280bd))
* **mint:** require the lock key on BOLT12 and onchain mint quotes ([#1705](https://github.com/cashubtc/cashu-ts/issues/1705)) ([6c24125](https://github.com/cashubtc/cashu-ts/commit/6c24125c650eb07ccb8d3d25cf415b9455f71c54))
* **model:** accept a revived melt preview in script path packages ([#1709](https://github.com/cashubtc/cashu-ts/issues/1709)) ([df100c7](https://github.com/cashubtc/cashu-ts/commit/df100c72c0fbbbd58dbff9dd4cf1696abc37666c))
* **model:** cap a payment request's mint list ([#1695](https://github.com/cashubtc/cashu-ts/issues/1695)) ([e624799](https://github.com/cashubtc/cashu-ts/commit/e6247990be18bde16e567603bfac805fc70373ab))
* **model:** check script path packages at creation and decode ([#1711](https://github.com/cashubtc/cashu-ts/issues/1711)) ([66f44aa](https://github.com/cashubtc/cashu-ts/commit/66f44aa18c7184a9c022bb5006341fa6c366609d))
* **model:** decode ids exactly in signing package summaries ([#1689](https://github.com/cashubtc/cashu-ts/issues/1689)) ([7f08e89](https://github.com/cashubtc/cashu-ts/commit/7f08e890c98a27b33ccc068709952757432b9f4d))
* **model:** let signP2PK run unbound and sign inputs only ([#1708](https://github.com/cashubtc/cashu-ts/issues/1708)) ([352fcd3](https://github.com/cashubtc/cashu-ts/commit/352fcd39075e8097b3b5054a89cc01e2d7af0950))
* **model:** refuse unknown lock option keys ([#1699](https://github.com/cashubtc/cashu-ts/issues/1699)) ([179a93c](https://github.com/cashubtc/cashu-ts/commit/179a93cb7cbced56bd62638112c91f57a64b1763))
* **p2pk:** cap the pubkey list length before normalizing ([#1578](https://github.com/cashubtc/cashu-ts/issues/1578)) ([62f7339](https://github.com/cashubtc/cashu-ts/commit/62f733911624ac0181b500f00c7dcbe1b476ba44))
* **p2pk:** send and sign legacy SIG_ALL input C in lowercase ([#1594](https://github.com/cashubtc/cashu-ts/issues/1594)) ([6fa6bad](https://github.com/cashubtc/cashu-ts/commit/6fa6bad250c790dce21d96eba60aea37eed294f6))
* **p2pk:** strip invalid witness signatures when signing SIG_INPUTS proofs ([#1612](https://github.com/cashubtc/cashu-ts/issues/1612)) ([0203ff3](https://github.com/cashubtc/cashu-ts/commit/0203ff3acf2c0b6a648b45fa00111d75007cecfe))
* **payment-request:** read and write an empty mint list as no list ([#1748](https://github.com/cashubtc/cashu-ts/issues/1748)) ([ba6bd7d](https://github.com/cashubtc/cashu-ts/commit/ba6bd7de651b585c1e380cda226c0c91c136f49d))
* **payment-request:** treat an empty nut10 tag list as absent ([#1682](https://github.com/cashubtc/cashu-ts/issues/1682)) ([7a82918](https://github.com/cashubtc/cashu-ts/commit/7a829188f882511a59d1aed29842615a60d541a3))
* **transport:** preserve the error that stopped the request pool ([#1744](https://github.com/cashubtc/cashu-ts/issues/1744)) ([e216272](https://github.com/cashubtc/cashu-ts/commit/e2162727eb457688a58115ea510886e93816a5c8))
* **transport:** space NUT-19 retries and keep them to transient errors ([#1652](https://github.com/cashubtc/cashu-ts/issues/1652)) ([e5522a3](https://github.com/cashubtc/cashu-ts/commit/e5522a3ae4b0da98b8922fa2f0e415f61db1b73d))
* **utils:** cap mint URL length and share the trailing-slash strip ([#1597](https://github.com/cashubtc/cashu-ts/issues/1597)) ([68fdb22](https://github.com/cashubtc/cashu-ts/commit/68fdb2245a517acf6e99ff186ae40cc0bf2c263d))
* **utils:** normalize mint URL in v4 token encoders ([#1587](https://github.com/cashubtc/cashu-ts/issues/1587)) ([d244815](https://github.com/cashubtc/cashu-ts/commit/d244815d9ab484317e4683b2e7f032ce72b1986f))
* **utils:** refuse a non-canonical denomination in a one-key keyset ([#1616](https://github.com/cashubtc/cashu-ts/issues/1616)) ([8e4741a](https://github.com/cashubtc/cashu-ts/commit/8e4741a1285d689187d8345821f4b3db527890a7))
* **utils:** strip a trailing dot from a mint URL's host ([#1655](https://github.com/cashubtc/cashu-ts/issues/1655)) ([29591d9](https://github.com/cashubtc/cashu-ts/commit/29591d91597cda6d54e1f5aa41eab33bd369f7c3))
* validate arguments at public boundaries ([#1668](https://github.com/cashubtc/cashu-ts/issues/1668)) ([f697d2d](https://github.com/cashubtc/cashu-ts/commit/f697d2d814081067694d4724c8f27ff37aa1792f))
* **wallet:** allow prepareMelt without change on an unbound wallet ([#1601](https://github.com/cashubtc/cashu-ts/issues/1601)) ([1231e42](https://github.com/cashubtc/cashu-ts/commit/1231e42c9309eaa84cca3be9aa5875d4514f31bf))
* **wallet:** check plain-JS arguments on spend options and proof checks ([#1714](https://github.com/cashubtc/cashu-ts/issues/1714)) ([3a51ad9](https://github.com/cashubtc/cashu-ts/commit/3a51ad916d5635cf66c74de97e02f7ee0fb85e9a))
* **wallet:** check spend info on factory and custom v3 outputs ([#1693](https://github.com/cashubtc/cashu-ts/issues/1693)) ([249fd28](https://github.com/cashubtc/cashu-ts/commit/249fd28eed093a0a45b7f0845163c70020fd30db))
* **wallet:** compare blinded creator locks to the lock requested ([#1687](https://github.com/cashubtc/cashu-ts/issues/1687)) ([556dd09](https://github.com/cashubtc/cashu-ts/commit/556dd0944c680bb49e9a25a0c085acdfdf3b1af1))
* **wallet:** count a carried signature in the pre-v3 sole spender verdict ([#1688](https://github.com/cashubtc/cashu-ts/issues/1688)) ([364bfad](https://github.com/cashubtc/cashu-ts/commit/364bfad1065f425c920b4e892202b0b1ee32ba7f))
* **wallet:** fall back to the sign callback per mint quote ([#1702](https://github.com/cashubtc/cashu-ts/issues/1702)) ([b9dfa2a](https://github.com/cashubtc/cashu-ts/commit/b9dfa2a6db6f0229f4910e9c5777012a7dcef419))
* **wallet:** follow the payment request option for the keyset ([#1639](https://github.com/cashubtc/cashu-ts/issues/1639)) ([43aac37](https://github.com/cashubtc/cashu-ts/commit/43aac374e6f15d9771b37bbb820e48826b9766ee))
* **wallet:** forward the mint builder signal and accept a revived onchain quote ([#1713](https://github.com/cashubtc/cashu-ts/issues/1713)) ([67be0ab](https://github.com/cashubtc/cashu-ts/commit/67be0abee17653423097e5358cb0d3bbc1288b12))
* **wallet:** ignore inert fields when encoding a lock for a pre-v3 keyset ([#1640](https://github.com/cashubtc/cashu-ts/issues/1640)) ([9eb81d6](https://github.com/cashubtc/cashu-ts/commit/9eb81d6a165074fd5b981d1720f0f3ff7b34f833))
* **wallet:** keep the wallet unit and options in withKeyset ([#1579](https://github.com/cashubtc/cashu-ts/issues/1579)) ([02cb045](https://github.com/cashubtc/cashu-ts/commit/02cb0455f731e80d6606bf4b5d31048901c9a623))
* **wallet:** name the script path plan in the unsigned v3 input error ([#1633](https://github.com/cashubtc/cashu-ts/issues/1633)) ([6f88242](https://github.com/cashubtc/cashu-ts/commit/6f882423340975098305bc1e64805640205133f4))
* **wallet:** open the v3 refund leaf one second after the locktime ([#1637](https://github.com/cashubtc/cashu-ts/issues/1637)) ([3d5e778](https://github.com/cashubtc/cashu-ts/commit/3d5e778264052e3d9263209ca38631dca3e00ece))
* **wallet:** plainer errors for apps, Infinity for no other spender ([#1745](https://github.com/cashubtc/cashu-ts/issues/1745)) ([2a56bb6](https://github.com/cashubtc/cashu-ts/commit/2a56bb699df34459e5a16207745acf060c177c9d))
* **wallet:** refuse a lock tree over eight leaves ([#1617](https://github.com/cashubtc/cashu-ts/issues/1617)) ([118541e](https://github.com/cashubtc/cashu-ts/commit/118541efb9af5e737bb4256f45e3ffa65c232de8))
* **wallet:** refuse an output B_ that is not lowercase hex ([#1592](https://github.com/cashubtc/cashu-ts/issues/1592)) ([10543ae](https://github.com/cashubtc/cashu-ts/commit/10543aea3b8b3d319c2450ef3858cac5953e8872))
* **wallet:** refuse arguments after the options object ([#1710](https://github.com/cashubtc/cashu-ts/issues/1710)) ([6cf3928](https://github.com/cashubtc/cashu-ts/commit/6cf3928bf3278a40c6c5198f89b7a112a626b135))
* **wallet:** refuse repeated output secrets when completing a mint ([#1593](https://github.com/cashubtc/cashu-ts/issues/1593)) ([be680f0](https://github.com/cashubtc/cashu-ts/commit/be680f0ddb32e51204274c73566b462f12a69612))
* **wallet:** reject inconsistent batch previews and dedupe blind-me keys ([#1677](https://github.com/cashubtc/cashu-ts/issues/1677)) ([1e2da73](https://github.com/cashubtc/cashu-ts/commit/1e2da7350cedacf6a5498c0fa6401e1534aa5a1f))
* **wallet:** require lock support when checking a nut10 payment request ([#1757](https://github.com/cashubtc/cashu-ts/issues/1757)) ([6a9fad4](https://github.com/cashubtc/cashu-ts/commit/6a9fad4c2b230d489701523323fb3987737266cc))
* **wallet:** require maxCounter when gapLimit is Infinity ([#1589](https://github.com/cashubtc/cashu-ts/issues/1589)) ([eecdaf5](https://github.com/cashubtc/cashu-ts/commit/eecdaf5b21d0ca6cb1e8aa2751aaa5f2a957df66))
* **wallet:** serialized mint previews keep the quote lock key and issued amount ([#1676](https://github.com/cashubtc/cashu-ts/issues/1676)) ([6fe4ec7](https://github.com/cashubtc/cashu-ts/commit/6fe4ec7516609373ee4336572aae42444c0e51ba))
* **wallet:** treat an empty privkey list as no key in prepareBatchMint ([#1726](https://github.com/cashubtc/cashu-ts/issues/1726)) ([947bd48](https://github.com/cashubtc/cashu-ts/commit/947bd48fcbc06a7a7992b9f00d4ead2064346ba3))
* **wallet:** validate a falsy bip39seed instead of ignoring it ([#1707](https://github.com/cashubtc/cashu-ts/issues/1707)) ([03bafc8](https://github.com/cashubtc/cashu-ts/commit/03bafc88d44dc1319f07e4f9b5fcf80223a8c8de))
* **wallet:** validate a lock against its own family ([#1619](https://github.com/cashubtc/cashu-ts/issues/1619)) ([4e699ab](https://github.com/cashubtc/cashu-ts/commit/4e699ab229a470d087a700d31a264aa547f78855))


### Performance Improvements

* **utils:** index keyset ids once when resolving short ids ([#1724](https://github.com/cashubtc/cashu-ts/issues/1724)) ([f830ecf](https://github.com/cashubtc/cashu-ts/commit/f830ecf5669cdec69a0bcfdd12e5e227c3796b8b))


### Code Refactoring

* **crypto:** buildNutrootSecret takes numsOffset, not u ([#1732](https://github.com/cashubtc/cashu-ts/issues/1732)) ([e0769ec](https://github.com/cashubtc/cashu-ts/commit/e0769ec4816b091e4c73d6812555ad937a33cd56))
* **crypto:** buildNutrootSecret takes u as hex ([#1664](https://github.com/cashubtc/cashu-ts/issues/1664)) ([e4b61a6](https://github.com/cashubtc/cashu-ts/commit/e4b61a6788a17a0016c85afdb7dbc1aa12c050c3))
* **crypto:** name the BIP-32 key pair helpers for their path ([#1730](https://github.com/cashubtc/cashu-ts/issues/1730)) ([236897c](https://github.com/cashubtc/cashu-ts/commit/236897c11ae466798c705f19f3b2bf2f1524c793))
* **crypto:** name the nutroot helpers for what they serve ([#1758](https://github.com/cashubtc/cashu-ts/issues/1758)) ([96b27f3](https://github.com/cashubtc/cashu-ts/commit/96b27f3a0c45e0a9c4c62e24cb41daff1978bd7d))
* **crypto:** return hex from the NUT-13 key helpers ([#1671](https://github.com/cashubtc/cashu-ts/issues/1671)) ([1b441b4](https://github.com/cashubtc/cashu-ts/commit/1b441b436320fa1134cbeb04fd31b465ffb6d08c))
* **crypto:** return spend info from buildNutrootSecret ([#1672](https://github.com/cashubtc/cashu-ts/issues/1672)) ([b5ad266](https://github.com/cashubtc/cashu-ts/commit/b5ad266ed89ebad30916bc51fd6b77175d29fdc5))
* **crypto:** verifyNutrootSpendInfo returns void and takes SpendInfo ([#1658](https://github.com/cashubtc/cashu-ts/issues/1658)) ([c1fb119](https://github.com/cashubtc/cashu-ts/commit/c1fb119bbc22719c9695046aa1e08744f2f740ec))
* **errors:** make StaleKeysetError a MintOperationError ([#1622](https://github.com/cashubtc/cashu-ts/issues/1622)) ([9024f8e](https://github.com/cashubtc/cashu-ts/commit/9024f8ed99e948eacbfe7e22b2d494823b8329cf))
* list the entry point exports explicitly ([#1674](https://github.com/cashubtc/cashu-ts/issues/1674)) ([50a719f](https://github.com/cashubtc/cashu-ts/commit/50a719f5bc14c37906988299a5bc9163b5110cb0))
* **mint:** getKeys takes its options second ([#1701](https://github.com/cashubtc/cashu-ts/issues/1701)) ([288cbeb](https://github.com/cashubtc/cashu-ts/commit/288cbebd152070db439203783803ecbd823e95ef))
* **model:** remove ScriptPath.witnessFor ([#1648](https://github.com/cashubtc/cashu-ts/issues/1648)) ([66a26ab](https://github.com/cashubtc/cashu-ts/commit/66a26ab8c8d8b8a87d6604398bfb2d9d33220fc4))
* **model:** remove the experimental SIG_ALL signing package ([#1712](https://github.com/cashubtc/cashu-ts/issues/1712)) ([aeba046](https://github.com/cashubtc/cashu-ts/commit/aeba0460884104ed141662dae62903687790b12b))
* **model:** rename extract*Package to create*Package ([#1645](https://github.com/cashubtc/cashu-ts/issues/1645)) ([a92c992](https://github.com/cashubtc/cashu-ts/commit/a92c992aee594bbb9ecb84b4b18e2a10d5ca5ee2))
* **model:** rename the CashuNip07 callback factories to quoteSigner and cosigner ([#1727](https://github.com/cashubtc/cashu-ts/issues/1727)) ([97f76d8](https://github.com/cashubtc/cashu-ts/commit/97f76d85a60b10f34160b29cde8bc4174d469a14))
* **nutroot:** make the condition leaf a discriminated union ([#1621](https://github.com/cashubtc/cashu-ts/issues/1621)) ([678c133](https://github.com/cashubtc/cashu-ts/commit/678c133690bc0d02637a3bc741a7462a398722dc))
* **nutroot:** rename the nutroot option types ([#1625](https://github.com/cashubtc/cashu-ts/issues/1625)) ([0df6384](https://github.com/cashubtc/cashu-ts/commit/0df638473d88da2a312e6048e4512fdc94595453))
* **nutroot:** rename the secret checks, add MintInfo.supportsNutrootLeaf ([#1624](https://github.com/cashubtc/cashu-ts/issues/1624)) ([26c84c3](https://github.com/cashubtc/cashu-ts/commit/26c84c340eb3ffa93e2870214ffce32cdfeb260e))
* **nutroot:** witnessFor arranges signatures like a merge ([#1598](https://github.com/cashubtc/cashu-ts/issues/1598)) ([d4aecdf](https://github.com/cashubtc/cashu-ts/commit/d4aecdf4d1898503b93599dcbac4c436d0df84d3))
* **payment-request:** make the builder's lock() explicit about which options it writes ([#1636](https://github.com/cashubtc/cashu-ts/issues/1636)) ([896e9cc](https://github.com/cashubtc/cashu-ts/commit/896e9cc33c4a8376139e8dbfce9116ad4480c06b))
* rename LockConditions to P2PKConditions, drop DERIVATION_TYPE export ([#1735](https://github.com/cashubtc/cashu-ts/issues/1735)) ([f5e3f0c](https://github.com/cashubtc/cashu-ts/commit/f5e3f0c0428928678f2a81d5a54d4874915c5de7))
* **utils:** verify option require becomes requireDleq ([#1683](https://github.com/cashubtc/cashu-ts/issues/1683)) ([e8188d4](https://github.com/cashubtc/cashu-ts/commit/e8188d4922ff2c7cc96bb177feb467b23a6935c2))
* **wallet:** bolt11 mint quote description moves into options ([#1691](https://github.com/cashubtc/cashu-ts/issues/1691)) ([ea5a6b1](https://github.com/cashubtc/cashu-ts/commit/ea5a6b10f1454292790d4c504cf9238afa195067))
* **wallet:** build locked outputs through createLockedData ([#1662](https://github.com/cashubtc/cashu-ts/issues/1662)) ([ce4433c](https://github.com/cashubtc/cashu-ts/commit/ce4433c0b839026ff0b579b57e12897c94fc5629))
* **wallet:** carry the melt fee index on the preview ([#1642](https://github.com/cashubtc/cashu-ts/issues/1642)) ([03f10bf](https://github.com/cashubtc/cashu-ts/commit/03f10bfa1ff7a02c8f942032e573237ee221fb2a))
* **wallet:** clearer CashuNip07 names, slimmer SendBuilder constructor ([#1663](https://github.com/cashubtc/cashu-ts/issues/1663)) ([e567d49](https://github.com/cashubtc/cashu-ts/commit/e567d49f0fb728501750f8ca67feccb73f421b48))
* **wallet:** clearer field names on the spendOptions result ([#1728](https://github.com/cashubtc/cashu-ts/issues/1728)) ([87be864](https://github.com/cashubtc/cashu-ts/commit/87be8648fa182cd4e7c8daa340cf943b6013be7a))
* **wallet:** complete steps take one options object ([#1670](https://github.com/cashubtc/cashu-ts/issues/1670)) ([e31f05e](https://github.com/cashubtc/cashu-ts/commit/e31f05ef00338bcc87081b3d04c7d811e960cf19))
* **wallet:** drop the pre-amendment mint quote message ([#1703](https://github.com/cashubtc/cashu-ts/issues/1703)) ([7b23eec](https://github.com/cashubtc/cashu-ts/commit/7b23eecdc467ab6d6a94f0a9a8efb6e116375581))
* **wallet:** drop the unused SendResponse.serialized field ([#1706](https://github.com/cashubtc/cashu-ts/issues/1706)) ([6190327](https://github.com/cashubtc/cashu-ts/commit/619032764c14c89b491e94787a74b3ce0e6b656d))
* **wallet:** every mint method takes the quote key in config ([#1669](https://github.com/cashubtc/cashu-ts/issues/1669)) ([905f029](https://github.com/cashubtc/cashu-ts/commit/905f029807dc63f458f10c439121d4299d69333a))
* **wallet:** isPaymentRequestSatisfied becomes assertPaymentRequestSatisfied ([#1733](https://github.com/cashubtc/cashu-ts/issues/1733)) ([4046997](https://github.com/cashubtc/cashu-ts/commit/40469978bdd2272438c4529701a81b67fedf28dd))
* **wallet:** loadMint takes its signal in one options object ([#1729](https://github.com/cashubtc/cashu-ts/issues/1729)) ([b4f1cbf](https://github.com/cashubtc/cashu-ts/commit/b4f1cbfe712271c4022cd9a9221f390b9023e1c6))
* **wallet:** melt quote amountMsat moves into options ([#1694](https://github.com/cashubtc/cashu-ts/issues/1694)) ([32f1752](https://github.com/cashubtc/cashu-ts/commit/32f1752d67719bdce6e462023ad74806b38844ec))
* **wallet:** name the key option privkey on the inspection calls ([#1634](https://github.com/cashubtc/cashu-ts/issues/1634)) ([78fcf8b](https://github.com/cashubtc/cashu-ts/commit/78fcf8b625dd6d00f34ca782b312fa6e5d3fb114))
* **wallet:** payment request check takes one options object ([#1700](https://github.com/cashubtc/cashu-ts/issues/1700)) ([609f2ef](https://github.com/cashubtc/cashu-ts/commit/609f2efbbbf790f990ce1b2b18c12837425b1373))
* **wallet:** payment request lock takes an only option ([#1673](https://github.com/cashubtc/cashu-ts/issues/1673)) ([7519227](https://github.com/cashubtc/cashu-ts/commit/7519227eaaf900c3ac88bc82090adb511bcb33f7))
* **wallet:** reference nip60 signer is a factory ([#1675](https://github.com/cashubtc/cashu-ts/issues/1675)) ([198400a](https://github.com/cashubtc/cashu-ts/commit/198400a9344139ab36fa082fa4ea4d659216d6ca))
* **wallet:** remove ScriptPathPlan.extraKeys ([#1618](https://github.com/cashubtc/cashu-ts/issues/1618)) ([f88feb5](https://github.com/cashubtc/cashu-ts/commit/f88feb57268da614dfce018ba7c174ad1d2f46aa))
* **wallet:** rename LockOptions to CashuLockOptions ([#1659](https://github.com/cashubtc/cashu-ts/issues/1659)) ([aa67367](https://github.com/cashubtc/cashu-ts/commit/aa67367bc2cd05bf1c04d825a033b1a04b9a6727))
* **wallet:** rename signingPackage to deferQuoteSignatures ([#1643](https://github.com/cashubtc/cashu-ts/issues/1643)) ([14a7429](https://github.com/cashubtc/cashu-ts/commit/14a74292aa3889baa00849fff66d6a9f28983b64))
* **wallet:** rename the spend option types ([#1626](https://github.com/cashubtc/cashu-ts/issues/1626)) ([a6f88ed](https://github.com/cashubtc/cashu-ts/commit/a6f88ed24cf24a4557cb0dbb8b92c726b4de3a8c))
* **wallet:** report soleSpenderUntil in spend options ([#1620](https://github.com/cashubtc/cashu-ts/issues/1620)) ([ded74d9](https://github.com/cashubtc/cashu-ts/commit/ded74d935309e45828e50f60a2d5217bbe773da1))
* **wallet:** validate and validateLock throw the first refusal ([#1684](https://github.com/cashubtc/cashu-ts/issues/1684)) ([a4d3df8](https://github.com/cashubtc/cashu-ts/commit/a4d3df849b4466dffa7c54471261e1e633c9faa0))

## [5.0.0-rc.15](https://github.com/cashubtc/cashu-ts/compare/v5.0.0-rc.14...v5.0.0-rc.15) (2026-12-01)


### ⚠ BREAKING CHANGES

* **wallet:** melt refuses a hashlock spend ([#1561](https://github.com/cashubtc/cashu-ts/issues/1561))

### Features

* **nutroot:** script-path signatures sign the NUT-10 script digest ([#1563](https://github.com/cashubtc/cashu-ts/issues/1563)) ([673f690](https://github.com/cashubtc/cashu-ts/commit/673f6903136607c9581c13bdf343ece986492ae5))
* **wallet:** melt refuses a hashlock spend ([#1561](https://github.com/cashubtc/cashu-ts/issues/1561)) ([348ef19](https://github.com/cashubtc/cashu-ts/commit/348ef192a9c1cdea7b7276e70375103c9b05ea3c))
* **wallet:** spendOptions reports who else can spend a proof ([#1562](https://github.com/cashubtc/cashu-ts/issues/1562)) ([b573583](https://github.com/cashubtc/cashu-ts/commit/b5735835a1baba8d20517173b70d0bea4af23548))


### Bug Fixes

* **crypto:** refuse a witness member the verifier does not recognize ([#1560](https://github.com/cashubtc/cashu-ts/issues/1560)) ([1d05189](https://github.com/cashubtc/cashu-ts/commit/1d05189cf89339c2714d5c91c98bd8675bd075cb))
* **utils:** decode indefinite-length CBOR arrays, maps and strings ([#1570](https://github.com/cashubtc/cashu-ts/issues/1570)) ([8e65405](https://github.com/cashubtc/cashu-ts/commit/8e65405853c317c5e91e360e53ae1d1e35e7a1b0))
* **utils:** skip the spend info check when no field is named ([#1567](https://github.com/cashubtc/cashu-ts/issues/1567)) ([8bbe3b4](https://github.com/cashubtc/cashu-ts/commit/8bbe3b4173bcf7f947d06a10c32a1fe76466b1a9))

## [5.0.0-rc.14](https://github.com/cashubtc/cashu-ts/compare/v5.0.0-rc.13...v5.0.0-rc.14) (2026-11-25)


### ⚠ BREAKING CHANGES

* **wallet:** take an array of proofs in spendOptions ([#1539](https://github.com/cashubtc/cashu-ts/issues/1539))
* **wallet:** yield during recovery counter scans and accept a signal ([#1509](https://github.com/cashubtc/cashu-ts/issues/1509))

### Features

* **utils:** keep unknown spend info fields when re-encoding a token ([#1536](https://github.com/cashubtc/cashu-ts/issues/1536)) ([090f094](https://github.com/cashubtc/cashu-ts/commit/090f09495031cb84f656c1fcdc634a948752c468))
* **wallet:** record the mint pubkey on previews and check it at completion ([#1479](https://github.com/cashubtc/cashu-ts/issues/1479)) ([44b00eb](https://github.com/cashubtc/cashu-ts/commit/44b00eba9e9b7e24468b7e5e8fea959ee2f32663))
* **wallet:** take an array of proofs in spendOptions ([#1539](https://github.com/cashubtc/cashu-ts/issues/1539)) ([8d16e35](https://github.com/cashubtc/cashu-ts/commit/8d16e3502f1dc913917755fb7c7e1f1189a385f7))


### Bug Fixes

* **amount:** require a bigint in the Amount constructor ([#1435](https://github.com/cashubtc/cashu-ts/issues/1435)) ([f2752e6](https://github.com/cashubtc/cashu-ts/commit/f2752e69b63ce8d22431d7766f913ee61fa0969e))
* **auth:** release a pending token body when device polling is cancelled ([#1501](https://github.com/cashubtc/cashu-ts/issues/1501)) ([57e6099](https://github.com/cashubtc/cashu-ts/commit/57e6099d1b62eaeac4f011f65a85b811cff402d2))
* **auth:** time out OIDC requests, configurable with requestTimeout ([#1528](https://github.com/cashubtc/cashu-ts/issues/1528)) ([691f48e](https://github.com/cashubtc/cashu-ts/commit/691f48e75e33f00e3a8bab7a91b4a5ea58fa87cb))
* **crypto:** apply the secret length limit to every NUT-10 secret ([#1496](https://github.com/cashubtc/cashu-ts/issues/1496)) ([c421488](https://github.com/cashubtc/cashu-ts/commit/c4214881ecca26b331b29e6d7c68b228c18c44cb))
* **crypto:** check a nutroot tree's leaf count before reading its leaves ([#1494](https://github.com/cashubtc/cashu-ts/issues/1494)) ([5c8eda6](https://github.com/cashubtc/cashu-ts/commit/5c8eda6847d9eb0bf2407b222421241dcbe1e63f))
* **crypto:** commit the selected fee index in the melt quote output ([#1534](https://github.com/cashubtc/cashu-ts/issues/1534)) ([16a8b4d](https://github.com/cashubtc/cashu-ts/commit/16a8b4ddcb9ba0b159831530d66302b7791d79fd))
* **crypto:** drop witness entries that are not signatures ([#1550](https://github.com/cashubtc/cashu-ts/issues/1550)) ([3ad5bc9](https://github.com/cashubtc/cashu-ts/commit/3ad5bc99b19a5edc93968e21ddb0988297f494f5))
* **crypto:** keep a private copy of the seed in derivers and wallets ([#1465](https://github.com/cashubtc/cashu-ts/issues/1465)) ([90cbd01](https://github.com/cashubtc/cashu-ts/commit/90cbd01693897631332d461b95d6d71fff5f67b0))
* **crypto:** read refund keys without a locktime as inert ([#1427](https://github.com/cashubtc/cashu-ts/issues/1427)) ([8f03d71](https://github.com/cashubtc/cashu-ts/commit/8f03d711b2ddf093143396b2c8b8d4c983cefc35))
* **crypto:** read the lock state for each key in signP2PKProofs ([#1541](https://github.com/cashubtc/cashu-ts/issues/1541)) ([cbb4ce0](https://github.com/cashubtc/cashu-ts/commit/cbb4ce06b4e06ad95bcac6829eb1cb8204630c44))
* **crypto:** reject key-only NUT-11 tags ([#1421](https://github.com/cashubtc/cashu-ts/issues/1421)) ([a034aa5](https://github.com/cashubtc/cashu-ts/commit/a034aa56be769730f9e3c5fd523ef5c06ca2b011))
* **crypto:** require a string message in computeMessageDigest ([#1436](https://github.com/cashubtc/cashu-ts/issues/1436)) ([76c30a5](https://github.com/cashubtc/cashu-ts/commit/76c30a5e4cbf96915cddc4b31595cf04240e07a0))
* **crypto:** stop signing a proof once a path has its threshold ([#1545](https://github.com/cashubtc/cashu-ts/issues/1545)) ([0617622](https://github.com/cashubtc/cashu-ts/commit/0617622b7a27936939f8976afc4bf73a374157d1))
* **crypto:** tighten v3 input checks to match the spec ([#1543](https://github.com/cashubtc/cashu-ts/issues/1543)) ([a5af151](https://github.com/cashubtc/cashu-ts/commit/a5af1519399e4e4284cf9c0ea9a4d519a3898814))
* **mint:** check that quote responses answer the request ([#1467](https://github.com/cashubtc/cashu-ts/issues/1467)) ([29e9aea](https://github.com/cashubtc/cashu-ts/commit/29e9aeab18856b9e48e6284b7ab9255a95b463b5))
* **mint:** keep NUT-19 cached endpoints only with a string method and path ([#1523](https://github.com/cashubtc/cashu-ts/issues/1523)) ([3dfa59a](https://github.com/cashubtc/cashu-ts/commit/3dfa59a9e877fffb1a1f41b66cf57188afd73f51))
* **mint:** read malformed mint info entries as absent ([#1499](https://github.com/cashubtc/cashu-ts/issues/1499)) ([72b879d](https://github.com/cashubtc/cashu-ts/commit/72b879d52e93077db831b6301600e84b7a0590c7))
* **mint:** reject a mint quote whose pubkey is not a string ([#1481](https://github.com/cashubtc/cashu-ts/issues/1481)) ([c46294d](https://github.com/cashubtc/cashu-ts/commit/c46294d52715ce43004f2f5a5243e0d6a295f22b))
* **mint:** reject a non-object melt quote response with a CTSError ([#1480](https://github.com/cashubtc/cashu-ts/issues/1480)) ([abbe7f2](https://github.com/cashubtc/cashu-ts/commit/abbe7f2259602b384791c4b2b9b50aae5190cc4f))
* **mint:** reject malformed fields in mint responses with CTSError ([#1469](https://github.com/cashubtc/cashu-ts/issues/1469)) ([bf7d061](https://github.com/cashubtc/cashu-ts/commit/bf7d061b4c5a1a5673417a7a04939ebce906cf2d))
* **payment-request:** check field types when decoding creqA requests ([#1456](https://github.com/cashubtc/cashu-ts/issues/1456)) ([56c76d0](https://github.com/cashubtc/cashu-ts/commit/56c76d0b40749aecbb210a67a79682dffe225420))
* **payment-request:** copy arrays in and out of payment requests and their builder ([#1463](https://github.com/cashubtc/cashu-ts/issues/1463)) ([5741518](https://github.com/cashubtc/cashu-ts/commit/5741518b7aad45c4c5311d8cbb2982bbddd7c31c))
* **payment-request:** omit absent tags from the creqA encoding ([#1428](https://github.com/cashubtc/cashu-ts/issues/1428)) ([a25988e](https://github.com/cashubtc/cashu-ts/commit/a25988ee6f36c161c635fae7d72399097f089b00))
* **payment-request:** read a null id and memo as absent in payment payloads ([#1437](https://github.com/cashubtc/cashu-ts/issues/1437)) ([20d7e89](https://github.com/cashubtc/cashu-ts/commit/20d7e89dc91d0be6a5d2d9fb9a50e8b084a6a8ad))
* **payment-request:** read an empty supported-method list as absent ([#1460](https://github.com/cashubtc/cashu-ts/issues/1460)) ([4a19fee](https://github.com/cashubtc/cashu-ts/commit/4a19feea5827e1f189a2652eafb193da3c2b3b74))
* **payment-request:** read null optional fields as absent in creqA requests and received proofs ([#1451](https://github.com/cashubtc/cashu-ts/issues/1451)) ([f20db4a](https://github.com/cashubtc/cashu-ts/commit/f20db4a73d4fb6fce14f3d7f082ee846d3647ffd))
* **transport:** clamp Retry-After to the timer range ([#1500](https://github.com/cashubtc/cashu-ts/issues/1500)) ([3aaf729](https://github.com/cashubtc/cashu-ts/commit/3aaf7296127fd0b114552b734bc4196cc635fd48))
* **utils:** check field types when decoding cashuA tokens ([#1455](https://github.com/cashubtc/cashu-ts/issues/1455)) ([fa1ba07](https://github.com/cashubtc/cashu-ts/commit/fa1ba0790b6bdc66f5b0556ea061c4744abcfda2))
* **utils:** check proof field types in verifyReceivedProofs ([#1434](https://github.com/cashubtc/cashu-ts/issues/1434)) ([3012efc](https://github.com/cashubtc/cashu-ts/commit/3012efc2bcdb82b5cc8b5ab4a475e7c145616da1))
* **utils:** keep unknown spend info fields only from an si map ([#1558](https://github.com/cashubtc/cashu-ts/issues/1558)) ([6f55788](https://github.com/cashubtc/cashu-ts/commit/6f55788e760f7e49de1f9ea91962d5b908ddef78))
* **utils:** let timers run when yielding between chunks ([#1510](https://github.com/cashubtc/cashu-ts/issues/1510)) ([92730ce](https://github.com/cashubtc/cashu-ts/commit/92730ce9da979333a49aa4058045e3ea4d03b222))
* **utils:** read null spend_info members as absent in cashuA tokens ([#1459](https://github.com/cashubtc/cashu-ts/issues/1459)) ([c98d645](https://github.com/cashubtc/cashu-ts/commit/c98d645ce3cdb6f6258323dac079580076a04259))
* **utils:** reject malformed proof JSON with CTSError ([#1504](https://github.com/cashubtc/cashu-ts/issues/1504)) ([cc577d4](https://github.com/cashubtc/cashu-ts/commit/cc577d41027bc9af899f7018b173eb9df828b662))
* **utils:** reject malformed token and request input with CTSError ([#1449](https://github.com/cashubtc/cashu-ts/issues/1449)) ([2ac1b4d](https://github.com/cashubtc/cashu-ts/commit/2ac1b4d69c22b15b981f929b95fc06564a4e618b))
* **utils:** throw CTSError when an nprofile cannot be encoded or decoded ([#1526](https://github.com/cashubtc/cashu-ts/issues/1526)) ([d5c09c2](https://github.com/cashubtc/cashu-ts/commit/d5c09c2a654041688381509fe719b87494c71380))
* **utils:** wrap bech32m encode and decode errors in CTSError ([#1453](https://github.com/cashubtc/cashu-ts/issues/1453)) ([91da3aa](https://github.com/cashubtc/cashu-ts/commit/91da3aa38f1b5fb539372370dd1efb26910c558f))
* **wallet:** bound blindingFactor digits in saved outputs ([#1503](https://github.com/cashubtc/cashu-ts/issues/1503)) ([a25abc4](https://github.com/cashubtc/cashu-ts/commit/a25abc497c921a29c255e997ca9c346c94d4c27e))
* **wallet:** bound the keyset count in a KeyChain cache ([#1502](https://github.com/cashubtc/cashu-ts/issues/1502)) ([c2a6d87](https://github.com/cashubtc/cashu-ts/commit/c2a6d874203d2da5f7c4493147b5631f296aed34))
* **wallet:** check for duplicate proofs before the requireDleq filter in sendOffline ([#1546](https://github.com/cashubtc/cashu-ts/issues/1546)) ([8b538ec](https://github.com/cashubtc/cashu-ts/commit/8b538ec8dee522085f538573011610a880c6d482))
* **wallet:** check secret length in bytes for every output built ([#1478](https://github.com/cashubtc/cashu-ts/issues/1478)) ([8f349be](https://github.com/cashubtc/cashu-ts/commit/8f349bec5532db995187ea6ce8a2bb6a3396f836))
* **wallet:** check the melt change count before loading keysets ([#1505](https://github.com/cashubtc/cashu-ts/issues/1505)) ([16f3206](https://github.com/cashubtc/cashu-ts/commit/16f3206f828d47381b2001dfb316bbf16e59c869))
* **wallet:** check the melt preimage against the held quote's invoice ([#1552](https://github.com/cashubtc/cashu-ts/issues/1552)) ([b81751e](https://github.com/cashubtc/cashu-ts/commit/b81751e0263a7ae410445c0877c6df540440bb82))
* **wallet:** check the proof count before other receive work ([#1497](https://github.com/cashubtc/cashu-ts/issues/1497)) ([b204d2e](https://github.com/cashubtc/cashu-ts/commit/b204d2ec78e49ee044d12fa6f24c2681b3fc0df1))
* **wallet:** clamp event timer delays to the timer range ([#1506](https://github.com/cashubtc/cashu-ts/issues/1506)) ([0d65cf6](https://github.com/cashubtc/cashu-ts/commit/0d65cf680f75492d2f862ed2ce02a4815987dc19))
* **wallet:** count only the leaf types a mint lists ([#1544](https://github.com/cashubtc/cashu-ts/issues/1544)) ([aa47e51](https://github.com/cashubtc/cashu-ts/commit/aa47e51398a69665c9a8201eaeef558292cc76c5))
* **wallet:** keep merged and NIP-07 witnesses within the signature limit ([#1495](https://github.com/cashubtc/cashu-ts/issues/1495)) ([f135b9d](https://github.com/cashubtc/cashu-ts/commit/f135b9d57278e4962269791347ce2862c6441a1c))
* **wallet:** keep NUT-29 quote checks within max_batch_size ([#1529](https://github.com/cashubtc/cashu-ts/issues/1529)) ([5a9cb23](https://github.com/cashubtc/cashu-ts/commit/5a9cb23f7a017d7ca32b481696622ae7c4d34bbb))
* **wallet:** keep proofs skipped by requireDleq in sendOffline ([#1433](https://github.com/cashubtc/cashu-ts/issues/1433)) ([ff29497](https://github.com/cashubtc/cashu-ts/commit/ff29497661414a2aba92d57a73b50c7636769bb2))
* **wallet:** keep the fee reserve when persisting melt previews ([#1537](https://github.com/cashubtc/cashu-ts/issues/1537)) ([eeceb90](https://github.com/cashubtc/cashu-ts/commit/eeceb900befa6fe7d1fd8748c1c0f03f2ab5c907))
* **wallet:** keep the held invoice through prepareMelt and the amount check ([#1554](https://github.com/cashubtc/cashu-ts/issues/1554)) ([0f14fb9](https://github.com/cashubtc/cashu-ts/commit/0f14fb9e2e620711e18958b952bf013d3b32abe7))
* **wallet:** keep the quote request when persisting melt previews ([#1559](https://github.com/cashubtc/cashu-ts/issues/1559)) ([c403192](https://github.com/cashubtc/cashu-ts/commit/c40319245028eb412fe5a3dce2649a058af7df6a))
* **wallet:** keep the witness on a NUT-10 secret over the length limit ([#1522](https://github.com/cashubtc/cashu-ts/issues/1522)) ([342bdce](https://github.com/cashubtc/cashu-ts/commit/342bdce9bf2fed640c878d98aabd2e9d27416f55))
* **wallet:** read the NUT-29 batch size on each quote watch poll ([#1533](https://github.com/cashubtc/cashu-ts/issues/1533)) ([0da2255](https://github.com/cashubtc/cashu-ts/commit/0da22559edd19cce2701e6b4d83da05662bbefea))
* **wallet:** refuse oversized arrays when restoring a saved preview ([#1476](https://github.com/cashubtc/cashu-ts/issues/1476)) ([42abdc9](https://github.com/cashubtc/cashu-ts/commit/42abdc9260193c361d6c666b125def9e5f8c907f))
* **wallet:** report caller-chosen counters and recovered quote keys through countersReserved ([#1473](https://github.com/cashubtc/cashu-ts/issues/1473)) ([11918ed](https://github.com/cashubtc/cashu-ts/commit/11918edd78996e302f1d91b1aba53ff808f2b8b5))
* **wallet:** return copies of nested arrays from LockBuilder.toOptions ([#1462](https://github.com/cashubtc/cashu-ts/issues/1462)) ([c95e537](https://github.com/cashubtc/cashu-ts/commit/c95e537ddbaac135a4a546e9b00430392218c8d7))
* **wallet:** split restore requests at max_array_length ([#1530](https://github.com/cashubtc/cashu-ts/issues/1530)) ([7b48ce8](https://github.com/cashubtc/cashu-ts/commit/7b48ce8c8bbcf7859a41c7baad1d88a99a68dd9b))
* **wallet:** stop polling and loading once the caller aborts ([#1471](https://github.com/cashubtc/cashu-ts/issues/1471)) ([7b06616](https://github.com/cashubtc/cashu-ts/commit/7b066161e22cdd3274518ecb34b778a76bb0d8a3))
* **wallet:** yield during recovery counter scans and accept a signal ([#1509](https://github.com/cashubtc/cashu-ts/issues/1509)) ([fba62bd](https://github.com/cashubtc/cashu-ts/commit/fba62bd0e3c5cfb9eb7eddb4e7b7f61d9c536a15))


### Performance Improvements

* **crypto:** derive each key once per signP2PKProofs call ([#1538](https://github.com/cashubtc/cashu-ts/issues/1538)) ([a37d386](https://github.com/cashubtc/cashu-ts/commit/a37d386904fd00ec7b6b7fceeff1ae0dc5e675b9))
* **nutroot:** do one ECDH per key and ephemeral in key trials ([#1542](https://github.com/cashubtc/cashu-ts/issues/1542)) ([a34a63e](https://github.com/cashubtc/cashu-ts/commit/a34a63ef9665e47cc1282a99c32007c334f3d49f))


### Continuous Integration

* **codecov:** report once both coverage uploads are in ([#1422](https://github.com/cashubtc/cashu-ts/issues/1422)) ([811335f](https://github.com/cashubtc/cashu-ts/commit/811335f0540a0fb354d9c953557110770ed63e57))

## [5.0.0-rc.13](https://github.com/cashubtc/cashu-ts/compare/v5.0.0-rc.12...v5.0.0-rc.13) (2026-11-10)


### Features

* **mint:** add a per-call requestTimeout ([#1384](https://github.com/cashubtc/cashu-ts/issues/1384)) ([ac23d7d](https://github.com/cashubtc/cashu-ts/commit/ac23d7d26e8a85971ad59f88333414b51d2ba9d9))
* **wallet:** restore a swap from its preview ([#1388](https://github.com/cashubtc/cashu-ts/issues/1388)) ([c79618b](https://github.com/cashubtc/cashu-ts/commit/c79618b87b4e2f0d3284c61df46bf56f58710d08))
* **wallet:** sign swap previews before persisting ([#1385](https://github.com/cashubtc/cashu-ts/issues/1385)) ([2bdfad8](https://github.com/cashubtc/cashu-ts/commit/2bdfad83b418e5e4d2a09b780443f567f54489b4))


### Bug Fixes

* **auth:** apply the https discovery rule to device verification links ([#1400](https://github.com/cashubtc/cashu-ts/issues/1400)) ([04eb313](https://github.com/cashubtc/cashu-ts/commit/04eb3134ce040145ee520fb1118300f6a4f8eea3))
* **crypto:** normalize HTLC hash comparison ([#1415](https://github.com/cashubtc/cashu-ts/issues/1415)) ([43318b7](https://github.com/cashubtc/cashu-ts/commit/43318b7c61d7dabfd677251298c3135fa5035cff))
* **crypto:** require a pubkey in P2PK data ([#1393](https://github.com/cashubtc/cashu-ts/issues/1393)) ([ec5ef1e](https://github.com/cashubtc/cashu-ts/commit/ec5ef1e6e5d67542194eaa74f2eb99362101ae14))
* **crypto:** require values for integer tags ([#1413](https://github.com/cashubtc/cashu-ts/issues/1413)) ([8caf21e](https://github.com/cashubtc/cashu-ts/commit/8caf21ea33267214dae2a24ad1eb0bc64af16113))
* **events:** contain group subscription setup failures ([#1380](https://github.com/cashubtc/cashu-ts/issues/1380)) ([4b3e58f](https://github.com/cashubtc/cashu-ts/commit/4b3e58fd6c8733472964b3a2f17b5cdb542552b0))
* **events:** contain onDrop and onProgress callbacks ([#1367](https://github.com/cashubtc/cashu-ts/issues/1367)) ([5043fec](https://github.com/cashubtc/cashu-ts/commit/5043fecfd45ceb57f7e0dc42532a772482107575))
* **events:** contain remaining consumer callbacks ([#1365](https://github.com/cashubtc/cashu-ts/issues/1365)) ([5b8f1e7](https://github.com/cashubtc/cashu-ts/commit/5b8f1e78c29b3dd1e89f262204e9f102b323c6fe))
* **events:** route error callbacks through safeCallback ([#1362](https://github.com/cashubtc/cashu-ts/issues/1362)) ([dd8bbe3](https://github.com/cashubtc/cashu-ts/commit/dd8bbe34e06e4f7f6da8f0704e6b08acf4e354ab))
* keep request paths and full quote ids out of log context ([#1374](https://github.com/cashubtc/cashu-ts/issues/1374)) ([234a35a](https://github.com/cashubtc/cashu-ts/commit/234a35a8499f56ff8cd08bb9dee63b9e11b0c86c))
* keyset handling ([#1399](https://github.com/cashubtc/cashu-ts/issues/1399)) ([6f59c32](https://github.com/cashubtc/cashu-ts/commit/6f59c32cc1af95e0a29f55f83899c8bc447f38b4))
* **mint:** log the response shape, not the body, on malformed responses ([#1389](https://github.com/cashubtc/cashu-ts/issues/1389)) ([2bf8445](https://github.com/cashubtc/cashu-ts/commit/2bf844566f41fe873383c9dcd2fa55d1bf420c07))
* **nutroot:** only attach a preimage to the hashlock it opens ([#1398](https://github.com/cashubtc/cashu-ts/issues/1398)) ([6d361d7](https://github.com/cashubtc/cashu-ts/commit/6d361d71aea0409a8a8aaffe08351b11d6b4c688))
* **payment-request:** drop an incomplete DLEQ in decodePayload ([#1382](https://github.com/cashubtc/cashu-ts/issues/1382)) ([a5782dd](https://github.com/cashubtc/cashu-ts/commit/a5782ddcf4077efbd1e936d0edbc989cc7a008b2))
* **wallet:** align proof validation ([#1391](https://github.com/cashubtc/cashu-ts/issues/1391)) ([7a2d252](https://github.com/cashubtc/cashu-ts/commit/7a2d252536b1fcca8a8b72040e3b429cad8470ef))
* **wallet:** drop quote ids and proofs from log context ([#1377](https://github.com/cashubtc/cashu-ts/issues/1377)) ([0404b9b](https://github.com/cashubtc/cashu-ts/commit/0404b9b2299ee45e57a7b670016bea6a9a87cf83))
* **wallet:** keep the DLEQ on offline sends ([#1383](https://github.com/cashubtc/cashu-ts/issues/1383)) ([6cb1de8](https://github.com/cashubtc/cashu-ts/commit/6cb1de87068a3907f3fc6061546e430270135aab))
* **wallet:** match nutroot payments to the requested receiver key ([#1392](https://github.com/cashubtc/cashu-ts/issues/1392)) ([f8225fb](https://github.com/cashubtc/cashu-ts/commit/f8225fb08a56457ea96b07a21a3ddd25c831d5b4))
* **wallet:** pick the proof family by keyset when checking a payment request ([#1397](https://github.com/cashubtc/cashu-ts/issues/1397)) ([b7e81d5](https://github.com/cashubtc/cashu-ts/commit/b7e81d55579517d15a702f44f571c12c5991683c))
* **wallet:** reject malformed locks when checking a payment request ([#1395](https://github.com/cashubtc/cashu-ts/issues/1395)) ([8e46512](https://github.com/cashubtc/cashu-ts/commit/8e46512acfae41c078e68333666114781e641b03))
* **wallet:** swap locked legacy inputs before sending ([#1403](https://github.com/cashubtc/cashu-ts/issues/1403)) ([f3ed1fa](https://github.com/cashubtc/cashu-ts/commit/f3ed1fac7dd072232788deaa1c2e87e6c363d87e))

## [5.0.0-rc.12](https://github.com/cashubtc/cashu-ts/compare/v5.0.0-rc.11...v5.0.0-rc.12) (2026-10-28)


### ⚠ BREAKING CHANGES

* **nutroot:** align with the simplified core revision ([#1328](https://github.com/cashubtc/cashu-ts/issues/1328))
* **mint:** fetchMintInfo replaces getLazyMintInfo; getInfo returns the wire response ([#1341](https://github.com/cashubtc/cashu-ts/issues/1341))
* **nutroot:** a mint quote input commits the quote's amount_issued ([#1315](https://github.com/cashubtc/cashu-ts/issues/1315))
* **auth:** the version 02 BAT target is relative to the mint URL ([#1314](https://github.com/cashubtc/cashu-ts/issues/1314))
* **nutroot:** blinded outputs enter the transcript as a hash, derived quote ids ([#1313](https://github.com/cashubtc/cashu-ts/issues/1313))
* **crypto:** transcript and signing package refactor for co-signed spends ([#1294](https://github.com/cashubtc/cashu-ts/issues/1294))
* **nut13:** derivation helpers take the 64-byte BIP-39 seed ([#1296](https://github.com/cashubtc/cashu-ts/issues/1296))

### Features

* **crypto:** detect legacy keyset derivation collisions ([#1287](https://github.com/cashubtc/cashu-ts/issues/1287)) ([719abb0](https://github.com/cashubtc/cashu-ts/commit/719abb08fff94454badef5f70d9d861533e7fc85))
* **crypto:** transcript and signing package refactor for co-signed spends ([#1294](https://github.com/cashubtc/cashu-ts/issues/1294)) ([b0f2296](https://github.com/cashubtc/cashu-ts/commit/b0f22967f1fea6036ef7b7a8801128a7fb5041fe))
* **crypto:** transcript container types carry their section in the high nibble ([#1289](https://github.com/cashubtc/cashu-ts/issues/1289)) ([3e6d5d6](https://github.com/cashubtc/cashu-ts/commit/3e6d5d6a9ef785c22fda1192ad48941a00d40030))
* **errors:** add mint error codes and predicates ([#1288](https://github.com/cashubtc/cashu-ts/issues/1288)) ([2562e6f](https://github.com/cashubtc/cashu-ts/commit/2562e6f9a78cdf5ac49c27b96e5166bfd5340583))
* **nut13:** derivation helpers take the 64-byte BIP-39 seed ([#1296](https://github.com/cashubtc/cashu-ts/issues/1296)) ([44688a1](https://github.com/cashubtc/cashu-ts/commit/44688a198c454b46e1bff91ec7c136042d2602e0))
* **nutroot:** a mint quote input commits the quote's amount_issued ([#1315](https://github.com/cashubtc/cashu-ts/issues/1315)) ([39608f2](https://github.com/cashubtc/cashu-ts/commit/39608f2316d61579d698e48b069315166b07f0c7))
* **nutroot:** align with the simplified core revision ([#1328](https://github.com/cashubtc/cashu-ts/issues/1328)) ([cabc72e](https://github.com/cashubtc/cashu-ts/commit/cabc72eeff637be35156c9571c78a2fbd0821ad3))
* **nutroot:** blinded outputs enter the transcript as a hash, derived quote ids ([#1313](https://github.com/cashubtc/cashu-ts/issues/1313)) ([23a9667](https://github.com/cashubtc/cashu-ts/commit/23a9667ce7a4adadb8fb7fed233f537f6a293cc4))
* **utils:** getTokenMetadata accepts a raw binary token ([#1310](https://github.com/cashubtc/cashu-ts/issues/1310)) ([d4ad7f8](https://github.com/cashubtc/cashu-ts/commit/d4ad7f86ae553a1174346ae75285c4eba768e73f))
* **wallet:** return unselected proofs beside the send preview ([#1260](https://github.com/cashubtc/cashu-ts/issues/1260)) ([6b8226d](https://github.com/cashubtc/cashu-ts/commit/6b8226dc04a54cb4d71dea24f1ac5a0a5dad6710))
* **wallet:** verify proofs and restore in chunks that yield to the event loop ([#1264](https://github.com/cashubtc/cashu-ts/issues/1264)) ([46d7b11](https://github.com/cashubtc/cashu-ts/commit/46d7b111172c83ed7e699100e998bd80029aad5f))


### Bug Fixes

* **auth:** drop request path from BAT log context ([#1350](https://github.com/cashubtc/cashu-ts/issues/1350)) ([7008f96](https://github.com/cashubtc/cashu-ts/commit/7008f962bff3bbb09a29a53bf3af3d590097b12d))
* **auth:** the version 02 BAT target is relative to the mint URL ([#1314](https://github.com/cashubtc/cashu-ts/issues/1314)) ([145d242](https://github.com/cashubtc/cashu-ts/commit/145d2426d5071f2c321a6ec1171a5ce1c1ea0466))
* **core:** validate text fields when decoding a v4 token ([#1307](https://github.com/cashubtc/cashu-ts/issues/1307)) ([9a6bd03](https://github.com/cashubtc/cashu-ts/commit/9a6bd03d469d19134a408df570fa4c3005801582))
* **deps:** bump fast-uri from 3.1.6 to 3.1.8 ([#1275](https://github.com/cashubtc/cashu-ts/issues/1275)) ([5e7b97e](https://github.com/cashubtc/cashu-ts/commit/5e7b97ef9113b75d2195a720e1ac71857123ecfe))
* **mint:** log only the op when a melt quote check answers for another quote ([#1326](https://github.com/cashubtc/cashu-ts/issues/1326)) ([faf252c](https://github.com/cashubtc/cashu-ts/commit/faf252c75636523186ddc84d47006cd334f1d7ef))
* **mint:** null a melt payment_preimage that is not a string ([#1337](https://github.com/cashubtc/cashu-ts/issues/1337)) ([93e1d23](https://github.com/cashubtc/cashu-ts/commit/93e1d2388b16cd795f912a0fe7fb1aa6a6350b47))
* **model:** let isSupported take a NUT number from a loop ([#1263](https://github.com/cashubtc/cashu-ts/issues/1263)) ([2ce0f54](https://github.com/cashubtc/cashu-ts/commit/2ce0f54fe466183c41d91fff115290630a78644c))
* **nut11:** read locktime 0 as an expired lock, expire only after locktime ([#1323](https://github.com/cashubtc/cashu-ts/issues/1323)) ([bfc64b3](https://github.com/cashubtc/cashu-ts/commit/bfc64b30d1a528ed5deac798604a7c57c218554c))
* **nut13:** a v3 derivation scope must be 33 bytes ([#1299](https://github.com/cashubtc/cashu-ts/issues/1299)) ([08e5448](https://github.com/cashubtc/cashu-ts/commit/08e5448369ff2e8b7c625b1e2435b1686c507c57))
* **nutroot:** a hashlock preimage is exactly 32 bytes ([#1306](https://github.com/cashubtc/cashu-ts/issues/1306)) ([152a109](https://github.com/cashubtc/cashu-ts/commit/152a1092c9b16d1b7388055531eb34237b615ac1))
* **nutroot:** an empty tree or a NUMS offset without a tree is malformed spend info ([#1300](https://github.com/cashubtc/cashu-ts/issues/1300)) ([decd7d3](https://github.com/cashubtc/cashu-ts/commit/decd7d3dcfc7ba1501a664ef49a03ccb357bd85c))
* **nutroot:** receipts refuse a malformed signature entry or a stray preimage ([#1298](https://github.com/cashubtc/cashu-ts/issues/1298)) ([da18e1a](https://github.com/cashubtc/cashu-ts/commit/da18e1a3f5a79671abd5f5550a6e5e2d84c6a091))
* **payment-request:** accept quoted proof amounts in decodePayload ([#1344](https://github.com/cashubtc/cashu-ts/issues/1344)) ([8d6011f](https://github.com/cashubtc/cashu-ts/commit/8d6011f93178270eddf6136c64161cc1ed20bbf4))
* **payment-request:** reject a malformed sm list with a CTSError ([#1349](https://github.com/cashubtc/cashu-ts/issues/1349)) ([21581c9](https://github.com/cashubtc/cashu-ts/commit/21581c98a5f319a102f87e7a1093d61280a000f2))
* **wallet:** let a v3 mint span v3 keysets ([#1343](https://github.com/cashubtc/cashu-ts/issues/1343)) ([4932626](https://github.com/cashubtc/cashu-ts/commit/49326265d4b8e34ae93baa1c1ede91a3954731ba))
* **wallet:** v3 quote inputs commit the amount issued ([#1272](https://github.com/cashubtc/cashu-ts/issues/1272)) ([4333eaa](https://github.com/cashubtc/cashu-ts/commit/4333eaa89908673d5a9953d66eb6ebacacfd347f))
* **wallet:** yield during witnesses and subscriptions, share the restore budget ([#1271](https://github.com/cashubtc/cashu-ts/issues/1271)) ([9c44601](https://github.com/cashubtc/cashu-ts/commit/9c44601a1c4bfd117f901b20fd9fe36e58d37b11))


### Code Refactoring

* **mint:** fetchMintInfo replaces getLazyMintInfo; getInfo returns the wire response ([#1341](https://github.com/cashubtc/cashu-ts/issues/1341)) ([036a140](https://github.com/cashubtc/cashu-ts/commit/036a14079874968aeff615095648e079f0c670c3))


### Tests

* **transport:** wait for state instead of the clock in the keepalive tests ([#1255](https://github.com/cashubtc/cashu-ts/issues/1255)) ([bc70dc4](https://github.com/cashubtc/cashu-ts/commit/bc70dc49a63c7e5b99865c596024c2e39b8c6709))

## [5.0.0-rc.11](https://github.com/cashubtc/cashu-ts/compare/v5.0.0-rc.10...v5.0.0-rc.11) (2026-09-22)


### Features

* **crypto:** add mnemonicToSeedSync ([#1221](https://github.com/cashubtc/cashu-ts/issues/1221)) ([5edfae6](https://github.com/cashubtc/cashu-ts/commit/5edfae6b879afb27cd6c60eec7d050d9050361c6))
* **mint:** per-call options with an abort signal on every Mint method ([#1244](https://github.com/cashubtc/cashu-ts/issues/1244)) ([beb9040](https://github.com/cashubtc/cashu-ts/commit/beb9040f7bd443476f5d606aa9aa29871f0cdf5e))
* **nutroot:** melt output amount is the quote amount plus its fee reserve ([#1172](https://github.com/cashubtc/cashu-ts/issues/1172)) ([e1026d6](https://github.com/cashubtc/cashu-ts/commit/e1026d6285c2042381a9b756b1426538c4574ffd))
* **nutroot:** name transcript proof inputs by Y ([#1175](https://github.com/cashubtc/cashu-ts/issues/1175)) ([620bf9f](https://github.com/cashubtc/cashu-ts/commit/620bf9f0e1582ce775554bce4b68ca518dd48b6b))
* **nutroot:** the commit leaf (NUT-10 type 0x04) ([#1151](https://github.com/cashubtc/cashu-ts/issues/1151)) ([972a050](https://github.com/cashubtc/cashu-ts/commit/972a050ad88b6388db24bc1ff0a1f467bb7006b9))
* **transport:** optional keepalive probe for NUT-17 sockets ([#1253](https://github.com/cashubtc/cashu-ts/issues/1253)) ([d7752ef](https://github.com/cashubtc/cashu-ts/commit/d7752eff141a2689cfd5760537ab94c113e1b9c6))
* **wallet:** accept an abort signal on wallet operations ([#1245](https://github.com/cashubtc/cashu-ts/issues/1245)) ([91c46cd](https://github.com/cashubtc/cashu-ts/commit/91c46cd6b19d2312a22a9d1f1ac2fa9e0ad12de7))
* **wallet:** add serialize helpers for mint, batch mint and melt previews ([#1159](https://github.com/cashubtc/cashu-ts/issues/1159)) ([aec387b](https://github.com/cashubtc/cashu-ts/commit/aec387b2055d72618a40e2314e05144dac9e21c6))
* **wallet:** scope quote lock keys to the mint identity ([#1202](https://github.com/cashubtc/cashu-ts/issues/1202)) ([3f4e0ee](https://github.com/cashubtc/cashu-ts/commit/3f4e0ee83d171297c28cefe213350fe8ceb01694))


### Bug Fixes

* **auth:** check OIDC endpoint schemes against the discovery document ([#1160](https://github.com/cashubtc/cashu-ts/issues/1160)) ([13d7eb1](https://github.com/cashubtc/cashu-ts/commit/13d7eb131bca1653ea9665248d3f4debee0b3dce))
* **core:** keep a token's witness verbatim when re-encoding ([#1179](https://github.com/cashubtc/cashu-ts/issues/1179)) ([356efa0](https://github.com/cashubtc/cashu-ts/commit/356efa0b23d0e9dcc346357efcaf96211071750e))
* **core:** refuse implicit numeric coercion of Amount ([#1204](https://github.com/cashubtc/cashu-ts/issues/1204)) ([4ce7b16](https://github.com/cashubtc/cashu-ts/commit/4ce7b168c3bd332811d007d342d62101f1c56654))
* **crypto:** write the BLS field orders as literals ([#1231](https://github.com/cashubtc/cashu-ts/issues/1231)) ([cbd4ca1](https://github.com/cashubtc/cashu-ts/commit/cbd4ca11a332a00e011e5ff04da311a89ba0eeb0))
* **events:** skip the batched quote check where the mint does not offer it ([#1213](https://github.com/cashubtc/cashu-ts/issues/1213)) ([afeb975](https://github.com/cashubtc/cashu-ts/commit/afeb97575be444478952217a38deb98e4004607c))
* **mint:** check a bolt11 melt preimage against the invoice payment hash ([#1161](https://github.com/cashubtc/cashu-ts/issues/1161)) ([f9e74b1](https://github.com/cashubtc/cashu-ts/commit/f9e74b116dff7068d49e4d516f51929921336661))
* **model:** accept a structuredClone'd Amount in Amount.from ([#1228](https://github.com/cashubtc/cashu-ts/issues/1228)) ([adfcea7](https://github.com/cashubtc/cashu-ts/commit/adfcea7a2fc7bf996a9dddcf48ebacd3a2b50a78))
* **model:** require boolean true for advertised NUT support ([#1176](https://github.com/cashubtc/cashu-ts/issues/1176)) ([6758dc2](https://github.com/cashubtc/cashu-ts/commit/6758dc266462b8df21d71830931df84a68238343))
* **transport:** drop the DOM CloseEvent type from the WSConnection public surface ([#1249](https://github.com/cashubtc/cashu-ts/issues/1249)) ([af762f7](https://github.com/cashubtc/cashu-ts/commit/af762f7baa8ba2950c9db50f6173a9fda5844541))
* **transport:** export CallerAbortError and UncancellableReadError ([#1212](https://github.com/cashubtc/cashu-ts/issues/1212)) ([a862977](https://github.com/cashubtc/cashu-ts/commit/a86297759d79961cf13f717ee0a53b426d09120a))
* **transport:** fail established subscriptions when the socket closes ([#1251](https://github.com/cashubtc/cashu-ts/issues/1251)) ([064e38e](https://github.com/cashubtc/cashu-ts/commit/064e38e70a045cfc574ad0ee48f39d0c95e7c2dd))
* **transport:** log a failed unsubscribe at info ([#1214](https://github.com/cashubtc/cashu-ts/issues/1214)) ([966042c](https://github.com/cashubtc/cashu-ts/commit/966042ce526db5a9957794ed5054b20f5f65db1f))
* **transport:** quieter retry logging, slower backoff, and NetworkError names the mint ([#1240](https://github.com/cashubtc/cashu-ts/issues/1240)) ([a95d4c5](https://github.com/cashubtc/cashu-ts/commit/a95d4c5bded4af453db9d3cbf0c93f8996956f3f))
* **transport:** time out request attempts after 5 minutes by default ([#1224](https://github.com/cashubtc/cashu-ts/issues/1224)) ([66e8472](https://github.com/cashubtc/cashu-ts/commit/66e847253e164094128cd289e585faa61ecf574f))
* **utils:** apply the keyset unit alphabet to version 01 ids too ([#1162](https://github.com/cashubtc/cashu-ts/issues/1162)) ([f02c4bf](https://github.com/cashubtc/cashu-ts/commit/f02c4bf514631c2b33831061124fa9147121da8e))
* **utils:** refuse text with a lone surrogate in the CBOR and TLV encoders ([#1209](https://github.com/cashubtc/cashu-ts/issues/1209)) ([64883e2](https://github.com/cashubtc/cashu-ts/commit/64883e2a72bf2cb3408efa04fdfcc0f0b928e5e9))
* **utils:** resolve short keyset IDs in getDecodedTokenBinary ([#1153](https://github.com/cashubtc/cashu-ts/issues/1153)) ([168a22c](https://github.com/cashubtc/cashu-ts/commit/168a22ca27211abcbc2d9384e68a0c84f0c20309))
* **wallet:** fill NUT-04 base fields on mint quote subscription updates ([#1203](https://github.com/cashubtc/cashu-ts/issues/1203)) ([00d75eb](https://github.com/cashubtc/cashu-ts/commit/00d75eb1bf487620372038bba2e4036b4f5e3be5))
* **wallet:** log a keyset summary on load instead of the whole cache ([#1238](https://github.com/cashubtc/cashu-ts/issues/1238)) ([bb7d3cd](https://github.com/cashubtc/cashu-ts/commit/bb7d3cd497ad5b0b69c6af1d553dd3b7372126f3))
* **wallet:** normalize melt quote subscription updates like HTTP responses ([#1208](https://github.com/cashubtc/cashu-ts/issues/1208)) ([cdaade4](https://github.com/cashubtc/cashu-ts/commit/cdaade4ef5179847011e00162f77def5eb8dc603))
* **wallet:** refuse keyset id versions this build cannot spend ([#1199](https://github.com/cashubtc/cashu-ts/issues/1199)) ([0e956c6](https://github.com/cashubtc/cashu-ts/commit/0e956c627aebbe391e207c39df2683bd2c11c864))
* **wallet:** refuse NUT-29 batch operations the mint does not advertise ([#1222](https://github.com/cashubtc/cashu-ts/issues/1222)) ([d456ff8](https://github.com/cashubtc/cashu-ts/commit/d456ff8750cef62e52880b7372514a62fb1b9f61))
* **wallet:** refuse pre-v3 locks the mint does not advertise ([#1195](https://github.com/cashubtc/cashu-ts/issues/1195)) ([167b2bb](https://github.com/cashubtc/cashu-ts/commit/167b2bbdb9288a07c90d9c750f0901bb93ec786d))
* **wallet:** reject unspendable proofs for an unlocked payment request ([#1197](https://github.com/cashubtc/cashu-ts/issues/1197)) ([33bbc41](https://github.com/cashubtc/cashu-ts/commit/33bbc41326189930f6af583b192bde5f0f8e3c0a))
* **wallet:** report the websocket mode on subscriptions without pollMs ([#1207](https://github.com/cashubtc/cashu-ts/issues/1207)) ([c2da588](https://github.com/cashubtc/cashu-ts/commit/c2da5887c43da236c4264099fc9386cc856d115b))

## [5.0.0-rc.10](https://github.com/cashubtc/cashu-ts/compare/v5.0.0-rc.9...v5.0.0-rc.10) (2026-09-14)


### ⚠ BREAKING CHANGES

* **wallet:** drop the wire payload from mint previews ([#1150](https://github.com/cashubtc/cashu-ts/issues/1150))

### Features

* **events:** polling fallback behind every NUT-17 subscription ([#1072](https://github.com/cashubtc/cashu-ts/issues/1072)) ([5b28d02](https://github.com/cashubtc/cashu-ts/commit/5b28d02b7d79cf96756e572f23f48703d0c1abb6))
* **nut14:** preimage option for spending HTLC inputs ([#1071](https://github.com/cashubtc/cashu-ts/issues/1071)) ([22b29b9](https://github.com/cashubtc/cashu-ts/commit/22b29b9ad2ec1b79904dc54899e763ee9c4644cc))
* **nutroot:** adapt NIP-07 browser signers to both lock families ([#1005](https://github.com/cashubtc/cashu-ts/issues/1005)) ([799154b](https://github.com/cashubtc/cashu-ts/commit/799154b7071866318c96e36994ce166696e92ce4))
* **nutroot:** nutroot secrets for v3 keysets (NUT-10) ([#950](https://github.com/cashubtc/cashu-ts/issues/950)) ([929efa1](https://github.com/cashubtc/cashu-ts/commit/929efa14deb252c81e5de656662f21e2a34bfa9a))
* **wallet:** accept a custom hash-to-curve for proof state checks ([#1080](https://github.com/cashubtc/cashu-ts/issues/1080)) ([1c8aa36](https://github.com/cashubtc/cashu-ts/commit/1c8aa368fa88785618f1973ad923c794d31ec58d))


### Bug Fixes

* **auth:** bound OIDC reads and delays, refuse redirects and non-S256 PKCE ([#1145](https://github.com/cashubtc/cashu-ts/issues/1145)) ([dd100b7](https://github.com/cashubtc/cashu-ts/commit/dd100b798c3874b941ff214c8adf786e5505fe39))
* **auth:** install OIDC tokens through the session they belong to ([#1137](https://github.com/cashubtc/cashu-ts/issues/1137)) ([2bbc531](https://github.com/cashubtc/cashu-ts/commit/2bbc531dda625162a74dd00d244472c6c4f390d8))
* **core:** reject incomplete DLEQ proofs on encode and decode ([#1135](https://github.com/cashubtc/cashu-ts/issues/1135)) ([01948ce](https://github.com/cashubtc/cashu-ts/commit/01948ce8202d93ab876eb6c82ffa8edbc0e625f6))
* **crypto:** validate helper inputs at the boundary ([#1111](https://github.com/cashubtc/cashu-ts/issues/1111)) ([6619bc5](https://github.com/cashubtc/cashu-ts/commit/6619bc5326dcd6d462171aef37f2efb516a5f1cd))
* **mint:** strip wallet fields from inputs and bind melt responses ([#1118](https://github.com/cashubtc/cashu-ts/issues/1118)) ([4ee810e](https://github.com/cashubtc/cashu-ts/commit/4ee810ec867ed02b9a90edba8bff309580fa65e6))
* **mint:** validate and bound mint response shapes ([#1116](https://github.com/cashubtc/cashu-ts/issues/1116)) ([444e5e7](https://github.com/cashubtc/cashu-ts/commit/444e5e7f2fc837d9204b02f66f10b0bd09c52085))
* **model:** tighten Amount construction and strict wire JSON parsing ([#1114](https://github.com/cashubtc/cashu-ts/issues/1114)) ([3fff012](https://github.com/cashubtc/cashu-ts/commit/3fff012688935845cbc680ff462c7a604411483a))
* **model:** validate persisted outputs and pin the hash-to-curve counter ([#1123](https://github.com/cashubtc/cashu-ts/issues/1123)) ([0196ed4](https://github.com/cashubtc/cashu-ts/commit/0196ed45340703555737a3c28dc041db53a91d82))
* **nut11:** bind SIG_INPUTS signatures to the secret and honour overlapping HTLC refunds ([#1104](https://github.com/cashubtc/cashu-ts/issues/1104)) ([52fc6c2](https://github.com/cashubtc/cashu-ts/commit/52fc6c2628ab42f78e798a134894f0121ebddd96))
* **nut11:** reject malformed P2PK tag values and bound key lists ([#1101](https://github.com/cashubtc/cashu-ts/issues/1101)) ([f088921](https://github.com/cashubtc/cashu-ts/commit/f088921bccbe27fd50605fe66c9a11d27403e34a))
* **nut11:** validate a SIG_ALL signing package before signing it ([#1106](https://github.com/cashubtc/cashu-ts/issues/1106)) ([2cb7b33](https://github.com/cashubtc/cashu-ts/commit/2cb7b33fe54a9ef755daf1146f8b0b5adf863638))
* **nut26:** reject repeated singular TLV tags and untyped policy flags ([#1099](https://github.com/cashubtc/cashu-ts/issues/1099)) ([1fa657e](https://github.com/cashubtc/cashu-ts/commit/1fa657ea0214fe9256b4a91e3964255749042868))
* **nutroot:** tighten v3 spending, requests and melt outputs ([#1092](https://github.com/cashubtc/cashu-ts/issues/1092)) ([f8e7710](https://github.com/cashubtc/cashu-ts/commit/f8e7710a4e6ad00b4c48fb6e91cd24eff6b4a18c))
* throw CTSError from the last four bare Error sites, and lint for it ([#1147](https://github.com/cashubtc/cashu-ts/issues/1147)) ([c8099ae](https://github.com/cashubtc/cashu-ts/commit/c8099aea5e15400149e11a75ee2a20c85c54f5a1))
* **transport:** bound the WebSocket queue and tear down cleanly ([#1121](https://github.com/cashubtc/cashu-ts/issues/1121)) ([42276f4](https://github.com/cashubtc/cashu-ts/commit/42276f458b952ad0e79eca6b8561b3d4a5be3997))
* **transport:** never retry a request carrying a Blind-auth header ([#1090](https://github.com/cashubtc/cashu-ts/issues/1090)) ([4476660](https://github.com/cashubtc/cashu-ts/commit/447666076ab558a5ef84a7aa6edb386debd3ac7c))
* **transport:** scope request logs, merge headers case-insensitively, sanitize log context ([#1125](https://github.com/cashubtc/cashu-ts/issues/1125)) ([1fc0344](https://github.com/cashubtc/cashu-ts/commit/1fc034430561657fc8dbb071b454f85b77bd9d5e))
* **utils:** guard the keysetIds argument of getDecodedToken ([#1084](https://github.com/cashubtc/cashu-ts/issues/1084)) ([ef78a58](https://github.com/cashubtc/cashu-ts/commit/ef78a5859345c8910084d25b34cb971e032936cd))
* **utils:** tighten UTF-8, CBOR and TLV decoding ([#1097](https://github.com/cashubtc/cashu-ts/issues/1097)) ([8b0d9ea](https://github.com/cashubtc/cashu-ts/commit/8b0d9ea995689003fd67bdd46917ac97807800e3))
* **wallet:** bind created quotes to what was asked for ([#1141](https://github.com/cashubtc/cashu-ts/issues/1141)) ([9ef745f](https://github.com/cashubtc/cashu-ts/commit/9ef745fb51e8bb986b7e9f64268acd8c07efb74a))
* **wallet:** enforce payment-request terms and guard counters, previews and cache age ([#1127](https://github.com/cashubtc/cashu-ts/issues/1127)) ([dab2fbe](https://github.com/cashubtc/cashu-ts/commit/dab2fbeb332e2443894fa0bfcd982d94bfdf15f4))
* **wallet:** keep the keychain consistent across refreshes and cache loads ([#1143](https://github.com/cashubtc/cashu-ts/issues/1143)) ([f1458bc](https://github.com/cashubtc/cashu-ts/commit/f1458bc1cbf38baea25ff4dda76fb2b170567ba8))
* **wallet:** normalise quote amounts in WebSocket updates ([#1088](https://github.com/cashubtc/cashu-ts/issues/1088)) ([87f0131](https://github.com/cashubtc/cashu-ts/commit/87f0131ba2ad3417b008fad06d26ff1b30f30ed6))
* **wallet:** require a 64-byte seed at construction ([#1113](https://github.com/cashubtc/cashu-ts/issues/1113)) ([d13d973](https://github.com/cashubtc/cashu-ts/commit/d13d973bcd1ab8177e57ef4872558c12bcac3e02))
* **wallet:** unblind melt change and restore with the keyset the mint signed under ([#1081](https://github.com/cashubtc/cashu-ts/issues/1081)) ([554697a](https://github.com/cashubtc/cashu-ts/commit/554697a9538ed02c651c1d98b16fa34a921a86cb))
* **wallet:** unblind swap and mint outputs with the keyset the mint signed under ([#1095](https://github.com/cashubtc/cashu-ts/issues/1095)) ([aecac16](https://github.com/cashubtc/cashu-ts/commit/aecac16fc531a1d9aaad8b63f4a3aed893fc426d))


### Performance Improvements

* **wallet:** restore only the counters a scan needs ([#964](https://github.com/cashubtc/cashu-ts/issues/964)) ([30bb0a7](https://github.com/cashubtc/cashu-ts/commit/30bb0a74cd3d85da9b55178a0649ec18490a975c))


### Code Refactoring

* **wallet:** drop the wire payload from mint previews ([#1150](https://github.com/cashubtc/cashu-ts/issues/1150)) ([b8e2d80](https://github.com/cashubtc/cashu-ts/commit/b8e2d80f5f0067c87214e56c7c2dfe0d1a273581))

## [5.0.0-rc.9](https://github.com/cashubtc/cashu-ts/compare/v5.0.0-rc.8...v5.0.0-rc.9) (2026-09-04)


### Features

* **nut02:** length-frame the v3 keyset id preimage ([#949](https://github.com/cashubtc/cashu-ts/issues/949)) ([8714d40](https://github.com/cashubtc/cashu-ts/commit/8714d407a81252fd4fcc1dc60a12dd73df81847e))
* **utils:** export strict hex byte codecs ([#1027](https://github.com/cashubtc/cashu-ts/issues/1027)) ([a1e92ca](https://github.com/cashubtc/cashu-ts/commit/a1e92ca36c09cdabc853f86e2b95275ca449fec4))


### Bug Fixes

* **deps:** move noble and scure to 2.4.0 ([#1068](https://github.com/cashubtc/cashu-ts/issues/1068)) ([3be76eb](https://github.com/cashubtc/cashu-ts/commit/3be76eb6600e44a2e85c434e216cd1ded3487270))
* **nut18:** encode payment requests url-safe ([#1029](https://github.com/cashubtc/cashu-ts/issues/1029)) ([ee7966d](https://github.com/cashubtc/cashu-ts/commit/ee7966d2124348e7e4f3c3e397cc94951764cb4f))
* **nut20:** match quote lock keys by x coordinate ([#1044](https://github.com/cashubtc/cashu-ts/issues/1044)) ([0f4d025](https://github.com/cashubtc/cashu-ts/commit/0f4d0253ef23953cb5a2211510538df850f6b5f3))
* **transport:** fail rather than follow redirects on requests with a body ([#1039](https://github.com/cashubtc/cashu-ts/issues/1039)) ([8bc3383](https://github.com/cashubtc/cashu-ts/commit/8bc33833e5235b15686f5664e81edee924be6121))
* **utils:** harden keyset ID handling in the binary token encoder ([#1036](https://github.com/cashubtc/cashu-ts/issues/1036)) ([ab95ce0](https://github.com/cashubtc/cashu-ts/commit/ab95ce0ebb68869079cb110f0ee6305ddf78201a))
* **utils:** index the reviver holder by its actual shape ([#1024](https://github.com/cashubtc/cashu-ts/issues/1024)) ([5c6883f](https://github.com/cashubtc/cashu-ts/commit/5c6883f822b21759ad64bfaa5610464f769483fc))
* **wallet:** omit unselected proofs from serialized swap previews ([#1040](https://github.com/cashubtc/cashu-ts/issues/1040)) ([45c22cc](https://github.com/cashubtc/cashu-ts/commit/45c22cc75d4931cc7399f849f5a13e698fa5cd26))


### Miscellaneous Chores

* **scripts:** use the scoped package name in make-experimental ([#1008](https://github.com/cashubtc/cashu-ts/issues/1008)) ([97d42ea](https://github.com/cashubtc/cashu-ts/commit/97d42eaad53d19885c4bf9442ba12fed3574ad34))

## [5.0.0-rc.8](https://github.com/cashubtc/cashu-ts/compare/v5.0.0-rc.7...v5.0.0-rc.8) (2026-08-27)


### Features

* **model:** expose NUT-06 urls, time and tos_url on MintInfo ([#1003](https://github.com/cashubtc/cashu-ts/issues/1003)) ([832a71c](https://github.com/cashubtc/cashu-ts/commit/832a71c3e5b606f42d46688525e24ffeaab71150))
* **utils:** findCashuPayload to locate tokens and payment requests in text ([#967](https://github.com/cashubtc/cashu-ts/issues/967)) ([d094499](https://github.com/cashubtc/cashu-ts/commit/d09449955036e0630164d9da4fa44e9e744c86ba))
* **wallet:** add LockBuilder and asLocked as forward-compatible names ([#995](https://github.com/cashubtc/cashu-ts/issues/995)) ([4d69fe7](https://github.com/cashubtc/cashu-ts/commit/4d69fe734649a35724d51f84d9d3fc2dbe839801))
* **wallet:** add swap preview serialize helpers and persistence docs ([#972](https://github.com/cashubtc/cashu-ts/issues/972)) ([02f0bfe](https://github.com/cashubtc/cashu-ts/commit/02f0bfe6e3f06b4c0027c4312d9fef1944e26d21))


### Bug Fixes

* **transport:** split request option precedence by option class ([#968](https://github.com/cashubtc/cashu-ts/issues/968)) ([603553d](https://github.com/cashubtc/cashu-ts/commit/603553dd2c4716ae7fb8c16b34de9220e176bda2))
* **utils:** make base64 and CBOR payload decoding consistent across platforms ([#986](https://github.com/cashubtc/cashu-ts/issues/986)) ([59d36b1](https://github.com/cashubtc/cashu-ts/commit/59d36b1d38488881fdc886c98087d8b26a40b0ed))
* **wallet:** keep large proofs in the close-match selection pool ([#1001](https://github.com/cashubtc/cashu-ts/issues/1001)) ([a9ade37](https://github.com/cashubtc/cashu-ts/commit/a9ade37e4e29277358f10d79f2650a895f1f08ac))

## [5.0.0-rc.7](https://github.com/cashubtc/cashu-ts/compare/v5.0.0-rc.6...v5.0.0-rc.7) (2026-08-16)


### Features

* **wallet:** follow keyset rotations and check melt inputs against the snapshot ([#978](https://github.com/cashubtc/cashu-ts/issues/978)) ([e29746e](https://github.com/cashubtc/cashu-ts/commit/e29746e5107846e54c20cb7e447e75c688642d3b))
* **wallet:** size request batches from the mint's advertised cap ([#965](https://github.com/cashubtc/cashu-ts/issues/965)) ([bb890a1](https://github.com/cashubtc/cashu-ts/commit/bb890a1c2301869ccaa60166b9d00cf780ae9db6))


### Bug Fixes

* **wallet:** allow minting paid expired quotes ([#969](https://github.com/cashubtc/cashu-ts/issues/969)) ([8371af3](https://github.com/cashubtc/cashu-ts/commit/8371af3e7087ef46c7b60521efe10d150c37cba3))

## [5.0.0-rc.6](https://github.com/cashubtc/cashu-ts/compare/v5.0.0-rc.5...v5.0.0-rc.6) (2026-08-12)


### Features

* **wallet:** claim manual counter ranges up front with CounterSource.reserveAt ([#923](https://github.com/cashubtc/cashu-ts/issues/923)) ([8bee5dc](https://github.com/cashubtc/cashu-ts/commit/8bee5dcd4928f5605b238df5f49e0f16643e1948))


### Bug Fixes

* **auth:** coerce the device-flow polling interval to a finite value ([#929](https://github.com/cashubtc/cashu-ts/issues/929)) ([d2c3d9f](https://github.com/cashubtc/cashu-ts/commit/d2c3d9f0d4bb54fa0cee200b785a813aca1bd7ef))
* **auth:** detach the OIDC token listener when the provider is replaced ([#939](https://github.com/cashubtc/cashu-ts/issues/939)) ([ae9ea8b](https://github.com/cashubtc/cashu-ts/commit/ae9ea8b2544ce1d07afcccc62af77f4e167f7a1c))
* **auth:** drop a CAT refresh that completes after the session changes ([#927](https://github.com/cashubtc/cashu-ts/issues/927)) ([7443daf](https://github.com/cashubtc/cashu-ts/commit/7443daff7dce35b6408a24b1177c7a7a4a329587))
* **auth:** stop following redirects on token-bearing requests ([#926](https://github.com/cashubtc/cashu-ts/issues/926)) ([ac80863](https://github.com/cashubtc/cashu-ts/commit/ac808637a59e7ddda05b78f7a670d26fbfcf0a50))
* **auth:** validate OIDC provider URLs use an http(s) scheme ([#896](https://github.com/cashubtc/cashu-ts/issues/896)) ([11cf24d](https://github.com/cashubtc/cashu-ts/commit/11cf24dd9613e9e4825d6e7c2cec9b1f4a19c612))
* **crypto:** bound pow2height in createNewMintKeys at runtime ([#938](https://github.com/cashubtc/cashu-ts/issues/938)) ([5bade9a](https://github.com/cashubtc/cashu-ts/commit/5bade9aa1d151c4d876cb5a201be7577b77a0b87))
* **crypto:** bound the deterministic counter to the safe integer range ([#919](https://github.com/cashubtc/cashu-ts/issues/919)) ([54871f6](https://github.com/cashubtc/cashu-ts/commit/54871f6324815b9586e89a8976aa42fb622de2cd))
* **crypto:** count unique signers by x-only pubkey identity ([#904](https://github.com/cashubtc/cashu-ts/issues/904)) ([673468f](https://github.com/cashubtc/cashu-ts/commit/673468f4f849855f28a7251734ece72969b1b189))
* **crypto:** harden HTLC witness parsing edge cases ([#892](https://github.com/cashubtc/cashu-ts/issues/892)) ([52b51ea](https://github.com/cashubtc/cashu-ts/commit/52b51eade42f023891ec48cb3198b1045381659f))
* **crypto:** require a 64-byte seed and slim the seed error context ([#920](https://github.com/cashubtc/cashu-ts/issues/920)) ([640b8fe](https://github.com/cashubtc/cashu-ts/commit/640b8fe03c6be24754ce19805133bebd1151f954))
* **crypto:** tighten NUT-10 secret and tag-integer parsing ([#893](https://github.com/cashubtc/cashu-ts/issues/893)) ([6e1dfaf](https://github.com/cashubtc/cashu-ts/commit/6e1dfaf6d9c937e11c59b5825273aa8bc5b73a9d))
* **crypto:** validate the blind point in the BLS signer ([#931](https://github.com/cashubtc/cashu-ts/issues/931)) ([4b49e08](https://github.com/cashubtc/cashu-ts/commit/4b49e089b912328641004795c2741d548cca337b))
* guard CBOR and keyset map lookups against prototype-chain keys ([#895](https://github.com/cashubtc/cashu-ts/issues/895)) ([3798e44](https://github.com/cashubtc/cashu-ts/commit/3798e44874eb80fb88b8b458f6d40d6490b44ba3))
* **logger:** escape control characters in log messages ([#906](https://github.com/cashubtc/cashu-ts/issues/906)) ([cc89ad3](https://github.com/cashubtc/cashu-ts/commit/cc89ad3c79b34f27c9fce57f4b34f40b8285703e))
* **mintinfo:** bound mint-advertised method and endpoint lists ([#928](https://github.com/cashubtc/cashu-ts/issues/928)) ([2647472](https://github.com/cashubtc/cashu-ts/commit/26474725666ef59b691dde006103e60ffcd22c35))
* **p2bk:** share one ephemeral key across a blinded SIG_ALL batch ([#946](https://github.com/cashubtc/cashu-ts/issues/946)) ([9189f36](https://github.com/cashubtc/cashu-ts/commit/9189f36f7ac0ed0b8ed834a2b38ea2556f78f131))
* tidy response reads and number-token parsing ([#886](https://github.com/cashubtc/cashu-ts/issues/886)) ([24e1593](https://github.com/cashubtc/cashu-ts/commit/24e1593d60827e9b8efe715613cbf62b537e419d))
* **token:** return per-proof amounts, not proofs, from getTokenMetadata ([#941](https://github.com/cashubtc/cashu-ts/issues/941)) ([2f00216](https://github.com/cashubtc/cashu-ts/commit/2f00216ea78dfaee653e37d041b16c1898e783a4))
* **types:** align public API types with what the code returns ([#955](https://github.com/cashubtc/cashu-ts/issues/955)) ([98f8994](https://github.com/cashubtc/cashu-ts/commit/98f8994317aa89b9932bd2805ec2aeceb4a7549e))
* **utils:** align base64 fallback chunk size to a 3-byte boundary ([#905](https://github.com/cashubtc/cashu-ts/issues/905)) ([6107ad7](https://github.com/cashubtc/cashu-ts/commit/6107ad743c80fd601fbb5a8510ee1e6156470af9))
* **utils:** cap JSON nesting depth in JSONInt.parse ([#907](https://github.com/cashubtc/cashu-ts/issues/907)) ([c7b3589](https://github.com/cashubtc/cashu-ts/commit/c7b358927ce5dcef17c2f2de2d953840a309732b))
* **wallet:** check bolt11 quote amounts against the invoice ([#925](https://github.com/cashubtc/cashu-ts/issues/925)) ([503ea70](https://github.com/cashubtc/cashu-ts/commit/503ea7086b6999ab69b47ac314f3451b53d8ba7d))
* **wallet:** harden P2PK spending-condition locktime and tag validation ([#894](https://github.com/cashubtc/cashu-ts/issues/894)) ([6985fa1](https://github.com/cashubtc/cashu-ts/commit/6985fa1a67eabb83dc23fd6317db75722cb26930))
* **wallet:** name the offending index when rejecting duplicate proofs ([#917](https://github.com/cashubtc/cashu-ts/issues/917)) ([308d441](https://github.com/cashubtc/cashu-ts/commit/308d441b9437ec36cac186d6f380dc5873e3e48d))
* **wallet:** reject duplicate proofs before totalling or selecting ([#916](https://github.com/cashubtc/cashu-ts/issues/916)) ([dd34ef9](https://github.com/cashubtc/cashu-ts/commit/dd34ef982cab771ada3753e98fe9475dd270b012))
* **wallet:** reject extraPayload keys reserved by the melt request ([#908](https://github.com/cashubtc/cashu-ts/issues/908)) ([e85314e](https://github.com/cashubtc/cashu-ts/commit/e85314e67c894a748485158755cd6b362219ac0d))
* **ws:** ignore socket events from a replaced connection ([#930](https://github.com/cashubtc/cashu-ts/issues/930)) ([f6c8775](https://github.com/cashubtc/cashu-ts/commit/f6c877580a745d9aeff612267871f5cd9da9070d))


### Performance Improvements

* **wallet:** look up keyset unit by map instead of scanning ids ([#909](https://github.com/cashubtc/cashu-ts/issues/909)) ([ec6fc8b](https://github.com/cashubtc/cashu-ts/commit/ec6fc8b1d13384d81e36f28db6052e6a2aa05b94))

## [5.0.0-rc.5](https://github.com/cashubtc/cashu-ts/compare/v5.0.0-rc.4...v5.0.0-rc.5) (2026-07-23)


### ⚠ BREAKING CHANGES

* nut-18 mint preferences (mp, sm) ([#683](https://github.com/cashubtc/cashu-ts/issues/683))

### Features

* **crypto:** public secp pubkey validation in curve_secp ([#863](https://github.com/cashubtc/cashu-ts/issues/863)) ([f92facd](https://github.com/cashubtc/cashu-ts/commit/f92facd37fe3a02624b533c11b2abd5e165c7ffd))
* **model:** add MintInfo.getMintMeltMethod and document offline rehydration ([#812](https://github.com/cashubtc/cashu-ts/issues/812)) ([bc151c9](https://github.com/cashubtc/cashu-ts/commit/bc151c9913ee35279a8e0560ee249295aa5caa0a))
* **model:** encode and decode NUT-18 payment payloads ([#853](https://github.com/cashubtc/cashu-ts/issues/853)) ([ad68742](https://github.com/cashubtc/cashu-ts/commit/ad68742c28fada9f849610bb5313dce7fb254d87))
* nut-18 mint preferences (mp, sm) ([#683](https://github.com/cashubtc/cashu-ts/issues/683)) ([65cb30e](https://github.com/cashubtc/cashu-ts/commit/65cb30ea0be8398f30c42e317653a441f333ea5c))
* **nut18:** add PaymentRequestBuilder ([#780](https://github.com/cashubtc/cashu-ts/issues/780)) ([49f6034](https://github.com/cashubtc/cashu-ts/commit/49f6034f7596671b5c060a5006be473982e93829))
* **nut18:** pay and validate payment requests end to end ([#787](https://github.com/cashubtc/cashu-ts/issues/787)) ([2c218f4](https://github.com/cashubtc/cashu-ts/commit/2c218f434542b5c105f5c374cbbb76fc5bb57382))
* **utils:** rename normalizeUrl to normalizeMintUrl and make it public ([#834](https://github.com/cashubtc/cashu-ts/issues/834)) ([415cadb](https://github.com/cashubtc/cashu-ts/commit/415cadb6f5a08e62ccd912665a485e3a93884b33))
* **wallet:** add getFeesToInclude fee helper ([#846](https://github.com/cashubtc/cashu-ts/issues/846)) ([7f69e49](https://github.com/cashubtc/cashu-ts/commit/7f69e4940000d2425bd0256c89f9bd330ec46154))
* **wallet:** prefer newest keyset version in getCheapestKeyset ([#835](https://github.com/cashubtc/cashu-ts/issues/835)) ([73a7667](https://github.com/cashubtc/cashu-ts/commit/73a7667f6855f08d07ece54f3806b89f36b0dbd1))
* **wallet:** prefer stale keysets in default proof selection ([#813](https://github.com/cashubtc/cashu-ts/issues/813)) ([9c8688c](https://github.com/cashubtc/cashu-ts/commit/9c8688c3c44248e0a76e2a95e9ef3cdc9282f58d))
* **wallet:** support u64 amounts in proof selection ([#822](https://github.com/cashubtc/cashu-ts/issues/822)) ([42c97e3](https://github.com/cashubtc/cashu-ts/commit/42c97e3cebc74408d74499a11af7a879885828d1))


### Bug Fixes

* **auth:** tidy the OIDC debug logging ([#883](https://github.com/cashubtc/cashu-ts/issues/883)) ([553439c](https://github.com/cashubtc/cashu-ts/commit/553439c9d1e6b4cee23d9423c4fd4f55a6d51659))
* **crypto:** bound untrusted P2PK witness and CBOR decode input ([#874](https://github.com/cashubtc/cashu-ts/issues/874)) ([e8b5c1e](https://github.com/cashubtc/cashu-ts/commit/e8b5c1e826411f20b39a917f3708112af821c88c))
* **crypto:** harden P2PK witness edge cases ([#877](https://github.com/cashubtc/cashu-ts/issues/877)) ([13d69fa](https://github.com/cashubtc/cashu-ts/commit/13d69fa97802d3d05f3330c5a7e8aa1c6d1cd67d))
* **model:** bound Amount.from to the u64 range ([#830](https://github.com/cashubtc/cashu-ts/issues/830)) ([d9162e7](https://github.com/cashubtc/cashu-ts/commit/d9162e79d9589898103bf278279165634162f67c))
* **model:** cap Amount at the u64 range ([#832](https://github.com/cashubtc/cashu-ts/issues/832)) ([1c959da](https://github.com/cashubtc/cashu-ts/commit/1c959da1b20a8e389e730e1070646f661da93775))
* **model:** preserve Amount instances through MintInfo snapshot ([#826](https://github.com/cashubtc/cashu-ts/issues/826)) ([ff12b31](https://github.com/cashubtc/cashu-ts/commit/ff12b31931f15e63549e3b0f1b58c0aaece35a35))
* **utils:** bound splitAmount output count ([#859](https://github.com/cashubtc/cashu-ts/issues/859)) ([8c7549b](https://github.com/cashubtc/cashu-ts/commit/8c7549bbda9124df85470f831d8918f6d0fe66ce))
* **utils:** return false from isValidHex for non-string input ([#843](https://github.com/cashubtc/cashu-ts/issues/843)) ([605b506](https://github.com/cashubtc/cashu-ts/commit/605b506bb8c770c413e29c79ac1f8c251417e47b))
* **wallet:** bound fee convergence loop ([#854](https://github.com/cashubtc/cashu-ts/issues/854)) ([308b3cd](https://github.com/cashubtc/cashu-ts/commit/308b3cd8ca310c0d954d30b57ebc3b179ae39023))
* **wallet:** bound keyset denomination count at ingest ([#864](https://github.com/cashubtc/cashu-ts/issues/864)) ([697211a](https://github.com/cashubtc/cashu-ts/commit/697211a926bdbeab939cc27b1e23a9923d46ea7c))
* **wallet:** classify odd-length hex keyset ids as legacy ([#839](https://github.com/cashubtc/cashu-ts/issues/839)) ([5f14fd4](https://github.com/cashubtc/cashu-ts/commit/5f14fd41a3f0b63f2d6744976a01ee55201ba7cf))
* **wallet:** compute keyset fees with integer arithmetic ([#869](https://github.com/cashubtc/cashu-ts/issues/869)) ([8ad6129](https://github.com/cashubtc/cashu-ts/commit/8ad6129c5f48142df0808711b28797573ec25432))
* **wallet:** more debug log tidy-up ([#881](https://github.com/cashubtc/cashu-ts/issues/881)) ([72bae37](https://github.com/cashubtc/cashu-ts/commit/72bae3709bbd573836fb5df588a0132f40f44d38))
* **wallet:** reject a missing pubkey in locked mint quotes ([#856](https://github.com/cashubtc/cashu-ts/issues/856)) ([40b24ab](https://github.com/cashubtc/cashu-ts/commit/40b24aba7144081ea6176a1e2dd2a35b6f187031))
* **wallet:** return -1 from Keyset.version for unparseable ids ([#837](https://github.com/cashubtc/cashu-ts/issues/837)) ([832b467](https://github.com/cashubtc/cashu-ts/commit/832b467848d3d4c7e89b89b70a8a07a7e8bd7c3a))
* **wallet:** throw from sendOffline when no offline selection matches ([#871](https://github.com/cashubtc/cashu-ts/issues/871)) ([966beaf](https://github.com/cashubtc/cashu-ts/commit/966beaf16ef4cefdcc6f453a9eaa0135241e0078))
* **wallet:** tidy diagnostic log output ([#879](https://github.com/cashubtc/cashu-ts/issues/879)) ([a9089bd](https://github.com/cashubtc/cashu-ts/commit/a9089bdb3d9bad61d48877014f59b2bbf2bb9573))
* **wallet:** validate pubkey in locked mint quote responses ([#851](https://github.com/cashubtc/cashu-ts/issues/851)) ([74435fe](https://github.com/cashubtc/cashu-ts/commit/74435fe91dae1bda73e651ce0ea8b30ffcc783aa))
* **wallet:** validate the lock pubkey in mint quote methods ([#861](https://github.com/cashubtc/cashu-ts/issues/861)) ([f5148fd](https://github.com/cashubtc/cashu-ts/commit/f5148fd27f5c600155b62d7dec905c77bff5c274))
* **wallet:** verify the lock pubkey on generic mint quotes ([#875](https://github.com/cashubtc/cashu-ts/issues/875)) ([b749d82](https://github.com/cashubtc/cashu-ts/commit/b749d828856609f8487e3785f766ae43df5d7c79))
* **wallet:** widen exact-match trim bound for selection-level fee rounding ([#814](https://github.com/cashubtc/cashu-ts/issues/814)) ([78e1180](https://github.com/cashubtc/cashu-ts/commit/78e1180ffbbf44c45d25aefccd238b222f02ec6d))

## [5.0.0-rc.4](https://github.com/cashubtc/cashu-ts/compare/v5.0.0-rc.3...v5.0.0-rc.4) (2026-07-17)


### ⚠ BREAKING CHANGES

* **wallet:** pooled batch restore with config object and spent filtering ([#795](https://github.com/cashubtc/cashu-ts/issues/795))
* **p2pk:** require compressed, on-curve pubkeys ([#781](https://github.com/cashubtc/cashu-ts/issues/781))

### Features

* **wallet:** pooled batch restore with config object and spent filtering ([#795](https://github.com/cashubtc/cashu-ts/issues/795)) ([0bc004b](https://github.com/cashubtc/cashu-ts/commit/0bc004bcfad309a3562beb4334588d0c4276f5bd))
* **wallet:** restore every keyset in one call with restoreAll ([#797](https://github.com/cashubtc/cashu-ts/issues/797)) ([b319326](https://github.com/cashubtc/cashu-ts/commit/b3193262b7f2ab1d5e171485ae41a8e15eec0d95))


### Bug Fixes

* **crypto:** validate counter range in BIP-32 secret derivation ([#806](https://github.com/cashubtc/cashu-ts/issues/806)) ([e61c064](https://github.com/cashubtc/cashu-ts/commit/e61c0648fec9c62dc1b999ad18ff813b7fea3887))
* **transport:** retry idempotent requests once on network errors ([#799](https://github.com/cashubtc/cashu-ts/issues/799)) ([7a824fe](https://github.com/cashubtc/cashu-ts/commit/7a824fef7383ca829d51b7fc391966d5321e26ee))
* **transport:** stop pool claims after a failure ([#798](https://github.com/cashubtc/cashu-ts/issues/798)) ([5aea97b](https://github.com/cashubtc/cashu-ts/commit/5aea97baa4b1eea779110d474142b77c322d8371))
* **wallet:** widen config type on bolt12/onchain mint helpers ([#783](https://github.com/cashubtc/cashu-ts/issues/783)) ([7775b0f](https://github.com/cashubtc/cashu-ts/commit/7775b0f6746c1fc2c8a8158abea64247324a5e80))


### Performance Improvements

* **crypto:** cache the keyset parent node in the BIP-32 deriver ([#796](https://github.com/cashubtc/cashu-ts/issues/796)) ([965ec73](https://github.com/cashubtc/cashu-ts/commit/965ec73088ace636aa4fefba599b3d62ae0f932b))
* **wallet:** run state-check batches through a bounded request pool ([#789](https://github.com/cashubtc/cashu-ts/issues/789)) ([0a4725f](https://github.com/cashubtc/cashu-ts/commit/0a4725f2fba74c41d44e66afe984f60e446296e1))


### Miscellaneous Chores

* **docker:** update CDK_IMAGE_RC to cashubtc/mintd:0.17.3-rc.0 ([#775](https://github.com/cashubtc/cashu-ts/issues/775)) ([70a05b5](https://github.com/cashubtc/cashu-ts/commit/70a05b5dff15f8d16ff7c4a4513b818bb57bd0a5))


### Code Refactoring

* **p2pk:** require compressed, on-curve pubkeys ([#781](https://github.com/cashubtc/cashu-ts/issues/781)) ([98a4149](https://github.com/cashubtc/cashu-ts/commit/98a41492282bf402a250a06ec29a3d84370791cf))

## [5.0.0-rc.3](https://github.com/cashubtc/cashu-ts/compare/v5.0.0-rc.2...v5.0.0-rc.3) (2026-07-08)


### ⚠ BREAKING CHANGES

* **crypto:** align NUT-29 batch quote signatures with amended spec ([#675](https://github.com/cashubtc/cashu-ts/issues/675))
* **nut04/05:** quote accounting and custom payment method base structs ([#698](https://github.com/cashubtc/cashu-ts/issues/698))

### Features

* **crypto:** deterministic P2PK & NUT-20 quote-lock key derivation ([#697](https://github.com/cashubtc/cashu-ts/issues/697)) ([042e56c](https://github.com/cashubtc/cashu-ts/commit/042e56ccb6275296a6c60bcc0b6403239ef5ae77))
* **nut04/05:** quote accounting and custom payment method base structs ([#698](https://github.com/cashubtc/cashu-ts/issues/698)) ([0e373f9](https://github.com/cashubtc/cashu-ts/commit/0e373f99fc277072b4f7c2ecb7d2ba7d15c247e1))
* **nut29:** add batch quote checks ([#768](https://github.com/cashubtc/cashu-ts/issues/768)) ([854d91f](https://github.com/cashubtc/cashu-ts/commit/854d91f22a401a3d0ccf2bc2690f621bb0de583e))


### Bug Fixes

* **crypto:** align NUT-29 batch quote signatures with amended spec ([#675](https://github.com/cashubtc/cashu-ts/issues/675)) ([f3a3841](https://github.com/cashubtc/cashu-ts/commit/f3a38411920f9a75d1c37a7d55bbf08e94d19704))
* **p2bk:** align HTLC key slots with the [data, ...pubkeys, ...refund] order (NUT-28) ([#763](https://github.com/cashubtc/cashu-ts/issues/763)) ([bb0b766](https://github.com/cashubtc/cashu-ts/commit/bb0b76684f350a9433a0120cd35330ac4b7bd28c))
* **p2pk:** cap NUT-28 locking slots at 11 (P2PK 11 keys, HTLC 10) ([#753](https://github.com/cashubtc/cashu-ts/issues/753)) ([80a55b9](https://github.com/cashubtc/cashu-ts/commit/80a55b9627a6cb180f72f5b3e1a03b4f098923cc))
* **scripts:** probe docker tags with and without v prefix ([#726](https://github.com/cashubtc/cashu-ts/issues/726)) ([8667aca](https://github.com/cashubtc/cashu-ts/commit/8667acaa412ffb8695b964a764bf0c0cb4cd8fb4))
* **utils:** throw CTSError for malformed token templates ([#742](https://github.com/cashubtc/cashu-ts/issues/742)) ([c60cd35](https://github.com/cashubtc/cashu-ts/commit/c60cd3578c8096a6d9e4cc6a76a99bfa7d07a359))


### Miscellaneous Chores

* **deps:** bump actions/setup-node from 4 to 6 in /.github/actions/integration-against-mint in the github-actions group ([#729](https://github.com/cashubtc/cashu-ts/issues/729)) ([b94af5f](https://github.com/cashubtc/cashu-ts/commit/b94af5fe3fe2757ab41b6c18649d6c71c1df7d4a))

## [5.0.0-rc.2](https://github.com/cashubtc/cashu-ts/compare/v5.0.0-rc.1...v5.0.0-rc.2) (2026-07-01)


### ⚠ BREAKING CHANGES

* **p2pk:** model P2PK/HTLC locks as kind+data spending conditions ([#712](https://github.com/cashubtc/cashu-ts/issues/712))

### Features

* add NUT-27 Nostr mint backup helpers ([#709](https://github.com/cashubtc/cashu-ts/issues/709)) ([1332fcb](https://github.com/cashubtc/cashu-ts/commit/1332fcbc5507d0ce1abe9849b835d3e21dc547fb))
* **mint-info:** derive default method_name per NUT-04/05 ([#707](https://github.com/cashubtc/cashu-ts/issues/707)) ([7494881](https://github.com/cashubtc/cashu-ts/commit/749488151a2efcc09671ba145349d8b0683f2cef))
* **payment-request:** add PaymentRequest.toP2PKOptions() ([#700](https://github.com/cashubtc/cashu-ts/issues/700)) ([13e8aa1](https://github.com/cashubtc/cashu-ts/commit/13e8aa14142b6c137ac4dded789819b38ba1e4b4))
* **wallet:** gate proof creation to active prefixed keysets ([#691](https://github.com/cashubtc/cashu-ts/issues/691)) ([3af343e](https://github.com/cashubtc/cashu-ts/commit/3af343e62c1a83a9a1c09e60862eaa705cea1e36))


### Bug Fixes

* **dleq:** use rejection sampling for deterministic DLEQ nonce ([#696](https://github.com/cashubtc/cashu-ts/issues/696)) ([e54c7d1](https://github.com/cashubtc/cashu-ts/commit/e54c7d1426b804ce4bd78a551b16aeb3f8ea54c3))
* **htlc:** return false for a malformed preimage instead of throwing ([#713](https://github.com/cashubtc/cashu-ts/issues/713)) ([1d1fe5b](https://github.com/cashubtc/cashu-ts/commit/1d1fe5b432f53041bb8aa3813b29564eeace0a83))
* **htlc:** support hashlock-only (pubkey-less) HTLC locks ([#710](https://github.com/cashubtc/cashu-ts/issues/710)) ([9546f23](https://github.com/cashubtc/cashu-ts/commit/9546f23dc2cc47942dedc08577388b10fafb3bf4))
* **nut-17:** replace Math.random() subId with CSPRNG-backed UUID v7 ([#685](https://github.com/cashubtc/cashu-ts/issues/685)) ([92e87ba](https://github.com/cashubtc/cashu-ts/commit/92e87ba016ea5ab6f4755e258dbba3b7cb90819d))
* **payment-request:** forward and harden nut10 on creqB decode ([#703](https://github.com/cashubtc/cashu-ts/issues/703)) ([fb64615](https://github.com/cashubtc/cashu-ts/commit/fb64615f007cd1dc557a4704c115997d13bcd23c))
* **wallet:** allow melt on inactive keyset when no change is created ([#705](https://github.com/cashubtc/cashu-ts/issues/705)) ([15f9ff1](https://github.com/cashubtc/cashu-ts/commit/15f9ff1ce9557092303f62c1ef55563464d20741))


### Code Refactoring

* **p2pk:** model P2PK/HTLC locks as kind+data spending conditions ([#712](https://github.com/cashubtc/cashu-ts/issues/712)) ([76b090c](https://github.com/cashubtc/cashu-ts/commit/76b090cffdf541aff15d9f5580f4cc9e85bb0b34))

## [5.0.0-rc.1](https://github.com/cashubtc/cashu-ts/compare/v4.5.0...v5.0.0-rc.1) (2026-05-23)


### ⚠ BREAKING CHANGES

* remove v4-deprecated APIs ([#676](https://github.com/cashubtc/cashu-ts/issues/676))
* **crypto:** BLS12-381 v3 keysets ([#661](https://github.com/cashubtc/cashu-ts/issues/661))

### Features

* add scoped request fetch hooks ([#677](https://github.com/cashubtc/cashu-ts/issues/677)) ([0216b78](https://github.com/cashubtc/cashu-ts/commit/0216b78d1f1df8bc40651ba3d2c1d965eff83197))
* **crypto:** BLS12-381 v3 keysets ([#661](https://github.com/cashubtc/cashu-ts/issues/661)) ([a80dbf4](https://github.com/cashubtc/cashu-ts/commit/a80dbf4d36ba4e1101a41180b46de0d59cd526fc))
* **mintinfo:** add supportedMethods(op) to list usable mint/melt methods ([#673](https://github.com/cashubtc/cashu-ts/issues/673)) ([9be2d56](https://github.com/cashubtc/cashu-ts/commit/9be2d56346ec2b747655c4db65006be79c8f9861))
* **nut06:** add method_name to mint/melt method settings (NUT-04/05) ([#672](https://github.com/cashubtc/cashu-ts/issues/672)) ([28e3a20](https://github.com/cashubtc/cashu-ts/commit/28e3a208020cb1dd61512ced33e815ff61d488f1))


### Code Refactoring

* **crypto:** split curve primitives ([#667](https://github.com/cashubtc/cashu-ts/issues/667)) ([35da507](https://github.com/cashubtc/cashu-ts/commit/35da507bb4e3e33ee12a0801c917478c5015a48d))
* remove v4-deprecated APIs ([#676](https://github.com/cashubtc/cashu-ts/issues/676)) ([994675a](https://github.com/cashubtc/cashu-ts/commit/994675aa13ea382300923a5e18277dc709e19699))

## [4.5.0](https://github.com/cashubtc/cashu-ts/compare/v4.4.0...v4.5.0) (2026-05-21)


### Features

* add onchain mint/melt support ([#633](https://github.com/cashubtc/cashu-ts/issues/633)) ([d95f923](https://github.com/cashubtc/cashu-ts/commit/d95f92308f96c8ac1d32160e242e83b89f29cb3b))

## [4.4.0](https://github.com/cashubtc/cashu-ts/compare/v4.3.0...v4.4.0) (2026-05-16)


### Features

* allow ProofLike in WalletEvent proof state updates ([#660](https://github.com/cashubtc/cashu-ts/issues/660)) ([6c3589c](https://github.com/cashubtc/cashu-ts/commit/6c3589c9d316e57fc44d4b7b6cfabd15cc22ba88))
* **model:** add AmountWithUnit value object ([#662](https://github.com/cashubtc/cashu-ts/issues/662)) ([3cd03d7](https://github.com/cashubtc/cashu-ts/commit/3cd03d7d98ba8b42e22f48bc92ceb35c388704b5))

## [4.3.0](https://github.com/cashubtc/cashu-ts/compare/v4.2.1...v4.3.0) (2026-05-12)


### Features

* **errors:** add CTSError base class ([#657](https://github.com/cashubtc/cashu-ts/issues/657)) ([a42527e](https://github.com/cashubtc/cashu-ts/commit/a42527e65766531ee4b96990c033c45cfa27b11a))
* **nut12:** deterministic DLEQ nonce derivation ([#638](https://github.com/cashubtc/cashu-ts/issues/638)) ([441b3cf](https://github.com/cashubtc/cashu-ts/commit/441b3cf851c988c8d898061454ffe98d98b9a296))
* **types:** align nullable wire fields with spec (T | null) ([#655](https://github.com/cashubtc/cashu-ts/issues/655)) ([16f533b](https://github.com/cashubtc/cashu-ts/commit/16f533b09b63bfab324501d8704a8e3396724d0c))
* **wallet:** add maxSpendableAfterFees primitive ([#654](https://github.com/cashubtc/cashu-ts/issues/654)) ([f9d3205](https://github.com/cashubtc/cashu-ts/commit/f9d3205c61ddca3ba17848df042af8bb609789d4))
* **wallet:** improve async melt change handling ([#659](https://github.com/cashubtc/cashu-ts/issues/659)) ([0119bde](https://github.com/cashubtc/cashu-ts/commit/0119bde2eea1d71482291c1f426c7d8469b459e4))


### Bug Fixes

* **mint:** coerce omitted payment_preimage and witness to null ([#653](https://github.com/cashubtc/cashu-ts/issues/653)) ([0f0dc04](https://github.com/cashubtc/cashu-ts/commit/0f0dc04f14698406cbb11f5619ad0d04c36d3413))
* **mint:** treat null amount on BOLT12 mint quote as no-amount ([#649](https://github.com/cashubtc/cashu-ts/issues/649)) ([067b38d](https://github.com/cashubtc/cashu-ts/commit/067b38d530d2a43f62b1c2b8ea7308976d6a0c6e))
* **wallet:** treat expiry: 0 as no-expiry in validateMintQuote ([#648](https://github.com/cashubtc/cashu-ts/issues/648)) ([e35c053](https://github.com/cashubtc/cashu-ts/commit/e35c05350dee1ca551e76daeb5d466317a5ca860))
* **wallet:** verify DLEQ on received proofs even without requireDleq (NUT-12) ([#656](https://github.com/cashubtc/cashu-ts/issues/656)) ([dc04293](https://github.com/cashubtc/cashu-ts/commit/dc042934fb90b2360a5c21dea1a620756a44efc3))

## [4.2.1](https://github.com/cashubtc/cashu-ts/compare/v4.2.0...v4.2.1) (2026-05-06)


### Bug Fixes

* **batch minting:** type BatchMintRequest.quote_amounts was incorrect - now Amount[] ([#646](https://github.com/cashubtc/cashu-ts/issues/646)) ([c8a181c](https://github.com/cashubtc/cashu-ts/commit/c8a181ca67607a7d7906ff4a3072f561c82e9daa))

## [4.2.0](https://github.com/cashubtc/cashu-ts/compare/v4.1.0...v4.2.0) (2026-05-05)


### Features

* replace sanitizeUrl with normalizeUrl for mint URL validation ([#632](https://github.com/cashubtc/cashu-ts/issues/632)) ([4f02d8b](https://github.com/cashubtc/cashu-ts/commit/4f02d8b06ed736f760250d6d769ad1d713e496a0))


### Bug Fixes

* gate User-Agent override outside browser-like runtimes ([cfbb09f](https://github.com/cashubtc/cashu-ts/commit/cfbb09fe82adc4d0ef34f9f5307269d4d3cb321e))
* harden mint URL normalization ([#637](https://github.com/cashubtc/cashu-ts/issues/637)) ([c72caa5](https://github.com/cashubtc/cashu-ts/commit/c72caa54d4d3dfab060b856dbc24acbee6a26730))
* only set User-Agent override in non-browserlike runtimes ([#640](https://github.com/cashubtc/cashu-ts/issues/640)) ([cfbb09f](https://github.com/cashubtc/cashu-ts/commit/cfbb09fe82adc4d0ef34f9f5307269d4d3cb321e))

## [4.1.0](https://github.com/cashubtc/cashu-ts/compare/v4.0.0...v4.1.0) (2026-04-16)


### Features

* add createEphemeralCounterSource function ([#630](https://github.com/cashubtc/cashu-ts/issues/630)) ([12fe7b1](https://github.com/cashubtc/cashu-ts/commit/12fe7b10928a2c3a4dd6a6ce66a1fa0a65a7b297))
* widen selectProofsToSend and groupProofsByState to accept ProofLike[] ([#631](https://github.com/cashubtc/cashu-ts/issues/631)) ([87b4be4](https://github.com/cashubtc/cashu-ts/commit/87b4be46a5d1f90c788f58b7b458c08d33eed8f4))


### Bug Fixes

* typedocs were not running on release-please. Now just v4. releases without hyphen ([#626](https://github.com/cashubtc/cashu-ts/issues/626)) ([a3cbb49](https://github.com/cashubtc/cashu-ts/commit/a3cbb49251681e82419cbc98d7db5031422db485))

## [4.0.0](https://github.com/cashubtc/cashu-ts/compare/v3.6.1...v4.0.0) (2026-04-14)


### ⚠ BREAKING CHANGES

* **utils:** restrict internal functions from public API surface ([#570](https://github.com/cashubtc/cashu-ts/issues/570))
* remove handleTokens from public API ([#569](https://github.com/cashubtc/cashu-ts/issues/569))
* **p2pk:** add normalizeP2PKOptions ([#564](https://github.com/cashubtc/cashu-ts/issues/564))
* remove v3 token encoding; accept raw proofs in receive flows ([#558](https://github.com/cashubtc/cashu-ts/issues/558))
* generic mint/melt methods for custom payment types ([#544](https://github.com/cashubtc/cashu-ts/issues/544))
* multi-unit KeyChain, cache API cleanup, deprecation removal ([#540](https://github.com/cashubtc/cashu-ts/issues/540))
* Add bigint support to CBOR for creqA payment requests ([#538](https://github.com/cashubtc/cashu-ts/issues/538))
* Proof.amount → bigint, strip crypto primitives, consolidate melt ([#537](https://github.com/cashubtc/cashu-ts/issues/537))
* tighten mint/melt API; remove MeltBlanks and prefer_async ([#534](https://github.com/cashubtc/cashu-ts/issues/534))
* migrate amount-bearing APIs to use Amount VO ([#533](https://github.com/cashubtc/cashu-ts/issues/533))
* remove support for CJS build ([#524](https://github.com/cashubtc/cashu-ts/issues/524))

### Features

* Add bigint support to CBOR for creqA payment requests ([#538](https://github.com/cashubtc/cashu-ts/issues/538)) ([7a54a91](https://github.com/cashubtc/cashu-ts/commit/7a54a91cf550d34b3a005a86db948d0235a4b08e))
* add JSONInt to public api. Update migration docs ([#593](https://github.com/cashubtc/cashu-ts/issues/593)) ([464ec82](https://github.com/cashubtc/cashu-ts/commit/464ec82635d7e64fb5ea70b81ccdce754d7ef13c))
* add requireSigDleq option to Wallet for DLEQ enforcement on signatures ([#622](https://github.com/cashubtc/cashu-ts/issues/622)) ([df5cec6](https://github.com/cashubtc/cashu-ts/commit/df5cec629be71743e20033e7fdeaffdc4b76d29a))
* allow consumers to override anti-fingerprinting headers ([#580](https://github.com/cashubtc/cashu-ts/issues/580)) ([31268a1](https://github.com/cashubtc/cashu-ts/commit/31268a15e60bb81bfd64ab3a5ff68812ab5d3302))
* bigint roundtrip for v3/v4 tokens, wire in the enhanced CBOR ([#539](https://github.com/cashubtc/cashu-ts/issues/539)) ([88bffc0](https://github.com/cashubtc/cashu-ts/commit/88bffc01a3d929cef9e86c0bc72532a6c64ddc40))
* **errors:** add RateLimitError and parseRetryAfter for explicit 429 ([#594](https://github.com/cashubtc/cashu-ts/issues/594)) ([74e0efc](https://github.com/cashubtc/cashu-ts/commit/74e0efc828b410a3105429811c171c681bba7669))
* extend Amount utils, update migration docs ([#584](https://github.com/cashubtc/cashu-ts/issues/584)) ([4d4529c](https://github.com/cashubtc/cashu-ts/commit/4d4529c2a6e75b3a005891453d3fe13fa8f2fdd2))
* generic mint/melt methods for custom payment types ([#544](https://github.com/cashubtc/cashu-ts/issues/544)) ([6c9121b](https://github.com/cashubtc/cashu-ts/commit/6c9121b3c77803618d3b15a2ab51ff58c91c7bb2))
* migrate amount-bearing APIs to use Amount VO ([#533](https://github.com/cashubtc/cashu-ts/issues/533)) ([ae5d41d](https://github.com/cashubtc/cashu-ts/commit/ae5d41d00ccd309c3fa29a23230354ca8c789c30))
* multi-unit KeyChain, cache API cleanup, deprecation removal ([#540](https://github.com/cashubtc/cashu-ts/issues/540)) ([2ac031d](https://github.com/cashubtc/cashu-ts/commit/2ac031d449321bb79915e639b4806de3a7399c6a))
* **nut29:** wire NUT-06 max_batch_size into prepareBatchMint enforcement ([#607](https://github.com/cashubtc/cashu-ts/issues/607)) ([d88f1a9](https://github.com/cashubtc/cashu-ts/commit/d88f1a9df9e361b057bc52f658e53cca73d2273a))
* Proof.amount → bigint, strip crypto primitives, consolidate melt ([#537](https://github.com/cashubtc/cashu-ts/issues/537)) ([c426323](https://github.com/cashubtc/cashu-ts/commit/c42632321bc9f3e252ba568908f45d9475574370))
* remove v3 token encoding; accept raw proofs in receive flows ([#558](https://github.com/cashubtc/cashu-ts/issues/558)) ([abd1efc](https://github.com/cashubtc/cashu-ts/commit/abd1efc9d62024925238df3f86830487080d0681))
* ResponseMeta callback and per-mint rate-limit header exposure ([#596](https://github.com/cashubtc/cashu-ts/issues/596)) ([42db5c7](https://github.com/cashubtc/cashu-ts/commit/42db5c7b7660935ff2a5d0e13a61da7312d9f34b))
* Support NUT-29 Batch Minting ([#478](https://github.com/cashubtc/cashu-ts/issues/478)) ([de895da](https://github.com/cashubtc/cashu-ts/commit/de895da73a6e2cdb0f84e0dfeb0847aa5dbadefe))
* tighten mint/melt API; remove MeltBlanks and prefer_async ([#534](https://github.com/cashubtc/cashu-ts/issues/534)) ([8ef99c9](https://github.com/cashubtc/cashu-ts/commit/8ef99c90fff8337ff063a9c02218e51997e5c348))
* **utils:** add serializeProofs/deserializeProofs, make getEncodedTokenV4 internal ([2c92842](https://github.com/cashubtc/cashu-ts/commit/2c92842a96e30d6bd850c60d71f3062d015668cf))


### Bug Fixes

* align maxPerMint with desiredPoolSize in createAuthWallet. ([#602](https://github.com/cashubtc/cashu-ts/issues/602)) ([8b32c97](https://github.com/cashubtc/cashu-ts/commit/8b32c97a1dbc1d749f54f954d2feef997932605d))
* harden fetch RequestInit against client fingerprinting ([#545](https://github.com/cashubtc/cashu-ts/issues/545)) ([2af85d1](https://github.com/cashubtc/cashu-ts/commit/2af85d10fd34c82c84fb7219e7244c723519db0f))
* normalize and dedup p2pk pubkeys / refund keys at edges (was just in P2PKBuilder) ([#546](https://github.com/cashubtc/cashu-ts/issues/546)) ([99964a7](https://github.com/cashubtc/cashu-ts/commit/99964a742f875ac4b04e81764af6edc09ce400d6))
* **p2pk:** add sigflag validation ([#563](https://github.com/cashubtc/cashu-ts/issues/563)) ([b8ad4a9](https://github.com/cashubtc/cashu-ts/commit/b8ad4a9897df7959ff33aa652c728a34c7ddc435))
* point docs breadcrumbs to site root ([#614](https://github.com/cashubtc/cashu-ts/issues/614)) ([16fe8d9](https://github.com/cashubtc/cashu-ts/commit/16fe8d9dc64ed767f1ec8df010feceea701d8a38))
* prevent getEncodedToken from mutating input token proofs ([#536](https://github.com/cashubtc/cashu-ts/issues/536)) ([dc90078](https://github.com/cashubtc/cashu-ts/commit/dc9007829e6f0fc31dcb0c39d0bb212f512aa5e1)), closes [#535](https://github.com/cashubtc/cashu-ts/issues/535)
* reject zero blinding factor in NUT-13 derivation and blindMessage ([#572](https://github.com/cashubtc/cashu-ts/issues/572)) ([8ad5064](https://github.com/cashubtc/cashu-ts/commit/8ad5064ce91e39140bf4d400081a5da82e84a1d5))
* remove Pragma and Cache-Control headers. These are not supported in CDK cors preflight ([#566](https://github.com/cashubtc/cashu-ts/issues/566)) ([f431bbf](https://github.com/cashubtc/cashu-ts/commit/f431bbfaddb2e7f545128377842e41ab03f152f1))
* retain p2bk_e in offline send ([#616](https://github.com/cashubtc/cashu-ts/issues/616)) ([8cdcf0d](https://github.com/cashubtc/cashu-ts/commit/8cdcf0dbbe7dc8505fd7fdfebc94255cf8bb5319))
* switch to GH releases for renovate ([#585](https://github.com/cashubtc/cashu-ts/issues/585)) ([1749279](https://github.com/cashubtc/cashu-ts/commit/174927906825f66d9f465307810a5181e2bdca4e))
* update release-please-action to v4.4.0 for Node.js 24 support ([#583](https://github.com/cashubtc/cashu-ts/issues/583)) ([f45d657](https://github.com/cashubtc/cashu-ts/commit/f45d657037d79126c80a0c377268480cc197bad3))
* use constant time byte check for verifyDLEQProof ([#574](https://github.com/cashubtc/cashu-ts/issues/574)) ([494c969](https://github.com/cashubtc/cashu-ts/commit/494c969a121a2d220ad1b2be351eb397a6a0abc0))
* verify DLEQ proofs and amounts on mint BlindSignature responses (NUT-12) ([#567](https://github.com/cashubtc/cashu-ts/issues/567)) ([0cc9da9](https://github.com/cashubtc/cashu-ts/commit/0cc9da9dce63ad02b9f71e1647d1e9ab081e9707))
* **wallet:** remove witness from plain secret (not nut-10) proofs in normalization ([#579](https://github.com/cashubtc/cashu-ts/issues/579)) ([7d61d7e](https://github.com/cashubtc/cashu-ts/commit/7d61d7e33f8d3355063c86c272cea22fafa667be))


### Miscellaneous Chores

* remove support for CJS build ([#524](https://github.com/cashubtc/cashu-ts/issues/524)) ([b0e417e](https://github.com/cashubtc/cashu-ts/commit/b0e417edbd9cf0e8d358ed2c67525b37d78cdc7c))
* **utils:** restrict internal functions from public API surface ([#570](https://github.com/cashubtc/cashu-ts/issues/570)) ([dff7005](https://github.com/cashubtc/cashu-ts/commit/dff7005b2eb83f0124f4fe1ce02fdc73388fb2ef))


### Code Refactoring

* **p2pk:** add normalizeP2PKOptions ([#564](https://github.com/cashubtc/cashu-ts/issues/564)) ([04c4d92](https://github.com/cashubtc/cashu-ts/commit/04c4d925ee55e0468c508a4329c5614be42b7918))
* remove handleTokens from public API ([#569](https://github.com/cashubtc/cashu-ts/issues/569)) ([19e0830](https://github.com/cashubtc/cashu-ts/commit/19e08309578631ba9e1a307e90a55ca59da003b1))

## [3.6.1](https://github.com/cashubtc/cashu-ts/compare/v3.6.0...v3.6.1) (2026-03-17)


### Bug Fixes

* **auth:** use ensureCAT if available so token is refreshed ([#529](https://github.com/cashubtc/cashu-ts/issues/529)) ([7ba4bbc](https://github.com/cashubtc/cashu-ts/commit/7ba4bbc61a133e61c907408619b17f4903aa04a8))

## [3.6.0](https://github.com/cashubtc/cashu-ts/compare/v3.5.0...v3.6.0) (2026-03-13)


### Features

* **amount:** add Amount value object (bigint support), AmountLike input and refactor internals ([#514](https://github.com/cashubtc/cashu-ts/issues/514)) ([cb5fd22](https://github.com/cashubtc/cashu-ts/commit/cb5fd22d7781ae44ff7a4d627bd44d47202e8f49))
* **core:** add utility functions schnorrSignDigest, computeMessageDigest ([#515](https://github.com/cashubtc/cashu-ts/issues/515)) ([1b201c8](https://github.com/cashubtc/cashu-ts/commit/1b201c8a996215af3259a9567ef3eb098e50fc7c))
* experimental Sig_all signing package ([#485](https://github.com/cashubtc/cashu-ts/issues/485)) ([d8f33f0](https://github.com/cashubtc/cashu-ts/commit/d8f33f0d6e149b4457015d092d5fd0599aa36273))
* **jsonint:** add bigint-safe JSON parsing and mint normalization ([#519](https://github.com/cashubtc/cashu-ts/issues/519)) ([f40fcaf](https://github.com/cashubtc/cashu-ts/commit/f40fcaf09509a35ea3be5961130bb92440ff7a7a))
* **wallet:** add two step minting: prepareMint and completeMint ([#523](https://github.com/cashubtc/cashu-ts/issues/523)) ([39f5568](https://github.com/cashubtc/cashu-ts/commit/39f5568b577a492c375ee09b71b4a8fbc24e12ad))


### Bug Fixes

* **mint:** preserve normalized melt fields ([f40fcaf](https://github.com/cashubtc/cashu-ts/commit/f40fcaf09509a35ea3be5961130bb92440ff7a7a))

## [3.5.0](https://github.com/cashubtc/cashu-ts/compare/v3.4.1...v3.5.0) (2026-02-18)


### Features

* **melt:** replace Prefer header with prefer_async POST request ([#500](https://github.com/cashubtc/cashu-ts/issues/500)) ([efe2550](https://github.com/cashubtc/cashu-ts/commit/efe2550c63136f5d1b51a9d5458ea5cdcd851f5a))
* **p2bk:** update to latest spec - removes Keysetid and NUT-18 flag ([fa26bc5](https://github.com/cashubtc/cashu-ts/commit/fa26bc573bd7348831df64e590ff470d0cfede2c))


### Bug Fixes

* remove unbounded per request cache ([#484](https://github.com/cashubtc/cashu-ts/issues/484)) ([b1d32ab](https://github.com/cashubtc/cashu-ts/commit/b1d32ab8de5b4a0468057a8126ad00ec139c3c48))

## [3.4.1](https://github.com/cashubtc/cashu-ts/compare/v3.4.0...v3.4.1) (2026-02-05)


### Bug Fixes

* restore from inactive keyset ([#486](https://github.com/cashubtc/cashu-ts/issues/486)) ([dd3ee5b](https://github.com/cashubtc/cashu-ts/commit/dd3ee5b0613b3f45d7b9378c1471f14c64090f7d))

## [3.4.0](https://github.com/cashubtc/cashu-ts/compare/v3.3.0...v3.4.0) (2026-02-05)

New style changelog begins, containing features/fixes.

### Features

- add new glob prefix wildcard match for nut-21/22 ([77c544a](https://github.com/cashubtc/cashu-ts/commit/77c544a411b166612fd4797f07836141404607e9))
- **ci:** add release automation and husky ([6bf4492](https://github.com/cashubtc/cashu-ts/commit/6bf44923188defbef2b3a7b98f68fb16d940a6f6))

### Bug Fixes

- **ci:** add missing permission ([05182da](https://github.com/cashubtc/cashu-ts/commit/05182da1807cedea3eab69773eb6f132c5813fe4))
	ts/commit/950ae5495273cea30578a84d67934a42eb140f0d))
- standalone asset build in CI ([2cc1138](https://github.com/cashubtc/cashu-ts/commit/2cc1138bc195edd4566e69c5ef84dc06ef7948ec))

## [v3.0.0](https://github.com/cashubtc/cashu-ts/releases/tag/v3.0.0) (2025-10-24)

### Features

- Transaction builder (WalletOps)
- Deterministic counters (WalletCounters / CounterSource)
- Wallet Event Subscriptions (WalletEvents)
- Clear and Blind Authentication (AuthManager / AuthProvider / OIDCAuth)
- Wallet Keychain with backup (KeyChain)
- Wallet load from cache
- P2PK Settings Builder (P2PKBuilder)
- RGLI Proof Selection (SelectProofs)
- Preview Send/Receive/Melt Transactions
- Bech32 format Payment Requests
- Pay to Blinded Key (P2BK)
- SIG_ALL and HTLC support
- Integrated Crypto Library (replaces @cashu/crypto)
- Easier proof management (groupProofsByState)
- Better output handline (OutputType / OutputConfig)

If upgrading from v2, please review the [migration guide](migration-3.0.0.md) for breaking changes.

## [v2.8.1](https://github.com/cashubtc/cashu-ts/releases/tag/v2.8.1) (2025-11-17)

This release is now obsolete.

If upgrading from v1, please review the [migration guide](migration-2.0.0.md) for breaking changes.

## [v1.2.1](https://github.com/cashubtc/cashu-ts/releases/tag/v1.2.1) (2024-10-24)

This release is now obsolete.

If upgrading from v0, please review the [migration guide](migration-1.0.0.md) for breaking changes.

## [v0.9.0](https://github.com/cashubtc/cashu-ts/releases/tag/v0.9.0) (2024-01-18)

This release is now obsolete.
