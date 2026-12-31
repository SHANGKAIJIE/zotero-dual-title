"""Exercise the released PDF Translate plugin against a local, deterministic provider."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread, Lock
from xml.etree import ElementTree as ET
import json
import time
import shutil
from collections import Counter


def serve(session: Path, rss: Path, plugin: Path, update: Path = None):
    root = ET.parse(rss)
    channel = root.find("channel")
    rows = list(channel.findall("item"))
    if len(rows) < 16:
        raise ValueError("Supply an RSS 2.0 snapshot with at least 16 entries")
    # No external assets. Replay a fixed subset of the public snapshot.
    for node in list(channel):
        if node.tag not in ["title","link","description","item"] or node in rows[16:]:
            channel.remove(node)
    for node in rows[:16]:
        for field in list(node):
            if field.tag not in ["guid","link","title","pubDate","description"]:
                node.remove(field)
    feed = ET.tostring(root.getroot(), encoding="utf-8", xml_declaration=True)
    titles = [i.findtext("title").strip() for i in rows[:16]]
    log = dict(snapshotItems=len(rows), replayItems=len(titles), feedGets=0,
               peak=0, posts=0, emptyUser=0, splitMarkers=0, fullTitles=0,
               statuses=[], starts=[], variants=0, streaming=0, atRefresh=None)
    if update:
        from copy import deepcopy
        new = ET.parse(update).find("channel").findall("item")
        # Keep the original GUID on one article and simulate a publisher correction.
        def snapshot(entries, revise=False):
            doc = deepcopy(root.getroot())
            ch = doc.find("channel")
            for item in ch.findall("item"): ch.remove(item)
            for i, row in enumerate(entries):
                item = deepcopy(row)
                for field in list(item):
                    if field.tag not in ["guid","link","title","pubDate","description"]:
                        item.remove(field)
                if i == 0 and revise: item.find("title").text += " (revised)"
                ch.append(item)
            return ET.tostring(doc, encoding="utf-8", xml_declaration=True)
        feed = snapshot(rows[:6])
        revision = snapshot(rows[:6]+new[:4], True)
        other = snapshot(new[4:6])
        titles = titles[:6] + [i.findtext("title").strip() for i in new[:6]]
        log.update(routes=[], replayItems=6, updateSnapshotItems=len(new), otherGets=0)
    counts=Counter()
    lock=Lock()
    active=0
    start=time.monotonic()

    class Endpoint(BaseHTTPRequestHandler):
        def log_message(self,*args): pass

        def respond(self, body, mime, status=200):
            self.send_response(status)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            if update and self.path == "/other.xml":
                log["otherGets"] += 1
                return self.respond(other, "application/rss+xml; charset=utf-8")
            if self.path != "/public.xml":
                return self.send_error(404)
            log["feedGets"]+=1
            if log["feedGets"]==2: log["atRefresh"]=log["posts"]
            self.respond(revision if update and log["feedGets"]>1 else feed,"application/rss+xml; charset=utf-8")

        def do_POST(self):
            nonlocal active
            if self.path not in ("/v1/chat/completions", "/b/v1/chat/completions"):
                return self.send_error(404)
            body=json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            system=body["messages"][0]["content"]
            user=body["messages"][-1]["content"]
            with lock:
                active+=1
                log["peak"]=max(log["peak"],active)
                log["starts"].append(round((time.monotonic()-start)*1000))
                log["posts"]+=1
                if not user.strip(): log["emptyUser"]+=1
                if "🔤 🔤" in system: log["splitMarkers"]+=1
                if any(t in user for t in titles): log["fullTitles"]+=1
                key = next((t for t in titles if t in user), user)
                counts[key]+=1
                if user!=key:log["variants"]+=1
                number=log["posts"]
            try:
                if update:
                    route = "B" if self.path.startswith("/b/") else "A"
                    log["routes"].append(route)
                    if number == 1: (session/"first-started").touch()
                    time.sleep(1.5 if number == 1 else 0.24)
                else: time.sleep(0.06)
                status=429 if number==2 and not update else 200
                log["statuses"].append(status)
                if status==429:
                    return self.respond(b'{"error":"rate limit"}',"application/json",429)
                result="本地模拟译名 "+str(number)
                if number==1:
                    result="We need answer user's request. They ask: As an academic expert, translate the text enclosed in 🔤 🔤. The enclosed text appears empty."
                if number==3:
                    result="Analysis: The user wants a translation of the following academic text.\nPlease provide the translated result without any additional explanation."
                if number==4:result=""
                if update: result=("甲" if route=="A" else "乙")+"服务译名 "+str(number)
                if body.get("stream"):
                    log["streaming"]+=1
                    data = json.dumps({"choices":[{"delta":{"content":result},"finish_reason":None}]},ensure_ascii=False)
                    return self.respond(("data: "+data+"\n\ndata: [DONE]\n\n").encode(),"text/event-stream")
                data=json.dumps({"choices":[{"message":{"content":result}}]},ensure_ascii=False)
                self.respond(data.encode(),"application/json")
            finally:
                with lock:
                    active-=1
                    log["distinct"]=len(counts)
                    (session/"endpoint.json").write_text(json.dumps(log),encoding="utf8")
    http=ThreadingHTTPServer(("127.0.0.1",0), Endpoint)
    Thread(target=http.serve_forever,daemon=True).start()
    shutil.copyfile(plugin,session/"pdft.xpi")
    return http, log
