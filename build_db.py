"""Merge per-version extracts into one compact presence database.

Every key maps to a bitmask of the versions where it exists
(bit 0 = 16.0 ... bit 4 = 20.0). Keys present in every version are dropped:
the checker treats an unknown key as "fine" (either always there, or custom).
"""
import json, difflib
from collections import defaultdict

VERS = ['16.0', '17.0', '18.0', '19.0', '20.0']
ALL = (1 << len(VERS)) - 1
D = [json.load(open(f'out/{v}.json')) for v in VERS]

def effective(d):
    models = d['models']
    cache = {}
    def go(m, stack=()):
        if m in cache:
            return cache[m]
        if m in stack:
            return set(), set()
        x = models.get(m, {'f': [], 'm': [], 'p': []})
        f, me = set(x['f']), set(x['m'])
        for p in x['p']:
            a, b = go(p, stack + (m,))
            f |= a; me |= b
        cache[m] = (f, me)
        return cache[m]
    return {m: go(m) for m in models}

EFF = [effective(d) for d in D]

def masks(sets):
    out = defaultdict(int)
    for i, s in enumerate(sets):
        for k in s:
            out[k] |= 1 << i
    return {k: v for k, v in out.items() if v != ALL}

db = {'v': [16, 17, 18, 19, 20]}
db['mod'] = masks([set(d['modules']) for d in D])
db['mdl'] = masks([set(d['models']) for d in D])
db['fld'] = masks([{f'{m}|{f}' for m, (fs, _) in e.items() for f in fs} for e in EFF])
db['mth'] = masks([{f'{m}|{f}' for m, (_, ms) in e.items() for f in ms} for e in EFF])
base_any = set().union(*[set(d['base']) for d in D])
db['base'] = {}
for i, d in enumerate(D):
    for b in d['base']:
        db['base'][b] = db['base'].get(b, 0) | (1 << i)
# chain presence of base-named methods per model, kept even when present in all versions
mthb = defaultdict(dict)
for i, e in enumerate(EFF):
    for m, (_, ms) in e.items():
        for x in ms & base_any:
            mthb[m][x] = mthb[m].get(x, 0) | (1 << i)
db['mthb'] = mthb
db['reg'] = {cat: masks([set(d.get('reg', {}).get(cat, [])) for d in D]) for cat in ('services', 'fields', 'actions', 'views', 'view_widgets')}
db['basef'] = masks([set(d['basef']) for d in D])
db['xid'] = masks([set(d['xmlids']) for d in D])
db['tpl'] = masks([set(d['tpl']) for d in D])
db['js'] = masks([set(d['js']) for d in D])
db['jsn'] = masks([{f'{k}:{n}' for k, x in d['js'].items() if not x['dyn'] for n in x['e']} for d in D])
db['jsdyn'] = masks([{k for k, x in d['js'].items() if x['dyn']} for d in D])
db['py'] = masks([set(d['py']) for d in D])
db['pyn'] = masks([{f'{k}:{n}' for k, x in d['py'].items() if not x['dyn'] and not k.startswith('odoo.addons.') for n in x['n']} for d in D])
db['pydyn'] = masks([{k for k, x in d['py'].items() if x['dyn']} for d in D])
# record which (module) keys have *known* name lists in each version, so a name
# missing from a known list can be reported; dynamic modules are skipped.
db['jsk'] = masks([{k for k, x in d['js'].items() if not x['dyn']} for d in D])
db['pyk'] = masks([{k for k, x in d['py'].items() if not x['dyn'] and not k.startswith('odoo.addons.')} for d in D])

# ---- rename hints: name removed at step i -> similar name added at the same step
hints = {}
def hint_pairs(kind, per_version_sets, group_of, label):
    for i in range(1, len(VERS)):
        prev, cur = per_version_sets[i - 1], per_version_sets[i]
        removed = prev - cur
        added = cur - prev
        by_group = defaultdict(list)
        for a in added:
            by_group[group_of(a)].append(a)
        for r in removed:
            cands = by_group.get(group_of(r), [])
            if not cands:
                continue
            best = difflib.get_close_matches(r, cands, n=1, cutoff=0.84)
            if best:
                hints[f'{kind}:{r}'] = label(best[0])

