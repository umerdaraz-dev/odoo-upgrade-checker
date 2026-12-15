/* Odoo upgrade checker engine (devbyumer.com).
 * Compares a custom module against data extracted from Odoo Community 16.0-20.0
 * source (models, fields, methods, XML ids, Python/JS modules and exports,
 * JS registries) plus rules taken from Odoo's own odoo/upgrade_code scripts.
 * Runs in the browser and in Node (for tests). No network, no DOM.
 */
(function (root) {
'use strict';

function create(db) {
  var VERS = db.v, ALL = (1 << VERS.length) - 1;
  function bit(v) { return 1 << VERS.indexOf(v); }
  function has(mask, v) { return (mask & bit(v)) !== 0; }
  function gone(mask, from, to) { return has(mask, from) && !has(mask, to); }
  function g(obj, a, b) { var x = obj[a]; return x && x[b]; }
  function vname(v) { return v + '.0'; }

  var mod = function (m) { return db.mod[m] !== undefined ? db.mod[m] : ALL; };
  var mdl = function (m) { return db.mdl[m] !== undefined ? db.mdl[m] : ALL; };
  var known = {}; // models seen in any version
  Object.keys(db.mdl).forEach(function (m) { known[m] = 1; });
  Object.keys(db.fld).forEach(function (m) { known[m] = 1; });
  Object.keys(db.mth).forEach(function (m) { known[m] = 1; });
  Object.keys(db.mthb).forEach(function (m) { known[m] = 1; });

  function fld(m, f) {
    if (db.basef[f] !== undefined || f === 'id' || f === 'display_name') return ALL;
    var x = g(db.fld, m, f);
    return x !== undefined ? x : mdl(m);
  }
  function mth(m, x) {
    var b = db.base[x];
    if (b !== undefined) {               // a BaseModel method name: chain | base
      var c = g(db.mthb, m, x) || 0;
      return b | c;
    }
    var y = g(db.mth, m, x);
    return y !== undefined ? y : mdl(m);
  }
  function xid(full) {
    var i = full.indexOf('.');
    if (i < 0) return ALL;
    var mo = full.slice(0, i), id = full.slice(i + 1);
    var x = g(db.xid, mo, id);
    return x !== undefined ? x : mod(mo);
  }
  function tpl(name) {
    if (db.tpl[name] !== undefined) return db.tpl[name];
    var i = name.indexOf('.');
    return i > 0 ? mod(name.slice(0, i)) : ALL;
  }
  function jsmod(id) {
    if (db.js[id] !== undefined) return db.js[id];
    var m = id.replace(/^@/, '').split('/')[0];
    return mod(m);
  }
  function jsname(id, n) {
    var x = g(db.jsn, id, n);
    return x !== undefined ? x : jsmod(id);
  }
  function jsdyn(id, v) { return db.jsdyn[id] !== undefined && has(db.jsdyn[id], v); }
  function pymod(p) {
    if (db.py[p] !== undefined) return db.py[p];
    var m = /^odoo\.addons\.(\w+)/.exec(p);
    return m ? mod(m[1]) : ALL;
  }
  function pyname(p, n) {
    var x = g(db.pyn, p, n);
    return x !== undefined ? x : pymod(p);
  }
  function pydyn(p, v) { return db.pydyn[p] !== undefined && has(db.pydyn[p], v); }
  function reg(cat, k) { var r = db.reg[cat] || {}; return r[k] !== undefined ? r[k] : ALL; }
  function hint(kind, key) { return db.hint[kind + ':' + key]; }

  /* ---------------- helpers ---------------- */
  function lineAt(text, idx) {
    var n = 1;
    for (var i = 0; i < idx && i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
    return n;
  }
  function lineText(text, line) { return (text.split('\n')[line - 1] || '').trim().slice(0, 180); }
  function strs(s) {
    var out = [], re = /(['"])((?:\\.|(?!\1).)*)\1/g, m;
    while ((m = re.exec(s))) out.push(m[2]);
    return out;
  }
  function stripPyComments(t) {
    // blank out comments and docstrings so patterns don't fire inside them (keeps offsets)
    return t.replace(/("""|''')[\s\S]*?\1/g, function (s) { return s.replace(/[^\n]/g, ' '); })
            .replace(/(^|[^'"\w])#[^\n]*/g, function (s, p) { return p + s.slice(p.length).replace(/./g, ' '); });
  }
  function stripJsComments(t) {
    return t.replace(/\/\*[\s\S]*?\*\//g, function (s) { return s.replace(/[^\n]/g, ' '); })
            .replace(/(^|[^:'"\\])\/\/[^\n]*/g, function (s, p) { return p + s.slice(p.length).replace(/./g, ' '); });
  }

  /* ---------------- scanning ---------------- */
  function scan(files, from, to) {
    var out = [], stats = { py: 0, xml: 0, js: 0, csv: 0, manifest: 0, other: 0, models: 0, views: 0, jsImports: 0 };
    var T = vname(to);
    function add(sev, cat, title, fix, path, text, idx, extra) {
      var line = typeof idx === 'number' ? lineAt(text, idx) : (idx && idx.line) || 1;
      out.push({ sev: sev, cat: cat, title: title, fix: fix || '', path: path, line: line,
                 code: lineText(text, line), src: (extra && extra.src) || 'odoo-source' });
    }
    // custom names defined by the uploaded module itself (never report these as removed)
    var ownMethods = {}, ownFields = {}, ownModels = {}, ownXmlIds = {};
    files.forEach(function (f) {
      if (/\.py$/.test(f.path)) {
        var t = f.text, m, re = /^\s+def\s+(\w+)\s*\(/gm;
        while ((m = re.exec(t))) ownMethods[m[1]] = 1;
        re = /^\s+(\w+)\s*=\s*fields\.\w+\(/gm;
        while ((m = re.exec(t))) ownFields[m[1]] = 1;
        re = /_name\s*=\s*['"]([\w.]+)['"]/g;
        while ((m = re.exec(t))) ownModels[m[1]] = 1;
      } else if (/\.xml$/.test(f.path)) {
        var mm, r2 = /\bid=["']([\w.\-]+)["']/g;
        while ((mm = r2.exec(f.text))) ownXmlIds[mm[1]] = 1;
      }
    });
    var moduleNames = {};
    files.forEach(function (f) { var p = f.path.split('/'); var i = p.indexOf('__manifest__.py'); if (i > 0) moduleNames[p[i - 1]] = 1; });
    function isOwnXid(full) { var i = full.indexOf('.'); return i < 0 || moduleNames[full.slice(0, i)]; }

    files.forEach(function (f) {
      var p = f.path, t = f.text;
      if (/__manifest__\.py$|__openerp__\.py$/.test(p)) { stats.manifest++; manifest(p, t); }
      else if (/\.py$/.test(p)) { stats.py++; python(p, t); }
      else if (/\.xml$/.test(p)) { stats.xml++; if (/\/static\//.test(p)) owlXml(p, t); else xml(p, t); }
      else if (/\.js$/.test(p)) { stats.js++; javascript(p, t); }
      else if (/\.csv$/.test(p)) { stats.csv++; csv(p, t); }
      else stats.other++;
    });

    /* ---- manifest ---- */
    function manifest(p, t) {
      var m = /['"]version['"]\s*:\s*['"](\d+)\.0/.exec(t);
      if (m && +m[1] !== to) {
        add(+m[1] < to ? 'high' : 'low', 'Manifest', 'Manifest version is ' + m[1] + '.0, not ' + T,
            'Set "version": "' + T + '.1.0.0". With the wrong series Odoo marks the module as not installable.', p, t, m.index, { src: 'rule' });
      }
      if (/__openerp__/.test(p)) add('high', 'Manifest', '__openerp__.py manifest', 'Rename it to __manifest__.py.', p, t, 0, { src: 'rule' });
      var d = /['"]depends['"]\s*:\s*\[([\s\S]*?)\]/.exec(t);
      if (d) {
        strs(d[1]).forEach(function (dep) {
          var mk = mod(dep);
          if (gone(mk, from, to)) {
            var idx = d.index + d[0].indexOf(dep);
            add('high', 'Manifest', 'Depends on "' + dep + '", which is not in Odoo ' + T + ' Community',
                'Remove or replace this dependency. The module was removed, merged into another module, or moved to Enterprise.', p, t, idx);
          }
        });
      }
      var ai = t.search(/['"]assets['"]\s*:/);
      var a = ai >= 0 ? { index: ai, 0: t.slice(ai), 1: t.slice(ai) } : null;
      if (a) strs(a[1]).forEach(function (s) {
        var mm = /^(\w+)\/static\/src\/(.+)\.js$/.exec(s);
        if (mm && !moduleNames[mm[1]]) {
          var id = '@' + mm[1] + '/' + mm[2];
          if (gone(jsmod(id), from, to)) add('high', 'Manifest', 'Asset "' + s + '" no longer exists in Odoo ' + T, hintTxt('js', id), p, t, a.index + a[0].indexOf(s));
        }
      });
    }
    function hintTxt(kind, key, dflt) {
      var h = hint(kind, key);
      return h ? 'Possibly renamed or moved to: ' + h + '.' : (dflt || 'Check the ' + T + ' source for its replacement.');
    }

    /* ---- python ---- */
    var reportedCalls = {};
    function python(p, raw) {
      var t = stripPyComments(raw);
      reportedCalls = {};
      // imports
      var m, re = /^\s*from\s+(odoo(?:\.[\w.]+)?)\s+import\s+(\([\s\S]*?\)|[^\n]+)/gm;
      while ((m = re.exec(t))) {
        var path = m[1], names = m[2].replace(/[()\n\\]/g, ' ').split(',').map(function (s) { return s.trim().split(/\s+as\s+/)[0].trim(); }).filter(Boolean);
        if (path === 'odoo') {               // namespace package from 19.0: check each submodule
          names.forEach(function (n) {
            var sub = 'odoo.' + n;
            if (db.py[sub] !== undefined && gone(db.py[sub], from, to)) add('high', 'Python', '"' + sub + '" no longer exists in Odoo ' + T, importHint(sub, n), p, raw, m.index);
          });
          continue;
        }
        var pm = pymod(path);
        if (path.indexOf('odoo.addons.') === 0) {
          var am = path.split('.')[2];
          if (moduleNames[am]) continue;
        }
        if (gone(pm, from, to)) {
          add('high', 'Python', 'Import of "' + path + '" fails: module not in Odoo ' + T, 'Find where this moved in ' + T + ' and update the import.', p, raw, m.index);
          continue;
        }
        names.forEach(function (n) {
          if (n === '*' || pydyn(path, to)) return;
          var full = path + '.' + n;
          if (db.py[full] !== undefined) {            // importing a submodule
            if (gone(db.py[full], from, to)) add('high', 'Python', '"' + full + '" no longer exists in Odoo ' + T, importHint(full, n), p, raw, m.index);
            return;
          }
          if (gone(pyname(path, n), from, to)) {
            var ph = hint('pyn', path + ':' + n);
            add('high', 'Python', '"' + n + '" can no longer be imported from ' + path, ph ? 'Use: ' + ph + '.' : importHint(path, n), p, raw, m.index);
          }
        });
      }
      re = /^\s*import\s+(odoo\.[\w.]+)/gm;
      while ((m = re.exec(t))) if (gone(pymod(m[1]), from, to)) add('high', 'Python', 'Import of "' + m[1] + '" fails in Odoo ' + T, '', p, raw, m.index);
      // attribute use on odoo namespaces: tools.x, api.x, fields.X, models.X, osv.expression
      [['tools', 'odoo.tools'], ['api', 'odoo.api'], ['fields', 'odoo.fields'], ['models', 'odoo.models']].forEach(function (pair) {
        var r = new RegExp('\\b' + pair[0] + '\\.(\\w+)', 'g'), mm;
        while ((mm = r.exec(t))) {
          if (pydyn(pair[1], to)) break;
          var nm = pyname(pair[1], mm[1]);
          if (gone(nm, from, to) && db.py[pair[1] + '.' + mm[1]] === undefined)
            add('high', 'Python', pair[0] + '.' + mm[1] + ' no longer exists in Odoo ' + T, importHint(pair[1], mm[1]), p, raw, mm.index);
        }
      });
      // classes
      var classRe = /^class\s+(\w+)\s*\(([^)]*)\)\s*:/gm, cm, starts = [];
      while ((cm = classRe.exec(t))) starts.push({ name: cm[1], bases: cm[2], idx: cm.index });
      starts.forEach(function (c, i) {
        var end = i + 1 < starts.length ? starts[i + 1].idx : t.length;
        pyClass(p, raw, t, c, t.slice(c.idx, end), c.idx);
      });
      // module-wide patterns
      pyRules(p, raw, t);
    }
    function importHint(path, n) {
      var manual = {
        'odoo.osv': 'odoo.osv was removed. For domains use "from odoo.fields import Domain" and combine with &, | and ~ (or Domain.AND / Domain.OR).',
        'odoo.osv.expression': 'Use "from odoo.fields import Domain" and combine domains with &, | and ~ (or Domain.AND / Domain.OR).',
        'odoo.tools.ormcache_context': 'Use @tools.ormcache and pass the context keys explicitly, for example self.env.context.get("lang").'
      };
      return manual[path] || manual[path + '.' + n] || 'Look up where "' + n + '" lives in ' + T + ' and update the import.';
    }
    function pyClass(p, raw, t, c, body, off) {
      var name = /^\s+_name\s*=\s*['"]([\w.]+)['"]/m.exec(body);
      var inh = /^\s+_inherit\s*=\s*(\[[\s\S]*?\]|\([\s\S]*?\)|['"][\w.]+['"])/m.exec(body);
      var inherits = inh ? strs(inh[1]) : [];
      if (!name && !inherits.length) return;
      stats.models++;
      var model = name ? name[1] : inherits[0];
      var parents = inherits.filter(function (x) { return x !== model; });
      var isStd = known[model] && !(name && ownModels[model] && !inherits.length && !db.mdl[model]);
      var checkModels = isStd ? [model] : parents.filter(function (x) { return known[x]; });
      // model existence
      inherits.concat(name && !ownModels[model] ? [model] : []).forEach(function (mname) {
        if (gone(mdl(mname), from, to)) {
          var at = body.indexOf(mname);
          add('high', 'Python', 'Model "' + mname + '" no longer exists in Odoo ' + T + ' Community',
              'The model was removed, renamed, or moved to Enterprise. Find its replacement before porting this class.', p, raw, off + Math.max(at, 0));
        }
      });
      var alive = checkModels.filter(function (x) { return !gone(mdl(x), from, to); });
      if (!alive.length) return;
      function methodGone(x) {
        // gone if it existed on some checked model in `from` and on none of them in `to`
        var was = false, still = false;
        alive.forEach(function (mm) { var k = mth(mm, x); if (has(k, from)) was = true; if (has(k, to)) still = true; });
        return was && !still;
      }
      function fieldGone(f) {
        if (ownFields[f]) return false;
        var was = false, still = false;
        alive.forEach(function (mm) { var k = fld(mm, f); if (has(k, from)) was = true; if (has(k, to)) still = true; });
        return was && !still;
      }
      function mhint(x) {
        var h; alive.forEach(function (mm) { h = h || hint('mth', mm + '|' + x); });
        return h || hint('mth', '*|' + x);
      }
      function fhint(f) { var h; alive.forEach(function (mm) { h = h || hint('fld', mm + '|' + f); }); return h; }
      var label = isStd ? model : model + ' (via ' + alive.join(', ') + ')';
      // method overrides
      var dre = /^(\s+)def\s+(\w+)\s*\(([^)]*)\)/gm, dm;
      while ((dm = dre.exec(body))) {
        var mname = dm[2];
        if (/^__/.test(mname)) continue;
        if (methodGone(mname)) {
          reportedCalls[mname] = 1;
          var h = mhint(mname);
          add('high', 'Python', label + '.' + mname + '() no longer exists in Odoo ' + T + ': your override is never called',
              h ? 'Move this logic to ' + h + '.' : 'Find the method that replaced it in ' + T + ' and move your logic there.', p, raw, off + dm.index);
        }
        // create() signature
        if (mname === 'create') {
          var before = body.slice(Math.max(0, dm.index - 200), dm.index);
          var decos = before.split('\n').slice(-4).join('\n');
          var params = dm[3].split(',').map(function (s) { return s.trim(); });
          var single = params.length >= 2 && !/list|multi/i.test(params[1]) && !/model_create_multi/.test(decos);
          if (single && to >= 19) add('high', 'Python', 'create(self, ' + params[1] + ') receives a list of dicts in Odoo ' + T,
              'From 19.0, @api.model on create is turned into @api.model_create_multi, so "' + params[1] + '" is a list. Use @api.model_create_multi and loop: for vals in vals_list: ...', p, raw, off + dm.index);
          else if (single && to >= 17) add('low', 'Python', 'Single-record create() is deprecated',
              'Odoo logs "not overriding the create method in batch". Switch to @api.model_create_multi with vals_list now; it becomes mandatory in 19.0.', p, raw, off + dm.index);
        }
      }
      // decorators: depends / onchange / constrains
      var are = /@api\.(depends|onchange|constrains)\(([\s\S]*?)\)\s*\n/g, am;
      while ((am = are.exec(body))) {
        strs(am[2]).forEach(function (s) {
          var first = s.split('.')[0];
          if (fieldGone(first)) {
            var h = fhint(first);
            add('high', 'Python', '@api.' + am[1] + ' uses field "' + first + '", removed from ' + label + ' in Odoo ' + T,
                h ? 'Possibly renamed to "' + h + '".' : 'Update or remove this dependency.', p, raw, off + am.index);
          }
        });
      }
      // field definitions: comodels and related
      var fre = /^\s+(\w+)\s*=\s*fields\.(\w+)\(([\s\S]*?)\)\s*$/gm, fm;
      while ((fm = fre.exec(body))) {
        var args = fm[3];
        if (/^(Many2one|One2many|Many2many)$/.test(fm[2])) {
          var cm2 = /^\s*(?:comodel_name\s*=\s*)?['"]([\w.]+)['"]/.exec(args);
          if (cm2 && gone(mdl(cm2[1]), from, to)) add('high', 'Python', 'Field "' + fm[1] + '" points to model "' + cm2[1] + '", which no longer exists in Odoo ' + T, '', p, raw, off + fm.index);
        }
        var rel = /related\s*=\s*['"]([\w.]+)['"]/.exec(args);
        if (rel && fieldGone(rel[1].split('.')[0])) add('high', 'Python', 'related="' + rel[1] + '" starts from a field removed in Odoo ' + T, '', p, raw, off + fm.index);
        if (/\bgroup_operator\s*=/.test(args) && to >= 20) add('high', 'Python', 'group_operator= is ignored in Odoo ' + T, 'Rename it to aggregator=. Odoo 20 logs "unknown parameter" and falls back to the default aggregation.', p, raw, off + fm.index, { src: 'rule' });
      }
      // self.<method>( and self.<field>
      var sre = /\bself\.(\w+)(\s*\()?/g, sm, seen = {};
      while ((sm = sre.exec(body))) {
        var nme = sm[1], call = !!sm[2];
        if (seen[nme + call] || ownMethods[nme] || ownFields[nme] || /^(env|_\w*|ids|id)$/.test(nme)) continue;
        seen[nme + call] = 1;
        if (call && methodGone(nme)) {
          reportedCalls[nme] = 1;
          var hh = mhint(nme);
          add('high', 'Python', 'Calls self.' + nme + '(), which no longer exists on ' + label + ' in Odoo ' + T, hh ? 'Use ' + hh + '.' : '', p, raw, off + sm.index);
        } else if (!call && fieldGone(nme)) {
          var fh = fhint(nme);
          add('medium', 'Python', 'Uses self.' + nme + ', a field removed from ' + label + ' in Odoo ' + T, fh ? 'Possibly renamed to "' + fh + '".' : '', p, raw, off + sm.index);
        }
      }
    }
    function pyRules(p, raw, t) {
      var m, re;
      // env['model'] and env.ref('module.xmlid')
      re = /\benv\[\s*['"]([\w.]+)['"]\s*\](?:\.sudo\([^)]*\)|\.with_\w+\([^)]*\))*(?:\.(\w+)\s*\()?/g;
      while ((m = re.exec(t))) {
        if (ownModels[m[1]]) continue;
        if (gone(mdl(m[1]), from, to)) add('high', 'Python', 'env["' + m[1] + '"]: model no longer exists in Odoo ' + T, '', p, raw, m.index);
        else if (m[2] && !ownMethods[m[2]] && gone(mth(m[1], m[2]), from, to)) {
          var h = hint('mth', m[1] + '|' + m[2]) || hint('mth', '*|' + m[2]);
          add('high', 'Python', m[1] + '.' + m[2] + '() no longer exists in Odoo ' + T, h ? 'Use ' + h + '.' : '', p, raw, m.index);
        }
      }
      re = /\.ref\(\s*['"]([\w]+\.[\w.\-]+)['"]/g;
      while ((m = re.exec(t))) if (!isOwnXid(m[1]) && gone(xid(m[1]), from, to)) add('high', 'Python', 'env.ref("' + m[1] + '"): record no longer exists in Odoo ' + T, hintTxt('xid', m[1]), p, raw, m.index);
      // removed BaseModel methods called on any recordset
      re = /\.(\w*_\w+)\s*\(/g;
      var done = {};
      while ((m = re.exec(t))) {
        var x = m[1];
        if (done[x] || reportedCalls[x] || ownMethods[x] || db.base[x] === undefined) continue;
        if (gone(db.base[x], from, to)) {
          done[x] = 1;
          var hh = hint('mth', '*|' + x);
          add('high', 'Python', '.' + x + '() was removed from all models in Odoo ' + T, hh ? 'Use ' + hh + '.' : '', p, raw, m.index);
        }
      }
      // rules from Odoo's upgrade_code scripts and framework changes (verified in source)
      var rules = [
        [19, 'high', /_sql_constraints\s*=/g, '_sql_constraints is ignored from Odoo 19', 'Odoo only logs a warning and does not create the constraint. Declare models.Constraint / models.Index attributes instead (upgrade_code 18.1-00-sql-constraint).'],
        [19, 'high', /@http\.route\([^)]*type\s*=\s*['"]json['"]/g, 'type="json" routes must be type="jsonrpc"', 'Odoo 19 renamed JSON-RPC routes (upgrade_code 18.1-02-route-jsonrpc).'],
        [19, 'medium', /\.\b_(cr|uid|context)\b/g, 'self._cr / _uid / _context are deprecated', 'Use self.env.cr, self.env.uid and self.env.context (upgrade_code 18.5-00-deprecated-properties).'],
        [20, 'high', /\bregistry\.clear_cache\b/g, 'registry.clear_cache() no longer exists in Odoo 20', 'Use transaction.invalidate_ormcache (upgrade_code 19.4-00-ormcache-on-transaction).'],
        [20, 'high', /\b_table_query\b/g, '_table_query was removed in Odoo 20', 'Rebuild this SQL-view model with the 20.0 approach.'],
        [20, 'medium', /\btools\.ormcache\b|from\s+odoo\.tools\s+import\s+[^\n]*\bormcache\b/g, 'ormcache from odoo.tools is deprecated in Odoo 20', 'Odoo 20 warns "Since 20.0 import ormcache from odoo.api". Use @api.ormcache.'],
        [20, 'low', /^\s{4}_rec_names_search\s*=\s*\[/gm, '_rec_names_search should be a tuple', 'Write it as a tuple (upgrade_code 19.5-00-tuple-rec_names_search).']
      ];
      rules.forEach(function (r) {
        if (!(r[0] > from && r[0] <= to)) return;
        var mm = r[2].exec(t); r[2].lastIndex = 0;
        if (mm) add(r[1], 'Python', r[3], r[4], p, raw, mm.index, { src: 'rule' });
      });
    }

    /* ---- server XML (views, data, reports) ---- */
    function xml(p, t) {
      var m, re;
      // records of removed models
      re = /<record\b[^>]*\bmodel=["']([\w.]+)["']/g;
      while ((m = re.exec(t))) if (!ownModels[m[1]] && !/^ir\.(rule|model\.access)$/.test(m[1]) && gone(mdl(m[1]), from, to)) add('high', 'XML', 'Record of model "' + m[1] + '", which no longer exists in Odoo ' + T, '', p, t, m.index);
      // view records: model + arch field names
      re = /<record\b[^>]*\bmodel=["']ir\.ui\.view["'][^>]*>([\s\S]*?)<\/record>/g;
      while ((m = re.exec(t))) {
        stats.views++;
        var rec = m[1], base = m.index + m[0].indexOf(rec);
        var vm = /<field\s+name=["']model["'][^>]*>\s*([\w.]+)\s*</.exec(rec);
        if (!vm || ownModels[vm[1]] || gone(mdl(vm[1]), from, to)) continue;
        var model = vm[1], fr = /<field\b[^>]*\bname=["'](\w+)["']/g, f, seenF = {};
        var archStart = rec.search(/<field\s+name=["']arch["']/);
        if (archStart < 0) continue;
        fr.lastIndex = archStart + 10;
        while ((f = fr.exec(rec))) {
          var fn = f[1];
          if (seenF[fn] || ownFields[fn]) continue;
          seenF[fn] = 1;
          if (gone(fld(model, fn), from, to)) {
            var h = hint('fld', model + '|' + fn);
            add('high', 'XML', 'View uses field "' + fn + '", which no longer exists on ' + model + ' in Odoo ' + T,
                (h ? 'Possibly renamed to "' + h + '". ' : '') + 'The view will fail validation at install.', p, t, base + f.index);
          }
        }
        var xr = /@name=['"](\w+)['"]/g, xp;
        while ((xp = xr.exec(rec))) {
          if (seenF[xp[1]] || ownFields[xp[1]]) continue;
          seenF[xp[1]] = 1;
          if (gone(fld(model, xp[1]), from, to)) add('high', 'XML', 'XPath anchor "' + xp[1] + '" is a field removed from ' + model + ' in Odoo ' + T, 'The parent view no longer contains it, so the inheritance fails.', p, t, base + xp.index);
        }
      }
      // references to xml ids
      re = /\b(?:ref|inherit_id|parent|action|t-call|groups)=["']([^"']+)["']|%\(([\w.]+)\)d/g;
      var seenX = {};
      while ((m = re.exec(t))) {
        (m[1] || m[2]).split(',').forEach(function (raw) {
          var id = raw.trim().replace(/^!/, '');
          if (!/^\w+\.[\w.\-]+$/.test(id) || isOwnXid(id) || seenX[id]) return;
          seenX[id] = 1;
          if (gone(xid(id), from, to)) add('high', 'XML', 'Reference to "' + id + '", which no longer exists in Odoo ' + T, hintTxt('xid', id), p, t, m.index);
        });
      }
      // widgets and client actions
      re = /\bwidget=["']([\w.\-]+)["']/g;
      while ((m = re.exec(t))) if (gone(reg('fields', m[1]), from, to) && gone(reg('view_widgets', m[1]), from, to)) add('high', 'XML', 'Widget "' + m[1] + '" no longer exists in Odoo ' + T, 'Pick the replacement widget from the ' + T + ' field registry.', p, t, m.index);
      re = /<widget\b[^>]*\bname=["']([\w.\-]+)["']/g;
      while ((m = re.exec(t))) if (gone(reg('view_widgets', m[1]), from, to)) add('high', 'XML', 'View widget "' + m[1] + '" no longer exists in Odoo ' + T, '', p, t, m.index);
      re = /<field\s+name=["']tag["']\s*>\s*([\w.\-]+)\s*</g;
      while ((m = re.exec(t))) if (gone(reg('actions', m[1]), from, to)) add('high', 'XML', 'Client action "' + m[1] + '" no longer exists in Odoo ' + T, '', p, t, m.index);
      // rules (source-verified)
      var rules = [
        [17, 'high', /\sattrs\s*=\s*["']/g, 'attrs= was removed from views', 'Use direct attributes: invisible="state == \'done\'", readonly="...", required="...".'],
        [17, 'high', /<(?:field|button)\b[^>]*\sstates\s*=\s*["']/g, 'states= was removed from fields and buttons', 'Replace with invisible="state not in (...)".'],
        [18, 'high', /<tree\b/g, '<tree> views are renamed <list>', 'Rename <tree> to <list> (upgrade_code 17.5-01-tree-to-list).'],
        [18, 'medium', /name=["']view_mode["'][^>]*>[^<]*\btree\b/g, 'view_mode still uses "tree"', 'Use "list" (upgrade_code 17.5-01-tree-to-list).'],
        [20, 'high', /model=["']ir\.rule["']/g, 'ir.rule records are merged into ir.access', 'Convert to ir.access rows with an operation and a domain, then retest every user role (upgrade_code 19.4-00-ir-access).'],
        [20, 'high', /\st-(?:esc|raw)\s*=/g, 't-esc / t-raw are no longer compiled by QWeb in Odoo 20', 'Use t-out. Print every report and compare with the old output.'],
        [20, 'medium', /<t\b[^>]*\bt-call=[^>]*>\s*<t\b[^>]*\bt-set=/g, 't-set inside a t-call body', 'Pass values as attributes of the t-call (upgrade_code 19.1-00-t-call).'],
        [20, 'high', /type=["']base64["'][^>]*\bfile=/g, 'type="base64" with file= in data XML', 'Use type="bytes" (upgrade_code 19.3-00-base64-in-xml).'],
        [20, 'medium', /\s(?:start|end)_(?:month|year)\s*=/g, 'Date filter range attributes are no longer accepted', 'Remove start_month / end_month / start_year / end_year (upgrade_code 20.0-00-search-date-filters).'],
        [20, 'low', /["'\s]fa fa-[\w-]+/g, 'Font Awesome icon classes', 'Odoo 20 uses Material Symbols (upgrade_code 19.5-00-material-symbols-icons).']
      ];
      rules.forEach(function (r) {
        if (!(r[0] > from && r[0] <= to)) return;
        var mm = r[2].exec(t); r[2].lastIndex = 0;
        if (mm) add(r[1], 'XML', r[3], r[4], p, t, mm.index, { src: 'rule' });
      });
    }

    /* ---- OWL templates in static/src ---- */
    function owlXml(p, t) {
      var m, re = /\bt-inherit=["']([\w.\-]+)["']/g;
      while ((m = re.exec(t))) if (!isOwnXid(m[1]) && gone(tpl(m[1]), from, to)) add('high', 'JavaScript', 'Template "' + m[1] + '" that you inherit no longer exists in Odoo ' + T, 'Find the new template name in ' + T + ' and update t-inherit.', p, t, m.index);
      re = /\bt-call=["']([\w.\-]+)["']/g;
      while ((m = re.exec(t))) if (!isOwnXid(m[1]) && gone(tpl(m[1]), from, to)) add('high', 'JavaScript', 't-call to "' + m[1] + '", which no longer exists in Odoo ' + T, '', p, t, m.index);
      if (to >= 20 && from < 20) {
        if ((m = /\st-portal=/.exec(t))) add('high', 'JavaScript', 't-portal is not supported by Owl 3 (Odoo 20)', 'Use t-custom-portal with the compatibility layer, then migrate to Owl 3 portals.', p, t, m.index, { src: 'rule' });
        if ((m = /\st-model=/.exec(t))) add('high', 'JavaScript', 't-model changed in Owl 3 (Odoo 20)', 'Use t-custom-model with the compatibility layer, or t-model with signals.', p, t, m.index, { src: 'rule' });
      }
      if (to >= 18 && from < 18 && (m = /<tree\b/.exec(t))) add('medium', 'JavaScript', '<tree> in a template', 'Views use <list> from 18.0.', p, t, m.index, { src: 'rule' });
    }

    /* ---- javascript ---- */
    function javascript(p, raw) {
      var t = stripJsComments(raw), m;
      var re = /\bimport\s+(?:([\w$]+)\s*,?\s*)?(?:\{([^}]*)\})?\s*(?:\*\s*as\s+[\w$]+\s*)?from\s*["']([^"']+)["']/g;
      while ((m = re.exec(t))) {
        stats.jsImports++;
        var id = m[3];
        if (id[0] !== '@') continue;
        var modn = id.slice(1).split('/')[0];
        if (moduleNames[modn]) continue;
        if (gone(jsmod(id), from, to)) {
          add('high', 'JavaScript', 'Import from "' + id + '" fails: file not in Odoo ' + T, hintTxt('js', id, 'Search the ' + T + ' source for the new location of what you import.'), p, raw, m.index);
          continue;
        }
        if (jsdyn(id, to)) continue;
        var names = [];
        if (m[1]) names.push('default');
        if (m[2]) m[2].split(',').forEach(function (s) { s = s.trim(); if (s) names.push(s.split(/\s+as\s+/)[0].trim()); });
        names.forEach(function (n) {
          var k = jsname(id, n);
          if (gone(k, from, to)) {
            var mv = id === '@odoo/owl' && db.owlmove[n];
            var jh = hint('jsn', id + ':' + n);
            add('high', 'JavaScript', '"' + n + '" is no longer exported by ' + id + ' in Odoo ' + T,
                mv ? 'Use ' + mv + ' (Odoo\'s owl3-migration upgrade script).' : jh ? 'Now available as ' + jh + '.' : 'Find where "' + n + '" moved in ' + T + '.', p, raw, m.index);
          }
        });
      }
      // services
      re = /useService\(\s*["']([\w.]+)["']\s*\)|services\.([\w]+)\b/g;
      var seenS = {};
      while ((m = re.exec(t))) {
        var s = m[1] || m[2];
        if (seenS[s]) continue; seenS[s] = 1;
        if (gone(reg('services', s), from, to)) add('high', 'JavaScript', 'Service "' + s + '" no longer exists in Odoo ' + T,
            s === 'rpc' ? 'Import rpc from "@web/core/network/rpc" and call rpc(route, params) directly.' : 'Find the replacement service in ' + T + '.', p, raw, m.index);
      }
      // registries you add to or read from
      re = /registry\.category\(\s*["'](fields|views|actions|view_widgets)["']\s*\)\s*\.(?:get|add)\(\s*["']([\w.\-]+)["']/g;
      while ((m = re.exec(t))) if (gone(reg(m[1], m[2]), from, to) && /\.get\(/.test(m[0])) add('high', 'JavaScript', 'Registry entry "' + m[2] + '" (' + m[1] + ') no longer exists in Odoo ' + T, '', p, raw, m.index);
      // source-verified rules
      var rules = [
        [17, 'high', /\bpatch\(\s*[\w$.]+\s*,\s*["'`][^"'`]*["'`]\s*,/g, 'patch() takes 2 arguments from Odoo 17', 'Odoo 17 changed patch(obj, name, extension) to patch(obj, extension). Remove the name argument.'],
        [17, 'medium', /\bodoo\.define\s*\(/g, 'Legacy odoo.define() module', 'Rewrite as an ES module (import / export) and Owl components.'],
        [20, 'high', /\bstatic\s+(?:props|defaultProps)\s*=/g, 'static props / defaultProps throw an error in Odoo 20', 'Owl 3 ignores them and Odoo\'s compatibility layer throws. Declare props with useProps({...}).'],
        [20, 'medium', /\buseEffect\s*\(/g, 'useEffect changed meaning in Owl 3', 'Odoo\'s migration script replaces it with useLayoutEffect from "@web/owl2/utils".']
      ];
      rules.forEach(function (r) {
        if (!(r[0] > from && r[0] <= to)) return;
        var mm = r[2].exec(t); r[2].lastIndex = 0;
        if (mm) add(r[1], 'JavaScript', r[3], r[4], p, raw, mm.index, { src: 'rule' });
      });
    }

    /* ---- security CSV ---- */
    function csv(p, t) {
      if (/ir\.model\.access\.csv$/.test(p)) {
        if (to >= 20 && from < 20) add('high', 'Security', 'ir.model.access.csv is merged into ir.access in Odoo 20', 'Convert to security/ir.access.csv with operation and domain columns (upgrade_code 19.4-00-ir-access), then test each role.', p, t, 0, { src: 'rule' });
        var lines = t.split('\n');
        lines.forEach(function (ln, i) {
          var cols = ln.split(',');
          if (i === 0 || cols.length < 3) return;
          var mm = /^model_(\w+)$/.exec((cols[2] || '').split('.').pop());
          // model_id:id is model_<name with dots replaced>; check against known models
          if (mm) {
            var cand = Object.keys(db.mdl).filter(function (k) { return k.replace(/\./g, '_') === mm[1]; })[0];
            if (cand && gone(mdl(cand), from, to)) add('high', 'Security', 'Access rule for model "' + cand + '", which no longer exists in Odoo ' + T, '', p, t, { line: i + 1 });
          }
        });
      }
    }

    // de-duplicate identical findings
    var seen = {}, res = [];
    out.forEach(function (f) { var k = f.title + '|' + f.path + '|' + f.line; if (!seen[k]) { seen[k] = 1; res.push(f); } });
    return { findings: res, stats: stats };
  }
  return { scan: scan };
}

var api = { create: create };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else root.OdooUpgradeEngine = api;
})(this);
