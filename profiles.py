"""Isolated local desks with atomic registry swaps and SQLite snapshots."""
from contextlib import contextmanager, ExitStack
import copy
from datetime import date, datetime
import hashlib
import io
import json
from pathlib import Path
import re
import secrets
import sqlite3
import threading
import traceback
from urllib.request import Request, urlopen
import zipfile

MAX_BYTES = 256 * 1024 * 1024
RELEASE = "2.0.0"
REPO = 'https://github.com/rh-rx/tide-paper'


def check_update():
    req = Request("https://api.github.com/repos/rh-rx/tide-paper/releases/latest",
                  headers={"Accept":"application/vnd.github+json","User-Agent":"Tide-Paper/2"})
    try:
        with urlopen(req, timeout=8) as resp:
            tag = json.load(resp)['tag_name']
    except Exception as e:
        if getattr(e, 'code', 0) == 404:
            return dict(info="仓库暂未发布正式发行版",url=REPO+'/releases')
        raise ValueError("暂时无法连接 GitHub，请稍后再试") from None
    if not isinstance(tag,str) or not re.fullmatch(r"v?\d+\.\d+\.\d+", tag):
        return dict(info="请查看发行说明",url=REPO+'/releases')
    newer = tuple(map(int,tag.lstrip('v').split('.'))) > tuple(map(int,RELEASE.split('.')))
    return dict(info=("发现新版本 " if newer else "已是最新版本 · ")+tag,url=REPO+'/releases/tag/'+tag)


def label(text):
    if not isinstance(text,str) or not 1<=len(text.strip())<=24 or not text.isprintable():
        raise ValueError("账户名须为 1 至 24 个可见字符")
    return text.strip()


def ident():
    return secrets.token_hex(10)


def today():
    return date.today().isoformat()


