# SPDX-License-Identifier: GPL-3.0-or-later
"""Download pinned official archives, verify SHA256, safely extract. No scripts executed."""
import hashlib,json,pathlib,tarfile,urllib.request
ROOT=pathlib.Path(__file__).resolve().parents[1]  # the .studio directory; no workspace imports (also used by the image build)
for item in json.loads((ROOT/'environment/upstream-lock.json').read_text()):
    p=ROOT/item['archive'];p.parent.mkdir(parents=True,exist_ok=True)
    if not p.exists():urllib.request.urlretrieve(item['url'],p)
    if hashlib.sha256(p.read_bytes()).hexdigest()!=item['sha256']:raise ValueError('Archive mismatch: '+str(p))
    dest=ROOT/item['extract_to'];dest.mkdir(parents=True,exist_ok=True)
    if not (ROOT/item['sentinel']).exists():
        with tarfile.open(p) as archive:archive.extractall(dest,filter='data')
    print('Verified',p.name)
