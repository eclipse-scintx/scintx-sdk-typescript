#!/usr/bin/env bash
# Copyright (c) 2026 Contributors to the Eclipse Foundation
# SPDX-License-Identifier: EPL-2.0
# Exercise the verifier on the actual generated models and deliberately broken copies.
set -euo pipefail

if [[ $# -ne 2 ]]; then
    echo 'Usage: bash tests/codegen/check-models.sh SPEC GENERATED_DIR' >&2
    exit 2
fi
root=$(cd "$(dirname "$0")/../.." && pwd)
spec=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
out=$(cd "$2" && pwd)
models="$out/src/generated-models.ts"
[[ -f "$spec" && -f "$models" ]] || { echo 'Expected a specification and generated models' >&2; exit 2; }

export SCINTX_SPEC="$spec" SCINTX_MODELS="$models"
node --test "$root/tests/codegen/check-models.test.mjs"
