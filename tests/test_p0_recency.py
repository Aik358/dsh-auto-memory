import time, math, textwrap

p = 'D:/dsh-auto-memory/python/worker_semantic_v1.py'
src = open(p, 'r', encoding='utf-8').read()
i = src.index('    def _activation_features(')
j = src.index('    def _conflict_filter(')
block = textwrap.dedent(src[i:j])
ns = {}
exec(block, ns)

class S: pass
s = S()
s.activation_policy = {'w': {'top': 0.6, 'margin': 0.15, 'evidence': 0.1, 'recency': 0.15, 'toolFail': 0.05}}
fn = ns['_activation_features']

real_now = time.time() * 1000
cases = [
    (None, 0.5), (0, 0.5), (-5, 0.5), (True, 0.5), ('123', 0.5),
    (float('nan'), 0.5), (float('inf'), 0.5), (real_now * 2, 0.5),
    (real_now, 1.0), (real_now - 30 * 86400000, 0.5), (real_now - 90 * 86400000, 0.25),
]
for val, exp in cases:
    f = fn(s, {}, [{'occurredAt': val, 'score': 0.5}])
    assert abs(f['recencyBoost'] - exp) < 0.02, f'{val!r} -> {f["recencyBoost"]} expected ~{exp}'

f_none = fn(s, {}, [])
assert f_none['recencyBoost'] == 0.0, f'no candidate expected 0.0 got {f_none}'
f_missing = fn(s, {}, [{'score': 0.5}])
assert abs(f_missing['recencyBoost'] - 0.5) < 0.02
print('PY_CASES_OK 13')