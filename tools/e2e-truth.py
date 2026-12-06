# The ground truth behind tools/e2e-click.mjs: every printed notehead of an engraved LilyPond PDF, its exact
# pitch, and the seconds at which a MusicNet recording of the same movement plays it. No app code is used here.
#
#   python3 -I tools/e2e-truth.py            (needs PyMuPDF + fontTools; reads ~/data/sheets and ~/data/musicnet-cello)
#
# HOW
#  1. Noteheads, clefs, accidentals, staff lines and barlines are read out of the PDF's drawing commands (the font's
#     own glyph names: noteheads.s2, accidentals.flat ...). Positions are exact. Nothing is rendered or recognised.
#  2. Pitch = staff step + clef + key signature + accidentals of the bar, and then CHECKED against the MIDI file
#     LilyPond wrote from the same source (Mutopia ships it). A head whose pitch the MIDI does not confirm is unsure.
#  3. Printed events (heads at one x) are aligned to the MusicNet label events (notes at one start_beat) by pitch set,
#     with jumps back allowed at a fixed price, so a repeat that is printed once and played twice gives one head TWO
#     occurrences, and a repeat not played costs nothing. A head is SURE only if its own pitch is in the label event
#     it matched and at least 3 of its 4 neighbouring printed events matched the neighbouring label events.
#     Everything else (editions differ, ornaments, tied-over heads, chord notes the labels lack) is excluded and counted.
import sys, site, os, io, json, struct, csv
sys.path.append(site.getusersitepackages())
import fitz
from fontTools.cffLib import CFFFontSet

HOME = os.path.expanduser('~')
SHEETS = os.path.join(HOME, 'data/sheets')
LABELS = os.path.join(HOME, 'data/musicnet-cello/musicnet')
SUITES = {
    'bwv1009': dict(pdf='mutopia-bwv1009/cellosuite3-a4.pdf', mids='mutopia-bwv1009/', stem='cellosuite3',
                    # (recording, movement indices in printed order)
                    movements=['prelude', 'allemande', 'courante', 'sarabande', 'bourree', 'gigue'],
                    mid=['cellosuite3', 'cellosuite3-1', 'cellosuite3-2', 'cellosuite3-3', 'cellosuite3-4', 'cellosuite3-5'],
                    recs={'2217': [0], '2218': [1], '2219': [2], '2220': [3], '2221': [4], '2222': [5]}),
    'bwv1010': dict(pdf='mutopia-bwv1010/bwv1010-a4.pdf', mids='mutopia-bwv1010/', stem='bwv1010',
                    movements=['prelude', 'allemande', 'courante', 'sarabande', 'bourree1', 'bourree2', 'gigue'],
                    mid=['bwv1010', 'bwv1010-1', 'bwv1010-2', 'bwv1010-3', 'bwv1010-4', 'bwv1010-5', 'bwv1010-6'],
                    recs={'2293': [0], '2294': [1], '2295': [2], '2296': [3], '2297': [4, 5], '2298': [6]}),
}
SPLIT = {r: ('design' if r.startswith('22') and int(r) < 2223 else 'heldout') for s in SUITES.values() for r in s['recs']}
SEMIS = [0, 2, 4, 5, 7, 9, 11]


def glyph_names(doc):
    names = {}
    for p in range(len(doc)):
        for f in doc.get_page_fonts(p):
            if 'Emmentaler' not in f[3] or f[0] in names:
                continue
            _, _, _, buf = doc.extract_font(f[0])
            c = CFFFontSet(); c.decompile(io.BytesIO(buf), None)
            names[f[3].split('+')[1]] = list(c[0].charset)
    return names


def page_objects(page, names):
    glyphs = []
    for sp in page.get_texttrace():
        if 'Emmentaler' not in sp['font']:
            continue
        for c in sp['chars']:
            glyphs.append(dict(name=names[sp['font']][c[1]], x=c[2][0], y=c[2][1], x1=c[3][2], size=sp['size']))
    hor, ver = [], []
    for d in page.get_drawings():
        for it in d['items']:
            if it[0] == 'l':
                a, b = it[1], it[2]
                if abs(a.y - b.y) < 0.05 and abs(a.x - b.x) > 100: hor.append((a.y, min(a.x, b.x), max(a.x, b.x)))
                if abs(a.x - b.x) < 0.05: ver.append((a.x, min(a.y, b.y), max(a.y, b.y)))
            elif it[0] == 're':
                r = it[1]
                if r.width > 100 and r.height < 1.5: hor.append(((r.y0 + r.y1) / 2, r.x0, r.x1))
                if r.width < 4 and r.height > 10: ver.append(((r.x0 + r.x1) / 2, r.y0, r.y1))
    return glyphs, hor, ver


