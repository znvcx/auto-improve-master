import assert from 'node:assert/strict'; import path from 'node:path'; import { pathToFileURL } from 'node:url';
const { recommander } = await import(pathToFileURL(path.join(process.argv[2], 'src', 'pages.mjs')));
// Une optimisation ne doit pas tronquer le résultat.
assert.equal(recommander([0], [Array.from({ length: 500 }, (_, i) => i)]).length, 499);
