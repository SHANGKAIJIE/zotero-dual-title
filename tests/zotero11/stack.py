"""Usage: python stack.py ZOTERO_11_ZIP forward|reverse|stack APPROVED_XPI_DIR CS_CV_RSS_XML
Only supply a directory of trusted, compatible test XPIs named <addon ID>.xpi.
The stack mode activates all supplied test plugins. No personal profile is needed.
"""
import os,sys,zipfile,json,shutil,tempfile,time,subprocess,threading,hashlib
from pathlib import Path
from http.server import ThreadingHTTPServer,BaseHTTPRequestHandler
from xml.etree import ElementTree as ET
root=Path(__file__).resolve().parent
project=root.parents[1]
sys.path.insert(0,str(project/'tests/zotero11'))
import run
digest=run.digest
work=Path(tempfile.mkdtemp(prefix='combo-',dir=project/'.local-build')).resolve()
print(work,flush=True)
mode=sys.argv[2]
assert mode in ('forward','reverse','stack')
source=Path(sys.argv[3])
candidate=project/'.scaffold/build/dual-title.xpi'
with zipfile.ZipFile(sys.argv[1]) as z:
 assert 'Version=11.0' in z.read('Zotero_win-x64/app/application.ini').decode().splitlines()
 z.extractall(work)
zp='extensions.zotero.'
PP=zp+'ZoteroPDFTranslate.'
settings={zp+k:v for k,v in {'fontSize':'1.08','dualtitle.translationFontSize':13,'dualtitle.translationColor':'#777777',
 'dualtitle.feedTranslate':True,'zoterostyle.titleColumn.tags':True,'zoterostyle.titleColumn.emojiTags':True,'zoterostyle.titleColumn.opacity':0,'zoterostyle.titleColumn.color':'#769fcd'}.items()}
settings.update({PP+k:v for k,v in {'targetLanguage':'zh-CN','sourceLanguage':'en-US','translateSource':'customgpt1','customGPT1.temperature':'1.3','customGPT1.thinkingLevel':'off','customGPT1.stream':True,'enableAutoDetectLanguage':False}.items()})
model="localtest"
rssrows=ET.parse(sys.argv[4]).findall('channel/item')
titles=[rssrows[k].findtext('title').strip() for k in (3,5,6)]+["Indoor and outdoor PM2.5 levels in schools: a two-year study"]
def rss(n):
 ch=ET.Element("rss",version="2.0")
 channel=ET.SubElement(ch,'channel')
 for name,value in [('title','QA cs.CV'),('link','https://arxiv.org/'),('description','QA')]:
  ET.SubElement(channel,name).text=value
 for j,row in enumerate([rssrows[3],rssrows[5],rssrows[6]][:n]):
  item=ET.SubElement(channel,'item')
  for k in ['title','link','guid','pubDate']:
   ET.SubElement(item,k).text=row.findtext(k)
 return ET.tostring(ch,encoding='utf-8',xml_declaration=True)
log=dict(posts=[],gets=0,peak=0)
active=0
lock=threading.Lock()
began=time.monotonic()
class HTTP(BaseHTTPRequestHandler):
 def log_message(self,*args):pass
 def senddata(self,data,mime='application/json',status=200):
  self.send_response(status);self.send_header('Content-Type',mime)
  self.send_header('Content-Length',str(len(data)));self.send_header('Cache-Control','no-store');self.end_headers()
  self.wfile.write(data)
 def do_GET(self):
  if self.path!='/qa.xml':return self.send_error(404)
  log['gets']+=1
  self.senddata(rss(2 if log['gets']==1 else 3),'application/rss+xml; charset=utf-8')
 def do_POST(self):
  global active
  if self.path!='/v1/chat/completions' or int(self.headers.get('Content-Length','0'))>12000:
   return self.send_error(404)
  payload=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
  raw=payload['messages'][-1]['content'].strip()
  title=next((s for s in titles if raw==s or raw.endswith('\n'+s)),None)
  meta={'sample':titles.index(title)+1 if title else 0,'stream':payload.get('stream'),'recovery':title!=raw,'start':round(1000*(time.monotonic()-began)),'temp':payload.get('temperature')}
  with lock:
   active+=1;log['peak']=max(active,log['peak']);log['posts'].append(meta)
   number=len(log['posts'])
  try:
   time.sleep(.12)
   msg="组合测试译名 "+str(meta["sample"])
   meta["status"]=200
   if payload.get("stream"):
    obj=json.dumps({"choices":[{"delta":{"content":msg},"finish_reason":None}]},ensure_ascii=False)
    return self.senddata(("data: "+obj+"\n\ndata: [DONE]\n\n").encode(),"text/event-stream")
   self.senddata(json.dumps({"choices":[{"message":{"content":msg}}]}).encode())
  finally:
   with lock:
    meta['elapsed']=round(1000*(time.monotonic()-began))-meta['start']
    active-=1
    (work/'events.json').write_text(json.dumps(log),encoding='utf8')

