"""Run the shipped add-on in disposable Ubuntu Firefox against a loopback-only Reddit editor."""
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import json
import os
import argparse
import re
import shutil
import socket
import ssl
import subprocess
import tarfile
import tempfile
import threading
import time
import uuid
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

HERE = Path(__file__).resolve().parent
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('archive', type=Path, help='Firefox extension ZIP to test')
parser.add_argument('--geckodriver', default='geckodriver', help='Geckodriver executable or official Linux tar.gz')
parser.add_argument('--firefox', default=shutil.which('firefox'), help='Firefox binary')
args = parser.parse_args()
if not args.firefox:
    parser.error('Specify the Firefox binary with --firefox.')

addon = 'reddit-bot-for-posts@pixelgraple.github.io'
reply = "I mark the date on each basil tray before I plant the seeds. It gives me something concrete to compare the next spring.\n\nThe first true leaves make a better milestone in my notes than the first week on the calendar."
url = 'https://www.reddit.com/r/gardening/comments/abc123/seedlings/'
document = (HERE/'comment-editor.html').read_bytes()
with tempfile.TemporaryDirectory(prefix='myvoice-editor-') as tmp:
    root = Path(tmp)
    key, cert = root/'test.key', root/'test.pem'
    subprocess.run(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=www.reddit.com',
                    '-addext','subjectAltName=DNS:www.reddit.com','-keyout',str(key),'-out',str(cert)],
                   check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(cert,key)
    calls = []
    class Fixture(BaseHTTPRequestHandler):
        def log_message(self, *args): pass
        def respond(self, data, content='application/json'):
            if not isinstance(data,bytes): data=json.dumps(data).encode()
            self.send_response(200)
            self.send_header('Content-Type',content)
            self.send_header('Content-Length',str(len(data)))
            self.send_header('Access-Control-Allow-Origin','*')
            self.send_header('Access-Control-Allow-Headers','Content-Type')
            self.send_header('Access-Control-Allow-Methods','GET, POST, OPTIONS')
            self.send_header('Cache-Control','no-store')
            self.end_headers()
            self.wfile.write(data)
        def do_CONNECT(self):
            if self.path != 'www.reddit.com:443': return self.send_error(502)
            self.send_response(200); self.end_headers()
            try:
                with tls.wrap_socket(self.connection, server_side=True) as tunnel:
                    Fixture(tunnel,self.client_address,self.server)
            except (ssl.SSLError, ConnectionError): pass
        def do_GET(self):
            path=urlsplit(self.path)
            if path.path == '/r/gardening/comments/abc123/seedlings/':return self.respond(document,'text/html; charset=utf-8')
            if path.path.endswith('/about/rules.json'): return self.respond({'rules':[]})
            if path.path.endswith('/about.json'):return self.respond({'kind':'t5','data':{'display_name':'gardening'}})
            if path.path.endswith('.json'):
                assert 'sort=top' in path.query
                post={'kind':'t3','data':{'id':'abc123','subreddit':'gardening'}}
                comments=[{'kind':'t1','data':{'parent_id':'t3_abc123','body':f'yeah, pencil on tray {i}.'}} for i in range(1,13)]
                return self.respond([{'data':{'children':[post]}},{'data':{'children':comments}}])
            if path.netloc=='127.0.0.1:11434':return self.respond({'models':[]})
            return self.send_error(404)
        def do_OPTIONS(self): self.respond({})
        def do_POST(self):
            path=urlsplit(self.path)
            if path.netloc!='127.0.0.1:11434' or path.path!='/api/chat': return self.send_error(404)
            messages=json.loads(self.rfile.read(int(self.headers['Content-Length'])))['messages']
            calls.append(messages)
            self.respond((json.dumps({'message':{'content':reply},'done':True})+'\n').encode(),'application/x-ndjson')
    proxy = ThreadingHTTPServer(('127.0.0.1',0),Fixture)
    threading.Thread(target=proxy.serve_forever,daemon=True).start()
    driver = args.geckodriver
    if driver.endswith('.tar.gz'):
        with tarfile.open(driver) as archive:
            driver = root / 'geckodriver'
            driver.write_bytes(archive.extractfile('geckodriver').read())
            driver.chmod(0o700)
    with closing(socket.socket()) as sock:
        sock.bind(('127.0.0.1',0)); port=sock.getsockname()[1]
    process=subprocess.Popen([str(driver),'--allow-system-access','--host','127.0.0.1','--port',str(port)],
                             stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,
                             env={**os.environ,'MOZ_HEADLESS':'1','MOZ_REMOTE_ALLOW_SYSTEM_ACCESS':'1','TMPDIR':str(root)})
    def api(method,path,body=None):
        data=None if body is None else json.dumps(body).encode()
        try:
            with urlopen(Request(f'http://127.0.0.1:{port}'+path,method=method,data=data,headers={'Content-Type':'application/json'}),timeout=55) as response:
                return json.load(response)['value']
        except HTTPError as error:
            detail=json.load(error)['value']
            raise RuntimeError(detail.get('message','WebDriver error')[:350]) from None
    session=''
    def js(script,*args):
        return api('POST',session+'/execute/sync',{'script':script,'args':args})
    def wait(fn,timeout=15):
        end=time.monotonic()+timeout
        while time.monotonic()<end:
            result=fn()
            if result:return result
            time.sleep(.1)
        raise AssertionError('Fixture timed out')
    def click(selector):
        found=api('POST',session+'/element',{'using':'css selector','value':selector})
        api('POST',session+'/element/'+next(iter(found.values()))+'/click',{})
    try:
        for i in range(100):
            try:
                if api('GET','/status')['ready']:break
            except (OSError,URLError):time.sleep(.12)
        ident=str(uuid.uuid4())
        options={'binary':args.firefox,'args':['-headless','-no-remote'],'prefs':{
            'network.proxy.type':1,'network.proxy.http':'127.0.0.1','network.proxy.http_port':proxy.server_port,
            'network.proxy.ssl':'127.0.0.1','network.proxy.ssl_port':proxy.server_port,'network.proxy.no_proxies_on':'',
            'network.proxy.allow_hijacking_localhost':True,'extensions.webextensions.uuids':json.dumps({addon:ident}),
            'browser.shell.checkDefaultBrowser':False}}
        session='/session/'+api('POST','/session',{'capabilities':{'alwaysMatch':{'browserName':'firefox','acceptInsecureCerts':True,'moz:firefoxOptions':options}}})['sessionId']
        archive=args.archive.resolve()
        assert api('POST',session+'/moz/addon/install',{'path':str(archive),'temporary':True})==addon
        api('POST',session+'/moz/context',{'context':'chrome'})
        js("""const e=WebExtensionPolicy.getByID(arguments[0]);gBrowser.selectedBrowser.loadURI(Services.io.newURI(e.getURL('studio.html')),{triggeringPrincipal:Services.scriptSecurityManager.getSystemPrincipal()});""",addon)
        api('POST',session+'/moz/context',{'context':'content'})
        wait(lambda:js("return document.getElementById('model')?.value"))
        api('POST',session+'/execute/async',{'script':"const done=arguments[0];browser.storage.local.set({myVoiceGpuRoute:'loopback'}).then(()=>done(true),()=>done(false));",'args':[]})
        for mode in ('paste','cancel','shadow','markdown','user-edit','focus'):
            api('POST',session+'/url',{'url':url+'?mode='+mode})
            wait(lambda:js("return !!document.querySelector('[data-my-voice-inline] button')"))
            count=len(calls)
            click('[data-my-voice-inline] button')
            def finished():
                return js("""
                    const widget = document.querySelector('[data-my-voice-inline]');
                    const button = widget?.querySelector('button');
                    const status = widget?.querySelector('[role=status]').textContent;
                    if (!button || button.disabled || (button.textContent !== 'Try again' && !status)) return null;
                    return {button:button.textContent, status, sample:window.sample,
                            text:window.readDraft(), nested:document.querySelector('#nested').value};
                """)
            result=wait(finished,40)
            assert result['sample']['submits'] == 0 and result['nested'] == ''
            if mode in ('focus','user-edit'):
                assert result['status'] and result['button'] == 'Insert draft'
                if mode == 'user-edit':
                    assert result['text'] == 'My edit in progress.'
                js("window.editor().textContent='';window.editor().focus();window.sample.recover=true;")
                click('[data-my-voice-inline] button')
                result = wait(finished, 12)
            rendered = re.sub(r"[ \t]*\n(?:[ \t]*\n)*[ \t]*", "\n", result['text'].strip())
            assert rendered == reply.replace("\n\n", "\n"), mode
            assert not result['status'] and result['button'] == 'Try again', result['status']
            assert result['sample']['submits'] == 0 and result['nested'] == ''
            assert len(calls) == count+1, mode
            assert 'Thread rhythm from 10 comments' in calls[-1][0]['content']
            assert 'tray 10.' in calls[-1][-1]['content'] and 'tray 11.' not in calls[-1][-1]['content']
            print(mode, 'passed', flush=True)
    finally:
        if session:
            try:api('DELETE',session)
            except Exception:pass
        process.terminate();process.wait(timeout=8)
        proxy.shutdown();proxy.server_close()
