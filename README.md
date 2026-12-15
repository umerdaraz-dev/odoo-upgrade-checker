# Odoo Upgrade Checker

Find what breaks in a custom Odoo module before you upgrade it, from **Odoo 16, 17, 18 or 19 to Odoo 20**.

**Use it in your browser, free:** https://devbyumer.com/tools/odoo-upgrade-checker.html
Your code never leaves your computer: the scan runs locally in the page.

## What it checks

The checker compares your module against a map of the real **Odoo Community 16.0 to 20.0 source code**, built from the official `odoo/odoo` branches, and against the rewrite rules Odoo ships in `odoo/upgrade_code/`.

| Area | Examples of what it finds |
|---|---|
| Manifest | wrong version series, `depends` on removed modules (`stock_picking_batch`, `hr_contract`, `web_editor`…), moved asset paths |
| Python | inherited models that no longer exist, overrides of removed methods (`name_get`, `check_access_rights`, `toggle_active`…), removed fields, broken imports, `create(self, vals)` that receives a list from Odoo 19, `_sql_constraints`, `_cr`/`_uid`/`_context` |
| XML views | fields that no longer exist on the view's model, XPath anchors that are gone, removed XML IDs, `attrs`/`states`, `<tree>`, `t-esc`/`t-raw`, removed widgets |
| JavaScript | imports from files that were removed, names a module no longer exports (for example Owl 3 in Odoo 20), removed services such as `rpc`, 3-argument `patch()` |
| Security | `ir.model.access.csv` and `ir.rule` rows that must become `ir.access` in Odoo 20 |

Where Odoo moved something, the report says where to (for example `archParseBoolean` → `exprToBoolean` in `@web/core/utils/strings`).

## Files

| File | What it is |
|---|---|
| `checker-engine.js` | The scanner (browser and Node.js) |
| `odoo-diff.json` | What exists in each Odoo Community version, 16.0 to 20.0 |
| `scan.js` | Command-line example |
| `fetch.sh`, `extract.py`, `build_db.py` | Rebuild the data from the Odoo source |

## Command line

```bash
node scan.js ./my_module 18 20
```

Prints every finding with severity, file, line, the code and the fix. Requires Node.js 18+, no dependencies.

## Use the engine in your own tool

```js
const Engine = require('./checker-engine.js');
const db = require('./odoo-diff.json');
const { findings, stats } = Engine.create(db).scan(
  [{ path: 'my_module/models/sale.py', text: '...' }], 18, 20);
```

`checker-engine.js` also works in the browser as `OdooUpgradeEngine`.

## How the data is built

`fetch.sh`, `extract.py` and `build_db.py` rebuild `odoo-diff.json` from the Odoo source:

```bash
./fetch.sh 16.0 ; ./fetch.sh 17.0 ; ./fetch.sh 18.0 ; ./fetch.sh 19.0 ; ./fetch.sh 20.0
for v in 16.0 17.0 18.0 19.0 20.0; do (cd $v && git show HEAD:addons/web/static/lib/owl/owl.js > ../owl-$v.js); done
mkdir -p out && for v in 16.0 17.0 18.0 19.0 20.0; do python3 extract.py $v out/$v.json; done
python3 build_db.py   # rewrites odoo-diff.json
```

It parses models, fields, methods, XML IDs, Python modules and JavaScript exports with Python's AST and records which versions contain each one.

## Limits

- **Community only.** A model or field that moved to Enterprise will be reported as missing. Check those against your edition.
- It finds code that **will break**. It cannot tell you that a method still exists but now behaves differently; that still needs testing on a copy of your database.

## Guides

- [Odoo 18 to 20 migration: every renamed field, model and method](https://devbyumer.com/blog/odoo-18-to-20-migration.html)
- [Odoo 20 breaking changes for custom modules](https://devbyumer.com/blog/odoo-20-breaking-changes.html)
- [Odoo upgrade and migration checklist](https://devbyumer.com/blog/odoo-migration-checklist.html)

## Author

Built by [Umer Daraz](https://devbyumer.com), Odoo consultant and developer. Need a module ported to Odoo 20? [Get in touch](https://devbyumer.com/#contact).

Issues and pull requests are welcome, especially false positives with a small example.

## License

[AGPL-3.0](LICENSE): free to use, study and change. If you build on it, including in a hosted service, your version must be published under the same license. Odoo is a trademark of Odoo S.A.; this project is not affiliated with Odoo S.A.
