#!/bin/sh
# Without set -e nothing stops the script, with && or without.
npm run build && npm test
echo "done"
