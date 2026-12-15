// Usage: node scan.js <path/to/module> <from> <to>   e.g. node scan.js ./my_module 18 20
const fs = require('fs'), path = require('path');
const E = require('./checker-engine.js');
const db = JSON.parse(fs.readFileSync(path.join(__dirname, 'odoo-diff.json'), 'utf8'));
const eng = E.create(db);
const [dir, from, to, quiet] = process.argv.slice(2);
const files = [];
(function walk(d) {
  for (const n of fs.readdirSync(d)) {
    const p = path.join(d, n);
    if (fs.statSync(p).isDirectory()) { if (!/^(\.git|i18n|tests|node_modules|lib)$/.test(n)) walk(p); }
    else if (/\.(py|xml|js|csv)$/.test(n)) files.push({ path: path.relative(path.dirname(dir), p), text: fs.readFileSync(p, 'utf8') });
  }
})(dir);
const t0 = Date.now();
const r = eng.scan(files, +from, +to);
const ms = Date.now() - t0;
const c = { high: 0, medium: 0, low: 0 };
r.findings.forEach(f => c[f.sev]++);
console.log(path.basename(dir), JSON.stringify(r.stats), JSON.stringify(c), ms + 'ms');
if (!quiet) r.findings.forEach(f => console.log(`  [${f.sev}] ${f.cat} ${f.title}\n      ${f.path}:${f.line}  ${f.code}${f.fix ? '\n      fix: ' + f.fix : ''}`));
