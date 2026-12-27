# No shebang: another script may source this file and set the options.
run_tests() {
  npm test | tee test.log
}
