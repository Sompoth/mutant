// Build the same SDK workload for an ephemeral Linux client without installing packages on the VPS.
import { createRequire } from 'node:module'
const require = createRequire(import.meta.resolve('vite'))
const { build } = require('esbuild')
await build({
  entryPoints: ['tests/deployment/room-check.ts'],
  outfile: '.tools/final-verification/production/room-check.bundle.mjs',
  platform: 'node',
  format: 'esm',
  target: 'node22',
  bundle: true,
  charset: 'ascii',
  banner: {
    js: "import {createRequire as runtimeRequire} from 'node:module';const require=runtimeRequire(import.meta.url);",
  },
  external: ['bufferutil', 'utf-8-validate', 'msgpackr-extract'],
})
