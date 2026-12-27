// Stands in for a test run with one failure.
console.log("ok 1 - adds two prices");
console.log("not ok 2 - adds sales tax");
process.exitCode = 1;
