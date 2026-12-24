# THE SPLIT, made once and before any page was read: works of each set in the order of sha256(work), alternately dev and check, dev first.
#   python3 -I tools/gen/split.py       writes DATA/split.json and DATA/../SPLIT.md; refuses to run a second time (--again to redo by hand)
#   ... --seal | --verify               the hash of everything the check half is made of
import json, os, sys, hashlib, datetime
from collections import Counter
DATA = os.environ.get('GEN_DATA', os.path.expanduser('~/data/sync-bench/wave9/generalise/data')); F = f'{DATA}/split.json'
def digest():
    # what the check half is made of: the split, the takes, and every page file and label file a check take is judged by
    h = hashlib.sha256(); J = json.load(open(F)); I = [i for i in json.load(open(f'{DATA}/items.json'))['items'] if J['works'][i['work']] == 'check']
    fs = sorted({f'{DATA}/pages/{e}{x}' for i in I for e in i['engravings'].values() for x in ('.json', '.pdf', '-raster.pdf')} | {i['bench'] for i in I})
    h.update(json.dumps([J['works'], I], sort_keys=True).encode())
    for f in fs:
        if os.path.exists(f): h.update(os.path.basename(f).encode()); h.update(open(f, 'rb').read())
    return f'{h.hexdigest()} {len(I)} takes {len(fs)} files'
if '--seal' in sys.argv: d = digest(); open(f'{DATA}/SEAL', 'w').write(d + '\n'); open(f'{DATA}/../SPLIT.md', 'a').write(f'\nSEAL of the check half (tools/gen/split.py --seal; run-check.sh verifies it): `{d}`\n'); print(d); sys.exit()
if '--verify' in sys.argv: sys.exit(0 if digest() == open(f'{DATA}/SEAL').read().strip() else 'the check half is NOT what was sealed')
if os.path.exists(F) and '--again' not in sys.argv: sys.exit('split.json is there already: the split is made once')
D = json.load(open(f'{DATA}/items.json')); I = D['items']; works = {}
for s in sorted({i['set'] for i in I}):
    for k, w in enumerate(sorted({i['work'] for i in I if i['set'] == s}, key=lambda w: hashlib.sha256(w.encode()).hexdigest())): works[w] = 'check' if k % 2 else 'dev'
now = datetime.datetime.now().strftime('%Y-%m-%d %H:%M'); json.dump(dict(made=now, rule='sha256(work), alternate, dev first, per set', works=works), open(F, 'w'), indent=1)
L = [f'# SPLIT of the generalisation set (made {now}, before any page of it was read or any take scored by the scan route)', '',
     'Rule: by WORK (all parts, versions, takes and engravings of a piece stay together); within each set the works in the order of sha256(name), alternately dev and check, dev first.',
     '**dev** may be run and looked at. **check** is SEALED: only `tools/gen/run-check.sh` runs it, only the lead, to judge a finished change.', '',
     'What the split does not hold apart: players. Telmanyi plays most Bach movements, URMP does not name its players, one violinist plays all of expressive-violin.',
     'OLD SPLITS (../../SPLITS.md): these takes were used before by the NOTATION bench (free-bench, tuning), never on a scanned page. Old split of each work is in the last column; old "exam" halves were run there with totals only, old "design" halves were looked at note by note, "cross" was used for nothing.',
     'Not used at all: choralebricks and everything in fresh/ (spent), MusicNet 2293-2298 (spent), held-licence/ (non-commercial Bach recordings, Kraisler), quarantine/ (labels fail their own audit).', '',
     '| set | work | split | takes | instruments | players | old split |', '|---|---|---|---|---|---|---|']
for w in sorted(works, key=lambda w: (next(i['set'] for i in I if i['work'] == w), works[w] != 'dev', w)):
    x = [i for i in I if i['work'] == w]; L.append(f"| {x[0]['set']} | {w} | **{works[w]}** | {len(x)} | {', '.join(sorted({i['instrument'] for i in x}))} | {', '.join(sorted({i['performer'] for i in x}))} | {', '.join(sorted({i['oldSplit'] for i in x}))} |")
for sp in ('dev', 'check'):
    x = [i for i in I if works[i['work']] == sp]; L.append(f"\n{sp}: {len({i['work'] for i in x})} works, {len(x)} takes ({dict(Counter(i['set'] for i in x))}); instruments {dict(Counter(i['instrument'] for i in x))}; {dict(Counter(i['oldSplit'] for i in x))} by old split")
L += ['', 'Left out before the split:'] + [f'- {a}: {b}' for a, b in D['leftOut']]
open(f'{DATA}/../SPLIT.md', 'w').write('\n'.join(L) + '\n'); print('\n'.join(L[-16:]))
