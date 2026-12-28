// Grava a especificação OpenAPI em docs/openapi.json (a mesma servida em /v1/openapi.json).
import { writeFileSync } from 'node:fs';
import { openApiSpec } from '../src/api/openapi.js';

writeFileSync(new URL('../docs/openapi.json', import.meta.url), JSON.stringify(openApiSpec(), null, 2) + '\n');
console.log('docs/openapi.json atualizado');
