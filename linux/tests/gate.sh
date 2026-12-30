#!/usr/bin/env bash
# usage: tests/gate.sh <outdir> <driver> [node test files...]  — lint, unit tests and one isolated Cinnamon run
cd "$(dirname "$0")/.." || exit 1
O=$1; D=$2; shift 2; rc=0
node tests/lint.cjs || rc=1
node --test "$@" 2>&1 | grep -E '^# (pass|fail)|not ok' ; [ "${PIPESTATUS[0]}" = 0 ] || rc=1
bash tests/iso.sh "$O" smooth-pro@setup "$D" || rc=1
if grep -aE 'JS ERROR|St:ERROR|Clutter:ERROR|smooth-pro.*(failed|Error)|assertion .*(CLUTTER|ST_IS)' "$O/cinnamon.log" | sort | uniq -c | head -20 | grep .; then echo "FAIL errors in log"; rc=1; fi
[ $rc = 0 ] && echo "GATE PASS" || echo "GATE FAIL"; exit $rc
