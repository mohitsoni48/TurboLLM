"""QA prep for the deferred large-data checks of media-generation/gallery (web-typescript).

Writes into DIR (outside the repository):
  - the parent's --large files (media-at-limit.mp4) via tools/reference/mgen_fixtures.py
  - export-three-with-bomb-last.turbollm-chat.zip: export-three's chat and three media entries, followed by the lying
    bomb's three deflated 1.5 GiB entries (each declaring 1 MiB in its local and central records), each described
    truthfully by an appended assistant message. The total unpacked size passes value:mggl.import.max_bytes only on the
    last entry, after five items were registered (MGGL-C-043.1).
  - expected.json: SHA-256 values the harness compares against.
"""
import hashlib, json, subprocess, sys, zipfile
from pathlib import Path

REPO = Path('/Users/manish/Documents/TurboLLM')
sys.path.insert(0, str(REPO / 'tools/reference'))
import mggl_fixtures as g  # noqa: E402

out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
subprocess.run(['python3', '-B', str(REPO / 'tools/reference/mgen_fixtures.py'), '--large', str(out)], check=True, cwd=REPO)

three = zipfile.ZipFile(REPO / 'specs/media-generation/gallery/validation/fixtures/export-three.turbollm-chat.zip')
chat = json.loads(three.read(g.CHAT_ENTRY))
size = g.BOMB_ENTRY_BYTES
bomb_hash = g.padded_hash(size)
names = [f'media/{n}.mp4' for n in (4, 5, 6)]
for n, name in enumerate(names, start=4):
    chat['messages'].append({'role': 'user', 'content': f'make video {n}', 'ts': '2026-12-01T10:03:00.000Z'})
    chat['messages'].append({'role': 'assistant', 'content': '', 'ts': '2026-12-01T10:03:30.000Z',
                             'media': [{'type': 'video', 'mode': 'text_to_video', 'prompt': f'bomb entry {n}',
                                        'created': '2026-12-01T10:03:30.000Z', 'entry': name, 'bytes': size,
                                        'sha256': bomb_hash}]})
path = out / 'export-three-with-bomb-last.turbollm-chat.zip'
with zipfile.ZipFile(path, 'w', zipfile.ZIP_STORED, allowZip64=True) as z:
    z.writestr(zipfile.ZipInfo(g.CHAT_ENTRY, g.ARCHIVE_TIME), g.json_bytes(chat))
    for info in three.infolist():
        if info.filename != g.CHAT_ENTRY:
            z.writestr(zipfile.ZipInfo(info.filename, g.ARCHIVE_TIME), three.read(info.filename))
    for name in names:
        info = zipfile.ZipInfo(name, g.ARCHIVE_TIME); info.compress_type = zipfile.ZIP_DEFLATED
        with z.open(info, 'w', force_zip64=True) as entry:
            g.write_padding(entry, size)

# Make the three bomb entries lie (declared 1 MiB), leaving export-three's own entries truthful.
content = bytearray(path.read_bytes())
pos = content.find(b'PK\x01\x02')
import struct
while pos != -1:
    nl, el, cl = struct.unpack_from('<HHH', content, pos + 28)
    name = bytes(content[pos + 46:pos + 46 + nl]).decode()
    if name in names:
        g.set_declared_size(content, pos + 24, pos + 46 + nl, 1024 * 1024)
        local = struct.unpack_from('<I', content, pos + 42)[0]
        lnl = struct.unpack_from('<H', content, local + 26)[0]
        g.set_declared_size(content, local + 22, local + 30 + lnl, 1024 * 1024)
    pos = content.find(b'PK\x01\x02', pos + 46 + nl + el + cl)
path.write_bytes(bytes(content))

def file_hash(p):
    h = hashlib.sha256()
    with open(p, 'rb') as f:
        for block in iter(lambda: f.read(8 << 20), b''):
            h.update(block)
    return h.hexdigest()

def described(zip_path):
    with zipfile.ZipFile(zip_path) as z:
        c = json.loads(z.read(g.CHAT_ENTRY))
    return {d['entry']: d['sha256'] for m in c['messages'] for d in m.get('media', [])}

expected = {
    'media-at-limit.mp4': file_hash(out / 'media-at-limit.mp4'),
    'video-1gib.mp4': g.padded_hash(1024 * g.MiB),
    'video-1536mib': g.padded_hash(1536 * g.MiB),
    'import-entry-at-limit': described(out / 'import-entry-at-limit.turbollm-chat.zip'),
    'bomb_entry': bomb_hash,
}
(out / 'expected.json').write_text(json.dumps(expected, indent=1))
print(json.dumps(expected, indent=1))
