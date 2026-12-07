# SPDX-License-Identifier: GPL-3.0-or-later
"""Restore authoritative asset manifest without regenerating checksums or mappings."""
import concurrent.futures,json,urllib.request
from tools import paths
from tools.studio import sha,safe_path

def restore(a):
    p=safe_path(a['path']);p.parent.mkdir(parents=True,exist_ok=True)
    if p.exists():
        if sha(p)!=a['sha256']:raise ValueError('Existing asset differs: '+a['path'])
        return
    temp=p.with_suffix(p.suffix+'.tmp');urllib.request.urlretrieve(a['source_url'],temp)
    if sha(temp)!=a['sha256']:raise ValueError('Downloaded checksum mismatch: '+a['path'])
    temp.replace(p)
if __name__=='__main__':
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:list(pool.map(restore,json.loads((paths.FACTORY/'assets.json').read_text())))
    print('All asset hashes verified')
