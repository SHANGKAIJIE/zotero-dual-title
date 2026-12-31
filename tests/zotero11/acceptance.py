"""Extended Windows tests. Run from project root with the official 11.0 ZIP.
Example: python tests/zotero11/acceptance.py ZIP matrix
For restart tests provide --feeds containing nature.raw, rs.raw, reports.raw etc.
Use only test profiles created here. Force/abort modes interrupt that test instance.
"""
import argparse, time, shutil, json, os, threading, zipfile, tempfile, subprocess
from pathlib import Path
from http.server import ThreadingHTTPServer,BaseHTTPRequestHandler
from xml.etree import ElementTree as ET
import run
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('zip',type=Path)
parser.add_argument('mode',choices='matrix extras dpi normal force crash timeout upgrade-on upgrade-off'.split())
parser.add_argument('--xpi',type=Path,default=Path('.scaffold/build/dual-title.xpi'))
parser.add_argument('--feeds',type=Path)
parser.add_argument('--old',type=Path)
parser.add_argument('--fixture',action='store_true',help='Only for local QA: give the supplied old test build a lower version in this isolated profile')
args=parser.parse_args()
mode=args.mode
root=Path(__file__).resolve().parents[2]
session=Path(tempfile.mkdtemp(prefix='accept-'+mode+'-',dir=root/'.local-build')).resolve()
print(session,flush=True)
with zipfile.ZipFile(args.zip) as z:
 assert 'Version=11.0' in z.read('Zotero_win-x64/app/application.ini').decode().splitlines()
 z.extractall(session)
app=session/'Zotero_win-x64'
env=os.environ.copy()
for k in ('APPDATA','LOCALAPPDATA','USERPROFILE','TEMP','TMP','HOME'):
 (session/k).mkdir()
 env[k]=str(session/k)
env.update(MOZ_NO_REMOTE='1',MOZ_CRASHREPORTER_DISABLE='1',MOZ_CRASHREPORTER_NO_REPORT='1',MOZ_CRASHREPORTER_NO_DELETE_DUMP='1')
si=subprocess.STARTUPINFO()
si.dwFlags|=subprocess.STARTF_USESHOWWINDOW
si.wShowWindow=subprocess.SW_HIDE
options={'mode':mode}
feeds={}; requests=[]
class Handler(BaseHTTPRequestHandler):
 def log_message(self,*args):pass
 def do_GET(self):
  name=self.path[1:]
  if name not in feeds:return self.send_error(404)
  requests.append(name)
  body=feeds[name]
  self.send_response(200)
  self.send_header('Content-Type','application/atom+xml' if name=='plos' else 'application/rss+xml')
  self.send_header('Content-Length',str(len(body)))
  self.end_headers(); self.wfile.write(body)
if args.feeds:
 for name in ['nature','comms','reports','rs','plos']:
  xml=ET.parse(args.feeds/(name+'.raw')).getroot()
  records=xml.findall('{*}entry') or xml.findall('{*}item')
  assert len(records)>=3
  for el in records[3:]:xml.remove(el)
  seq=xml.find('.//{*}Seq')
  if seq is not None:
   for el in list(seq)[3:]:seq.remove(el)
  feeds[name]=ET.tostring(xml,encoding='UTF-8',xml_declaration=True)
 srv=ThreadingHTTPServer(('127.0.0.1',0),Handler)
 threading.Thread(target=srv.serve_forever,daemon=True).start()
 options.update(url='http://127.0.0.1:'+str(srv.server_port)+'/',sources=list(feeds))
upgrade=mode.startswith('upgrade')
pro,data=run.prepare(session,args.xpi,{'startup':True})
ext=pro/'extensions'
product=ext/'dualtitle@dual-title.zotero.xpi'
if upgrade:
 shutil.copyfile(args.old,product)
 if args.fixture:
  with zipfile.ZipFile(args.old) as old, zipfile.ZipFile(product,'w',zipfile.ZIP_DEFLATED) as z:
   for name in old.namelist():
    body=old.read(name)
    if name=='manifest.json':
     m=json.loads(body)
     assert m['applications']['zotero']['id']=='dualtitle@dual-title.zotero'
     m['version']='0.1.8.99'
     body=json.dumps(m).encode()
    z.writestr(name,body)
