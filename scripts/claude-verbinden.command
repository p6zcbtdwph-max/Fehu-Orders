#!/bin/bash
# Doppelklick: trägt Fehu Orders in Claude Desktop ein. Austragen: im Terminal mit --entfernen aufrufen.
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
cd "$(dirname "$0")/.." || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js fehlt auf diesem Mac. Bitte erst Node installieren (z. B. über den Fehu-Finance-Launcher)."
else
  node scripts/claude-verbinden.mjs "$@"
fi
echo
read -n 1 -s -r -p "Fertig. Eine Taste drücken zum Schließen."
echo
