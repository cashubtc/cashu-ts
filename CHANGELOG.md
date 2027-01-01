# Changelog

## [4.15.1](https://github.com/cashubtc/cashu-ts/compare/v4.15.0...v4.15.1) (2027-01-01)


### Bug Fixes

* **mint:** reject a proof state entry outside NUT-07 ([#1782](https://github.com/cashubtc/cashu-ts/issues/1782)) ([015189e](https://github.com/cashubtc/cashu-ts/commit/015189e1b59ce62c2f55d49b6290586b0f06319c))
* **transport:** allow reconnect after a WebSocket constructor throws ([#1775](https://github.com/cashubtc/cashu-ts/issues/1775)) ([38c4ca7](https://github.com/cashubtc/cashu-ts/commit/38c4ca77872c67edc7ebc7ea0c3b431aa17a9cdb))
* **wallet:** keep a close-match selection covering the target after a swap ([#1796](https://github.com/cashubtc/cashu-ts/issues/1796)) ([fdfe2d4](https://github.com/cashubtc/cashu-ts/commit/fdfe2d4b880c7808e7ed354c1bee20098f49a75d))

## [4.15.0](https://github.com/cashubtc/cashu-ts/compare/v4.14.1...v4.15.0) (2026-12-19)


### Features

* **model:** expose the NUT-06 demo flag on MintInfo ([#1692](https://github.com/cashubtc/cashu-ts/issues/1692)) ([2cd30f5](https://github.com/cashubtc/cashu-ts/commit/2cd30f582602a53bf794976835116051348c75c2))


### Bug Fixes

* **model:** cap a payment request's mint list ([#1698](https://github.com/cashubtc/cashu-ts/issues/1698)) ([ad310e1](https://github.com/cashubtc/cashu-ts/commit/ad310e1972210b71e88a126d15c9ccf62c51f330))
* **p2pk:** strip invalid witness signatures when signing SIG_INPUTS proofs ([#1613](https://github.com/cashubtc/cashu-ts/issues/1613)) ([f183c10](https://github.com/cashubtc/cashu-ts/commit/f183c1064d4b233afcf7250829611fd51bcebf6e))
* **payment-request:** never encode an empty mint list ([#1749](https://github.com/cashubtc/cashu-ts/issues/1749)) ([45b3d1e](https://github.com/cashubtc/cashu-ts/commit/45b3d1e6c952436406e54ef45c052b8298112099))
* **utils:** cap mint URL length and share the trailing-slash strip ([#1599](https://github.com/cashubtc/cashu-ts/issues/1599)) ([ab0c0ac](https://github.com/cashubtc/cashu-ts/commit/ab0c0ac2f4be46edfb1bf6a993cc949d05d040df))
* **wallet:** allow prepareMelt without change on an unbound wallet ([#1739](https://github.com/cashubtc/cashu-ts/issues/1739)) ([1fdd8b8](https://github.com/cashubtc/cashu-ts/commit/1fdd8b8ca833f7b36aca4dc19d2283a43aa6432f))
* **wallet:** keep the wallet unit and options in withKeyset ([#1580](https://github.com/cashubtc/cashu-ts/issues/1580)) ([bf1bf9d](https://github.com/cashubtc/cashu-ts/commit/bf1bf9d22ade268260be98a695b559975adfc7c2))
* **wallet:** validate batchRestore gapLimit and batchSize ([#1590](https://github.com/cashubtc/cashu-ts/issues/1590)) ([24e9393](https://github.com/cashubtc/cashu-ts/commit/24e939302949e06c4cb09510a67d3f9567ed9ca3))

## [4.14.1](https://github.com/cashubtc/cashu-ts/compare/v4.14.0...v4.14.1) (2026-12-01)


### Bug Fixes

* **utils:** decode indefinite-length CBOR arrays, maps and strings ([#1572](https://github.com/cashubtc/cashu-ts/issues/1572)) ([d6eb658](https://github.com/cashubtc/cashu-ts/commit/d6eb658b1e361ae06fdbe52b39a375ad14359738))

## [4.14.0](https://github.com/cashubtc/cashu-ts/compare/v4.13.1...v4.14.0) (2026-11-24)


### Features

* **crypto:** detect legacy keyset derivation collisions ([#1488](https://github.com/cashubtc/cashu-ts/issues/1488)) ([eda687d](https://github.com/cashubtc/cashu-ts/commit/eda687df6fc3aca4be90d35397ea20b5160b506e))


### Bug Fixes

* **amount:** require a bigint in the Amount constructor ([#1440](https://github.com/cashubtc/cashu-ts/issues/1440)) ([936c0f5](https://github.com/cashubtc/cashu-ts/commit/936c0f520538525c99b9cbf13f8d540b42a0355d))
* **auth:** time out OIDC requests, configurable with requestTimeout ([#1532](https://github.com/cashubtc/cashu-ts/issues/1532)) ([8727e51](https://github.com/cashubtc/cashu-ts/commit/8727e51642f40117faf305a144bdc7c293ce4f04))
* **crypto:** apply the secret length limit to every NUT-10 secret ([#1512](https://github.com/cashubtc/cashu-ts/issues/1512)) ([c1fac9a](https://github.com/cashubtc/cashu-ts/commit/c1fac9a9682caf3393b23e3888610c21dff3a1fa))
* **crypto:** drop witness entries that are not signatures ([#1551](https://github.com/cashubtc/cashu-ts/issues/1551)) ([4a9aae2](https://github.com/cashubtc/cashu-ts/commit/4a9aae294f302326b804804020146d0b9b034e8d))
* **crypto:** keep a private copy of the seed in derivers and wallets ([#1466](https://github.com/cashubtc/cashu-ts/issues/1466)) ([c87a564](https://github.com/cashubtc/cashu-ts/commit/c87a5642309f104ca057cad5fb030b15d57bbee4))
* **crypto:** reject key-only NUT-11 tags ([#1424](https://github.com/cashubtc/cashu-ts/issues/1424)) ([e8331fc](https://github.com/cashubtc/cashu-ts/commit/e8331fc20dac9cbe4a83a84c29c76561232f66b6))
* **crypto:** require a string message in computeMessageDigest ([#1441](https://github.com/cashubtc/cashu-ts/issues/1441)) ([d23741d](https://github.com/cashubtc/cashu-ts/commit/d23741d90bd23d4858821555c0a2f29d9ecb4ec2))
* **crypto:** stop signing a proof once a path has its threshold ([#1548](https://github.com/cashubtc/cashu-ts/issues/1548)) ([794d270](https://github.com/cashubtc/cashu-ts/commit/794d270f10e57f9644fec9223c335cc1aaca9fcd))
* **mint:** check that quote responses answer the request ([#1468](https://github.com/cashubtc/cashu-ts/issues/1468)) ([df06f5e](https://github.com/cashubtc/cashu-ts/commit/df06f5e822ddace906a9649330e3ebd0d34104c9))
* **mint:** keep NUT-19 cached endpoints only with a string method and path ([#1525](https://github.com/cashubtc/cashu-ts/issues/1525)) ([ca3d067](https://github.com/cashubtc/cashu-ts/commit/ca3d067834fb679e557e67f7c28f06d6bce0ab40))
* **mint:** read malformed mint info entries as absent ([#1514](https://github.com/cashubtc/cashu-ts/issues/1514)) ([fc5f009](https://github.com/cashubtc/cashu-ts/commit/fc5f009d37b6b15e718aba2bb0d07771bf1fe0c4))
* **mint:** reject a non-object melt quote response with a CTSError ([#1485](https://github.com/cashubtc/cashu-ts/issues/1485)) ([c6f81d9](https://github.com/cashubtc/cashu-ts/commit/c6f81d9755fa1bb47bde28138dc07e83379e2959))
* **mint:** reject malformed fields in mint responses with CTSError ([#1470](https://github.com/cashubtc/cashu-ts/issues/1470)) ([931e02f](https://github.com/cashubtc/cashu-ts/commit/931e02fa78d42781f2c29b55d7a64435908d322a))
* **payment-request:** check field types when decoding creqA requests ([#1457](https://github.com/cashubtc/cashu-ts/issues/1457)) ([bedb428](https://github.com/cashubtc/cashu-ts/commit/bedb428d544a30ec79bf0eeff49484abf3a5b4ff))
* **payment-request:** copy arrays in and out of payment requests and their builder ([#1464](https://github.com/cashubtc/cashu-ts/issues/1464)) ([0dbaecd](https://github.com/cashubtc/cashu-ts/commit/0dbaecd5d90d2274ac0d117240c6645fee0a2bc7))
* **payment-request:** omit absent tags from the creqA encoding ([#1429](https://github.com/cashubtc/cashu-ts/issues/1429)) ([7f993d4](https://github.com/cashubtc/cashu-ts/commit/7f993d4a64d7e1d9388815da930dc27041b214f9))
* **payment-request:** read a null id and memo as absent in payment payloads ([#1442](https://github.com/cashubtc/cashu-ts/issues/1442)) ([cada884](https://github.com/cashubtc/cashu-ts/commit/cada8842e95060c2e6abb9b76acdc3d8af7e0849))
* **payment-request:** read an empty supported-method list as absent ([#1461](https://github.com/cashubtc/cashu-ts/issues/1461)) ([d0d7735](https://github.com/cashubtc/cashu-ts/commit/d0d773500e89fa1b53cfcc56bd57a74832222791))
* **payment-request:** read null optional fields as absent in creqA requests and received proofs ([#1452](https://github.com/cashubtc/cashu-ts/issues/1452)) ([b9300e9](https://github.com/cashubtc/cashu-ts/commit/b9300e9edc3fe56216920326a7fe465d9960b28b))
* **transport:** clamp Retry-After to the timer range ([#1515](https://github.com/cashubtc/cashu-ts/issues/1515)) ([7f60598](https://github.com/cashubtc/cashu-ts/commit/7f60598fb358fbaa746df7de76e3d2cf6a9997b5))
* **utils:** check field types when decoding cashuA tokens ([#1458](https://github.com/cashubtc/cashu-ts/issues/1458)) ([715cf90](https://github.com/cashubtc/cashu-ts/commit/715cf90cd8f81b07ce00e93ae30b52f5f4590b92))
* **utils:** check proof field types in verifyReceivedProofs ([#1439](https://github.com/cashubtc/cashu-ts/issues/1439)) ([84f2244](https://github.com/cashubtc/cashu-ts/commit/84f2244424ff748d79536aa5b3434f0485b5e48a))
* **utils:** let timers run when yielding between chunks ([#1521](https://github.com/cashubtc/cashu-ts/issues/1521)) ([ebd16e2](https://github.com/cashubtc/cashu-ts/commit/ebd16e23e9b015856cd32716f04a9088d2646b09))
* **utils:** reject malformed proof JSON with CTSError ([#1518](https://github.com/cashubtc/cashu-ts/issues/1518)) ([cc47486](https://github.com/cashubtc/cashu-ts/commit/cc474865004fdd97107ce5e3ca69fbcc818758f3))
* **utils:** reject malformed token and request input with CTSError ([#1450](https://github.com/cashubtc/cashu-ts/issues/1450)) ([aec0b2c](https://github.com/cashubtc/cashu-ts/commit/aec0b2cd27185b1c4f281ec8e6528257f05567fb))
* **utils:** throw CTSError when an nprofile cannot be encoded or decoded ([#1527](https://github.com/cashubtc/cashu-ts/issues/1527)) ([a9ddc14](https://github.com/cashubtc/cashu-ts/commit/a9ddc149362ea938cef283641c685119026da89a))
* **utils:** wrap bech32m encode and decode errors in CTSError ([#1454](https://github.com/cashubtc/cashu-ts/issues/1454)) ([d8ed0ad](https://github.com/cashubtc/cashu-ts/commit/d8ed0ad42e2f96ca5279565232f04d88b7bf2baf))
* **wallet:** bound blindingFactor digits in saved outputs ([#1517](https://github.com/cashubtc/cashu-ts/issues/1517)) ([923f327](https://github.com/cashubtc/cashu-ts/commit/923f327665063f89fce4acd7e6a76fdd71f5362d))
* **wallet:** bound the keyset count in a KeyChain cache ([#1516](https://github.com/cashubtc/cashu-ts/issues/1516)) ([5f1d3ad](https://github.com/cashubtc/cashu-ts/commit/5f1d3ad9896a5580a0ccbd3eeb31889db435462d))
* **wallet:** check for duplicate proofs before the requireDleq filter in sendOffline ([#1547](https://github.com/cashubtc/cashu-ts/issues/1547)) ([0b5a433](https://github.com/cashubtc/cashu-ts/commit/0b5a433f6172195698ff84d21e3e0bbf4a4bb645))
* **wallet:** check the melt change count before loading keysets ([#1519](https://github.com/cashubtc/cashu-ts/issues/1519)) ([dde8fc0](https://github.com/cashubtc/cashu-ts/commit/dde8fc063b3511cdbab6dd8dbb74f9e185dee8bc))
* **wallet:** check the melt preimage against the held quote's invoice ([#1553](https://github.com/cashubtc/cashu-ts/issues/1553)) ([8eb7c4e](https://github.com/cashubtc/cashu-ts/commit/8eb7c4e99d986e780ea219e5cb14b015e8c55570))
* **wallet:** check the proof count before other receive work ([#1513](https://github.com/cashubtc/cashu-ts/issues/1513)) ([4b5467c](https://github.com/cashubtc/cashu-ts/commit/4b5467c32d1a23b88905493df30954bf01ddaf5b))
* **wallet:** clamp event timer delays to the timer range ([#1520](https://github.com/cashubtc/cashu-ts/issues/1520)) ([bb5c75d](https://github.com/cashubtc/cashu-ts/commit/bb5c75d4fc32d752b93c6222a572c2e45838db12))
* **wallet:** keep merged and NIP-07 witnesses within the signature limit ([#1511](https://github.com/cashubtc/cashu-ts/issues/1511)) ([798cc57](https://github.com/cashubtc/cashu-ts/commit/798cc5787cf99dc64c5268f1f9a2bcf0367ff636))
* **wallet:** keep proofs skipped by requireDleq in sendOffline ([#1438](https://github.com/cashubtc/cashu-ts/issues/1438)) ([d85b2e7](https://github.com/cashubtc/cashu-ts/commit/d85b2e769c465a4df48011031d681d470efbb65d))
* **wallet:** keep the held invoice through prepareMelt and the amount check ([#1555](https://github.com/cashubtc/cashu-ts/issues/1555)) ([1bba251](https://github.com/cashubtc/cashu-ts/commit/1bba251ac77c266bb657a0ce994312d928567c34))
* **wallet:** keep the witness on a NUT-10 secret over the length limit ([#1524](https://github.com/cashubtc/cashu-ts/issues/1524)) ([889fd95](https://github.com/cashubtc/cashu-ts/commit/889fd95295f9bbd7bb20900839b9351269c5a773))
* **wallet:** refuse oversized arrays when restoring a saved preview ([#1477](https://github.com/cashubtc/cashu-ts/issues/1477)) ([2cd09ab](https://github.com/cashubtc/cashu-ts/commit/2cd09abd75d576f56d9fcc743c963b78b2dc1c0a))
* **wallet:** report caller-chosen counters through countersReserved ([#1474](https://github.com/cashubtc/cashu-ts/issues/1474)) ([1d2065c](https://github.com/cashubtc/cashu-ts/commit/1d2065cb4de200dd41001667b80140ec7de1ddd7))
* **wallet:** split restore requests at max_array_length ([#1531](https://github.com/cashubtc/cashu-ts/issues/1531)) ([0fed5b7](https://github.com/cashubtc/cashu-ts/commit/0fed5b7ad14389b9b80d5c1173f4bc171db03299))


### Performance Improvements

* **crypto:** derive each key once per signP2PKProofs call ([#1540](https://github.com/cashubtc/cashu-ts/issues/1540)) ([4de4794](https://github.com/cashubtc/cashu-ts/commit/4de479498136fb9c024e074475281e98d110b314))

## [4.13.1](https://github.com/cashubtc/cashu-ts/compare/v4.13.0...v4.13.1) (2026-11-10)


### Bug Fixes

* **auth:** apply the https discovery rule to device verification links ([#1401](https://github.com/cashubtc/cashu-ts/issues/1401)) ([e8a566c](https://github.com/cashubtc/cashu-ts/commit/e8a566cd8bc7302608a0329c433ccb763f5f4aed))
* **auth:** drop request path from BAT log context ([#1351](https://github.com/cashubtc/cashu-ts/issues/1351)) ([8e1864f](https://github.com/cashubtc/cashu-ts/commit/8e1864f453499412165b7f065dc386471ab5b40f))
* **crypto:** normalize HTLC hash comparison ([#1416](https://github.com/cashubtc/cashu-ts/issues/1416)) ([0254f1e](https://github.com/cashubtc/cashu-ts/commit/0254f1ebedcdbdd395967ebe8d64293da250b649))
* **crypto:** require a pubkey in P2PK data ([#1394](https://github.com/cashubtc/cashu-ts/issues/1394)) ([53306ce](https://github.com/cashubtc/cashu-ts/commit/53306ce7c99592545f1634c914c7f696d696027c))
* **crypto:** require values for integer tags ([#1414](https://github.com/cashubtc/cashu-ts/issues/1414)) ([8c97e52](https://github.com/cashubtc/cashu-ts/commit/8c97e52589d414f91767144381463569bb141a65))
* **events:** contain group subscription setup failures ([#1381](https://github.com/cashubtc/cashu-ts/issues/1381)) ([913806c](https://github.com/cashubtc/cashu-ts/commit/913806c1b94d495384ca90bdc7b694a29fa3fc31))
* **events:** contain onDrop and onProgress callbacks ([#1368](https://github.com/cashubtc/cashu-ts/issues/1368)) ([faf2d3a](https://github.com/cashubtc/cashu-ts/commit/faf2d3a0ec343ebd8b211291f38cf5f7cefb1982))
* **events:** contain remaining consumer callbacks ([#1366](https://github.com/cashubtc/cashu-ts/issues/1366)) ([d6a121a](https://github.com/cashubtc/cashu-ts/commit/d6a121ae2e7318f7e44a2b81229101f86cb791c9))
* keep request paths and full quote ids out of log context ([#1375](https://github.com/cashubtc/cashu-ts/issues/1375)) ([a3b7cab](https://github.com/cashubtc/cashu-ts/commit/a3b7cab45abaf5e80c723428ca067046961fdca2))
* **mint:** log the response shape, not the body, on malformed responses ([#1390](https://github.com/cashubtc/cashu-ts/issues/1390)) ([ae6a3e0](https://github.com/cashubtc/cashu-ts/commit/ae6a3e0a1e04a3d054af500f49f579448475216d))
* **payment-request:** drop an incomplete DLEQ in decodePayload ([#1386](https://github.com/cashubtc/cashu-ts/issues/1386)) ([aae3036](https://github.com/cashubtc/cashu-ts/commit/aae3036d91ec741f65eb30b735a342bd9534ab08))
* **wallet:** drop quote ids and proofs from log context ([#1378](https://github.com/cashubtc/cashu-ts/issues/1378)) ([8d74a82](https://github.com/cashubtc/cashu-ts/commit/8d74a82e8bdcda703343f29159c1dddcee830cba))
* **wallet:** handle legacy keyset ids that are all hex ([#1402](https://github.com/cashubtc/cashu-ts/issues/1402)) ([254be88](https://github.com/cashubtc/cashu-ts/commit/254be88623d1154390662b28f01ed938d0e5f7a3))
* **wallet:** keep the DLEQ on offline sends ([#1387](https://github.com/cashubtc/cashu-ts/issues/1387)) ([01da1d1](https://github.com/cashubtc/cashu-ts/commit/01da1d177501f4e180eb13088792c7ad13b17f69))
* **wallet:** reject malformed locks when checking a payment request ([#1396](https://github.com/cashubtc/cashu-ts/issues/1396)) ([51a0b12](https://github.com/cashubtc/cashu-ts/commit/51a0b122ecc8a4c9709b5f114aa5fee7296b309d))
* **wallet:** swap locked legacy inputs before sending ([#1404](https://github.com/cashubtc/cashu-ts/issues/1404)) ([5be674c](https://github.com/cashubtc/cashu-ts/commit/5be674c130fb24ef89256efbe209ff73374c5266))
* **ws:** route error callbacks through safeCallback ([#1363](https://github.com/cashubtc/cashu-ts/issues/1363)) ([aaf8af3](https://github.com/cashubtc/cashu-ts/commit/aaf8af30a85e86215151e795486dd6cbf94feeb7))

## [4.13.0](https://github.com/cashubtc/cashu-ts/compare/v4.12.0...v4.13.0) (2026-10-26)


### Features

* **model:** encode and decode NUT-18 payment payloads, read mint preference (mp) ([#1345](https://github.com/cashubtc/cashu-ts/issues/1345)) ([8622889](https://github.com/cashubtc/cashu-ts/commit/8622889fcae95a17b8f02cbfc658e18fa4927b1f))
* **model:** read and price NUT-18 supported methods (sm) ([#1346](https://github.com/cashubtc/cashu-ts/issues/1346)) ([3fe5764](https://github.com/cashubtc/cashu-ts/commit/3fe57640425cda66a060d85e8d7699f38684b3fe))
* **wallet:** pay and validate payment requests end to end ([#1348](https://github.com/cashubtc/cashu-ts/issues/1348)) ([2a5da9d](https://github.com/cashubtc/cashu-ts/commit/2a5da9d82d4ebd1fe8d347794ab7075f2aaba777))


### Bug Fixes

* **mint:** null a melt payment_preimage that is not a string ([#1339](https://github.com/cashubtc/cashu-ts/issues/1339)) ([7d201a4](https://github.com/cashubtc/cashu-ts/commit/7d201a4271bb8b475f29170c6269fec0214243ce))

## [4.12.0](https://github.com/cashubtc/cashu-ts/compare/v4.11.0...v4.12.0) (2026-10-16)


### Features

* **utils:** add verifyMintSignatures ahead of v5, deprecate hasValidDleq ([#1269](https://github.com/cashubtc/cashu-ts/issues/1269)) ([7a9590c](https://github.com/cashubtc/cashu-ts/commit/7a9590c9f94454e915640840e69a4d1085cabd12))


### Bug Fixes

* **core:** validate text fields when decoding a v4 token ([#1308](https://github.com/cashubtc/cashu-ts/issues/1308)) ([9f1fa79](https://github.com/cashubtc/cashu-ts/commit/9f1fa79665db232ac7a21a4cf5212460439a71e5))
* **mint:** log only the op when a melt quote check answers for another quote ([#1327](https://github.com/cashubtc/cashu-ts/issues/1327)) ([c3b01e2](https://github.com/cashubtc/cashu-ts/commit/c3b01e27f112206098724cb566bb4a098b59ed05))
* **nut11:** read locktime 0 as an expired lock, expire only after locktime ([#1324](https://github.com/cashubtc/cashu-ts/issues/1324)) ([8545690](https://github.com/cashubtc/cashu-ts/commit/8545690bb07454df801296e29901db55ac3a59c5))

## [4.11.0](https://github.com/cashubtc/cashu-ts/compare/v4.10.2...v4.11.0) (2026-09-22)


### Features

* **crypto:** add mnemonicToSeedSync ([#1225](https://github.com/cashubtc/cashu-ts/issues/1225)) ([264c7b1](https://github.com/cashubtc/cashu-ts/commit/264c7b1f7cdf82a6de4ea3338c953238feae4f79))


### Bug Fixes

* **auth:** check OIDC endpoint schemes against the discovery document ([#1167](https://github.com/cashubtc/cashu-ts/issues/1167)) ([2ae444d](https://github.com/cashubtc/cashu-ts/commit/2ae444ddb330d7838c6fa1783375c9e3bd867b47))
* **core:** keep a token's witness verbatim when re-encoding ([#1181](https://github.com/cashubtc/cashu-ts/issues/1181)) ([fb5b6a9](https://github.com/cashubtc/cashu-ts/commit/fb5b6a99ef7a532a7b6463da283bf9b311c953f6))
* **core:** warn on implicit numeric coercion of Amount ([#1205](https://github.com/cashubtc/cashu-ts/issues/1205)) ([5973817](https://github.com/cashubtc/cashu-ts/commit/5973817f161fbae89c8c07805037de211a73493c))
* **mint:** check a bolt11 melt preimage against the invoice payment hash ([#1165](https://github.com/cashubtc/cashu-ts/issues/1165)) ([61a2749](https://github.com/cashubtc/cashu-ts/commit/61a27492bb19eb4b55160cd6b65473ea1ed01042))
* **model:** accept a structuredClone'd Amount in Amount.from ([#1230](https://github.com/cashubtc/cashu-ts/issues/1230)) ([0f53897](https://github.com/cashubtc/cashu-ts/commit/0f53897449eedee3d5590653735e3b95ff408430))
* **model:** require boolean true for advertised NUT support ([#1177](https://github.com/cashubtc/cashu-ts/issues/1177)) ([969adbf](https://github.com/cashubtc/cashu-ts/commit/969adbf96604e32db739885c3e90ad64f7e5e9f3))
* **transport:** drop the DOM CloseEvent type from the WSConnection public surface ([#1250](https://github.com/cashubtc/cashu-ts/issues/1250)) ([d6a0dfd](https://github.com/cashubtc/cashu-ts/commit/d6a0dfd4828bf6aa5ce59b2776eacfb19ddb23c9))
* **transport:** export CallerAbortError and UncancellableReadError ([#1219](https://github.com/cashubtc/cashu-ts/issues/1219)) ([f2130fa](https://github.com/cashubtc/cashu-ts/commit/f2130fae9a8e7c7fd2cb8f3bece9a10c0992c2ec))
* **transport:** fail established subscriptions when the socket closes ([#1252](https://github.com/cashubtc/cashu-ts/issues/1252)) ([1c26afa](https://github.com/cashubtc/cashu-ts/commit/1c26afa1d42609040882a6c10ed16b4dcd774f1c))
* **transport:** log a failed unsubscribe at info ([#1217](https://github.com/cashubtc/cashu-ts/issues/1217)) ([f971aa8](https://github.com/cashubtc/cashu-ts/commit/f971aa873042930389007a38fa864cfdac23a3d8))
* **transport:** quieter retry logging, slower backoff, and NetworkError names the mint ([#1241](https://github.com/cashubtc/cashu-ts/issues/1241)) ([d865e63](https://github.com/cashubtc/cashu-ts/commit/d865e63e4178e9c4ba335c93ecae4b31b81c542f))
* **transport:** time out request attempts after 5 minutes by default ([#1227](https://github.com/cashubtc/cashu-ts/issues/1227)) ([23bae29](https://github.com/cashubtc/cashu-ts/commit/23bae29d583608c4a84a28d8a14bb22448f92b85))
* **utils:** apply the keyset unit alphabet to version 01 ids too ([#1166](https://github.com/cashubtc/cashu-ts/issues/1166)) ([6891c1c](https://github.com/cashubtc/cashu-ts/commit/6891c1cad3091c63bdceafd77d74ad6164f69cc5))
* **utils:** refuse text with a lone surrogate in the CBOR and TLV encoders ([#1210](https://github.com/cashubtc/cashu-ts/issues/1210)) ([9ce792f](https://github.com/cashubtc/cashu-ts/commit/9ce792febdb55f3093f29d230d100f5124ea71b4))
* **utils:** resolve short keyset IDs in getDecodedTokenBinary ([#1154](https://github.com/cashubtc/cashu-ts/issues/1154)) ([ca89f63](https://github.com/cashubtc/cashu-ts/commit/ca89f63d339ac476f15a6572da447c25643aaf78))
* **wallet:** log a keyset summary on load instead of the whole cache ([#1239](https://github.com/cashubtc/cashu-ts/issues/1239)) ([cef19af](https://github.com/cashubtc/cashu-ts/commit/cef19af77fc66c29c3c39886ba5c2c09d60b4416))
* **wallet:** refuse keyset id versions this build cannot spend ([#1200](https://github.com/cashubtc/cashu-ts/issues/1200)) ([d932917](https://github.com/cashubtc/cashu-ts/commit/d932917f207fd44348d8520bb445365d49b8183f))
* **wallet:** refuse NUT-29 batch operations the mint does not advertise ([#1226](https://github.com/cashubtc/cashu-ts/issues/1226)) ([6f17033](https://github.com/cashubtc/cashu-ts/commit/6f17033857882a8c7d6463a97bc544cc158ed157))
* **wallet:** refuse pre-v3 locks the mint does not advertise ([#1196](https://github.com/cashubtc/cashu-ts/issues/1196)) ([d7fe998](https://github.com/cashubtc/cashu-ts/commit/d7fe998cc8f47c728f198164806a2df176d3b429))
* **wallet:** verify the preimage on melt quote subscription updates ([#1211](https://github.com/cashubtc/cashu-ts/issues/1211)) ([f3f78fb](https://github.com/cashubtc/cashu-ts/commit/f3f78fb3350d44e601c68931ae5b58648aabc224))

## [4.10.2](https://github.com/cashubtc/cashu-ts/compare/v4.10.1...v4.10.2) (2026-09-14)


### Bug Fixes

* **auth:** bound OIDC delays, refuse redirects and cap auth keyset lists ([#1146](https://github.com/cashubtc/cashu-ts/issues/1146)) ([0bb6303](https://github.com/cashubtc/cashu-ts/commit/0bb6303ad974bf37af2448ba6707887b4555af02))
* **auth:** install OIDC tokens through the session they belong to ([#1138](https://github.com/cashubtc/cashu-ts/issues/1138)) ([f0cf920](https://github.com/cashubtc/cashu-ts/commit/f0cf920141f898f5401550fe58aa1ab6d82a5048))
* **core:** reject incomplete DLEQ proofs on encode and decode  ([#1136](https://github.com/cashubtc/cashu-ts/issues/1136)) ([bb09af5](https://github.com/cashubtc/cashu-ts/commit/bb09af5a94135f20a108882df6ab29ae7d5f2265))
* **crypto:** validate helper inputs at the boundary ([#1112](https://github.com/cashubtc/cashu-ts/issues/1112)) ([c0a0b06](https://github.com/cashubtc/cashu-ts/commit/c0a0b06542ec33e6a453f8ba4691958c6435abfa))
* **mint:** strip wallet fields from inputs and bind melt responses ([#1119](https://github.com/cashubtc/cashu-ts/issues/1119)) ([ac1ccc3](https://github.com/cashubtc/cashu-ts/commit/ac1ccc3a1aa02b4c6ef033d69028551499ea4479))
* **mint:** validate and bound mint response shapes ([#1117](https://github.com/cashubtc/cashu-ts/issues/1117)) ([9e482c8](https://github.com/cashubtc/cashu-ts/commit/9e482c829ae4ae24530ac8915b94d05ea034602c))
* **model:** tighten Amount construction and strict wire JSON parsing ([#1115](https://github.com/cashubtc/cashu-ts/issues/1115)) ([6b2a1a6](https://github.com/cashubtc/cashu-ts/commit/6b2a1a6d4ac211bb976dc432e79540bd5e31788b))
* **model:** validate persisted outputs and pin the hash-to-curve counter ([#1124](https://github.com/cashubtc/cashu-ts/issues/1124)) ([39239e3](https://github.com/cashubtc/cashu-ts/commit/39239e36403a09859b02f32db98339a26a0221f7))
* **nut11:** bind SIG_INPUTS signatures to the secret and honour overlapping HTLC refunds ([#1105](https://github.com/cashubtc/cashu-ts/issues/1105)) ([01025dc](https://github.com/cashubtc/cashu-ts/commit/01025dc8233dd02b204320eced44c07dcc381647))
* **nut11:** reject malformed P2PK tag values and bound key lists ([#1102](https://github.com/cashubtc/cashu-ts/issues/1102)) ([64382fb](https://github.com/cashubtc/cashu-ts/commit/64382fb7b73e2022658ed8a1149dadadbebfee25))
* **nut11:** validate a SIG_ALL signing package before signing it ([#1107](https://github.com/cashubtc/cashu-ts/issues/1107)) ([ce72d16](https://github.com/cashubtc/cashu-ts/commit/ce72d162e076ecafe7f5722c0f76b3614ab32f59))
* **nut26:** reject repeated singular TLV tags and untyped policy flags ([#1100](https://github.com/cashubtc/cashu-ts/issues/1100)) ([f97d0c5](https://github.com/cashubtc/cashu-ts/commit/f97d0c5e687d3e775a77ed56232b5f9c3552bfe2))
* throw CTSError from the last two bare Error sites, and lint for it ([#1149](https://github.com/cashubtc/cashu-ts/issues/1149)) ([a62c644](https://github.com/cashubtc/cashu-ts/commit/a62c644089fcbea02d46940afa72309567491f27))
* **transport:** bound the WebSocket queue and tear down cleanly ([#1122](https://github.com/cashubtc/cashu-ts/issues/1122)) ([903f168](https://github.com/cashubtc/cashu-ts/commit/903f1687a2f6a27a876aa531718726570f9484bd))
* **transport:** never retry a request carrying a Blind-auth header ([#1091](https://github.com/cashubtc/cashu-ts/issues/1091)) ([f35d219](https://github.com/cashubtc/cashu-ts/commit/f35d219f953107eb8544338dfa5204192500f20a))
* **transport:** scope request logs, merge headers case-insensitively, sanitize log context ([#1126](https://github.com/cashubtc/cashu-ts/issues/1126)) ([95c88f4](https://github.com/cashubtc/cashu-ts/commit/95c88f4ad4cc9b3b288f637362eb20a8b832f53a))
* **utils:** guard the keysetIds argument of getDecodedToken ([#1085](https://github.com/cashubtc/cashu-ts/issues/1085)) ([847812f](https://github.com/cashubtc/cashu-ts/commit/847812f690ebfbb9d7d5b095b619889189627465))
* **utils:** tighten UTF-8, CBOR and TLV decoding ([#1098](https://github.com/cashubtc/cashu-ts/issues/1098)) ([fec4760](https://github.com/cashubtc/cashu-ts/commit/fec47608c0d55913a6f2b4b20f14903352303e5d))
* **wallet:** bind created quotes to what was asked for ([#1142](https://github.com/cashubtc/cashu-ts/issues/1142)) ([6b1ef5c](https://github.com/cashubtc/cashu-ts/commit/6b1ef5cbe56076846bd56cc73b721bbb0279e100))
* **wallet:** guard counters, mint previews and cache age ([#1128](https://github.com/cashubtc/cashu-ts/issues/1128)) ([0e74be0](https://github.com/cashubtc/cashu-ts/commit/0e74be012c1a0e5e86bb4ec9d2104fd0752afa58))
* **wallet:** keep the keychain consistent across refreshes and cache loads ([#1144](https://github.com/cashubtc/cashu-ts/issues/1144)) ([11d3b9f](https://github.com/cashubtc/cashu-ts/commit/11d3b9f9a4d66466fc002b775006a8662fb55ad1))
* **wallet:** normalise quote amounts in WebSocket updates ([#1089](https://github.com/cashubtc/cashu-ts/issues/1089)) ([4b9b025](https://github.com/cashubtc/cashu-ts/commit/4b9b02555fff357b26a0350cefc7957981998e78))
* **wallet:** unblind melt change and restore with the keyset the mint signed under ([#1083](https://github.com/cashubtc/cashu-ts/issues/1083)) ([38459e0](https://github.com/cashubtc/cashu-ts/commit/38459e0603006c307f730a6b41b4c7bc7f55ed0b))
* **wallet:** unblind swap and mint outputs with the keyset the mint signed under ([#1096](https://github.com/cashubtc/cashu-ts/issues/1096)) ([03dff11](https://github.com/cashubtc/cashu-ts/commit/03dff11168ba7f650de90dcb290c6da982070204))

## [4.10.1](https://github.com/cashubtc/cashu-ts/compare/v4.10.0...v4.10.1) (2026-09-04)


### Bug Fixes

* **deps:** move noble and scure to 2.4.0 ([#1069](https://github.com/cashubtc/cashu-ts/issues/1069)) ([115a650](https://github.com/cashubtc/cashu-ts/commit/115a650b7e9fb951b1c27a0fedcf787dece20160))
* **nut18:** encode payment requests url-safe ([#1031](https://github.com/cashubtc/cashu-ts/issues/1031)) ([ab5c9df](https://github.com/cashubtc/cashu-ts/commit/ab5c9df550f92bb456e685074ba612068ae2fc2d))
* **nut20:** match quote lock keys by x coordinate ([#1045](https://github.com/cashubtc/cashu-ts/issues/1045)) ([4946ea9](https://github.com/cashubtc/cashu-ts/commit/4946ea9624d77b8109b4fbccde9ed68b2f5cd835))
* **transport:** fail rather than follow redirects on requests with a body ([#1041](https://github.com/cashubtc/cashu-ts/issues/1041)) ([40b974c](https://github.com/cashubtc/cashu-ts/commit/40b974c56b8e3f57d76ce98498e679d5e4350863))
* **utils:** harden keyset ID handling in the binary token encoder ([#1037](https://github.com/cashubtc/cashu-ts/issues/1037)) ([cf37b49](https://github.com/cashubtc/cashu-ts/commit/cf37b49ca777c821ef2a5c7d93f47553f310f71e))
* **utils:** index the reviver holder by its actual shape ([#1025](https://github.com/cashubtc/cashu-ts/issues/1025)) ([b7a13b4](https://github.com/cashubtc/cashu-ts/commit/b7a13b4841315baf85fadf06bdbca208c9dea34a))
* **wallet:** omit unselected proofs from serialized swap previews ([#1043](https://github.com/cashubtc/cashu-ts/issues/1043)) ([698f0f0](https://github.com/cashubtc/cashu-ts/commit/698f0f0051e295a7a4b5582ef899f7ad07542a74))

## [4.10.0](https://github.com/cashubtc/cashu-ts/compare/v4.9.0...v4.10.0) (2026-08-27)


### Features

* **model:** expose NUT-06 urls, time and tos_url on MintInfo ([#1004](https://github.com/cashubtc/cashu-ts/issues/1004)) ([ad81703](https://github.com/cashubtc/cashu-ts/commit/ad817034f3957963abed467e4f62a848e6d9992d))
* **wallet:** add LockBuilder and asLocked as forward-compatible names ([#996](https://github.com/cashubtc/cashu-ts/issues/996)) ([6435c92](https://github.com/cashubtc/cashu-ts/commit/6435c92428872519ca6672b24a32aa2c8566fa0f))
* **wallet:** add swap preview serialize helpers and persistence docs ([#973](https://github.com/cashubtc/cashu-ts/issues/973)) ([696694f](https://github.com/cashubtc/cashu-ts/commit/696694ff8d2af075022434eb0772b1e727b45587))


### Bug Fixes

* **transport:** split request option precedence by option class ([#971](https://github.com/cashubtc/cashu-ts/issues/971)) ([c62073b](https://github.com/cashubtc/cashu-ts/commit/c62073b5041e710630ff8bddd29c4f53c63e2050))
* **wallet:** keep large proofs in the close-match selection pool ([#1002](https://github.com/cashubtc/cashu-ts/issues/1002)) ([05a9465](https://github.com/cashubtc/cashu-ts/commit/05a9465111e99a7f53115766f6e357ec148fbdac))

## [4.9.0](https://github.com/cashubtc/cashu-ts/compare/v4.8.0...v4.9.0) (2026-08-16)


### Features

* **wallet:** follow keyset rotations and check melt inputs against the snapshot ([#979](https://github.com/cashubtc/cashu-ts/issues/979)) ([5af7290](https://github.com/cashubtc/cashu-ts/commit/5af7290d365e3940c93e1c16a1c552b5324ca1e4))
* **wallet:** size request batches from the mint's advertised cap ([#980](https://github.com/cashubtc/cashu-ts/issues/980)) ([cd568dd](https://github.com/cashubtc/cashu-ts/commit/cd568dd9fbcac39c95b3d558fc6663f125d24b90))


### Bug Fixes

* **wallet:** allow minting paid expired quotes ([#970](https://github.com/cashubtc/cashu-ts/issues/970)) ([417c905](https://github.com/cashubtc/cashu-ts/commit/417c905735e9bfb62908910d8a834f1fe1a1aad0))

## [4.8.0](https://github.com/cashubtc/cashu-ts/compare/v4.7.2...v4.8.0) (2026-08-12)


### Features

* **token:** add getTokenMetadata proofAmounts and deprecate incompleteProofs ([#942](https://github.com/cashubtc/cashu-ts/issues/942)) ([eee8a02](https://github.com/cashubtc/cashu-ts/commit/eee8a02ebdb7c33132873b33546b8f1cf29beb77))
* **utils:** rename normalizeUrl to normalizeMintUrl and make it public ([#845](https://github.com/cashubtc/cashu-ts/issues/845)) ([874de04](https://github.com/cashubtc/cashu-ts/commit/874de04f608f51384bd8cdb83a224f4fb8ef1ec5))
* **wallet:** add getFeesToInclude fee helper ([#847](https://github.com/cashubtc/cashu-ts/issues/847)) ([c95fdd0](https://github.com/cashubtc/cashu-ts/commit/c95fdd0e999770b2be7f4929c7f7ea05b0acb570))
* **wallet:** claim manual counter ranges with optional CounterSource.reserveAt (v4) ([#924](https://github.com/cashubtc/cashu-ts/issues/924)) ([82fc193](https://github.com/cashubtc/cashu-ts/commit/82fc19348f2d077ecd82d8a8973ba15fe6fb5a20))
* **wallet:** prefer newest keyset version in getCheapestKeyset ([#836](https://github.com/cashubtc/cashu-ts/issues/836)) ([e1327bf](https://github.com/cashubtc/cashu-ts/commit/e1327bf56a444951a15b89c13d7cb550cca1e026))
* **wallet:** prefer stale keysets in default proof selection ([#818](https://github.com/cashubtc/cashu-ts/issues/818)) ([0117a42](https://github.com/cashubtc/cashu-ts/commit/0117a42c6e1969adde7785c42552e3d73dccd820))
* **wallet:** support u64 amounts in proof selection ([#823](https://github.com/cashubtc/cashu-ts/issues/823)) ([bc05395](https://github.com/cashubtc/cashu-ts/commit/bc05395b8068a015c95adbb17c08c9a4269f1e61))


### Bug Fixes

* **auth:** coerce the device-flow polling interval to a finite value ([#936](https://github.com/cashubtc/cashu-ts/issues/936)) ([964e65b](https://github.com/cashubtc/cashu-ts/commit/964e65bf42706f9b325cbe66c6705fc25bec211e))
* **auth:** detach the OIDC token listener when the provider is replaced ([#943](https://github.com/cashubtc/cashu-ts/issues/943)) ([0062f0f](https://github.com/cashubtc/cashu-ts/commit/0062f0f4532306fd48222605a0f346c1879847dd))
* **auth:** drop a CAT refresh that completes after the session changes ([#934](https://github.com/cashubtc/cashu-ts/issues/934)) ([a85a5f8](https://github.com/cashubtc/cashu-ts/commit/a85a5f8d1deb026d74064d87857bfc6bcc80d12f))
* **auth:** stop following redirects on token-bearing requests ([#933](https://github.com/cashubtc/cashu-ts/issues/933)) ([57c8070](https://github.com/cashubtc/cashu-ts/commit/57c807013d3059949d86dd229f75b3ea6115bdb9))
* **auth:** tidy the OIDC debug logging ([#884](https://github.com/cashubtc/cashu-ts/issues/884)) ([3fa34d3](https://github.com/cashubtc/cashu-ts/commit/3fa34d3bb2fd36089dabeab9ffc3ee27f217b332))
* **auth:** validate OIDC provider URLs use an http(s) scheme ([#902](https://github.com/cashubtc/cashu-ts/issues/902)) ([2a89978](https://github.com/cashubtc/cashu-ts/commit/2a899787f5b9fa5634135956b21548c485b6f774))
* **crypto:** bound pow2height in createNewMintKeys at runtime ([#940](https://github.com/cashubtc/cashu-ts/issues/940)) ([7e62f32](https://github.com/cashubtc/cashu-ts/commit/7e62f3262d31f4ce4a86bfef73bfb95711f6de46))
* **crypto:** bound the deterministic counter to the safe integer range ([#921](https://github.com/cashubtc/cashu-ts/issues/921)) ([67cbcd3](https://github.com/cashubtc/cashu-ts/commit/67cbcd37d5e4dcd7ffdf1c0e1475b291154ecb69))
* **crypto:** bound untrusted P2PK witness and CBOR decode input ([#876](https://github.com/cashubtc/cashu-ts/issues/876)) ([8aa8abb](https://github.com/cashubtc/cashu-ts/commit/8aa8abb0589409192f43a0e814a15ac6a2c36c39))
* **crypto:** count unique signers by x-only pubkey identity ([#910](https://github.com/cashubtc/cashu-ts/issues/910)) ([e60c2ca](https://github.com/cashubtc/cashu-ts/commit/e60c2caaf0e896e2f53a779eb03b159996628d4f))
* **crypto:** harden HTLC witness parsing edge cases ([#898](https://github.com/cashubtc/cashu-ts/issues/898)) ([ab9a1c1](https://github.com/cashubtc/cashu-ts/commit/ab9a1c1b51ac2613599e27fc5f7759324b4532c3))
* **crypto:** harden P2PK witness edge cases ([#878](https://github.com/cashubtc/cashu-ts/issues/878)) ([4ac3a36](https://github.com/cashubtc/cashu-ts/commit/4ac3a3623c2ea358f91925208cee8a878b8f3f47))
* **crypto:** tighten NUT-10 secret and tag-integer parsing ([#899](https://github.com/cashubtc/cashu-ts/issues/899)) ([0e77c20](https://github.com/cashubtc/cashu-ts/commit/0e77c20cb9cda5dfe9cdcf6dbd732499faaa0cfc))
* guard CBOR and keyset map lookups against prototype-chain keys ([#901](https://github.com/cashubtc/cashu-ts/issues/901)) ([bb4e3c6](https://github.com/cashubtc/cashu-ts/commit/bb4e3c6d478e349b5c01dc9bfd623828f3be1573))
* **hooks:** run both pre-push checks and fail on either ([#957](https://github.com/cashubtc/cashu-ts/issues/957)) ([ebb5308](https://github.com/cashubtc/cashu-ts/commit/ebb53085811ca50b6e78d9e27f2e7e4bdaab09d6))
* **logger:** escape control characters in log messages ([#912](https://github.com/cashubtc/cashu-ts/issues/912)) ([355fa54](https://github.com/cashubtc/cashu-ts/commit/355fa547d8cf31c63cf0b6a304db8ee7cf05b92b))
* **mint:** derive a missing bolt11 quote state from the accounting fields ([#961](https://github.com/cashubtc/cashu-ts/issues/961)) ([3a6d9aa](https://github.com/cashubtc/cashu-ts/commit/3a6d9aa4c90b862b52fe9c0ebfb9cd61fc8f5cb5))
* **mintinfo:** bound mint-advertised method and endpoint lists ([#935](https://github.com/cashubtc/cashu-ts/issues/935)) ([6d16695](https://github.com/cashubtc/cashu-ts/commit/6d16695856cce7c2da5f81ba6e4efb0afb067b97))
* **model:** bound Amount.from to the u64 range [backport v4-dev] ([#831](https://github.com/cashubtc/cashu-ts/issues/831)) ([01461de](https://github.com/cashubtc/cashu-ts/commit/01461deaa0271bef7b5453f47c78e8852e92b4ce))
* **model:** cap Amount at the u64 range ([#833](https://github.com/cashubtc/cashu-ts/issues/833)) ([3aa45f4](https://github.com/cashubtc/cashu-ts/commit/3aa45f4d1ed79353a0bef0e3dd0eeb560601f811))
* **model:** preserve Amount instances through MintInfo snapshot ([#827](https://github.com/cashubtc/cashu-ts/issues/827)) ([7b56bb4](https://github.com/cashubtc/cashu-ts/commit/7b56bb498723e459c16a42b85bdcd5f8f1219478))
* **p2bk:** share one ephemeral key across a blinded SIG_ALL batch ([#948](https://github.com/cashubtc/cashu-ts/issues/948)) ([4e5dd3d](https://github.com/cashubtc/cashu-ts/commit/4e5dd3de613db8991f3f1a4299bb7e43559d54db))
* tidy response reads and number-token parsing [v4 backport] ([#887](https://github.com/cashubtc/cashu-ts/issues/887)) ([6e5268a](https://github.com/cashubtc/cashu-ts/commit/6e5268a9976e1e73f3b1c58401dafe05022a18b1))
* **types:** make nut08Change expressible and NUT-10 tags optional ([#958](https://github.com/cashubtc/cashu-ts/issues/958)) ([34e2861](https://github.com/cashubtc/cashu-ts/commit/34e2861d6c7835e8ea4bd34775d3206f2361df25))
* **utils:** align base64 fallback chunk size to a 3-byte boundary ([#911](https://github.com/cashubtc/cashu-ts/issues/911)) ([4ef72ac](https://github.com/cashubtc/cashu-ts/commit/4ef72acaab4f24d93d0848519c199ad29a58b650))
* **utils:** bound splitAmount output count ([#868](https://github.com/cashubtc/cashu-ts/issues/868)) ([384c022](https://github.com/cashubtc/cashu-ts/commit/384c022e9824f3214e9f35cc8c63be30af7d4276))
* **utils:** cap JSON nesting depth in JSONInt.parse ([#913](https://github.com/cashubtc/cashu-ts/issues/913)) ([595a453](https://github.com/cashubtc/cashu-ts/commit/595a453cfb15158ec937e5739bfd68f24d8927e6))
* **utils:** return false from isValidHex for non-string input ([#844](https://github.com/cashubtc/cashu-ts/issues/844)) ([444fd99](https://github.com/cashubtc/cashu-ts/commit/444fd99cc18a17e00ea29fbb27606ae826e698bc))
* **wallet:** bound fee convergence loop ([#855](https://github.com/cashubtc/cashu-ts/issues/855)) ([a20d3ee](https://github.com/cashubtc/cashu-ts/commit/a20d3ee4495f26861a88018cfe197d2046bc739f))
* **wallet:** bound keyset denomination count at ingest ([#865](https://github.com/cashubtc/cashu-ts/issues/865)) ([565c235](https://github.com/cashubtc/cashu-ts/commit/565c235c6cb716502035d897ee4287d065cfe03d))
* **wallet:** check bolt11 quote amounts against the invoice ([#932](https://github.com/cashubtc/cashu-ts/issues/932)) ([42853f7](https://github.com/cashubtc/cashu-ts/commit/42853f7c17b7ec508f4631b14dea3e2f02f44ce0))
* **wallet:** classify odd-length hex keyset ids as legacy ([#840](https://github.com/cashubtc/cashu-ts/issues/840)) ([090b93d](https://github.com/cashubtc/cashu-ts/commit/090b93dda5f923a8768d25cac8dd3c33fac59bfe))
* **wallet:** compute keyset fees with integer arithmetic ([#870](https://github.com/cashubtc/cashu-ts/issues/870)) ([e0c9521](https://github.com/cashubtc/cashu-ts/commit/e0c9521e513d828131a3ee582e9522de1d513e5a))
* **wallet:** more debug log tidy-up ([#882](https://github.com/cashubtc/cashu-ts/issues/882)) ([95e7c44](https://github.com/cashubtc/cashu-ts/commit/95e7c44cca62e25cb6fc1223c691fe76979048ad))
* **wallet:** reject a missing pubkey in locked mint quotes ([#857](https://github.com/cashubtc/cashu-ts/issues/857)) ([fa788b5](https://github.com/cashubtc/cashu-ts/commit/fa788b5d18329b261e9b3e22fdd59a6dc67ac43f))
* **wallet:** reject duplicate proofs before selection ([#918](https://github.com/cashubtc/cashu-ts/issues/918)) ([68665a7](https://github.com/cashubtc/cashu-ts/commit/68665a7626a8243a7eb42631274163717c59070c))
* **wallet:** reject extraPayload keys reserved by the melt request ([#914](https://github.com/cashubtc/cashu-ts/issues/914)) ([b668700](https://github.com/cashubtc/cashu-ts/commit/b668700828c8d16db7f847554839af3cb08f415d))
* **wallet:** return -1 from Keyset.version for unparseable ids ([#838](https://github.com/cashubtc/cashu-ts/issues/838)) ([ee64a02](https://github.com/cashubtc/cashu-ts/commit/ee64a023979351d87d6d9540252ed69d42fc0c58))
* **wallet:** slim the seed error context ([#922](https://github.com/cashubtc/cashu-ts/issues/922)) ([cb73750](https://github.com/cashubtc/cashu-ts/commit/cb737506148c35bacca0144f31b93489f9dafb7e))
* **wallet:** tidy diagnostic log output ([#880](https://github.com/cashubtc/cashu-ts/issues/880)) ([65ba6c0](https://github.com/cashubtc/cashu-ts/commit/65ba6c032dcb7b1d9bb641e839e8226bcab1a991))
* **wallet:** validate pubkey in locked mint quote responses ([#852](https://github.com/cashubtc/cashu-ts/issues/852)) ([2196368](https://github.com/cashubtc/cashu-ts/commit/2196368ba2b7015f73b628d97a53e76ccdc50325))
* **wallet:** widen exact-match trim bound for selection-level fee rounding ([#819](https://github.com/cashubtc/cashu-ts/issues/819)) ([bba8c0c](https://github.com/cashubtc/cashu-ts/commit/bba8c0c03dbd16632614255c962150a71ec3fa5b))
* **ws:** ignore socket events from a replaced connection ([#937](https://github.com/cashubtc/cashu-ts/issues/937)) ([1c294e4](https://github.com/cashubtc/cashu-ts/commit/1c294e4991399d8594f63d85c3126c9976042872))


### Performance Improvements

* **wallet:** look up keyset unit by map instead of scanning ids ([#915](https://github.com/cashubtc/cashu-ts/issues/915)) ([f558962](https://github.com/cashubtc/cashu-ts/commit/f5589621ec50423e8663416c20b73e182a7fa411))

## [4.7.2](https://github.com/cashubtc/cashu-ts/compare/v4.7.1...v4.7.2) (2026-07-17)


### Bug Fixes

* **crypto:** validate counter range in BIP-32 secret derivation [backport v4-dev] ([#808](https://github.com/cashubtc/cashu-ts/issues/808)) ([b3a8bd7](https://github.com/cashubtc/cashu-ts/commit/b3a8bd7b8fd2091d84db8549d4f9881b00a2d07c))


### Performance Improvements

* **crypto:** cache the keyset parent node in the BIP-32 deriver ([#802](https://github.com/cashubtc/cashu-ts/issues/802)) ([f53c8bb](https://github.com/cashubtc/cashu-ts/commit/f53c8bb2674023d9948a575d750c1d0987cecb98))

## [4.7.1](https://github.com/cashubtc/cashu-ts/compare/v4.7.0...v4.7.1) (2026-07-13)


### Bug Fixes

* **wallet:** widen config type on bolt12/onchain mint helpers ([#784](https://github.com/cashubtc/cashu-ts/issues/784)) ([df53e03](https://github.com/cashubtc/cashu-ts/commit/df53e03667bc90f6424c53f0411333a5047d654d))

## [4.7.0](https://github.com/cashubtc/cashu-ts/compare/v4.6.1...v4.7.0) (2026-07-08)


### Features

* **nut29:** add batch quote checks ([#774](https://github.com/cashubtc/cashu-ts/issues/774)) ([52d4107](https://github.com/cashubtc/cashu-ts/commit/52d4107986d5416f2a9f79710fc56187d360678c))


### Bug Fixes

* **crypto:** align NUT-29 batch quote signatures with amended spec ([#674](https://github.com/cashubtc/cashu-ts/issues/674)) ([41f6caf](https://github.com/cashubtc/cashu-ts/commit/41f6caf95cba851bb6cee39a7c3bc3fd3d77a938))
* **p2bk:** align HTLC key slots with the [data, ...pubkeys, ...refund] order (NUT-28) ([6ce63d2](https://github.com/cashubtc/cashu-ts/commit/6ce63d2dbf71f905e2a02793b3156448ce0c47f1))
* **p2pk:** cap NUT-28 locking slots at 11 ([#753](https://github.com/cashubtc/cashu-ts/issues/753)) ([#759](https://github.com/cashubtc/cashu-ts/issues/759)) ([e219976](https://github.com/cashubtc/cashu-ts/commit/e2199767c3bb47e2f676734701651eb32fb6e470))
* **utils:** throw CTSError for malformed token templates ([#743](https://github.com/cashubtc/cashu-ts/issues/743)) ([723fdf9](https://github.com/cashubtc/cashu-ts/commit/723fdf99d63a1e8bc5e3b1f249644d93836b9d6b))

## [4.6.1](https://github.com/cashubtc/cashu-ts/compare/v4.6.0...v4.6.1) (2026-07-02)


### Bug Fixes

* **htlc:** return false for a malformed preimage instead of throwing (v4-dev backport) ([#714](https://github.com/cashubtc/cashu-ts/issues/714)) ([3522fb6](https://github.com/cashubtc/cashu-ts/commit/3522fb6989f07518be074f033e75f11fd68f0017))
* **htlc:** support hashlock-only (pubkey-less) HTLC locks ([#711](https://github.com/cashubtc/cashu-ts/issues/711)) ([2a1c3cc](https://github.com/cashubtc/cashu-ts/commit/2a1c3cc12a6725e56ae2e8b876352e16403b73ee))
* **payment-request:** forward and harden nut10 on creqB decode ([#704](https://github.com/cashubtc/cashu-ts/issues/704)) ([386b745](https://github.com/cashubtc/cashu-ts/commit/386b745df1eca8529b5710eeb50ac9d56d123c68))
* **wallet:** allow melt on inactive keyset when no change is created ([#706](https://github.com/cashubtc/cashu-ts/issues/706)) ([f5627d2](https://github.com/cashubtc/cashu-ts/commit/f5627d21a817784fde847f49d1923c6e7ec88a98))

## [4.6.0](https://github.com/cashubtc/cashu-ts/compare/v4.5.1...v4.6.0) (2026-06-22)

### Features

* **payment-request:** add PaymentRequest.toP2PKOptions() (backport to v4-dev) ([#701](https://github.com/cashubtc/cashu-ts/issues/701)) ([6c47aeb](https://github.com/cashubtc/cashu-ts/commit/6c47aeb))
* **wallet:** gate proof creation to active prefixed keysets (v4 backport) ([#692](https://github.com/cashubtc/cashu-ts/issues/692)) ([b43d23f](https://github.com/cashubtc/cashu-ts/commit/b43d23f))

### Bug Fixes

* **dleq:** use rejection sampling for deterministic DLEQ nonce (v4 backport) ([#699](https://github.com/cashubtc/cashu-ts/issues/699)) ([9c716a1](https://github.com/cashubtc/cashu-ts/commit/9c716a1))

## [4.5.1](https://github.com/cashubtc/cashu-ts/compare/v4.5.0...v4.5.1) (2026-05-23)

Deprecates the previous `checkProofsStates` signature in favour of a v5-compatible one. We recommend updating to the new signature before upgrading to v5.

### Features

* **wallet:** accept proof id in checkProofsStates ahead of v5 ([#669](https://github.com/cashubtc/cashu-ts/issues/669)) ([58edb64](https://github.com/cashubtc/cashu-ts/commit/58edb64))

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