def staves_of(hor):
    ys = {}
    for y, a, b in hor:
        k = round(y, 1)
        lo, hi = ys.get(k, (1e9, -1e9))
        ys[k] = (min(lo, a), max(hi, b))
    out, keys = [], sorted(ys)
    i = 0
    merged = []
    for k in keys:
        if merged and k - merged[-1][0] < 0.6: continue
        merged.append((k, ys[k]))
    while i + 4 < len(merged):
        five = merged[i:i + 5]
        gaps = [five[j + 1][0] - five[j][0] for j in range(4)]
        if max(gaps) - min(gaps) < 0.4 and 3 < gaps[0] < 8:
            out.append(dict(lines=[f[0] for f in five], left=five[0][1][0], right=five[0][1][1], space=sum(gaps) / 4))
            i += 5
        else:
            i += 1
    return out


def read_pdf(path):
    doc = fitz.open(path)
    names = glyph_names(doc)
    heads, systems = [], []
    for pno in range(len(doc)):
        page = doc[pno]
        W, H = page.rect.width, page.rect.height
        glyphs, hor, ver = page_objects(page, names)
        staves = staves_of(hor)
        for si, st in enumerate(staves):
            bottom = st['lines'][4]; top = st['lines'][0]; sp = st['space']
            def mine(g):
                return min(range(len(staves)), key=lambda k: abs((staves[k]['lines'][2]) - g['y'])) == si
            own = [g for g in glyphs if mine(g)]
            hs = []
            for g in own:
                if not g['name'].startswith('noteheads'): continue
                hs.append(dict(x=(g['x'] + g['x1']) / 2, left=g['x'], y=g['y'], step=round((bottom - g['y']) / (sp / 2)),
                               off=(bottom - g['y']) / (sp / 2), kind=g['name'].split('.')[1], small=g['size'] < 18))
            hs.sort(key=lambda h: (h['x'], -h['y']))
            bars = sorted({round(x, 1) for x, a, b in ver if abs(a - top) < 0.8 and abs(b - bottom) < 0.8})
            acc = sorted([dict(x=g['x'], x1=g['x1'], step=round((bottom - g['y']) / (sp / 2)), name=g['name'].split('.')[1])
                          for g in own if g['name'].startswith('accidentals')], key=lambda a: a['x'])
            first = hs[0]['left'] if hs else 1e9
            clef = [g for g in own if g['name'].startswith('clefs')]
            # KEY: the accidentals packed against the clef (each within 1.6 spaces of the last), before any head
            key, keyx = {}, (max(g['x1'] for g in clef) if clef else st['left'])
            used = set()
            for k, a in enumerate(acc):
                if a['x'] - keyx > 2.2 * sp or a['x'] > first: break
                # an accidental of the first head hugs it; a key signature leaves room for the time signature/space
                if first - a['x1'] < 0.9 * sp: break
                d = (4 + a['step']) % 7
                if a['name'] == 'flat': key[d] = -1
                elif a['name'] == 'sharp': key[d] = 1
                keyx = a['x1']; used.add(k)
            heads_here = []
            state, bar_i = {}, 0
            ai = [a for k, a in enumerate(acc) if k not in used]
            # give each accidental to the nearest head to its right on its step
            give = {}
            for a in ai:
                best = None
                for hi, h in enumerate(hs):
                    if h['step'] == a['step'] and h['left'] > a['x'] and h['left'] - a['x1'] < 4 * sp:
                        if best is None or h['left'] < hs[best]['left']: best = hi
                if best is not None: give[best] = a['name']
            for hi, h in enumerate(hs):
                while bar_i < len(bars) and bars[bar_i] < h['left']:
                    state = {}; bar_i += 1
                deg = (4 + h['step']) % 7
                octv = (4 + h['step']) // 7
                if hi in give: state[h['step']] = {'flat': -1, 'sharp': 1, 'natural': 0, 'flatflat': -2, 'doublesharp': 2}[give[hi]]
                alter = state.get(h['step'], key.get(deg, 0))
                h['midi'] = 43 + SEMIS[deg] - SEMIS[4] + 12 * octv + alter
                h['acc'] = give.get(hi)
                heads_here.append(h)
            # events: heads at one x (or a second displaced by one head width)
            ev = []
            for h in heads_here:
                if ev and not h['small'] and not ev[-1][-1]['small'] and (h['x'] - ev[-1][0]['x'] < 0.45 * sp or
                          (h['x'] - ev[-1][0]['x'] < 1.45 * sp and any(abs(h['step'] - o['step']) == 1 and abs(h['x'] - o['x']) > 0.9 * sp for o in ev[-1]) and len(ev[-1]) >= 1 and h['x'] - ev[-1][-1]['x'] < 1.4 * sp and len([o for o in ev[-1] if abs(h['step'] - o['step']) == 1]))):
                    ev[-1].append(h)
                else:
                    ev.append([h])
            sysi = len(systems)
            systems.append(dict(page=pno, left=st['left'], top=top, bottom=bottom, space=sp, key=key, bars=len(bars), n=len(hs), clefs=[c['name'] for c in clef]))
            for e in ev:
                for h in e:
                    heads.append(dict(page=pno, system=sysi, fx=h['x'] / W, fy=h['y'] / H, sp=sp / H, spx=sp / W, step=h['step'], midi=h['midi'],
                                      kind=h['kind'], small=h['small'], acc=h['acc'], event=None, _e=id(e), beat=None))
    # number events
    n, last = -1, None
    for h in heads:
        if h['_e'] != last: n += 1; last = h['_e']
        h['event'] = n
        del h['_e']
    return doc, heads, systems


