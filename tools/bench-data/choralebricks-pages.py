# Printed pages for the SEALED fresh choralebricks set: one page per chorale PART (10 chorales x S A T B = 40), so a fresh
# test of the photo/PDF route has the same music on paper that the takes play.
#   python3 tools/bench-data/choralebricks-pages.py      (not -I: PyMuPDF is in the user site-packages)
# NO NEW RENDERER. The dataset's own MusicXML (MuseScore 4 export, CC BY 4.0) is cut to one part (the other <part>s and their
# <score-part>s dropped, nothing else touched) and engraved by LilyPond through its own musicxml2ly, the engraver of the Mutopia
# pages the design e2e pages came from. `raster` is made exactly as tools/e2e-truth.py (branch sync-e2e) made it: each page as a
# 150 dpi greyscale JPEG, quality 60, in a PDF. The two PHOTOGRAPH kinds (photo, photo-soft) are not files on that branch either:
# tools/e2e-click.mjs makes them from the vector PDF in the browser when it runs, so they are made then, not here.
# The page is at WRITTEN CONCERT pitch: a flute that plays the soprano an octave up, or a tuba an octave down, reads this page
# an octave away from its sound (the manifests' scoreNotes are at sounding pitch; see their scoreNote).
# CHECKS (no tap, no aligner, no e2e): LilyPond exits 0, the PDF has pages, and the MIDI LilyPond writes from the same input has
# exactly the part's notes (pitch sequence equal to the song csv's part, ties merged). Page 1 of each is left as a PNG to look at.
import csv, json, os, re, subprocess, sys, tempfile, hashlib
import fitz

DATA = os.path.expanduser('~/data')
ROOT = os.path.join(DATA, 'choralebricks/01_AudioAndAnnotations')
OUT = os.path.join(DATA, 'sync-bench/fresh/pages/choralebricks')
os.makedirs(OUT, exist_ok=True)
songs = {r['song_id']: r for r in csv.DictReader(open(os.path.join(ROOT, 'metadata_songs.csv')), delimiter=';')}


def one_part(xml, keep):
    # drop every <score-part> and <part> but `keep`; the XML is otherwise passed through as text
    xml = re.sub(r'<score-part id="(?!%s")[^"]*">.*?</score-part>\s*' % keep, '', xml, flags=re.S)
    xml = re.sub(r'<part id="(?!%s")[^"]*">.*?</part>\s*' % keep, '', xml, flags=re.S)
    return xml


def midi_notes(path):
    # note-on pitches in time order, from a type-1 SMF (all tracks), ignoring the 0-velocity offs
    b = open(path, 'rb').read(); p = 14; ev = []
    while p < len(b):
        if b[p:p + 4] != b'MTrk': break
        n = int.from_bytes(b[p + 4:p + 8], 'big'); q = p + 8; end = q + n; t = 0; run = 0
        while q < end:
            v = 0
            while True:
                c = b[q]; q += 1; v = (v << 7) | (c & 127)
                if not c & 128: break
            t += v; st = b[q]
            if st & 128: q += 1; run = st if st < 0xf0 else run
            else: st = run
            if st == 0xff:
                q += 1; l = 0
                while True:
                    c = b[q]; q += 1; l = (l << 7) | (c & 127)
                    if not c & 128: break
                q += l
            elif st in (0xf0, 0xf7):
                l = 0
                while True:
                    c = b[q]; q += 1; l = (l << 7) | (c & 127)
                    if not c & 128: break
                q += l
            else:
                hi = st & 0xf0; d1 = b[q]; d2 = b[q + 1] if hi not in (0xc0, 0xd0) else 0; q += 1 if hi in (0xc0, 0xd0) else 2
                if hi == 0x90 and d2 > 0: ev.append((t, d1))
        p = end
    return [m for _, m in sorted(ev)]


checks = []
for song in sorted(songs):
    src = os.path.join(ROOT, song, f'{song}.musicxml'); xml = open(src, encoding='utf-8').read()
    ids = re.findall(r'<score-part id="([^"]+)">\s*<part-name>([^<]*)</part-name>', xml)
    rows = list(csv.DictReader(open(os.path.join(ROOT, song, f'{song}.csv')), delimiter=';'))
    for pid, pname in ids:
        want = [int(r['pitch_written']) for r in sorted((r for r in rows if r['part'] == pname), key=lambda r: float(r['start_quarter']))]
        stem = f'{song}-{pname}'
        with tempfile.TemporaryDirectory() as tmp:
            part = one_part(xml, pid).replace('<work-title>Untitled score</work-title>', f"<work-title>{songs[song]['title']} ({pname})</work-title>").replace('Composer / arranger', songs[song]['composer'])
            open(os.path.join(tmp, 'part.musicxml'), 'w', encoding='utf-8').write(part)
            a = subprocess.run(['musicxml2ly', '-m', '--no-beaming', '-o', os.path.join(tmp, 'part.ly'), os.path.join(tmp, 'part.musicxml')], capture_output=True, text=True, cwd=tmp)
            b = subprocess.run(['lilypond', '-s', '-dno-point-and-click', '-o', os.path.join(tmp, 'part'), os.path.join(tmp, 'part.ly')], capture_output=True, text=True, cwd=tmp)
            ok = a.returncode == 0 and b.returncode == 0 and os.path.exists(os.path.join(tmp, 'part.pdf'))
            mid = next((os.path.join(tmp, f) for f in os.listdir(tmp) if f.endswith('.mid') or f.endswith('.midi')), None)
            got = midi_notes(mid) if mid else []
            if ok:
                v = fitz.open(os.path.join(tmp, 'part.pdf')); v.save(os.path.join(OUT, f'{stem}-vector.pdf'))
                r = fitz.open()
                for pg in v:
                    pm = pg.get_pixmap(dpi=150, colorspace=fitz.csGRAY)
                    np = r.new_page(width=pg.rect.width, height=pg.rect.height); np.insert_image(np.rect, stream=pm.tobytes('jpeg', jpg_quality=60))
                r.save(os.path.join(OUT, f'{stem}-raster.pdf'))
                v[0].get_pixmap(dpi=100, colorspace=fitz.csGRAY).save(os.path.join(OUT, f'{stem}-p1.png'))
                pages = len(v)
            else:
                pages = 0
        c = dict(song=song, part=pname, ok=ok, pages=pages, notes=len(want), midiNotes=len(got), pitchesEqual=got == want,
                 err=(a.stderr + b.stderr)[-400:] if not ok else '')
        checks.append(c); print(json.dumps(c))
json.dump(checks, open(os.path.join(OUT, 'checks.json'), 'w'), indent=1)
bad = [c for c in checks if not (c['ok'] and c['pitchesEqual'])]
print(f'{len(checks)} parts, {sum(c["ok"] for c in checks)} engraved, {sum(c["pitchesEqual"] for c in checks)} with the part\'s exact pitch sequence in the engraver\'s MIDI')
sys.exit(1 if bad else 0)
