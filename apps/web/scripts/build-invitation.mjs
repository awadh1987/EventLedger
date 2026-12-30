import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WEB_ROOT = path.resolve(__dirname, '..');
const SRC_ROOT = path.join(WEB_ROOT, 'src', 'modules', 'wedding-invitation');
const SRC_TS_ROOT = path.join(SRC_ROOT, 'src');
const OUT_ROOT = path.join(WEB_ROOT, 'public', 'invitations');
const OUT_JS_ROOT = path.join(OUT_ROOT, 'js');

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function collectTsFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsFiles(full));
    } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') && !entry.name.endsWith('.d.ts')) {
      results.push(full);
    }
  }
  return results;
}

function rewriteRelativeImports(code) {
  const withExt = (spec) => {
    if (spec.endsWith('.js') || spec.endsWith('.mjs') || spec.endsWith('.json') || spec.endsWith('.css')) {
      return spec;
    }
    return `${spec}.js`;
  };
  return code
    .replace(/(\bfrom\s+['"])(\.\.?\/[^'"]+)(['"])/g, (_m, p1, spec, p3) => `${p1}${withExt(spec)}${p3}`)
    .replace(/(\bimport\s+['"])(\.\.?\/[^'"]+)(['"])/g, (_m, p1, spec, p3) => `${p1}${withExt(spec)}${p3}`)
    .replace(/(\bimport\s*\(\s*['"])(\.\.?\/[^'"]+)(['"]\s*\))/g, (_m, p1, spec, p3) => `${p1}${withExt(spec)}${p3}`);
}

// Clean previous generated js output while preserving images/
fs.rmSync(OUT_JS_ROOT, { recursive: true, force: true });
ensureDir(OUT_JS_ROOT);

const tsFiles = collectTsFiles(SRC_TS_ROOT);
for (const file of tsFiles) {
  const rel = path.relative(SRC_TS_ROOT, file);
  const outPath = path.join(OUT_JS_ROOT, rel.replace(/\.ts$/, '.js'));
  ensureDir(path.dirname(outPath));
  const source = fs.readFileSync(file, 'utf8');
  const transpiled = ts.transpileModule(source, {
    fileName: file,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: false,
      removeComments: false,
    },
    reportDiagnostics: true,
  });
  const errors = (transpiled.diagnostics || []).filter((d) => d.category === ts.DiagnosticCategory.Error);
  if (errors.length > 0) {
    const msgs = errors.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')).join('\n');
    throw new Error(`TypeScript transpile error in ${rel}:\n${msgs}`);
  }
  fs.writeFileSync(outPath, rewriteRelativeImports(transpiled.outputText), 'utf8');
}

// Copy stylesheet
fs.copyFileSync(path.join(SRC_TS_ROOT, 'styles.css'), path.join(OUT_ROOT, 'styles.css'));

// Transform and write HTML shell
const rawHtml = fs.readFileSync(path.join(SRC_ROOT, 'index.html'), 'utf8');
const builtHtml = rawHtml
  .replace('href="/src/styles.css"', 'href="/invitations/styles.css"')
  .replace('src="/src/main.ts"', 'src="/invitations/js/main.js"')
  .replace(/\/src\/assets\/images\//g, '/invitations/images/');
fs.writeFileSync(path.join(OUT_ROOT, 'index.html'), builtHtml, 'utf8');

console.log(`Built wedding invitation module: ${tsFiles.length} TS modules -> public/invitations/`);