fsets = [{f'{m}|{f}' for m, (fs, _) in e.items() for f in fs} for e in EFF]
msets = [{f'{m}|{f}' for m, (_, ms) in e.items() for f in ms} | {f'*|{b}' for b in d['base']} for e, d in zip(EFF, D)]
hint_pairs('fld', fsets, lambda k: k.split('|')[0], lambda k: k.split('|')[1])
hint_pairs('mth', msets, lambda k: k.split('|')[0], lambda k: k.split('|')[1])
xsets = [set(d['xmlids']) for d in D]
hint_pairs('xid', xsets, lambda k: k.split('.')[0], lambda k: k)
jsets = [set(d['js']) for d in D]
hint_pairs('js', jsets, lambda k: k.split('/')[0] + '/' + k.rsplit('/', 1)[-1], lambda k: k)
# JS files moved to another folder keep their file name
for i in range(1, len(VERS)):
    prev, cur = jsets[i - 1], jsets[i]
    by_base = defaultdict(list)
    for a in cur - prev:
        by_base[a.split('/')[0] + '/' + a.rsplit('/', 1)[-1]].append(a)
    for r in prev - cur:
        c = by_base.get(r.split('/')[0] + '/' + r.rsplit('/', 1)[-1])
        if c and len(c) == 1:
            hints[f'js:{r}'] = c[0]

# ---- xml ids that moved to another module (same local id)
for i in range(1, len(VERS)):
    prev, cur = set(D[i - 1]['xmlids']), set(D[i]['xmlids'])
    by_local = defaultdict(list)
    for x in cur:
        by_local[x.split('.', 1)[1]].append(x)
    for x in prev - cur:
        c = by_local.get(x.split('.', 1)[1], [])
        if len(c) == 1:
            hints[f'xid:{x}'] = c[0]

# ---- where removed JS exports / Python names went (same name exported elsewhere in a later version)
for i in range(1, len(VERS)):
    prev, cur = D[i - 1], D[i]
    loc = defaultdict(set)
    for k, x in cur['js'].items():
        for n in x['e']:
            if n != 'default':
                loc[n].add(k)
    for k, x in prev['js'].items():
        if x['dyn']:
            continue
        now = cur['js'].get(k)
        for n in x['e']:
            if n == 'default' or (now and n in now['e']):
                continue
            c = sorted(loc.get(n, ()))
            if c and len(c) <= 2:
                hints.setdefault(f'jsn:{k}:{n}', ' or '.join(f'"{n}" from "{z}"' for z in c))
    ploc = defaultdict(set)
    for k, x in cur['py'].items():
        if k.startswith('odoo.addons.'):
            continue
        for n in x['n']:
            ploc[n].add(k)
    for k, x in prev['py'].items():
        if x['dyn'] or k.startswith('odoo.addons.'):
            continue
        now = cur['py'].get(k)
        for n in x['n']:
            if now and n in now['n']:
                continue
            c = sorted(ploc.get(n, ()), key=len)
            if c:
                hints.setdefault(f'pyn:{k}:{n}', ' or '.join(f'from {z} import {n}' for z in c[:2]))