class Profiles:
    def __init__(self,root,feed,factory):
        self.root=Path(root)
        self.root.mkdir(parents=True,exist_ok=True)
        self.bak=self.root/"backups"
        self.bak.mkdir(exist_ok=True)
        self.gate=threading.RLock()
        self.open_requests=0
        self.feed=feed
        self.factory=factory
        self.stop=threading.Event()
        self.db=sqlite3.connect(self.root/'profiles.sqlite3',check_same_thread=False,timeout=.4)
        self.db.execute('PRAGMA locking_mode=EXCLUSIVE')
        try:
            self.db.execute('BEGIN EXCLUSIVE')
            self.db.execute('CREATE TABLE IF NOT EXISTS registry (id INTEGER PRIMARY KEY, payload TEXT)')
            self.db.commit()
        except sqlite3.OperationalError:
            self.db.close()
            raise RuntimeError('这组账户正在其他 Tide 窗口中使用') from None
        row=self.db.execute('SELECT payload FROM registry WHERE id=1').fetchone()
        self.desks={}
        self.backup_problem=''
        self.last_day=None
        self.meta=json.loads(row[0]) if row else dict(active="",items={})
        if not row:
            self.create('主交易账户',10000,None)
        else:
            for key,info in self.meta['items'].items():
                folder=self.root/key
                if not (folder/'tide.sqlite3').is_file():
                    raise RuntimeError("缺少账户数据库，请从备份恢复")
                self.desks[key]=self.factory(folder,feed)
        self.tag()
        self.daily()

    def commit(self,meta):
        with self.db:
            self.db.execute('INSERT OR REPLACE INTO registry VALUES (1,?)',(json.dumps(meta),))
        self.meta=meta
        self.tag()

    def tag(self):
        for k,d in self.desks.items():
            if k in self.meta["items"]:
                d.profile=dict(id=k,**self.meta["items"][k])

    @property
    def active(self):
        return self.meta['active']

    @contextmanager
    def use(self,key):
        with self.gate:
            key=key or self.active
            if key not in self.desks or self.meta['items'][key]['archived']:
                raise ValueError('该账户已归档或恢复，请重新打开账户管理')
            self.open_requests+=1
            desk=self.desks[key]
        try:
            yield desk
        finally:
            with self.gate:
                self.open_requests-=1

    def create(self,name,capital,source):
        name=label(name)
        if len(self.desks)>=16:
            raise ValueError("最多支持 16 个账户，含归档")
        if any(item['name']==name for item in self.meta['items'].values()):
            raise ValueError("账户名已存在")
        if type(capital) not in (int,float) or not 1<=capital<=100000000 or round(capital,2)!=capital:
            raise ValueError("本金须为 1 至 1 亿美元，最多两位小数")
        if source and source not in self.desks:
            raise ValueError("来源账户不存在")
        key=ident()
        desk=self.factory(self.root/key,self.feed)
        try:
            for mode,wallet in desk.wallets.items():
                if source:
                    original=self.desks[source]
                    with original.lock:
                        prev=original.wallets[mode]['account']
                        for k in ('settings','risk','execution'):
                            if k in prev:
                                wallet['account'][k]=copy.deepcopy(prev[k])
                wallet['account']['settings']['capital']=wallet['account']['cash']=float(capital)
                if mode=='replay':
                    wallet['session']['initial']=wallet['account']['settings'].copy()
                desk.save(mode,wallet)
            meta=copy.deepcopy(self.meta)
            meta['items'][key]=dict(name=name,archived=False,created=today())
            meta['active']=key
            self.commit(meta)
            self.desks[key]=desk
            self.tag()
        except Exception:
            desk.db.close()
            raise
        return key

    def summary(self,mode,selected):
        result=[]
        for key,desk in self.desks.items():
            with desk.lock:
                wallet=desk.wallets[mode]
                snap=desk.snapshot(mode)
                a=snap['account']
                sample=wallet.get('session') or {}
                curve=a.get("curve",[])
                # Plot cash-adjusted returns at each recorded time.
                flows=a.get('capitalChanges',[])
                base=a['settings']['capital']-sum(f['delta'] for f in flows)
                points=[]
                capital=base
                j=0
                for t,val in curve:
                    while j<len(flows) and flows[j]['ts']<=t:
                        capital+=flows[j]['delta']
                        j+=1
                    points.append([t,val-capital])
                points.append([snap['now'],a['equity']-a['settings']['capital']])
                if len(points)>256:
                    points=[points[round(i*(len(points)-1)/255)] for i in range(256)]
                result.append(dict(**self.meta["items"][key],id=key,blind=snap.get('blind',False),capital=a['settings']['capital'],
                    equity=a["equity"],positions=len(a["positions"]),orders=len(a["orders"]),
                    fees=a["fees"],points=points,cursor=snap["cursor"],end=snap["end"],
                    generation=snap["generation"],sync=mode=="replay" and not sample.get('key')
                    and not sample.get("legacy") and not sample.get("finished"),
                    liveBusy=bool(desk.wallets['live']['account']['orders'] or desk.wallets['live']['account']['positions'])))
        backups=[dict(name=p.name,bytes=p.stat().st_size) for p in self.files()]
        return dict(profiles=result,selected=selected if selected in self.desks else self.active,
                    active=self.active,backups=backups,backupError=self.backup_problem,version=RELEASE)

    def manage(self,mode,req,selected):
        op=req.get('op','list')
        with self.gate:
            selected=selected or self.active
            key=req.get('id',selected)
            if op=='new':
                selected=self.create(req.get('name'),req.get('capital'),req.get('copy'))
            elif op in ('rename','archive','unarchive','switch'):
                if key not in self.desks:
                    raise ValueError('请选择账户')
                meta=copy.deepcopy(self.meta)
                row=meta['items'][key]
                if op=='rename':
                    name=label(req.get('name'))
                    if any(v['name']==name and k!=key for k,v in meta['items'].items()):
                        raise ValueError('账户名已存在')
                    row['name']=name
                elif op=='switch':
                    if row['archived']:
                        raise ValueError('请先恢复归档账户')
                    meta['active']=selected=key
                else:
                    if op=='archive' and (key in (selected,self.active) or self.open_requests):
                        raise ValueError('请切至另一账户并等待操作完成后再归档')
                    row['archived']=op=='archive'
                self.commit(meta)
            elif op=='backup':
                self.backup('manual')
            elif op=='restore':
                match=next((p for p in self.files() if p.name==req.get('name')),None)
                if not match or req.get('confirm')!='RESTORE':
                    raise ValueError('请确认备份文件')
                self.restore(match.read_bytes())
                selected=self.active
            elif op=='sync':
                if mode!='replay':
                    raise ValueError('仅多品种回放支持同步推进')
                self.sync(req)
            elif op!='list':
                raise ValueError('未知账户操作')
            return self.summary(mode,selected)

    def sync(self,req):
        keys=req.get('ids',[])
        count=req.get('steps',1)
        if not isinstance(keys,list) or len(keys)<2 or not all(isinstance(k,str) for k in keys) or len(set(keys))!=len(keys) or type(count)!=int or not 1<=count<=24:
            raise ValueError('请选择至少两个独立账户，步数限 1 至 24')
        desks=[]
        with ExitStack() as stack:
            for k in sorted(keys):
                if k not in self.desks or self.meta["items"][k]['archived']:
                    raise ValueError('请选择未归档的账户')
                desk=self.desks[k]
                stack.enter_context(desk.lock)
                w=desk.wallets['replay']
                s=w['session']
                if (s['key'] or s['finished'] or s['legacy'] or s['end']-w['index']<count
                        or w['index']!=req.get('cursor') or w['generation']!=req.get('generations',{}).get(k)
                        or (desks and s['dataset']!=desks[0].wallets['replay']['session']['dataset'])):
                    raise ValueError('请选进度相同、剩余步数足够的多品种回放账户')
                desks.append(desk)
            # Roll back all participating databases if a step fails part way.
            copies=[]
            for d in desks:
                tmp=sqlite3.connect(':memory:')
                stack.callback(tmp.close)
                d.db.backup(tmp)
                copies.append((tmp,d,copy.deepcopy(d.wallets['replay'])))
            try:
                for i in range(count):
                    for d in desks:
                        d.action('replay',dict(action='step',generation=d.wallets['replay']['generation']))
            except Exception:
                for tmp,d,wallet in copies:
                    tmp.backup(d.db)
                    d.wallets['replay']=wallet
                raise

    def files(self):
        return sorted((p for p in self.bak.glob('*.zip') if re.fullmatch(
            r'(daily|manual|before-restore)-[0-9T-]+\.zip',p.name) and p.is_file() and not p.is_symlink()),
            key=lambda p:p.stat().st_mtime,reverse=True)

    def export(self):
        stream=io.BytesIO()
        with self.gate,ExitStack() as stack,zipfile.ZipFile(stream,'w',zipfile.ZIP_DEFLATED) as z:
            manifest=copy.deepcopy(self.meta)
            manifest.update(format=2,hashes={})
            used=0
            for k in sorted(self.desks):
                stack.enter_context(self.desks[k].lock)
            for k,desk in self.desks.items():
                if desk.db.in_transaction:
                    raise ValueError("有尚未提交的操作，请稍后重试")
                raw=desk.db.serialize()
                used+=len(raw)
                if used>MAX_BYTES:
                    raise ValueError('账户数据超过 256 MB 备份容量，请关闭服务并复制完整数据目录')
                manifest['hashes'][k]=hashlib.sha256(raw).hexdigest()
                z.writestr(k+'.sqlite3',raw)
            registry=json.dumps(manifest,ensure_ascii=False).encode('utf8')
            if used+len(registry)>MAX_BYTES:
                raise ValueError('备份内容过大，请关闭服务后复制完整数据目录')
            z.writestr('registry.json',registry)
        if stream.tell()>MAX_BYTES:
            raise ValueError('备份超过 256 MB，请关闭服务后复制完整数据目录')
        return stream.getvalue()

    def backup(self,kind):
        stamp=today() if kind=='daily' else datetime.now().strftime('%Y-%m-%dT%H%M%S%f')
        file=self.bak/(kind+'-'+stamp+'.zip')
        if not file.exists():
            tmp=file.with_suffix('.tmp')
            tmp.write_bytes(self.export())
            tmp.replace(file)
        if kind=='daily':
            for p in [x for x in self.files() if x.name.startswith('daily-')][7:]:
                p.unlink()
        return file

    def daily(self):
        if self.last_day==today():
            return
        try:
            with self.gate:
                self.backup('daily')
                self.last_day=today()
                self.backup_problem=''
        except Exception:
            self.backup_problem='每日备份失败，请检查磁盘空间和目录权限'

    def _discard_copy(self,key):
        # Only disposable copies or retired account folders after a verified backup.
        if not re.fullmatch('[a-f0-9]{20}',key) or key in self.meta['items']:
            return
        folder=self.root/key
        try:
            if folder.is_symlink() or folder.resolve()!=self.root.resolve()/key:
                return
            for name in ('tide.sqlite3','tide.sqlite3-journal','tide.sqlite3-wal','tide.sqlite3-shm'):
                target=folder/name
                if target.is_file() and not target.is_symlink():
                    target.unlink()
            folder.rmdir()
        except OSError:
            pass

    def restore(self,data):
        with self.gate:
            if self.open_requests:
                raise ValueError('有其他任务正在运行，请稍后恢复')
            pending={}
            copied=[]
            try:
                with zipfile.ZipFile(io.BytesIO(data)) as z:
                    if len(z.infolist())>17 or sum(x.file_size for x in z.infolist())>MAX_BYTES:
                        raise ValueError('备份解压后不能超过 256 MB')
                    meta=json.loads(z.read('registry.json'))
                    entries=meta['items']
                    if (meta.get('format')!=2 or not 1<=len(entries)<=16 or entries[meta['active']]['archived']
                            or len(entries)+1!=len(z.infolist())):
                        raise ValueError('不支持的备份版本')
                    newer=dict(active='',items={})
                    for k,item in entries.items():
                        if not re.fullmatch('[a-f0-9]{20}',k) or type(item['archived'])!=bool:
                            raise ValueError('无效的账户信息')
                        raw=z.read(k+'.sqlite3')
                        if hashlib.sha256(raw).hexdigest()!=meta['hashes'][k]:
                            raise ValueError('备份校验失败')
                        key=ident()
                        newer['items'][key]=dict(name=label(item['name']),archived=item['archived'],created=str(item['created'])[:10])
                        if k==meta['active']:
                            newer['active']=key
                        dest=self.root/key
                        dest.mkdir()
                        copied.append(key)
                        path=dest/'tide.sqlite3'
                        path.write_bytes(raw)
                        con=sqlite3.connect(path)
                        try:
                            con.execute("PRAGMA trusted_schema=OFF")
                            if con.execute('PRAGMA quick_check').fetchall()!=[('ok',)] or con.execute(
                                "SELECT COUNT(*) FROM sqlite_master WHERE type IN ('trigger','view') OR lower(sql) LIKE '%virtual table%'").fetchone()[0]:
                                raise ValueError('备份数据库结构不受支持')
                            if {r[0] for r in con.execute('SELECT mode FROM accounts')}!={'live','replay'}:
                                raise ValueError('账户数据不完整')
                        finally:
                            con.close()
                        desk=self.factory(dest,self.feed)
                        pending[key]=desk
                        for mode in ('live','replay'):
                            w=desk.wallets[mode]
                            w['generation']=ident()
                            desk.save(mode,w)
                            json.dumps(desk.snapshot(mode),allow_nan=False)
                backup=self.backup('before-restore')
                with zipfile.ZipFile(backup) as saved:
                    if saved.testzip() is not None:
                        raise ValueError('备份验证失败')
                self.commit(newer)
            except Exception as e:
                for d in pending.values():
                    d.db.close()
                for k in copied:
                    self._discard_copy(k)
                raise ValueError('恢复失败，请检查 Tide 2.0 备份是否完整。原账户保持不变。') from e
            old=self.desks
            self.desks=pending
            self.tag()
            for k,d in old.items():
                d.db.close()
                self._discard_copy(k)

    def run(self):
        check=0
        while not self.stop.wait(.45):
            if check%120==0:
                self.daily()
            check+=1
            if not self.feed:
                continue
            with self.gate:
                for key,desk in self.desks.items():
                    if not self.meta['items'][key]['archived']:
                        try:
                            desk.tick()
                            desk.error=False
                        except Exception:
                            if not desk.error:
                                traceback.print_exc()
                            desk.error=True

    def close(self):
        self.stop.set()
        with self.gate:
            for d in self.desks.values():
                d.db.close()
            self.db.close()