srv=ThreadingHTTPServer(('127.0.0.1',0),HTTP)
threading.Thread(target=srv.serve_forever,daemon=True).start()
addr="http://127.0.0.1:"+str(srv.server_port)
settings.update({PP+'customGPT1.model':model,PP+'customGPT1.endPoint':addr+'/v1',PP+'secretObj':'{}',PP+'attachPaperContext':False,PP+'enableComment':False,zp+'dualtitle.autoTranslate':False,zp+'zotero-mcp-plugin.mcp.server.enabled':False,zp+'zotero-mcp-plugin.semantic.enabled':False,zp+'llmforzotero.syncEnabled':False,zp+'llmforzotero.enableCodexAppServerMode':False,zp+'llmforzotero.libraryTextIndexEnabled':False,'network.proxy.no_proxies_on':'127.0.0.1,localhost','extensions.zotero.integration.port':53420+['forward','reverse','stack'].index(mode)})
pro,data=run.prepare(work,candidate,{})
with (pro/'user.js').open('a',encoding='utf8') as f:
 for k,v in settings.items():f.write('user_pref('+json.dumps(k)+', '+json.dumps(v)+');\n')
ext=pro/'extensions'
dual='dualtitle@dual-title.zotero'
pdfid='zoteropdftranslate@euclpts.com'
summary=[]
allowed=['zoteropdftranslate','zoterostyle','zoteroreference','zoterocitation','zoterofigure','zoterotag','tara','zotero-split-view-reader','zotero-mcp-plugin','pdf2zh','jasminum','Knowledge4Zotero']
for src in source.glob("*.xpi"):
 if src.name.startswith(('test-dual@','dualtitle@')):continue
 if mode!='stack' and src.name.split('@')[0] not in allowed:continue
 with zipfile.ZipFile(src) as z:m=json.loads(z.read('manifest.json'))
 uid=m['applications']['zotero']['id']
 assert src.name==uid+'.xpi'
 summary.append(dict(id=uid,name=m['name'],version=m['version'],repo=m.get('homepage_url'),requested=True,sha256=digest(src)))
 shutil.copyfile(src,(ext if mode=='stack' else work)/src.name)
if mode=='stack':shutil.copyfile(candidate,ext/(dual+'.xpi'))
else:summary.sort(key=lambda e:allowed.index(e['id'].split('@')[0]))
options=dict(mode=mode,plugins=summary,url=addr,personal=titles[-1],dual=dual,pdf=pdfid)
qaid='test-dual@local.invalid'
with zipfile.ZipFile(ext/(qaid+'.xpi')) as z:manifest=z.read("manifest.json")
with zipfile.ZipFile(ext/(qaid+'.xpi'),'w',zipfile.ZIP_DEFLATED) as z:
 z.writestr('manifest.json',manifest)
 z.writestr('bootstrap.js','const ROOT='+json.dumps(str(work))+';\nconst OPT='+json.dumps(options)+';\n'+(root/'combo.js').read_text(encoding='utf8'))
env=os.environ.copy()
for name in ["APPDATA","LOCALAPPDATA","USERPROFILE","TEMP","TMP","HOME"]:
 (work/name).mkdir(exist_ok=True)
 env[name]=str(work/name)
env.update(MOZ_NO_REMOTE='1',MOZ_CRASHREPORTER_DISABLE='1')
app=work/'Zotero_win-x64'
si=subprocess.STARTUPINFO()
si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
si.wShowWindow=subprocess.SW_HIDE
cmd=[str(app/"zotero.exe"),'-no-remote','-new-instance','-profile',str(pro),'-datadir',str(data)]
with (work/'app.log').open('wb') as f:
 child=subprocess.Popen(cmd,cwd=app,env=env,startupinfo=si,stdout=f,stderr=f)
 deadline=time.monotonic()+125
 q={};last=''
 while time.monotonic()<deadline:
  time.sleep(.6)
  try:q=json.loads((work/'qa.json').read_bytes())
  except:continue
  if q.get('phase')!=last:print(q.get('phase'),flush=True);last=q.get('phase')
  if q.get('error') or last=='done':break
 try:child.wait(timeout=10)
 except subprocess.TimeoutExpired:
  child.terminate();child.wait(timeout=8)
srv.shutdown();srv.server_close()
q.update(backend=log,packageSHA256=digest(candidate),sources=summary)
(work/'result.json').write_text(json.dumps(q,ensure_ascii=False,indent=2),encoding='utf8')
print('Result',mode,q.get('pass'),q.get('error','')[:120],len(log['posts']),log['peak'])
if not q.get('pass'):sys.exit(1)
