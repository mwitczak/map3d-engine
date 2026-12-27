#!/usr/bin/env bash
# Run only on a released Intel host. Diagnostics disable caching and carry
# assembly dumps, so keep them out of the application timing process.
set -euo pipefail
cd "$(dirname "$0")/../.."
baseline=${1:?pass the baseline git revision}
out=${2:?pass a scratch directory for the four compiler logs}
mkdir -p "$out"
df -h ~
if (( $(df --output=avail -BG ~ | tail -1 | tr -dc '0-9') < 20 )); then exit 1; fi
for file in world detail gi_probes optics/common optics/sheets air/analytic; do
  git show "$baseline:src/$file.wgsl"
done > "$out/world-before.wgsl"
cargo test --locked --lib --no-run
export MESA_SHADER_CACHE_DISABLE=true INTEL_DEBUG=fs
unset MAP3D_PIPELINE
for version in baseline current; do
  if [[ $version == baseline ]]; then export MAP3D_BASE_WORLD="$out/world-before.wgsl"; else unset MAP3D_BASE_WORLD; fi
  for policy in normal simd8; do
    if [[ $policy == simd8 ]]; then export INTEL_SIMD_DEBUG=fs8; else unset INTEL_SIMD_DEBUG; fi
    {
      echo "MAP3D-POLICY $policy"
      cargo test --locked --lib -- --ignored --exact gpu::streams::tests::building_fragment_matrix --nocapture --test-threads=1 2>&1 |
        LC_ALL=C grep -E 'MAP3D-|Native code for|spills:fills|^SIMD|error|Error|[Ww]arn|panic|test result|FAIL'
    } > "$out/mesa-$version-$policy.log"
  done
done
node scripts/buildings/spills.mjs "$out"/mesa-{baseline,current}-{normal,simd8}.log