def movements(systems):
    """first systems are indented: a new movement starts at each."""
    base = min(s['left'] for s in systems)
    starts = [i for i, s in enumerate(systems) if s['left'] > base + 20]
    return starts


def read_midi(path):
    b = open(path, 'rb').read()
    assert b[:4] == b'MThd'
    ntr = struct.unpack('>H', b[10:12])[0]
    p = 14
    notes = []
    for _ in range(ntr):
        assert b[p:p + 4] == b'MTrk'
        n = struct.unpack('>I', b[p + 4:p + 8])[0]
        q, end = p + 8, p + 8 + n
        t, run = 0, 0
        while q < end:
            d = 0
            while True:
                c = b[q]; q += 1; d = (d << 7) | (c & 127)
                if c < 128: break
            t += d
            s = b[q]
            if s >= 128: q += 1; run = s if s < 0xF0 else run
            else: s = run
            if s == 0xFF:
                q += 1; m = 0
                while True:
                    c = b[q]; q += 1; m = (m << 7) | (c & 127)
                    if c < 128: break
                q += m
            elif s in (0xF0, 0xF7):
                m = 0
                while True:
                    c = b[q]; q += 1; m = (m << 7) | (c & 127)
                    if c < 128: break
                q += m
            else:
                k = s & 0xF0
                if k in (0xC0, 0xD0): q += 1
                else:
                    if k == 0x90 and b[q + 1] > 0: notes.append((t, b[q]))
                    q += 2
        p = end
    ev = {}
    for t, m in notes: ev.setdefault(t, set()).add(m)
    div = struct.unpack('>H', b[12:14])[0]
    return [(t / div, ev[t]) for t in sorted(ev)]


def sim(a, b):
    return len(a & b) / len(a | b)


def nw(A, B, gap=0.7):
    """global alignment of two event lists by pitch set; returns pairs"""
    n, m = len(A), len(B)
    D = [[0.0] * (m + 1) for _ in range(n + 1)]
    for i in range(n + 1): D[i][0] = i * gap
    for j in range(m + 1): D[0][j] = j * gap
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            D[i][j] = min(D[i - 1][j - 1] + 1.5 * (1 - sim(A[i - 1], B[j - 1])), D[i - 1][j] + gap, D[i][j - 1] + gap)
    out, i, j = [], n, m
    while i > 0 and j > 0:
        if abs(D[i][j] - (D[i - 1][j - 1] + 1.5 * (1 - sim(A[i - 1], B[j - 1])))) < 1e-9: out.append((i - 1, j - 1)); i -= 1; j -= 1
        elif abs(D[i][j] - (D[i - 1][j] + gap)) < 1e-9: i -= 1
        else: j -= 1
    return out[::-1]


