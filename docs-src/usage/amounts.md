# <a href="/">Documents</a> › [Usage Examples](../usage/usage_index.md) › **Amounts**

# Amounts

cashu-ts represents monetary values with two related value objects:

- **`Amount`** — immutable, bigint-backed, non-negative. Unit-agnostic. Use this for protocol-level math, fee calculations, and any operation scoped to a single keyset/wallet (which already implies a unit).
- **`AmountWithUnit`** — wraps an `Amount` and a `unit: string`. Use this when your app aggregates or compares across units (e.g. multi-currency balances).

`Amount` is what every cashu-ts API returns and accepts. `AmountWithUnit` is an opt-in for downstream consumers.

## Working with `Amount`

```ts
import { Amount } from '@cashu/cashu-ts';

const a = Amount.from(100); // accepts number | bigint | string | Amount
const b = Amount.from('21');

a.add(b).toBigInt(); // 121n
a.subtract(b).toString(); // '79'
a.equals(100); // true
a.greaterThan(50); // true

// Finance helpers — integer arithmetic, no floats
Amount.from(1000).ceilPercent(2); // 20 (2% of 1000)
Amount.from(1001).ceilPercent(1, 200); // 6 (= ceil(0.5% of 1001), fractional via larger denom)
Amount.from(1000).floorPercent(98); // 980 (98% of 1000)
Amount.from(1001).floorPercent(1, 200); // 5 (= floor(0.5% of 1001), fractional via larger denom)
Amount.from(1000).scaledBy(3, 4); // 750
Amount.from(500).clamp(100, 1000); // 500 (already in range, unchanged)
Amount.from(500).clamp(100, 400); // 400 (clamped down to max)
Amount.from(500).inRange(100, 1000); // true

// Display: string coercion gives the decimal form
`balance: ${a}`; // 'balance: 100'
String(a); // '100'

// Operators are not overloaded, so numeric coercion throws AmountError rather than
// concatenating (`a + 1` would be '1001') or comparing strings (`a < b` would be false).
// Use the methods above, or .toBigInt() / .toNumber() when you need a primitive.
a.add(1); // Amount 101
Number(a); // throws AmountError
// a + 1, a - 1, a < b, a == 100: each throws AmountError
```

### Persisting amounts

`Amount` is a class. `JSON.stringify` writes it as a quoted decimal string, which `JSON.parse` returns as a plain string, and `structuredClone`, which IndexedDB, `postMessage` and most KV stores use under the hood, strips its prototype and hands back a plain `{ value }` object. You should therefore use the serialization helpers provided by the library.

Persist `serializeProofs(proofs)` and rehydrate with `deserializeProofs(rows)`; for previews use `serializeSwapPreview` / `serializeMintPreview`.

`Amount.from` accepts a cloned `Amount`, so rows that went through structuredClone still sum and deserialize correctly.

## Working with `AmountWithUnit`

```ts
import { Amount, AmountWithUnit, AmountWithUnitError } from '@cashu/cashu-ts';

const a = AmountWithUnit.from(100, 'sat');
const b = AmountWithUnit.from(50, 'sat');
const c = AmountWithUnit.from(5, 'usd');

a.add(b); // AmountWithUnit { amount: 150, unit: 'sat' }
a.add(c); // throws AmountWithUnitError

// Drop back to a unitless Amount when handing off to single-unit APIs
const raw: Amount = a.toAmount();

// Lift a unitless Amount into the unit-checked tier
Amount.from(21).withUnit('sat'); // AmountWithUnit

// Aggregate a unit-tagged iterable
AmountWithUnit.sum([a, b]); // 150 sat (unit inferred)
AmountWithUnit.sum([], 'sat'); // 0 sat (empty + explicit hint)

// Display: string coercion is unit-bearing (and parseInt-safe)
`balance: ${a}`; // 'balance: [sat]: 100'
String(a); // '[sat]: 100'

// Numeric coercion is blocked so the unit can't be silently stripped
// (these throw AmountWithUnitError; use .toAmount() if you really mean it)
// Number(a); a - 10; +a; a == 100;
```

## Choosing between them

- One wallet, one unit per mint → `Amount` is enough. The wallet already enforces unit at the object level.
- Aggregating across units (totals, transfers, displays) → wrap into `AmountWithUnit` at the boundary; do unit-checked math; unwrap with `.toAmount()` when handing back to single-unit APIs.
