"""Extract the public surface of one Odoo Community version from its source tree.

Output (JSON): models (fields, methods, parents), BaseModel methods, python
modules with their top-level names, JS module ids with exports, OWL template
names, XML ids, module list, @odoo/owl exports.
"""
import ast, json, os, re, sys
from collections import defaultdict

ROOT = sys.argv[1]           # e.g. 20.0
OUT = sys.argv[2]

SKIP_DIRS = {'tests', 'static', 'i18n', 'demo', 'upgrades', 'migrations', '__pycache__'}

def addon_roots():
    for base in ('addons', 'odoo/addons'):
        p = os.path.join(ROOT, base)
        if not os.path.isdir(p):
            continue
        for mod in sorted(os.listdir(p)):
            mp = os.path.join(p, mod)
            if os.path.isfile(os.path.join(mp, '__manifest__.py')):
                yield mod, mp

def lit_str_list(node):
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return [node.value]
    if isinstance(node, (ast.List, ast.Tuple)):
        return [e.value for e in node.elts if isinstance(e, ast.Constant) and isinstance(e.value, str)]
    return []

def is_field_call(node):
    if not isinstance(node, ast.Call):
        return False
    f = node.func
    if isinstance(f, ast.Attribute) and isinstance(f.value, ast.Name) and f.value.id == 'fields':
        return True
    return False

models_fields = defaultdict(set)
models_methods = defaultdict(set)
models_parents = defaultdict(set)
models_defined = set()          # models with an explicit _name somewhere
base_methods = set()
base_fields = {'id', 'display_name', 'create_uid', 'create_date', 'write_uid', 'write_date'}
pymods = {}                     # dotted path -> {"n": [names], "dyn": bool}
xmlids = set()
modules = []
js = {}                         # module id -> {"e": [exports], "dyn": bool}
owl_templates = set()
regs = defaultdict(set)
REG_DIRECT = re.compile(r"registry\s*\.\s*category\(\s*[\"'](\w+)[\"']\s*\)\s*\.\s*add\(\s*[\"']([\w.\-]+)[\"']")
REG_VAR = re.compile(r"(\w+)\s*=\s*registry\s*\.\s*category\(\s*[\"'](\w+)[\"']\s*\)")
LEGACY_REG = re.compile(r"\b(field_registry|fieldRegistry|view_registry|viewRegistry|action_registry|actionRegistry)\s*\.\s*add\(\s*[\"']([\w.\-]+)[\"']")

def collect_class(cls, module):
    name, inherit = None, []
    for st in cls.body:
        if isinstance(st, ast.Assign) and len(st.targets) == 1 and isinstance(st.targets[0], ast.Name):
            t = st.targets[0].id
            if t == '_name':
                v = lit_str_list(st.value)
                name = v[0] if v else None
            elif t == '_inherit':
                inherit = lit_str_list(st.value)
    model = name or (inherit[0] if inherit else None)
    if not model:
        return
    if name:
        models_defined.add(model)
    for p in inherit:
        if p != model:
            models_parents[model].add(p)
    for st in cls.body:
        if isinstance(st, (ast.Assign, ast.AnnAssign)):
            targets = st.targets if isinstance(st, ast.Assign) else [st.target]
            if st.value is not None and is_field_call(st.value):
                for t in targets:
                    if isinstance(t, ast.Name):
                        models_fields[model].add(t.id)
        elif isinstance(st, (ast.FunctionDef, ast.AsyncFunctionDef)):
            models_methods[model].add(st.name)

