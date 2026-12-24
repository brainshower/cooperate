#!/bin/sh
# tools/journal: runs the journal tool beside this file (Research §6.8 item 1).
# Uses Node 18 or later when it is on PATH; otherwise CoOperate's own copy of Node, which is
# CoOperate's executable run with ELECTRON_RUN_AS_NODE=1. CoOperate has to be installed, not
# running. Usage: tools/journal help
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd) || exit 1
script="$here/journal.mjs"
# The name the tool prints in the commands it suggests: this launcher, as it was typed.
JOURNAL_LAUNCHER=${JOURNAL_LAUNCHER:-$0}
export JOURNAL_LAUNCHER

if command -v node >/dev/null 2>&1 && node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 18 ? 0 : 1)' >/dev/null 2>&1; then
  exec node "$script" "$@"
fi

# CoOperate writes its own executable's path here when it writes this file.
embedded=''
if [ -n "${COOPERATE_APP:-}" ]; then
  candidates=$COOPERATE_APP
else
  candidates="$embedded
/Applications/CoOperate.app/Contents/MacOS/CoOperate
$HOME/Applications/CoOperate.app/Contents/MacOS/CoOperate
/opt/CoOperate/cate"
fi
old_ifs=$IFS
IFS='
'
for app in $candidates; do
  if [ -n "$app" ] && [ -x "$app" ]; then
    IFS=$old_ifs
    ELECTRON_RUN_AS_NODE=1 exec "$app" "$script" "$@"
  fi
done
IFS=$old_ifs
echo "journal: needs Node 18 or later, or CoOperate installed; found neither (set COOPERATE_APP to CoOperate's executable)." >&2
exit 1
