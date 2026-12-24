# THE PAGES of the generalisation check set: one MusicXML per piece/part, printed by THREE engravers (Verovio + Bravura, MuseScore 4 +
# Leland, LilyPond + Emmentaler), with the exact place of every printed notehead. No app code is used here.
#
#   ~/data/sync-bench/wave9/generalise/venv/bin/python tools/gen/engrave.py [--only substring] [--force]
#     needs music21, verovio, pymupdf, fonttools (venv); lilypond + musicxml2ly (brew); MuseScore 4 (a private copy with
#     LSBackgroundOnly set, so nothing shows: ~/.local/opt/musescore-headless); node (tools/gen/notes-of-xml.mjs, svg2pdf.mjs)
#   writes DATA/scores/<score>.musicxml, DATA/pages/<score>/<engraver>{.pdf,-raster.pdf,.json}, DATA/items.json, DATA/engrave.log
#
# HOW A HEAD IS KNOWN: every <note> of the XML gets its own colour (and id). MuseScore writes the colour on the head's SVG path and LilyPond on
# the head's glyph in the PDF; Verovio keeps the id. The page the app reads is the same layout printed with every colour black.
# Every head's place is then CHECKED: its height on the five lines must be the staff step its pitch and clef ask for (engrave.log says
# how many fail; a head that fails is `bad` and never scored).
# WHAT IS PRINTED
#   bach   the dataset's own MusicXML of the movement WITH its repeat signs (the _00/_10 files without them are what the labels were
#          made from; mapped note by note by pitch order), so a repeat nobody played is on the page as it would be on a real one
#   urmp   the part from the dataset's score MIDI: onsets on the MIDI grid (1/8 and 1/6 of a beat), lengths un-articulated, spelled in the
#          MIDI's key. Parts with more than 3 % of onsets off the grid (written-out trills) are left out. Sounding pitch (double bass: an octave up, as written);
#          transposing instruments ALSO as the player's part is printed (engraver `mscore-part`)
#   ev     the dataset's .mscz, exported by MuseScore
import sys, os, re, json, glob, math, zipfile, subprocess, copy, shutil, hashlib
import xml.etree.ElementTree as ET
from fractions import Fraction
import warnings; warnings.filterwarnings('ignore')
import pymupdf as fitz, verovio, io
from fontTools.cffLib import CFFFontSet
H = os.path.expanduser('~'); HERE = os.path.dirname(os.path.abspath(__file__))
BENCH = f'{H}/data/sync-bench'; DATA = os.environ.get('GEN_DATA', f'{BENCH}/wave9/generalise/data')
MSCORE = f'{H}/.local/opt/musescore-headless/MuseScore 4.app/Contents/MacOS/mscore'
STEPS = 'CDEFGAB'; SEMI = [0, 2, 4, 5, 7, 9, 11]
arg = sys.argv[1:]; ONLY = arg[arg.index('--only') + 1] if '--only' in arg else None; FORCE = '--force' in arg; MADE = set()
LOG = []
def log(*a): s = ' '.join(str(x) for x in a); LOG.append(s); print(s, flush=True)

# ---- the items -------------------------------------------------------------
URMP_CLEF = {'viola': 'alto', 'cello': 'bass', 'double bass': 'bass', 'bassoon': 'bass', 'trombone': 'bass', 'tuba': 'bass'}
FAMILY = {'flute': 'winds', 'oboe': 'winds', 'clarinet': 'winds', 'saxophone': 'winds', 'bassoon': 'winds', 'trumpet': 'brass', 'horn': 'brass', 'trombone': 'brass', 'tuba': 'brass'}
def bench_items():
    out = []
    for split in ('design', 'exam', 'cross'):
        for s in ('urmp', 'bach-violin', 'expressive-violin-written'):
            for f in sorted(glob.glob(f'{BENCH}/{split}/{s}/*.json')):
                d = json.load(open(f)); d['_file'] = f; d['_old'] = split; out.append(d)
    return out

def pick_urmp(items):
    by = {}
    for d in items: by.setdefault(d['work'], []).append(d)
    keep = []
    for w in sorted(by):
        got = {}
        for d in by[w]: got.setdefault(d['instrument'], d)      # one part per instrument, the first
        ch = list(got.values())
        for d in by[w]:
            if len(ch) >= 3: break
            if d not in ch: ch.append(d)
        keep += ch[:6]
    return keep