user=pro/'user.js'
user.write_text(''.join(l for l in user.read_text().splitlines(True) if 'dualtitle.' not in l)+
 'user_pref("network.proxy.no_proxies_on","127.0.0.1,localhost");\nuser_pref("extensions.zotero.integration.port",'+str(50501+os.getpid()%2000)+');\n')
test=ext/'test-dual@local.invalid.xpi'
with zipfile.ZipFile(test) as z:manifest=z.read('manifest.json')
with zipfile.ZipFile(test,'w',zipfile.ZIP_DEFLATED) as z:
 z.writestr('manifest.json',manifest)
 z.writestr('bootstrap.js','const ROOT='+json.dumps(str(session))+';\nconst OPTIONS='+json.dumps(options)+';\n'+Path(__file__).with_name('acceptance.js').read_text(encoding='utf8'))
def observe(pid,kill):
 # Firefox's launcher can exit before the test app. Keep a verified process handle.
 import ctypes as c
 from ctypes import wintypes as w
 api=c.WinDLL('kernel32',use_last_error=True)
 api.OpenProcess.restype=w.HANDLE
 h=w.HANDLE(api.OpenProcess(0x101000 | int(kill),False,pid))
 if not h.value: return None
 try:
  name=c.create_unicode_buffer(4096)
  n=w.DWORD(len(name))
  assert api.QueryFullProcessImageNameW(h,0,name,c.byref(n))
  assert Path(name.value).resolve()==(app/'zotero.exe').resolve()
  if kill:assert api.TerminateProcess(h,99)
  assert api.WaitForSingleObject(h,16000)==0
  code=w.DWORD()
  assert api.GetExitCodeProcess(h,c.byref(code))
  return code.value
 finally:api.CloseHandle(h)
def launch(restart):
 if restart:
  (session/'restart').touch()
  if upgrade:
   shutil.copyfile(args.xpi,product)
   if args.fixture:
    with (pro/'user.js').open('a') as pref:
     pref.write('user_pref("extensions.zotero.dualtitle.rowHeightMultiplier", 3);\n')
 phase='restart' if restart else 'first'
 path=session/(phase+'.json')
 cmd=[str(app/'zotero.exe'),'-no-remote','-new-instance','-profile',str(pro),'-datadir',str(data)]
 with (session/(phase+'.log')).open('wb') as log:
  child=subprocess.Popen(cmd,cwd=app,env=env,startupinfo=si,stdout=log,stderr=log)
  end=time.monotonic()+155
  last=''; q={}
  while time.monotonic()<end:
   time.sleep(.25)
   try:q=json.loads(path.read_bytes())
   except (OSError,ValueError):continue
   if q['phase']!=last:last=q['phase']; print(last,flush=True)
   if q.get('error') or last=='done':break
  if q.get('isolated') and last=='done':
   q['appCode']=observe(q['pid'],mode=='force' and not restart)
  try:q['returncode']=child.wait(timeout=15)
  except subprocess.TimeoutExpired:
   child.terminate()
   child.wait(timeout=10)
   raise
 if not q.get('pass'):raise RuntimeError(str(q.get('error','timeout'))+str(q.get('stack',''))[:300])
 if not restart and mode in ('crash','force'):
  assert q['appCode'] and q['appCode']!=0
  if mode=='crash':
   q['abortLog']=next(s for s in (session/'first.log').read_text(errors='replace').splitlines() if 'ABORT: file Dual Title isolated test' in s)
 return q
result=dict(sha256=run.digest(args.xpi),mode=mode,requests=requests,fixture=args.fixture)
result['first']=launch(False)
if mode not in ('matrix','timeout','extras','dpi'):
 time.sleep(1.4)
 result['restart']=launch(True)
if feeds:
 srv.shutdown();srv.server_close()
 result['sourceSHA256']={k:run.digest(args.feeds/(k+'.raw')) for k in feeds}
(session/'result.json').write_text(json.dumps(result,indent=2,ensure_ascii=False),encoding='utf8')
print('PASS',mode)