# ---- hand-written hints taken from Odoo's own upgrade_code scripts and docstrings
manual = {
    'mth:*|name_get': '_compute_display_name (compute display_name instead)',
    'mth:*|check_access_rights': 'check_access(operation) / has_access(operation)',
    'mth:*|check_access_rule': 'check_access(operation) / has_access(operation)',
    'mth:*|_filter_access_rules': '_filtered_access(operation)',
    'mth:*|_filter_access_rules_python': '_filtered_access(operation)',
    'mth:*|_check_recursion': '_has_cycle() (logic inverted)',
    'mth:*|_check_m2m_recursion': '_has_cycle() (logic inverted)',
    'mth:*|toggle_active': 'action_archive() / action_unarchive()',
    'mth:*|user_has_groups': 'self.env.user.has_group(xmlid)',
    'mth:*|clear_caches': 'self.env.registry.clear_cache()',
    'mth:*|flush': 'flush_model() / flush_recordset() / env.flush_all()',
    'mth:*|recompute': 'env.flush_all()',
    'mth:*|invalidate_cache': 'invalidate_model() / invalidate_recordset() / env.invalidate_all()',
    'mth:*|refresh': 'env.invalidate_all()',
    'mth:*|get_xml_id': 'get_external_id()',
    'mth:*|_name_search': '_search_display_name() / name_search()',
    'mth:*|fields_get_keys': 'list(self._fields)',
    'mth:*|_read_group_raw': '_read_group()',
    'mth:*|_where_calc': '_search() / _as_query()',
    'jsn:@web/views/utils:archParseBoolean': '"exprToBoolean" from "@web/core/utils/strings"',
}
hints.update(manual)
db['hint'] = hints

# ---- owl: where removed names went (from upgrade_code/owl3-migration.py)
db['owlmove'] = {
    'useState': 'proxy (from "@odoo/owl")', 'reactive': 'proxy (from "@odoo/owl")',
    'useRef': 'useRef from "@web/owl2/utils"', 'onRendered': 'onRendered from "@web/owl2/utils"',
    'useChildSubEnv': 'useChildSubEnv from "@web/owl2/utils"',
    'useExternalListener': 'useExternalListener from "@web/owl2/utils"',
    'useEffect': 'useLayoutEffect from "@web/owl2/utils"',
}

def prune(dct, parent, sep, parent_key=lambda a: a):
    out = {}
    for k, v in dct.items():
        a = k.split(sep, 1)[0] if sep in k else ''
        pm = parent.get(parent_key(a), ALL)
        if v != pm:
            out[k] = v
    return out
modmask = db['mod']
db['fld'] = prune(db['fld'], db['mdl'], '|')
db['mth'] = {k: v for k, v in prune(db['mth'], db['mdl'], '|').items() if k.split('|', 1)[1] not in base_any}
db['xid'] = prune(db['xid'], modmask, '.')
db['tpl'] = prune(db['tpl'], modmask, '.')
db['jsn'] = prune(db['jsn'], db['js'], ':')
db['pyn'] = prune(db['pyn'], db['py'], ':')
db['js'] = prune(db['js'], modmask, '/', lambda a: a.lstrip('@'))
db.pop('jsk', None); db.pop('pyk', None)
db['py'] = {k: v for k, v in db['py'].items()
            if not (k.startswith('odoo.addons.') and modmask.get(k.split('.')[2], ALL) == v)}
db['hint'] = {k: v for k, v in db['hint'].items()
              if not (k.startswith('jsn:') and k.split(':')[1].split('/')[0][1:] not in ('web', 'odoo', 'mail', 'point_of_sale', 'website', 'html_editor', 'web_editor', 'portal', 'account', 'sale', 'stock', 'product', 'bus', 'barcodes')) and not (k.startswith('mth:') and k.split('|', 1)[1].startswith('_') and k not in manual)}

def group(dct, sep):
    g = defaultdict(dict)
    for k, v in dct.items():
        a, b = k.split(sep, 1) if sep in k else ('', k)
        g[a][b] = v
    return g
db['fld'] = group(db['fld'], '|')
db['mth'] = group(db['mth'], '|')
db['xid'] = group(db['xid'], '.')
db['jsn'] = group(db['jsn'], ':')
db['pyn'] = group(db['pyn'], ':')
s = json.dumps(db, separators=(',', ':'))
open('odoo-diff.json', 'w').write(s)
print('bytes', len(s), {k: len(json.dumps(v)) for k, v in db.items()})
