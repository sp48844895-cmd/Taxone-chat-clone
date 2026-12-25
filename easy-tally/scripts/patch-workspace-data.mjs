#!/usr/bin/env node
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.dirname(fileURLToPath(import.meta.url));
const file = path.join(root, '..', 'server.js');
let s = fs.readFileSync(file, 'utf8');
if (s.includes("from './lib/data-dir.js'")) {
  console.log('already patched');
  process.exit(0);
}
s = s.replace(/^const DATA_DIR =/m, 'const BASE_DATA_DIR =');
s = s.replace(
  "import { templateTotals",
  "import { initBaseDataDir, getDataDir, workspaceMiddleware } from './lib/data-dir.js';\nimport { templateTotals",
);
s = s.replace('const app = express();', 'initBaseDataDir(BASE_DATA_DIR);\nconst app = express();');
s = s.replace(
  'app.use((req, res, next) => {\n  const origin = req.headers.origin;',
  'app.use(workspaceMiddleware);\napp.use((req, res, next) => {\n  const origin = req.headers.origin;',
);
s = s.replace(
  "res.setHeader('Access-Control-Allow-Headers', 'Content-Type');",
  "res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Practiq-Workspace-Slug');",
);
s = s.replace(
  /const allow =\s+!origin \|\|/,
  "const allow =\n    !origin ||\n    (process.env.ET_PUBLIC_ORIGIN && origin === process.env.ET_PUBLIC_ORIGIN) ||",
);
s = s.replace('const PROFILE_PATH = path.join(DATA_DIR, \'profile.json\');', "function profilePath() { return path.join(getDataDir(), 'profile.json'); }");
s = s.replace('const META_PATH = path.join(DATA_DIR, \'meta.json\');', "function metaPath() { return path.join(getDataDir(), 'meta.json'); }");
s = s.replace('const LOCAL_PREFS_PATH = path.join(DATA_DIR, \'local-prefs.json\');', "function localPrefsPath() { return path.join(getDataDir(), 'local-prefs.json'); }");
const parts = s.split(/\bDATA_DIR\b/);
s = parts
  .map((chunk, i) => {
    if (i === 0) return chunk;
    const prev = parts[i - 1];
    if (prev.endsWith('BASE_')) return 'DATA_DIR' + chunk;
    return 'getDataDir()' + chunk;
  })
  .join('');
s = s.replace('path.join(BASE_DATA_DIR, dir);', 'path.join(getDataDir(), dir);');
s = s.replace(/\bPROFILE_PATH\b/g, 'profilePath()');
s = s.replace(/\bMETA_PATH\b/g, 'metaPath()');
s = s.replace(/\bLOCAL_PREFS_PATH\b/g, 'localPrefsPath()');
fs.writeFileSync(file, s);
console.log('patched server.js');