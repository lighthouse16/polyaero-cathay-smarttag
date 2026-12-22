# Engineering Benchmarks (Offline, Synthetic Snapshot)

Reproducible offline benchmarks measuring AI context payload reduction and server-side read-cache coalescing for the staff operations portal.

> **Scope note:** All numbers below are measured offline against the deterministic synthetic snapshot (`staticDemoData.ts`). They are **not** measured LLM token savings, API cost reductions, or production traffic metrics.

## How to reproduce

```bash
cd apps/staff
npx vitest run tests/engineering-benchmarks.test.ts
```

Source script: [`apps/staff/tests/engineering-benchmarks.test.ts`](../apps/staff/tests/engineering-benchmarks.test.ts)

## Measured results

### 1. Serialized AI context payload reduction

- **Anchor timestamp:** `2026-12-13T05:15:32Z`
- **Functions:** `buildStaticDemoBags`, `buildStaticTransferSnapshot`, `buildSanitizedCopilotContext`
- **Input snapshot:** `1,000` synthetic baggage records → **`2,428,520` bytes** (`2.43 MB` decimal UTF-8 JSON)
- **Sanitized Copilot context:** `7` flight summaries + `24` priority bag records → **`13,323` bytes** (`13.3 KB` decimal UTF-8 JSON)
- **Reduction:** **`99.45%`** (`99.5%` rounded to 1 decimal place)

### 2. Concurrent read-cache coalescing

- **Function:** `cachedRead` (`apps/staff/src/lib/readCache.ts`)
- **Input:** `100` concurrent reads sharing the same cache key (`"benchmark:transfers"`, TTL `15,000 ms`)
- **Result:** **`1`** upstream loader execution; all `100` callers receive the identical resolved value.

## Related implementation and regression tests

- [`apps/staff/src/lib/copilot.ts`](../apps/staff/src/lib/copilot.ts)
- [`apps/staff/src/lib/staticDemoData.ts`](../apps/staff/src/lib/staticDemoData.ts)
- [`apps/staff/src/lib/readCache.ts`](../apps/staff/src/lib/readCache.ts)
- [`apps/staff/tests/copilot.test.tsx`](../apps/staff/tests/copilot.test.tsx)
- [`apps/staff/tests/read-cache.test.ts`](../apps/staff/tests/read-cache.test.ts)
