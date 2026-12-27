#!/bin/bash
npm test
echo "tests finished"
# want masked-status
if [ $? -ne 0 ]; then
  exit 1
fi

./deploy.sh
printf 'deployed\n'
# want masked-status
status=$?

make build
echo "built $status"
# want masked-status
exit $?