def top_names(tree):
    names, dyn = set(), False
    for st in tree.body:
        if isinstance(st, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            names.add(st.name)
            if st.name == '__getattr__':
                dyn = True
        elif isinstance(st, ast.Assign):
            for t in st.targets:
                for n in ast.walk(t):
                    if isinstance(n, ast.Name):
                        names.add(n.id)
        elif isinstance(st, ast.AnnAssign) and isinstance(st.target, ast.Name):
            names.add(st.target.id)
        elif isinstance(st, ast.ImportFrom):
            for a in st.names:
                if a.name == '*':
                    dyn = True
                else:
                    names.add(a.asname or a.name)
        elif isinstance(st, ast.Import):
            for a in st.names:
                names.add((a.asname or a.name).split('.')[0])
        elif isinstance(st, (ast.If, ast.Try)):
            # names defined under try/except ImportError or if TYPE_CHECKING
            sub = ast.Module(body=[*getattr(st, 'body', []), *getattr(st, 'orelse', []),
                                   *[s for h in getattr(st, 'handlers', []) for s in h.body]], type_ignores=[])
            n2, d2 = top_names(sub)
            names |= n2; dyn = dyn or d2
    return names, dyn

STARS = {}     # dotted -> [target dotted]
ALLS = {}      # dotted -> [names] from __all__

def framework_extras(tree, d, is_pkg):
    stars, alls, dyn_ok = [], None, True
    for st in tree.body:
        if isinstance(st, ast.ImportFrom) and any(a.name == '*' for a in st.names):
            base = d if is_pkg else d.rsplit('.', 1)[0]
            if st.level:
                parts = base.split('.')
                if st.level > 1:
                    parts = parts[:-(st.level - 1)]
                tgt = '.'.join(parts + ([st.module] if st.module else []))
            else:
                tgt = st.module or ''
            stars.append(tgt)
        elif isinstance(st, ast.Assign) and any(isinstance(t, ast.Name) and t.id == '__all__' for t in st.targets):
            alls = lit_str_list(st.value)
        elif isinstance(st, ast.FunctionDef) and st.name == '__getattr__':
            lits = [n.value for n in ast.walk(st) if isinstance(n, ast.Constant) and isinstance(n.value, str) and n.value.isidentifier()]
            raises = any(isinstance(n, ast.Raise) for n in ast.walk(st))
            if raises:
                ALLS.setdefault(d + '#getattr', []).extend(lits)
            else:
                dyn_ok = False
    STARS[d] = stars
    if alls is not None:
        ALLS[d] = alls
    return dyn_ok

def dotted(path):
    rel = os.path.relpath(path, ROOT)
    if rel.startswith('addons' + os.sep):
        rel = 'odoo' + os.sep + rel           # addons/x -> odoo/addons/x
    parts = rel[:-3].split(os.sep)
    if parts[-1] == '__init__':
        parts = parts[:-1]
    return '.'.join(parts)

def parse(path):
    try:
        with open(path, encoding='utf-8') as fh:
            return ast.parse(fh.read(), path)
    except Exception:
        return None

# ---- framework python modules (odoo/ minus addons)
fw = os.path.join(ROOT, 'odoo')
for dp, dns, fns in os.walk(fw):
    rel = os.path.relpath(dp, fw)
    if rel.split(os.sep)[0] in ('addons', 'upgrade_code') or any(p in SKIP_DIRS for p in rel.split(os.sep)):
        dns[:] = []
        continue
    for fn in fns:
        if not fn.endswith('.py'):
            continue
        p = os.path.join(dp, fn)
        tree = parse(p)
        if tree is None:
            continue
        names, dyn = top_names(tree)
        d = dotted(p)
        ok = framework_extras(tree, d, fn == '__init__.py')
        pymods[d] = {'n': sorted(names), 'dyn': not ok, 'star': True}
        for node in ast.walk(tree):
            if isinstance(node, ast.ClassDef) and node.name in ('BaseModel', 'Model', 'AbstractModel'):
                for st in node.body:
                    if isinstance(st, (ast.FunctionDef, ast.AsyncFunctionDef)):
                        base_methods.add(st.name)
                    elif isinstance(st, (ast.Assign, ast.AnnAssign)) and st.value is not None and is_field_call(st.value):
                        for t in (st.targets if isinstance(st, ast.Assign) else [st.target]):
                            if isinstance(t, ast.Name):
                                base_fields.add(t.id)
# resolve star imports and literal __getattr__ names (framework only)
def resolved(d, seen=()):
    x = pymods.get(d)
    if not x or d in seen:
        return None
    names = set(x['n']) | set(ALLS.get(d + '#getattr', []))
    for tgt in STARS.get(d, []):
        if tgt not in pymods:
            return None                       # star from outside odoo: unknown
        sub = resolved(tgt, seen + (d,))
        if sub is None:
            return None
        names |= set(ALLS[tgt]) if tgt in ALLS else {n for n in sub if not n.startswith('_')}
    return names
for d in list(pymods):
    if pymods[d].pop('star', None):
        r = resolved(d)
        if r is None:
            pymods[d]['dyn'] = True
        else:
            pymods[d]['n'] = sorted(r)
# packages expose their submodules as attributes
for d in list(pymods):
    if '.' in d:
        parent, child = d.rsplit('.', 1)
        if parent in pymods:
            pymods[parent]['n'] = sorted(set(pymods[parent]['n']) | {child})

# ---- addons
XMLID_RE = re.compile(r'<(record|template|menuitem|report|act_window)\b[^>]*?\bid=["\']([\w.\-]+)["\']')
TNAME_RE = re.compile(r'\bt-name=["\']([\w.\-]+)["\']')
EXPORT_RES = [
    re.compile(r'^\s*export\s+(?:async\s+)?(?:function\*?|class|const|let|var)\s+([A-Za-z_$][\w$]*)', re.M),
]
EXPORT_LIST = re.compile(r'^\s*export\s*\{([^}]*)\}', re.M)
for mod, mp in addon_roots():
    modules.append(mod)
    for dp, dns, fns in os.walk(mp):
        rel = os.path.relpath(dp, mp)
        parts = [] if rel == '.' else rel.split(os.sep)
        if any(p in ('tests', 'i18n', 'demo', '__pycache__', 'lib') for p in parts):
            dns[:] = []
            continue
        is_static_src = len(parts) >= 2 and parts[0] == 'static' and parts[1] == 'src'
        if parts and parts[0] == 'static' and not is_static_src and len(parts) > 1:
            dns[:] = []
            continue
        if any(p in ('upgrades', 'migrations') for p in parts):
            dns[:] = []
            continue
        for fn in fns:
            p = os.path.join(dp, fn)
            if fn.endswith('.py') and not is_static_src:
                tree = parse(p)
                if tree is None:
                    continue
                d = dotted(p)
                names, dyn = top_names(tree)
                pymods[d] = {'n': sorted(n for n in names if not n.startswith('_') or n == '__all__'), 'dyn': dyn}
                for node in ast.walk(tree):
                    if isinstance(node, ast.ClassDef):
                        collect_class(node, mod)
            elif fn.endswith('.xml'):
                try:
                    txt = open(p, encoding='utf-8', errors='ignore').read()
                except Exception:
                    continue
                if is_static_src:
                    owl_templates.update(TNAME_RE.findall(txt))
                else:
                    for _tag, xid in XMLID_RE.findall(txt):
                        xmlids.add(xid if '.' in xid else f'{mod}.{xid}')
            elif fn.endswith('.js') and is_static_src:
                try:
                    txt = open(p, encoding='utf-8', errors='ignore').read()
                except Exception:
                    continue
                relp = os.path.relpath(p, os.path.join(mp, 'static', 'src'))[:-3].replace(os.sep, '/')
                ids = [f'@{mod}/{relp}']
                if relp.endswith('/index'):
                    ids.append(f'@{mod}/{relp[:-6]}')
                m = re.search(r'@odoo-module\s+alias=([\w.@/\-]+)', txt[:400])
                if m:
                    ids.append(m.group(1))
                ex = set()
                for r in EXPORT_RES:
                    ex.update(r.findall(txt))
                for grp in EXPORT_LIST.findall(txt):
                    for item in grp.split(','):
                        item = item.strip()
                        if not item:
                            continue
                        ex.add(item.split(' as ')[-1].strip())
                if re.search(r'^\s*export\s+default\b', txt, re.M):
                    ex.add('default')
                for cat, key in REG_DIRECT.findall(txt):
                    regs[cat].add(key)
                for var, cat in REG_VAR.findall(txt):
                    for key in re.findall(r'\b' + re.escape(var) + r'\s*\.\s*add\(\s*["\']([\w.\-]+)["\']', txt):
                        regs[cat].add(key)
                for which, key in LEGACY_REG.findall(txt):
                    regs['fields' if 'field' in which.lower() else ('actions' if 'action' in which.lower() else 'views')].add(key)
                dyn = bool(re.search(r'^\s*export\s*\*', txt, re.M))
                legacy = bool(re.search(r'\bodoo\.define\s*\(', txt))
                for i in ids:
                    js[i] = {'e': sorted(ex), 'dyn': dyn or legacy}

# ---- @odoo/owl exports (library + Odoo's compatibility layer, when present)
owl_src = open(f'owl-{os.path.basename(ROOT)}.js', encoding='utf-8').read()
owl_ex = set(re.findall(r'exports\.(\w+)\s*=', owl_src))
m = re.search(r'__export\(index_exports,\s*\{(.*?)\}\);', owl_src, re.S)
if m:
    owl_ex |= set(re.findall(r'^\s*(\w+):', m.group(1), re.M))
compat = os.path.join(ROOT, 'addons/web/static/src/owl2/owl3_compatibility_layer.js')
if os.path.exists(compat):
    owl_ex |= set(re.findall(r'^owl\.(\w+)\s*=', open(compat, encoding='utf-8').read(), re.M))
owl_ex.discard('__info__')
js['@odoo/owl'] = {'e': sorted(owl_ex), 'dyn': False}

out = {
    'models': {m: {'f': sorted(models_fields[m]), 'm': sorted(models_methods[m]), 'p': sorted(models_parents[m])}
               for m in set(models_fields) | set(models_methods) | set(models_parents)},
    'defined': sorted(models_defined),
    'base': sorted(base_methods),
    'basef': sorted(base_fields),
    'py': pymods,
    'xmlids': sorted(xmlids),
    'modules': sorted(modules),
    'js': js,
    'tpl': sorted(owl_templates),
    'reg': {k: sorted(v) for k, v in regs.items() if k in ('services', 'fields', 'actions', 'views', 'view_widgets')},
}
json.dump(out, open(OUT, 'w'))
print(ROOT, 'models', len(out['models']), 'py', len(pymods), 'xmlids', len(xmlids), 'modules', len(modules),
      'js', len(js), 'tpl', len(owl_templates), 'base', len(base_methods), 'owl', len(owl_ex))
