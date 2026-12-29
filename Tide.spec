# -*- mode: python ; coding: utf-8 -*-
from pathlib import Path
assets=[(str(p), "app") for p in Path("app").iterdir() if p.suffix in (".js",".svg",".html",".css")]
assets += [(n,".") for n in ("history.json","replay.json","第三方许可.txt","桌面组件许可.txt","使用与开发说明.md")]
# Some Windows distributions ship a companion trust policy alongside ssl.py.
import ssl
policy=Path(ssl.__file__).with_name("codex-rejected-cas.pem")
if policy.is_file():
    assets.append((str(policy),"."))
a=Analysis(['desktop.py'],pathex=[],binaries=[],datas=assets,
    hiddenimports=['webview.platforms.winforms','webview.platforms.edgechromium',
                   'clr','pythonnet','clr_loader','_cffi_backend','webview.js'],
    hookspath=[],runtime_hooks=[],excludes=['tkinter','PyQt5','PySide6','IPython'],noarchive=False)
pyz=PYZ(a.pure)
exe=EXE(pyz,a.scripts,[],exclude_binaries=True,name='Tide',debug=False,
        strip=False,upx=False,console=False,icon='Tide.ico')
coll=COLLECT(exe,a.binaries,a.datas,strip=False,upx=False,name='Tide')
