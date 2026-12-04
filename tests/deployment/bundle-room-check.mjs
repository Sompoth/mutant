// Build the same SDK workload for an ephemeral Linux client without installing packages on the VPS.
import { createRequire } from 'node:module'
const require = createRequire(import.meta.resolve('vite'))
const { build } = require('esbuild')
const competitive = process.argv.includes('--competitive')
await build({
  entryPoints: [competitive ? 'tests/performance/team-rooms.ts' : 'tests/deployment/room-check.ts'],
  outfile: competitive
    ? '.tools/stage9-final/competitive-rooms.bundle.mjs'
    : '.tools/final-verification/production/room-check.bundle.mjs',
  platform: 'node',
  format: 'esm',
  target: 'node22',
  bundle: true,
  charset: 'ascii',
  banner: {
    js: "import {createRequire as runtimeRequire} from 'node:module';const require=runtimeRequire(import.meta.url);",
  },
  external: ['bufferutil', 'utf-8-validate', 'msgpackr-extract', '@node-rs/argon2'],
})
