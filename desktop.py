"""Windowed Windows launcher. Running desktop.py needs requirements-desktop.txt."""
from pathlib import Path
import argparse
import ctypes
import os
import sys
import tempfile
import threading
import traceback
import json
import urllib.request
import server

TITLE='Tide 2.0'
DEFAULT_ROOT=Path(os.environ.get("LOCALAPPDATA",Path.home()))/'TidePaper'/'v2'

def main():
    opt=argparse.ArgumentParser()
    opt.add_argument('--offline',action='store_true')
    opt.add_argument('--data-dir',type=Path,default=DEFAULT_ROOT)
    opt.add_argument('--port',type=int,default=18720)
    opt.add_argument('--verify',action='store_true',help='Offline verification using a temporary account')
    opt.add_argument('--smoke',action='store_true',help='Open an isolated hidden WebView2 for a startup test')
    args=opt.parse_args()
    test=args.verify or args.smoke
    root=Path(tempfile.mkdtemp(prefix='tide-qa-')) if test else args.data_dir
    root.mkdir(parents=True,exist_ok=True)
    httpd=None
    try:
        if sys.platform=='win32' and not test:
            ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID('Tide.Paper.2')
            user32=ctypes.windll.user32
            user32.FindWindowW.restype=ctypes.c_void_p
            hwnd=user32.FindWindowW(None,TITLE)
            if hwnd:
                user32.ShowWindow(ctypes.c_void_p(hwnd),9)
                user32.SetForegroundWindow(ctypes.c_void_p(hwnd))
                return
        import webview
        webview.settings['ALLOW_DOWNLOADS']=True
        webview.settings['ALLOW_FILE_URLS']=False
        httpd=server.build_server(root/'accounts',0 if test else args.port,args.offline or test)
        thread=threading.Thread(target=httpd.serve_forever,daemon=True)
        thread.start()
        url='http://'+httpd.addr+'/'+('?mode=replay' if args.offline or test else '')
        if args.smoke:
            httpd.verified=threading.Event()
            url+='#desktop-selftest'
        if test:
            from webview.platforms import winforms
            base='http://'+httpd.addr
            local=urllib.request.build_opener(urllib.request.ProxyHandler({}))
            for path in server.STATIC:
                # Web assets are shipped alongside the frozen interpreter.
                with local.open(base+path,timeout=10) as resp:
                    assert resp.status==200 and resp.read(1)
            req=urllib.request.Request(base+'/api/state?mode=replay',headers={'X-Tide':'paper'})
            with local.open(req,timeout=10) as resp:
                assert json.load(resp)['account']['equity']==10000
            if args.verify:
                return
        window=webview.create_window(TITLE,url,width=1480,height=960,min_size=(880,620),
            background_color='#090F17',hidden=args.smoke,text_select=True)
        if args.smoke:
            ready=threading.Event()
            def loaded():
                if httpd.verified.wait(17):
                    ready.set()
                window.destroy()
            window.events.loaded+=loaded
            timer=threading.Timer(28,lambda:os._exit(5))
            timer.daemon=True
            timer.start()
        webview.start(gui='edgechromium',private_mode=False,storage_path=str(root/'browser'))
        if args.smoke:
            timer.cancel()
            if not ready.is_set():
                raise RuntimeError('The window did not render the account overview')
    except Exception as exc:
        report=root/'startup-error.log'
        report.write_text(traceback.format_exc(),encoding='utf8')
        if test:
            if sys.stderr:
                print(report.read_text(encoding='utf8'),file=sys.stderr)
            return 2
        ctypes.windll.user32.MessageBoxW(0, f'启动失败，请检查是否已有实例或 WebView2 运行时不可用。\n{exc}\n{report}',TITLE,16)
        return 2
    finally:
        if httpd:
            httpd.shutdown()
            httpd.server_close()
            httpd.pool.close()

if __name__=='__main__':
    sys.exit(main())