# ---- MusicXML from the URMP score --------------------------------------------
NICE = [Fraction(1, 8), Fraction(1, 6), Fraction(1, 4), Fraction(1, 3), Fraction(3, 8), Fraction(1, 2), Fraction(2, 3), Fraction(3, 4), Fraction(1), Fraction(3, 2), Fraction(2), Fraction(3), Fraction(4), Fraction(6), Fraction(8)]
def grid(x):
    a = Fraction(round(x * 8), 8); b = Fraction(round(x * 6), 6)
    return a if abs(float(a) - x) <= abs(float(b) - x) + 1e-6 else b
def midi_meta(path):
    import mido
    m = mido.MidiFile(path); t = 0; ts = []; key = 'C'; got = False
    for x in m.tracks[0]:
        t += x.time
        if x.type == 'time_signature': ts.append((Fraction(t, m.ticks_per_beat), x.numerator, x.denominator))
        if x.type == 'key_signature' and not got: key = x.key; got = True
    from music21 import key as K
    return ts or [(Fraction(0), 4, 4)], K.Key(key if not key.endswith('m') else key[:-1].lower()).sharps
def spell(midi, fifths):
    from music21 import pitch
    # the seven names of the key, then its raised notes in sharp keys and its lowered ones in flat keys, one step round the fifths at a time
    lo, hi = fifths - 1, fifths + 5                              # line of fifths, F=-1 C=0 ... B=5
    cand = [f for f in range(-10, 16) if (f * 7) % 12 == midi % 12]
    f = min(cand, key=lambda q: (max(0, lo - q, q - hi) + (0.5 if q < lo else 0), abs(q)))
    name = 'FCGDAEB'[(f + 1) % 7]; alter = (f + 1) // 7
    octave = (midi - alter) // 12 - 1
    return pitch.Pitch(name + ('#' * alter if alter > 0 else '-' * -alter) + str(octave))
