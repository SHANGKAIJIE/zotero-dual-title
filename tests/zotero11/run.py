"""Optional Windows integration test. Pass a trusted Zotero 11.0 x64 ZIP.

Use a freshly extracted application, new profile and new data directory.
The test extension checks both paths before creating any synthetic data.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import zipfile


def digest(path):
    with path.open("rb") as f:
        h = hashlib.sha256()
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
        return h.hexdigest()


def prepare(session, xpi, options):
    profile, data = session / "profile", session / "data"
    extensions = profile / "extensions"
    extensions.mkdir(parents=True)
    data.mkdir()
    prefs = {
        # Keep the synthetic viewport stable when another window covers
        # the isolated test instance.
        "widget.windows.window_occlusion_tracking.enabled": False,
        "intl.locale.requested": options.get("locale", "zh-CN"),
        "extensions.zotero.useDataDir": True,
        "extensions.zotero.dataDir": str(data),
        "extensions.zotero.firstRun2": False,
        "extensions.zotero.firstRunGuidance": False,
        "extensions.zotero.sync.autoSync": False,
        "extensions.zotero.automaticScraperUpdates": False,
        "extensions.zotero.httpServer.enabled": False,
        "extensions.zotero.integration.port": 50419,
        "extensions.zoteroWinWordIntegration.skipInstallation": True,
        "extensions.zoteroOpenOfficeIntegration.skipInstallation": True,
        "extensions.autoDisableScopes": 0,
        "extensions.enabledScopes": 1,
        "extensions.startupScanScopes": 1,
        "app.update.enabled": False,
        "app.update.auto": False,
        "extensions.update.enabled": False,
        "network.proxy.type": 1,
        "network.proxy.http": "127.0.0.1",
        "network.proxy.http_port": 1,
        "network.proxy.ssl": "127.0.0.1",
        "network.proxy.ssl_port": 1,
        "extensions.zotero.dualtitle.autoTranslate": False,
        "extensions.zotero.dualtitle.startupTranslate": False,
    }
    if options.get("live"):
        prefs["network.proxy.no_proxies_on"] = "rss.arxiv.org"
        prefs["extensions.zotero.integration.port"] = 50420
    if options.get("startup"):
        prefs["extensions.zotero.dualtitle.startupTranslate"] = True
        shutil.copyfile(xpi, extensions / "dualtitle@dual-title.zotero.xpi")
    if options.get("url"):
        prefs["network.proxy.no_proxies_on"] = "127.0.0.1,localhost"
        for k, v in {
            "translateSource": "chatgpt", "chatGPT.endPoint": options["url"]+"/v1/chat/completions",
            "customGPT1.endPoint": options["url"]+"/b/v1/chat/completions",
            "customGPT1.model": "test-local-b", "customGPT1.stream": False,
            "chatGPT.stream": False, "chatGPT.model": "test-local",
            "sourceLanguage": "en-US", "targetLanguage": "zh-CN",
            "enableAutoDetectLanguage": False, "attachPaperContext": False,
            "enableComment": False, "secretObj": "{}"
        }.items():
            prefs["extensions.zotero.ZoteroPDFTranslate."+k] = v
    lines = [f"user_pref({json.dumps(k)}, {json.dumps(v)});\n" for k, v in prefs.items()]
    (profile / "user.js").write_text("".join(lines), encoding="utf-8")
    shutil.copyfile(xpi, session / "candidate.xpi")
    addon_id = "test-dual@local.invalid"
    manifest = {
        "manifest_version": 2, "name": "Local QA", "version": "1.0",
        "applications": {"zotero": {
            "id": addon_id, "strict_min_version": "11.0", "strict_max_version": "11.*",
            "update_url": "https://local.invalid/update.json",
        }},
    }
    script = "probe.js"
    for mode, script_name in (
        ("live", "live.js"), ("subscriptions", "subscriptions.js"),
        ("batchUI", "batch-ui.js"), ("startup", "cold.js"), ("url", "bridge.js"),
    ):
        if options.get(mode):
            script = script_name
            break
    probe = Path(__file__).with_name(script).read_text(encoding="utf-8")
    probe = "const OPTIONS="+json.dumps(options)+";\n"+probe
    with zipfile.ZipFile(extensions / (addon_id + ".xpi"), "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("manifest.json", json.dumps(manifest))
        archive.writestr("bootstrap.js", "const ROOT=" + json.dumps(str(session)) + ";\n" + probe)
    return profile, data


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--xpi", type=Path, help="Override the locally built candidate")
    parser.add_argument("--pdf-translate", type=Path)
    parser.add_argument("--rss", type=Path)
    parser.add_argument("--live-rss", action="store_true", help="Direct public arXiv subscription, fake local translator only")
    parser.add_argument("--update-rss", type=Path)
    parser.add_argument("--baseline", action="store_true")
    parser.add_argument("--startup", action="store_true")
    parser.add_argument("--batch-ui", action="store_true")
    parser.add_argument("--english", action="store_true", help="English batch UI smoke test")
    args = parser.parse_args()
    if os.name != "nt":
        parser.error("This test launcher expects Windows")
    project = Path(__file__).resolve().parents[2]
    version = json.loads((project / "package.json").read_text(encoding="utf-8"))["version"]
    build = project / ".local-build"
    xpi = args.xpi or build / f"dual-title-{version}.xpi"
    if not xpi.is_file():
        parser.error("Build the add-on first with npm test")
    build.mkdir(exist_ok=True)
    session = Path(tempfile.mkdtemp(prefix="qa-", dir=build)).resolve()
    print("Test directory", session, flush=True)
    app = session / "Zotero_win-x64"
    with zipfile.ZipFile(args.archive) as archive:
        ini = archive.read("Zotero_win-x64/app/application.ini").decode("utf-8")
        if "Version=11.0" not in ini.splitlines():
            parser.error("Expected the Zotero 11.0 Windows ZIP")
        archive.extractall(session)
    if args.update_rss and not args.pdf_translate:
        parser.error("--update-rss requires --pdf-translate and --rss")
    if args.startup and args.pdf_translate:
        parser.error("Use --startup and --pdf-translate in separate profiles")
    if args.pdf_translate and not args.rss:
        parser.error("--pdf-translate requires --rss")
    if args.batch_ui and (args.startup or args.pdf_translate):
        parser.error("Use --batch-ui separately")
    if args.live_rss and (args.startup or args.batch_ui or args.pdf_translate):
        parser.error("Run --live-rss separately")
    options = dict(startup=args.startup,batchUI=args.batch_ui,live=args.live_rss)
    if args.english:
        if not args.batch_ui: parser.error("--english requires --batch-ui")
        options["locale"]="en-US"
    if args.pdf_translate:
        from bridge import serve
        if digest(args.pdf_translate)!="9dd2e05c636c98d668abee61a1af2b1efcec57a285fe1b1e43577f06ea468e67":
            parser.error("Expected official PDF Translate 2.5.0-beta.3")
        http, logdata = serve(session, args.rss, args.pdf_translate, args.update_rss)
        options=dict(url=f"http://127.0.0.1:{http.server_port}",baseline=args.baseline,subscriptions=bool(args.update_rss))
    profile, data = prepare(session, xpi, options)
    env = os.environ.copy()
    for name in ["APPDATA", "LOCALAPPDATA", "USERPROFILE", "TEMP", "TMP"]:
        (session / name).mkdir()
        env[name] = str(session / name)
    env.update(MOZ_NO_REMOTE="1", MOZ_CRASHREPORTER_DISABLE="1")
    params = [str(app / "zotero.exe"), "-no-remote", "-new-instance",
              "-profile", str(profile), "-datadir", str(data)]
    si = subprocess.STARTUPINFO()
    si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    si.wShowWindow = subprocess.SW_HIDE
    report = session / "qa.json"
    def launch():
        with (session / "log.txt").open("wb") as log:
            process = subprocess.Popen(params, cwd=app, env=env, startupinfo=si,
                                       stdout=log, stderr=log)
            # On Windows the launcher may return before the application exits.
            deadline = time.monotonic() + (390 if args.live_rss else 125)
            result = {}
            while time.monotonic() < deadline:
                time.sleep(0.5)
                try:
                    result = json.loads(report.read_text(encoding="utf-8"))
                except (OSError, ValueError):
                    continue
                if result.get("phase") == "done" or result.get("error"):
                    break
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.terminate()
                process.wait(timeout=10)
        return result

    result = launch()
    if args.pdf_translate and not args.baseline and not args.update_rss and result.get("pass"):
        time.sleep(2)
        report.rename(session / "first.json")
        (session / "restart.flag").touch()
        result["restart"] = launch()
        if not result["restart"].get("pass"):
            raise SystemExit("Restart failed: " + str(result["restart"]))
    if args.pdf_translate:
        http.shutdown()
        http.server_close()
        if args.update_rss and result.get("pass"):
            assert logdata["peak"] == 1 and logdata["emptyUser"] == 0
            result["updateSHA256"] = digest(args.update_rss)
            if not args.baseline:
                assert logdata["routes"][0] == "A" and set(logdata["routes"][1:]) == {"B"}
        elif result.get("pass") and not args.baseline:
            assert logdata["peak"] == 1 and logdata["distinct"] == 16
            assert logdata["posts"] == logdata["atRefresh"] == logdata["fullTitles"]
            assert logdata["emptyUser"] == 0 and logdata["streaming"] > 0
        result.update(provider=logdata,rssSHA256=digest(args.rss),pdfTranslateSHA256=digest(args.pdf_translate))
        print(logdata)
    if not (result.get("isolated") and result.get("pass") and result.get("phase") == "done"):
        raise SystemExit(f"FAIL at {result.get('phase')}: {result.get('error', 'timeout')}")
    result.update(xpiSHA256=digest(session / "candidate.xpi"), zoteroZipSHA256=digest(args.archive))
    report.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print("PASS", report)


if __name__ == "__main__":
    main()