def align_jumps(L, P, gap=0.7, jump=6.0):
    """label events L against printed events P; a jump to any printed place costs `jump`. Returns the printed index of each label event."""
    n, m = len(L), len(P)
    INF = 1e18
    prev = [gap * 0.0 + 0.3 * j if False else (0.0 if j == 0 else jump) for j in range(m + 1)]  # start at the top, or anywhere for a jump
    back = []
    for i in range(1, n + 1):
        k = min(range(m + 1), key=lambda q: prev[q]); jb = prev[k] + jump
        cur = [0.0] * (m + 1); bk = [None] * (m + 1)
        cur[0] = prev[0] + gap; bk[0] = ('L', 0)
        if jb < cur[0]: cur[0] = jb + gap; bk[0] = ('J', k)
        for j in range(1, m + 1):
            s = 1.5 * (1 - sim(L[i - 1], P[j - 1]))
            c, b = prev[j - 1] + s, ('D', j - 1)
            if prev[j] + gap < c: c, b = prev[j] + gap, ('L', j)
            if jb + s < c: c, b = jb + s, ('JD', k)
            if cur[j - 1] + gap < c: c, b = cur[j - 1] + gap, ('P', j - 1)
            cur[j] = c; bk[j] = b
        back.append(bk); prev = cur
    j = min(range(m + 1), key=lambda q: prev[q]); cost = prev[j]
    out = [None] * n
    i = n; jumps = []
    while i > 0:
        kind, q = back[i - 1][j]
        if kind == 'D': out[i - 1] = j - 1; i -= 1; j = q
        elif kind == 'JD': out[i - 1] = j - 1; jumps.append((i - 1, q, j - 1)); i -= 1; j = q
        elif kind == 'L': i -= 1; j = q
        elif kind == 'J': jumps.append((i - 1, q, j)); i -= 1; j = q
        else: j = q
    return out, jumps[::-1], cost


def labels(rec):
    for sub in ('train', 'test'):
        p = os.path.join(LABELS, f'{sub}_labels/{rec}.csv')
        if os.path.exists(p): break
    rows = [r for r in csv.DictReader(open(p)) if r['instrument'] == '43']
    ev = {}
    for r in rows: ev.setdefault(round(float(r['start_beat']), 3), []).append(r)
    out = []
    for b in sorted(ev):
        out.append(dict(beat=b, start=min(int(r['start_time']) for r in ev[b]) / 44100, pitches={int(r['note']) for r in ev[b]},
                        by={int(r['note']): int(r['start_time']) / 44100 for r in ev[b]}))
    return out, len(rows)