def urmp_xml(d, shift, dfifths, path):
    from music21 import stream, note, meter, key, clef, metadata, instrument
    mid = f"{os.path.dirname(d['wav'])}/{d['scoreNote'].split(' track')[0]}"
    ts, fifths = midi_meta(mid); fifths += dfifths
    if fifths > 7: fifths -= 12
    if fifths < -7: fifths += 12
    off = sum(1 for n in d['scoreNotes'] if abs(float(grid(n['onsetBeats'])) - n['onsetBeats']) > 0.012)
    if off / len(d['scoreNotes']) > 0.03: return f'{off} of {len(d["scoreNotes"])} onsets off the grid (written-out ornaments)'
    p = stream.Part(); p.partName = d['instrument'].title()
    ms = [n['midi'] + shift for n in d['scoreNotes']]
    c = URMP_CLEF.get(d['instrument']) or ('bass' if sorted(ms)[len(ms) // 2] < 55 else 'treble')
    p.insert(0, {'alto': clef.AltoClef, 'bass': clef.BassClef, 'treble': clef.TrebleClef}[c]())
    p.insert(0, key.KeySignature(fifths))
    for at, a, b in ts: p.insert(at, meter.TimeSignature(f'{a}/{b}'))
    on = [grid(n['onsetBeats']) for n in d['scoreNotes']]
    for i, n in enumerate(d['scoreNotes']):
        nxt = next((o for o in on[i + 1:] if o > on[i]), None); raw = n['durBeats']
        gap = (nxt - on[i]) if nxt is not None else max(NICE[0], min(NICE, key=lambda q: abs(float(q) - raw)))
        if raw >= 0.75 * float(gap): du = gap
        else: du = min([q for q in NICE if q <= gap] or [gap], key=lambda q: abs(math.log(float(q) / max(raw, 0.02))))
        x = note.Note(spell(ms[i], fifths)); x.quarterLength = du; p.insert(on[i], x)
    p.makeRests(fillGaps=True, inPlace=True)
    s = stream.Score(); s.insert(0, metadata.Metadata()); s.metadata.title = d['piece']; s.metadata.composer = ''
    s.insert(0, p.makeNotation(inPlace=False)); s.write('musicxml', path); return None

# ---- one XML, cleaned, with a colour and an id per note ------------------------
ORDER = ['grace', 'cue', 'chord', 'pitch', 'unpitched', 'rest', 'duration', 'tie', 'instrument', 'footnote', 'level', 'voice', 'type', 'dot', 'accidental', 'time-modification', 'stem']
def colour(k): k += 1; return '#%02X%02X%02X' % (((k >> 10) & 31) * 8 + 4, ((k >> 5) & 31) * 8 + 4, (k & 31) * 8 + 4)
def decode(r, g, b): return (((r - 4 + 4) // 8 << 10) | ((g - 4 + 4) // 8 << 5) | ((b - 4 + 4) // 8)) - 1
def clean(path):
    if path.endswith('.mxl'):
        z = zipfile.ZipFile(path); n = [x for x in z.namelist() if x.endswith(('.xml', '.musicxml')) and not x.startswith('META')][0]; data = z.read(n)
    else: data = open(path, 'rb').read()
    r = ET.fromstring(data)
    for t in ('defaults', 'credit'):
        for e in r.findall(t): r.remove(e)
    parts = r.findall('part')
    for p in parts[1:]: r.remove(p)
    pl = r.find('part-list')
    for sp in [e for e in pl if e.tag != 'score-part' or e.get('id') != parts[0].get('id')]: pl.remove(sp)
    for m in parts[0].findall('measure'):
        for e in list(m):
            if e.tag == 'print': m.remove(e)
        m.attrib.pop('width', None)
        for e in m.iter():
            for a in ('default-x', 'default-y', 'relative-x', 'relative-y'): e.attrib.pop(a, None)
    return r
def number(r, col):
    """give every pitched note an id and a colour (col=False: black). Returns the per-note facts in document order."""
    k = 0; notes = []; clef = ('G', 2, 0); tied = {}
    for mi, m in enumerate(r.find('part').findall('measure')):
        els = m.findall('note'); idx = {id(e): i for i, e in enumerate(els)}
        for e in m:
            if e.tag == 'attributes' and e.find('clef') is not None:
                c = e.find('clef'); clef = (c.findtext('sign'), int(c.findtext('line') or 2), int(c.findtext('clef-octave-change') or 0))
            if e.tag != 'note' or e.find('pitch') is None: continue
            pt = e.find('pitch'); st = STEPS.index(pt.findtext('step')); oc = int(pt.findtext('octave')); al = int(float(pt.findtext('alter') or 0))
            midi = (oc + 1) * 12 + SEMI[st] + al
            ref = {'G': 4 * 7 + 4, 'F': 3 * 7 + 3, 'C': 4 * 7 + 0}[clef[0]] + 7 * clef[2] - 2 * (clef[1] - 1)   # diatonic number of the bottom line
            c = colour(k) if col else '#000000'
            e.set('id', f'n{k}'); e.set('color', c)
            nh = e.find('notehead')
            if nh is None:
                nh = ET.Element('notehead'); nh.text = 'normal'
                e.insert(max(i for i, x in enumerate(e) if x.tag in ORDER) + 1, nh)
            nh.set('color', c)
            ties = [t.get('type') for t in e.findall('tie')]
            notes.append(dict(key=f'{mi}-{idx[id(e)]}', midi=midi, step=oc * 7 + st - ref, tie='stop' in ties, grace=e.find('grace') is not None, chord=e.find('chord') is not None, bar=mi, clef=''.join(map(str, clef[:2]))))
            k += 1
    return notes
def one_voice(r):
    # music21 numbers voices from 0 where a bar has two; Verovio warns and MuseScore drops them
    # (its second voice is only a bar's rest under the notes, left by the rounding of a triplet: taken out)
    for m in r.iter('measure'):
        els = list(m); at = next((i for i, e in enumerate(els) if e.tag == 'backup'), None)
        if at is not None and all(e.tag in ('backup', 'forward') or (e.tag == 'note' and e.find('rest') is not None) for e in els[at:]):
            for e in els[at:]: m.remove(e)
    if any(v.text == '0' for v in r.iter('voice')):
        for v in r.iter('voice'): v.text = str(int(v.text) + 1)
    return r
def save(r, path): open(path, 'wb').write(b'<?xml version="1.0" encoding="UTF-8"?>\n' + ET.tostring(r))

# ---- the staves of a vector page ----------------------------------------------
def staves(page):
    ys = {}
    W = page.rect.width
    for d in page.get_drawings():
        for it in d['items']:
            if it[0] == 'l' and d['type'] == 's':
                a, b = it[1], it[2]
                if abs(a.y - b.y) < 0.05 and abs(a.x - b.x) > 14: seg = (a.y, min(a.x, b.x), max(a.x, b.x))
                else: continue
            elif it[0] == 're' and it[1].height < 1.2 and it[1].width > 4: seg = ((it[1].y0 + it[1].y1) / 2, it[1].x0, it[1].x1)
            else: continue
            k = round(seg[0] * 5) / 5; e = ys.setdefault(k, [0, 1e9, -1e9, seg[0]]); e[0] += seg[2] - seg[1]; e[1] = min(e[1], seg[1]); e[2] = max(e[2], seg[2])
    rows = sorted((v[3], v[1], v[2]) for v in ys.values() if v[2] - v[1] > 0.12 * W and v[0] > 0.8 * (v[2] - v[1]))
    # five rows evenly apart with the same two ends (a flat beam or a ledger line between them shares neither)
    out = []; used = set(); near = lambda _, y, o: next((q for q in rows if abs(q[0] - y) < 0.3 and abs(q[1] - o[1]) < 3 and abs(q[2] - o[2]) < 3), None)
    for r in rows:
        if r in used: continue
        for q in rows:
            g = q[0] - r[0]
            if not 3 < g < 9 or q in used or abs(q[1] - r[1]) > 3 or abs(q[2] - r[2]) > 3: continue
            f = [r, q] + [near(rows, r[0] + k * g, r) for k in (2, 3, 4)]
            if None in f: continue
            used.update(f); out.append(dict(top=f[0][0], bottom=f[4][0], sp=(f[4][0] - f[0][0]) / 4, left=f[0][1], right=f[0][2])); break
    return out

# ---- the three engravers: each returns {k: [(page, x, y) in fractions]} ----------
def run(cmd, **k):
    p = subprocess.run(cmd, capture_output=True, text=True, timeout=300, **k)
    if p.returncode: raise RuntimeError(f'{os.path.basename(cmd[0])}: {p.stderr[-400:]}')
def nums(s): return [float(x) for x in re.findall(r'-?\d+\.?\d*(?:e-?\d+)?', s)]
def by_verovio(col, black, base, tmp):
    tk = verovio.toolkit(); tk.setOptions(dict(pageWidth=2100, pageHeight=2970, scale=100, font='Bravura', footer='none', header='auto', breaks='auto', svgViewBox=True, svgHtml5=False, adjustPageHeight=False))
    if not tk.loadFile(col): raise RuntimeError('verovio cannot load')
    at = {}; svgs = []
    for p in range(1, tk.getPageCount() + 1):
        svg = tk.renderToSVG(p); f = f'{tmp}/v{p}.svg'
        root = ET.fromstring(svg); q = lambda t: '{http://www.w3.org/2000/svg}' + t
        inner = next(e for e in root.iter(q('svg')) if e.get('class') == 'definition-scale'); vb = nums(inner.get('viewBox')); mg = next(e for e in inner.iter(q('g')) if e.get('class') == 'page-margin'); mt = nums(mg.get('transform'))
        for g in mg.iter(q('g')):
            if (g.get('class') or '').split()[:1] != ['note']: continue
            m = re.fullmatch(r'n(\d+)', g.get('id') or g.get('data-id') or '')
            nh = next((e for e in g.iter(q('g')) if (e.get('class') or '').startswith('notehead')), None)
            if not m or nh is None: continue
            u = next(e for e in nh.iter(q('use'))); t = nums(u.get('transform')); sc = t[2] if len(t) > 2 else 0.72; wide = 1.18 if 'E0A4' in (u.get('{http://www.w3.org/1999/xlink}href') or u.get('href') or '') or 'E0A3' in (u.get('{http://www.w3.org/1999/xlink}href') or u.get('href') or '') else 1.7
            at.setdefault(int(m.group(1)), []).append((p - 1, (t[0] + mt[0] + wide * 250 * sc / 2) / vb[2], (t[1] + mt[1]) / vb[3], None))
        svg = re.sub(r'(color|fill|stroke)="#[0-9A-Fa-f]{6}"', r'\1="#000000"', svg); open(f, 'w').write(svg); svgs.append(f)
    run(['node', f'{HERE}/svg2pdf.mjs', f'{base}.pdf', *svgs]); return at
def by_mscore(col, black, base, tmp):
    for f in glob.glob(f'{tmp}/m-*.svg'): os.remove(f)
    run([MSCORE, '-o', f'{tmp}/m.svg', col]); run([MSCORE, '-o', f'{base}.pdf', black]); at = {}
    for f in glob.glob(f'{tmp}/m-*.svg'):
        p = int(re.search(r'-(\d+)\.svg$', f).group(1)) - 1; s = open(f).read(); vb = nums(re.search(r'viewBox="([^"]+)"', s).group(1))
        for m in re.finditer(r'<path class="Note"([^>]*)>', s):
            a = m.group(1); c = re.search(r'fill="#([0-9a-fA-F]{6})"', a); d = nums(re.search(r' d="([^"]+)"', a).group(1)); xs, ys = d[0::2], d[1::2]
            if not c or 'transform' in a: continue
            v = int(c.group(1), 16); k = decode(v >> 16, (v >> 8) & 255, v & 255); at.setdefault(k, []).append((p, (min(xs) + max(xs)) / 2 / vb[2], (min(ys) + max(ys)) / 2 / vb[3], None))
    return at
def by_lilypond(col, black, base, tmp):
    run(['musicxml2ly', '-o', f'{tmp}/l.ly', col]); s = open(f'{tmp}/l.ly').read()
    open(f'{tmp}/lb.ly', 'w').write(re.sub(r'"#[0-9A-F]{6}"', '"#000000"', s))
    run(['lilypond', '-dno-point-and-click', '-s', '-o', f'{tmp}/l', f'{tmp}/l.ly']); run(['lilypond', '-dno-point-and-click', '-s', '-o', base, f'{tmp}/lb.ly'])
    doc = fitz.open(f'{tmp}/l.pdf'); names = {}
    for pno in range(len(doc)):
        for f in doc.get_page_fonts(pno):
            if 'Emmentaler' in f[3] and f[3].split('+')[1] not in names:
                c = CFFFontSet(); c.decompile(io.BytesIO(doc.extract_font(f[0])[3]), None); names[f[3].split('+')[1]] = list(c[0].charset)
    at = {}
    for pno, page in enumerate(doc):
        for sp in page.get_texttrace():
            if 'Emmentaler' not in sp['font']: continue
            r, g, b = [round(x * 255) for x in (sp['color'] if len(sp['color']) == 3 else sp['color'] * 3)]
            for ch in sp['chars']:
                n = names[sp['font']][ch[1]]
                if n.startswith('noteheads') and (r, g, b) != (0, 0, 0): at.setdefault(decode(r, g, b), []).append((pno, (ch[2][0] + ch[3][2]) / 2 / page.rect.width, ch[2][1] / page.rect.height, None))
    return at
ENG = {'verovio': by_verovio, 'mscore': by_mscore, 'lilypond': by_lilypond}

def engrave(score, xml, eng, ids, shift=0):
    d = f'{DATA}/pages/{score}'; os.makedirs(d, exist_ok=True); base = f'{d}/{eng}'
    # --force makes a page once a run: a second take of the same score adds its labels to it, it does not wipe the first one's
    if os.path.exists(base + '.json') and (not FORCE or base in MADE): return json.load(open(base + '.json'))
    MADE.add(base)
    tmp = f'{DATA}/tmp/{score}-{eng}'; os.makedirs(tmp, exist_ok=True)
    r = clean(xml); notes = number(r, True); save(r, f'{tmp}/col.musicxml'); r2 = clean(xml); number(r2, False); save(r2, f'{tmp}/black.musicxml')
    at = ENG[eng.split('-')[0]](f'{tmp}/col.musicxml', f'{tmp}/black.musicxml', base, tmp)
    doc = fitz.open(base + '.pdf'); ST = [staves(p) for p in doc]; heads = []; miss = bad = 0; nst = []; sysno = {}
    for p in range(len(doc)):
        for s in range(len(ST[p])): sysno[(p, s)] = len(sysno)
    for k, n in enumerate(notes):
        if k not in at: miss += 1; continue
        for pno, x, y, _ in at[k][:1]:
            pg = doc[pno]; Y = y * pg.rect.height; X = x * pg.rect.width
            if not ST[pno]: bad += 1; continue
            si = min(range(len(ST[pno])), key=lambda q: abs((ST[pno][q]['top'] + ST[pno][q]['bottom']) / 2 - Y)); st = ST[pno][si]
            got = (st['bottom'] - Y) / (st['sp'] / 2); ok = abs(got - n['step']) < 0.35
            if not ok:
                for q in range(len(ST[pno])):                      # a head far from its lines can be nearer the next staff
                    g2 = (ST[pno][q]['bottom'] - Y) / (ST[pno][q]['sp'] / 2)
                    if abs(g2 - n['step']) < 0.35: si, st, ok = q, ST[pno][q], True; break
            bad += not ok
            heads.append(dict(k=k, p=pno, x=round(x, 6), y=round(y, 6), dx=st['sp'] / pg.rect.width, dy=st['sp'] / pg.rect.height, sys=sysno[(pno, si)], step=n['step'], midi=n['midi'], sid=ids.get(n['key']), tie=n['tie'], grace=n['grace'], clef=n['clef'], bar=n['bar'], bad=not ok))
    heads.sort(key=lambda h: (h['sys'], h['x'], -h['y'])); ev = -1; last = None
    for h in heads:
        if last is None or h['sys'] != last['sys'] or h['x'] - last['x'] > 0.45 * h['dx']: ev += 1; last = h
        h['ev'] = ev
    ras = fitz.open()
    for pg in doc:
        pm = pg.get_pixmap(dpi=150, colorspace=fitz.csGRAY); q = ras.new_page(width=pg.rect.width, height=pg.rect.height); q.insert_image(q.rect, stream=pm.tobytes('jpeg', jpg_quality=60))
    ras.save(base + '-raster.pdf')
    out = dict(score=score, engraver=eng, pages=len(doc), staves=sum(map(len, ST)), notes=len(notes), heads=heads, missing=miss, bad=bad, partShift=shift)
    json.dump(out, open(base + '.json', 'w')); shutil.rmtree(tmp, ignore_errors=True)
    log(f'{score:34s} {eng:12s} pages {len(doc)} staves {out["staves"]:3d} notes {len(notes)} heads {len(heads)} not printed {miss} wrong height {bad} with a label {sum(1 for h in heads if h["sid"])}')
    return out

def js_notes(path):
    p = subprocess.run(['node', f'{HERE}/notes-of-xml.mjs', path], capture_output=True, text=True, check=True); return json.loads(p.stdout)['notes']
def nw(a, b):
    n, m = len(a), len(b); D = [[0] * (m + 1) for _ in range(n + 1)]
    for i in range(n + 1): D[i][0] = i
    for j in range(m + 1): D[0][j] = j
    for i in range(1, n + 1):
        for j in range(1, m + 1): D[i][j] = min(D[i - 1][j - 1] + (0 if a[i - 1] == b[j - 1] else 3), D[i - 1][j] + 1, D[i][j - 1] + 1)
    out = []; i, j = n, m
    while i and j:
        if a[i - 1] == b[j - 1] and D[i][j] == D[i - 1][j - 1]: out.append((i - 1, j - 1)); i -= 1; j -= 1
        elif D[i][j] == D[i - 1][j] + 1: i -= 1
        else: j -= 1
    return out[::-1]

def main():
    # one run at a time: two of them write the same pages and the later one's items.json wins, whatever code it was started with
    import fcntl; lock = open(f'{DATA}/.engrave.lock', 'w')
    try: fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError: sys.exit('another engrave.py is running')
    os.makedirs(f'{DATA}/scores', exist_ok=True); B = bench_items(); items = []; skipped = []
    use = pick_urmp([d for d in B if d['set'] == 'urmp']) + [d for d in B if d['set'] != 'urmp']
    for d in use:
        s = d['set']; sn = d['scoreNotes']; shift = 0
        if s == 'urmp':
            score = d['id']; shift = 12 if d['instrument'] == 'double bass' else 0
        elif s == 'bach-violin': score = re.search(r'bwv\d+_mov\d+', d['scoreNote']).group(0)
        else: score = 'ev-' + d['scoreNote'].split('score from ')[1].split('.mscz')[0]
        if ONLY and ONLY not in score and ONLY not in d['id']: continue
        xml = f'{DATA}/scores/{score}.musicxml'; why = None
        if not os.path.exists(xml) or FORCE:
            if s == 'urmp':
                why = urmp_xml(d, shift, 0, xml)
                if not why: save(one_voice(ET.parse(xml).getroot()), xml)
            elif s == 'bach-violin': save(clean(f'{H}/data/bach-violin/scores/{score[:7]}/{score}.mxl'), xml)
            else: run([MSCORE, '-o', xml, f'{H}/data/expressive-violin/{score[3:]}.mscz']); save(clean(xml), xml)
        if s == 'urmp' and not why and any(t.findtext('actual-notes') != '3' for t in ET.parse(xml).getroot().iter('time-modification')): why = 'odd tuplets on the page (written-out ornament)'
        if why: skipped.append((d['id'], why)); log('LEFT OUT', d['id'], why); continue
        jn = js_notes(xml)
        same = len(jn) == len(sn) and all(a[1] == b['midi'] + shift for a, b in zip(jn, sn))
        pairs = [(i, i) for i in range(len(sn))] if same else nw([n[1] for n in jn], [n['midi'] + shift for n in sn])
        ids = {jn[a][0]: sn[b]['id'] for a, b in pairs}
        if len(pairs) < 0.97 * len(sn): skipped.append((d['id'], f'only {len(pairs)} of {len(sn)} score notes found on the page')); log('LEFT OUT', *skipped[-1]); continue
        engs = {}
        for eng in ('verovio', 'mscore', 'lilypond'):
            try: o = engrave(score, xml, eng, ids, shift); engs[eng] = f'{score}/{eng}'
            except Exception as e: log('ENGRAVER FAILED', score, eng, str(e)[:300])
        part = {'clarinet': (2, 2), 'trumpet': (2, 2), 'horn': (7, 1), 'saxophone': (9, 3)}.get(d['instrument']) if s == 'urmp' else None
        if part:
            if d['instrument'] == 'saxophone' and min(n['midi'] for n in sn) < 49: part = (14, 2)   # below the alto's low D flat: a tenor's part
            x2 = f'{DATA}/scores/{score}-part.musicxml'
            if not os.path.exists(x2) or FORCE: urmp_xml(d, part[0], part[1], x2); save(one_voice(ET.parse(x2).getroot()), x2)
            j2 = js_notes(x2)
            if len(j2) == len(sn) and all(a[1] == b['midi'] + part[0] for a, b in zip(j2, sn)):
                try: engrave(score, x2, 'mscore-part', {a[0]: b['id'] for a, b in zip(j2, sn)}, part[0]); engs['mscore-part'] = f'{score}/mscore-part'
                except Exception as e: log('ENGRAVER FAILED', score, 'part', str(e)[:300])
            else: log('PART DOES NOT MATCH', score)
        for eng, at in engs.items():                                # the same page serves every take of the piece: which label is whose, take by take
            f = f'{DATA}/pages/{at}.json'; o = json.load(open(f)); part_ = eng == 'mscore-part'
            keys = [n['key'] for n in number(clean(x2 if part_ else xml), False)]; m = {a[0]: b['id'] for a, b in zip(j2, sn)} if part_ else ids
            o.setdefault('sids', {})[d['id']] = {str(h['k']): m[keys[h['k']]] for h in o['heads'] if keys[h['k']] in m}; json.dump(o, open(f, 'w'))
        items.append(dict(id=d['id'], set={'expressive-violin-written': 'expressive'}.get(s, s), work=d['work'], score=score, performer=d['performer'], instrument=d['instrument'], family=FAMILY.get(d['instrument'], 'strings'), bench=d['_file'], oldSplit=d['_old'], license=d['license'], labelQuality=d['labelQuality'], sounding=shift, mapped=len(pairs), of=len(sn), engravings=engs))
    if not ONLY: json.dump(dict(items=items, leftOut=skipped), open(f'{DATA}/items.json', 'w'), indent=1); open(f'{DATA}/engrave.log', 'w').write('\n'.join(LOG))
    log(f'{len(items)} items, {len(skipped)} left out')
main()
