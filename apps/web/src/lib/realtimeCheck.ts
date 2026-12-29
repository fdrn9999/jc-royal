/**
 * What realtime events are checked with. In a file of its own so that zod and the schemas load on demand (lib/realtime.ts):
 * the first load has none of them (tests/bundle-check.mjs).
 */
export { RealtimeEventSchema } from '@jc/types';
