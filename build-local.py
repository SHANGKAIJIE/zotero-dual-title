"""Build from TypeScript with the locked esbuild binary, without the dev server."""
import datetime
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import zipfile
from xml.etree import ElementTree as ET

base = Path(__file__).resolve().parent
os.chdir(base)
pkg = json.loads(Path('package.json').read_text(encoding='utf-8'))
config = pkg['config']
prefix = config['addonRef']
work = Path('.local-build')
work.mkdir(exist_ok=True)
esbuild = work / 'package' / 'esbuild.exe'
if not esbuild.exists():
    esbuild = shutil.which('esbuild') or ('node_modules/@esbuild/win32-x64/esbuild.exe' if os.name == 'nt' else 'node_modules/.bin/esbuild')
binary = work / (prefix + '.js')
subprocess.run([esbuild, 'src/index.ts', '--bundle', '--target=firefox115',
                '--define:__env__="production"', '--outfile=' + str(binary)], check=True)
values = {**config, **{k: pkg[k] for k in ('author','description','homepage')},
          'buildVersion':pkg['version'],
          'buildTime':datetime.datetime.now().strftime('%Y-%m-%d %H:%M:%S')}
entries = {}
for src in sorted(Path('addon').rglob('*')):
    if not src.is_file():
        continue
    rel = src.relative_to('addon').as_posix()
    if rel == 'content/scripts/' + binary.name or rel == 'update.json':
        continue
    if src.suffix == '.png':
        entries[rel] = src.read_bytes()
        continue
    data = src.read_text(encoding='utf-8')
    for key, val in values.items():
        data = data.replace('__' + key + '__', val)
    if rel == 'manifest.json' and '-' in pkg['version']:
        data = data.replace('/release/update.json', '/release/update-beta.json')
    if src.suffix == '.ftl':
        rel = rel.replace('/'+src.name, '/'+prefix+'-'+src.name)
        data = re.sub(r'^([a-zA-Z][\w-]*\s*=)', prefix+r'-\1',data,flags=re.M)
    elif rel == 'prefs.js':
        data = re.sub(r'^pref\("', 'pref("'+config['prefsPrefix']+'.', data, flags=re.M)
    elif src.suffix == '.xhtml':
        data = data.replace('preference="', 'preference="'+config['prefsPrefix']+'.')
        data = data.replace('data-l10n-id="','data-l10n-id="'+prefix+'-')
        ET.fromstring('<root xmlns:html="http://www.w3.org/1999/xhtml">'+data+'</root>')
    assert not re.search(r'__\w+__', data), rel
    entries[rel] = data.encode('utf-8')
entries['content/scripts/'+binary.name] = binary.read_bytes()
manifest = json.loads(entries['manifest.json'])
assert manifest['applications']['zotero']['id'] == config['addonID']
target = manifest['applications']['zotero']
assert target['update_url'].startswith('https://')
assert target['strict_max_version'] == '11.*'
assert all(path in entries for path in manifest['icons'].values())
for name, content in entries.items():
    if name.endswith('.js'):
        subprocess.run(['node','--check'], input=content,check=True)
    if name.endswith('-preferences.ftl'):
        keys = set(re.findall(rb'^([\w-]+)\s*=',content,re.M))
        used = set(re.findall(rb'data-l10n-id="([^"]+)"',entries['content/preferences.xhtml']))
        assert not used-keys,(name, used-keys)
dest = work / ('dual-title-' + pkg['version'] + '.xpi')
with zipfile.ZipFile(dest,'w',zipfile.ZIP_DEFLATED) as z:
    for path, raw in entries.items():
        z.writestr(path,raw)
with zipfile.ZipFile(dest) as z:
    assert z.testzip() is None
    assert {'bootstrap.js','manifest.json','prefs.js','content/scripts/dualtitle.js'} <= set(z.namelist())
    print(dest.resolve(),len(z.namelist()),'files OK')
