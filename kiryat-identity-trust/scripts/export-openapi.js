#!/usr/bin/env node
import fs from 'node:fs';
import { createKiryat } from '../src/index.js';
import { buildRoutes } from '../src/api/routes.js';
import { buildOpenApi } from '../src/api/openapi.js';
const k = createKiryat({});
fs.writeFileSync(process.argv[2] ?? 'openapi.json', JSON.stringify(buildOpenApi(buildRoutes(k), '/api/v1'), null, 2));
console.log('openapi.json gerado');
