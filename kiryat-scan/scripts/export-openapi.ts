/** Grava a especificação OpenAPI em docs/openapi.json (a mesma servida em /api/v1/openapi.json). */
import { writeFileSync } from 'node:fs';
import { openApiSpec } from '../src/scan/index.ts';

writeFileSync(new URL('../docs/openapi.json', import.meta.url), JSON.stringify(openApiSpec(), null, 2) + '\n');
console.log('docs/openapi.json atualizado');
