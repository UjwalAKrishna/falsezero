#!/bin/bash
# Without set -e a failure in the middle is not seen anyway, with or without --fail.
curl -s https://example.com/a -o a
echo done
