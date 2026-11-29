"""Extract packages selected by apt's resolver; never changes system packages."""
import pathlib, shlex, subprocess, urllib.request, concurrent.futures
from tools.paths import STUDIO as root
lines=(root/'reports/environment/apt-plan.txt').read_text().splitlines()
def fetch(line):
 fields=shlex.split(line);url,name=fields[:2];p=root/'.local/debs'/name
 if not p.exists():urllib.request.urlretrieve(url,p)
 return p
with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
 paths=list(pool.map(fetch,[l for l in lines if l.startswith("'http")]))
for p in paths:subprocess.run(['dpkg-deb','-x',str(p),str(root/'.local/root')],check=True)
print('Extracted',len(paths),'official packages')
