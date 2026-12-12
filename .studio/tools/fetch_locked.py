# SPDX-License-Identifier: GPL-3.0-or-later
"""Download pinned official archives, verify SHA256, safely extract. No scripts executed.

An entry may name the architectures it exists for ("architectures": ["amd64"]); on any other architecture it is
skipped and reported, never substituted."""
import hashlib,json,os,pathlib,platform,tarfile,urllib.request
ROOT=pathlib.Path(__file__).resolve().parents[1]  # the .studio directory; no workspace imports (also used by the image build)
ARCH=os.environ.get('TARGETARCH') or {'x86_64':'amd64','amd64':'amd64','aarch64':'arm64','arm64':'arm64'}.get(platform.machine().lower(),platform.machine())
for item in json.loads((ROOT/'environment/upstream-lock.json').read_text()):
    if ARCH not in item.get('architectures',[ARCH]):
        print('Unavailable on',ARCH+':',pathlib.Path(item['url']).name,'-',item.get('unavailable_reason','no build for this architecture'));continue
    p=ROOT/item['archive'];p.parent.mkdir(parents=True,exist_ok=True)
    if not p.exists():urllib.request.urlretrieve(item['url'],p)
    if hashlib.sha256(p.read_bytes()).hexdigest()!=item['sha256']:raise ValueError('Archive mismatch: '+str(p))
    dest=ROOT/item['extract_to'];dest.mkdir(parents=True,exist_ok=True)
    if not (ROOT/item['sentinel']).exists():
        with tarfile.open(p) as archive:archive.extractall(dest,filter='data')
    print('Verified',p.name)