def main():
    out = dict(suites={}, recs={})
    for sid, S in SUITES.items():
        doc, heads, systems = read_pdf(os.path.join(SHEETS, S['pdf']))
        starts = movements(systems)
        print(f"\n{sid}: {len(doc)} pages, {len(systems)} systems, {len(heads)} heads, movements start at systems {starts}; clefs {set(sum((s['clefs'] for s in systems), []))}")
        bounds = starts + [len(systems)]
        assert len(starts) == len(S['movements']), (len(starts), len(S['movements']))
        for h in heads:
            h['mv'] = max(i for i in range(len(starts)) if h['system'] >= starts[i])
            h['midiOk'] = False; h['occ'] = []
        for mi, mname in enumerate(S['movements']):
            ids = [k for k, h in enumerate(heads) if h['mv'] == mi]
            evs = sorted({heads[k]['event'] for k in ids})
            P = [{heads[k]['midi'] for k in ids if heads[k]['event'] == e} for e in evs]
            mid = read_midi(next(os.path.join(r, f) for r, _, fs in os.walk(os.path.join(SHEETS, S['mids'])) for f in fs if f == S['mid'][mi] + '.mid')) if S['mid'][mi] else []
            M = [m for _, m in mid]
            pairs = dict(nw(P, M))
            ok = 0
            for k in ids:
                e = evs.index(heads[k]['event'])
                if e in pairs: heads[k]['beat'] = mid[pairs[e]][0]
                if e in pairs and heads[k]['midi'] in M[pairs[e]]: heads[k]['midiOk'] = True; ok += 1
            bad = [(heads[k]['page'] + 1, heads[k]['system'], heads[k]['midi'], heads[k]['acc']) for k in ids if not heads[k]['midiOk']]
            print(f"  {mname:10s} {len(ids):5d} heads {len(evs):5d} events | midi {len(M):5d} events {sum(len(x) for x in M)} notes | pitch confirmed {ok} ({100 * ok / len(ids):.1f}%) | unconfirmed {bad[:8]}")
        for rec, mvs in S['recs'].items():
            lev, nrows = labels(rec)
            ids = [k for k, h in enumerate(heads) if h['mv'] in mvs]
            evs = sorted({heads[k]['event'] for k in ids}); pos = {e: i for i, e in enumerate(evs)}
            P = [{heads[k]['midi'] for k in ids if heads[k]['event'] == e} for e in evs]
            # a transposed edition would show here: try label shifts
            L = [e['pitches'] for e in lev]
            m, jumps, cost = align_jumps(L, P)
            exact = sum(1 for i, j in enumerate(m) if j is not None and L[i] & P[j])
            good = [False] * len(m)
            for i, j in enumerate(m):
                if j is None or not (L[i] & P[j]): continue
                n = 0; tot = 0
                for d in (-2, -1, 1, 2):
                    if 0 <= i + d < len(m):
                        tot += 1
                        if m[i + d] is not None and abs(m[i + d] - (j + d)) <= 1 and (L[i + d] & P[m[i + d]]): n += 1
                good[i] = n >= max(2, tot - 1)
            starts_sorted = [e['start'] for e in lev]
            for i, j in enumerate(m):
                if not good[i]: continue
                nxt = next((s for s in starts_sorted[i + 1:] if s > lev[i]['start'] + 0.01), lev[i]['start'] + 1.0)
                for k in ids:
                    if pos[heads[k]['event']] == j and heads[k]['midi'] in L[i]:
                        heads[k]['occ'].append(dict(t=lev[i]['by'][heads[k]['midi']], next=nxt, ev=i, beat=lev[i]['beat']))
            sure = [k for k in ids if heads[k]['occ'] and heads[k]['midiOk']]
            for k in ids: heads[k]['sure'] = k in set(sure)
            multi = sum(1 for k in sure if len(heads[k]['occ']) > 1)
            pages = sorted({heads[k]['page'] for k in ids})
            # the plan of the performance: printed-event ranges in the order played
            plan, a = [], None
            for i, j in enumerate(m):
                if j is None: continue
                if a is None: a = b = j
                elif j < b - 3 or j > b + 12: plan.append([a, b]); a = j
                b = j
            if a is not None: plan.append([a, b])
            unsure_kind = {}
            for k in ids:
                if k in set(sure): continue
                why = 'pitch not confirmed by the MIDI (tie, or a reading of the page that disagrees)' if not heads[k]['midiOk'] else 'no certain label event (edition differs / not played / ornament)'
                unsure_kind[why] = unsure_kind.get(why, 0) + 1
            out['recs'][rec] = dict(suite=sid, split=SPLIT[rec], movement=[S['movements'][x] for x in mvs], mvs=mvs, pages=pages, heads=len(ids), sure=len(sure),
                                    labelEvents=len(L), labelNotes=nrows, labelMatched=exact, plan=plan, events=len(evs), unsure=unsure_kind)
            print(f"  rec {rec} {SPLIT[rec]:7s} {'+'.join(S['movements'][x] for x in mvs):18s} labels {nrows} notes/{len(L)} events, {exact} matched ({100 * exact / len(L):.1f}%), certain {sum(good)}; heads {len(ids)} sure {len(sure)} ({100 * len(sure) / len(ids):.1f}%), played more than once {multi}; plan {plan}; pages {[p + 1 for p in pages]}")
            print('      unsure:', unsure_kind)
        out['suites'][sid] = dict(pdf=S['pdf'], pages=len(doc), heads=heads, systems=systems)
    parts = os.path.join(SHEETS, 'parts'); os.makedirs(parts, exist_ok=True)
    for rec, R in out['recs'].items():
        src = fitz.open(os.path.join(SHEETS, SUITES[R['suite']]['pdf']))
        # VECTOR: only the pages this movement is printed on. RASTER: the same pages as 150 dpi JPEG (quality 60) pictures in a PDF.
        v = fitz.open()
        for p in R['pages']: v.insert_pdf(src, from_page=p, to_page=p)
        v.save(os.path.join(parts, f'{rec}-vector.pdf'))
        r = fitz.open()
        for p in R['pages']:
            pm = src[p].get_pixmap(dpi=150, colorspace=fitz.csGRAY)
            pg = r.new_page(width=src[p].rect.width, height=src[p].rect.height)
            pg.insert_image(pg.rect, stream=pm.tobytes('jpeg', jpg_quality=60))
        r.save(os.path.join(parts, f'{rec}-raster.pdf'))
    json.dump(out, open(os.path.join(SHEETS, 'truth.json'), 'w'))
    print('\nwrote', os.path.join(SHEETS, 'truth.json'))


main()
