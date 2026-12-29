"""Account and backup regression tests. All files live in a fresh temporary root."""
import copy
import hashlib
import io
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import coach
import profiles
from server import Desk


def modified(data, edit):
    """Repack in memory, preserving filenames and original hashes unless requested."""
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        contents = {name: z.read(name) for name in z.namelist()}
    manifest = json.loads(contents.pop("registry.json"))
    edit(manifest, contents)
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("registry.json", json.dumps(manifest))
        for name, body in contents.items():
            z.writestr(name, body)
    return stream.getvalue()


class ProfileTests(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)
        self.pool = profiles.Profiles(self.root, None, Desk)
        self.addCleanup(lambda: self.pool.close())
        self.first = self.pool.active

    def reopen(self):
        self.pool.close()
        self.pool = profiles.Profiles(self.root, None, Desk)

    def manage(self, op="list", mode="replay", **args):
        return self.pool.manage(mode, dict(op=op, **args), self.pool.active)

    def new(self, **args):
        return self.manage("new", **dict({"name": "对照账户", "capital": 1234.56}, **args))["selected"]

    def act(self, key, action, mode="replay", **args):
        with self.pool.use(key) as d:
            generation = d.wallets[mode]["generation"]
            return d.action(mode, dict(action=action, generation=generation, **args))

    def buy(self, key, **args):
        return self.act(key, "order", market="spot", side="buy", symbol="BTC", amount=100,
                        type="limit" if "price" in args else "market", **args)

    def sync_args(self):
        rows = self.manage()["profiles"]
        return dict(ids=[r["id"] for r in rows], cursor=rows[0]["cursor"], steps=2,
                    generations={r["id"]: r["generation"] for r in rows})

    def contents(self):
        # Verify the published account and the durable SQLite payload.
        return {k: (copy.deepcopy(d.wallets), sorted(d.db.execute(
            "SELECT mode,payload FROM accounts").fetchall())) for k, d in self.pool.desks.items()}

    def test_default_account_and_restart(self):
        info = self.manage()
        self.assertEqual(len(info["profiles"]), 1)
        self.assertEqual(info["profiles"][0]["capital"], 10000)
        self.assertEqual(info["profiles"][0]["equity"], 10000)
        self.assertFalse(info["backupError"])
        self.assertTrue(any(b["name"].startswith("daily-") for b in info["backups"]))
        self.buy(self.first)
        later = self.new()
        self.manage("rename", id=self.first, name="第一组")
        self.reopen()
        self.assertEqual(self.pool.active, later)
        with self.pool.use(self.first) as desk:
            self.assertEqual(desk.snapshot("replay")["profile"]["name"], "第一组")
            self.assertEqual(len(desk.wallets["replay"]["account"]["history"]), 1)
            self.assertEqual(desk.wallets["live"]["account"]["history"], [])

    def test_invalid_parameters_leave_registry_intact(self):
        meta = copy.deepcopy(self.pool.meta)
        for args in ({"name": " "}, {"name":"a\n"}, {"name": "a"*25},
                     {"capital": 0}, {"capital": True}, {"capital": 5.001},
                     {"capital": 100000001}, {"capital": float("nan")},
                     {"name": meta["items"][self.first]["name"]}, {"copy": "missing"}):
            with self.subTest(args=args), self.assertRaises(ValueError):
                self.new(**args)
        self.assertEqual(self.pool.meta, meta)

    def test_copy_both_configurations_without_cash_history_or_orders(self):
        with self.pool.use(self.first) as desk:
            for i, mode in enumerate(("live", "replay")):
                config = dict(desk.wallets[mode]["account"]["settings"], spotFee=.002+i*.001)
                self.act(self.first, "settings", mode, settings=config,
                         risk={"budgetPct": 2+i}, execution={"spotMaker": (.0002, .0003)[i]})
        self.buy(self.first, mood="calm")
        self.buy(self.first, price=100)
        cloned = self.new(copy=self.first)
        with self.pool.use(self.first) as orig, self.pool.use(cloned) as duplicate:
            for mode in ("live", "replay"):
                src = orig.wallets[mode]["account"]
                row = duplicate.wallets[mode]["account"]
                self.assertEqual(row["cash"], 1234.56)
                self.assertEqual(row["settings"], dict(src["settings"], capital=1234.56))
                for field in ("history", "orders", "positions"):
                    self.assertEqual(row[field], [])
                for field in ("risk", "execution"):
                    self.assertEqual(row[field], src[field])
                    self.assertIsNot(row[field], src[field])
                self.assertNotEqual(duplicate.wallets[mode]["generation"], orig.wallets[mode]["generation"])
            self.assertEqual(duplicate.wallets["replay"]["session"]["initial"]["capital"], 1234.56)
            self.act(cloned, "risk", risk={"budgetPct": 5})
            self.assertEqual(orig.wallets["replay"]["account"]["risk"]["budgetPct"], 3)
            self.assertEqual(len(orig.wallets["replay"]["account"]["orders"]), 1)
            self.assertEqual(len(orig.wallets["replay"]["account"]["positions"]), 1)

    def test_archive_restore_and_single_profile_reset(self):
        self.buy(self.first)
        second = self.new()
        self.buy(second)
        with self.assertRaises(ValueError):
            self.manage("archive", id=second)
        with self.pool.use(self.first), self.assertRaises(ValueError):
            self.manage("archive", id=self.first)
        self.manage("archive", id=self.first)
        with self.assertRaises(ValueError):
            with self.pool.use(self.first):
                self.fail("archived profile was opened")
        with self.assertRaises(ValueError):
            self.manage("switch", id=self.first)
        self.act(second, "reset", confirm="replay")
        self.manage("unarchive", id=self.first)
        state = self.manage("switch", id=self.first)
        self.assertEqual(state["active"], self.first)
        rows = {row["id"]: row for row in state["profiles"]}
        self.assertEqual(rows[second]["positions"], 0)
        self.assertEqual(rows[self.first]["positions"], 1)

    def test_sync_requires_matching_replay_clocks_and_generation(self):
        second = self.new()
        args = self.sync_args()
        for update in (dict(ids=[self.first]*2), dict(steps=0), dict(steps=25),
                       dict(steps=True), dict(generations={}), dict(cursor=args["cursor"] + 1)):
            with self.subTest(update=update), self.assertRaises(ValueError):
                self.manage("sync", **dict(args, **update))
        with self.assertRaises(ValueError):
            self.manage("sync", mode="live", **args)
        self.buy(self.first)
        res = self.manage("sync", **args)
        self.assertEqual([x["cursor"] for x in res["profiles"]], [args["cursor"]+2]*2)
        with self.assertRaises(ValueError):
            self.manage("sync", **args)
        self.act(second, "step")
        before = self.contents()
        with self.assertRaises(ValueError):
            self.manage("sync", **self.sync_args())
        self.assertEqual(before, self.contents())

    def test_sync_reverts_committed_steps_in_every_db(self):
        self.new()
        args = self.sync_args()
        before = self.contents()
        target = self.pool.desks[sorted(args["ids"])[-1]]
        original = target.action

        def interrupted(*params):
            original(*params)
            raise RuntimeError("simulated interruption")

        with patch.object(target, "action", side_effect=interrupted), self.assertRaises(RuntimeError):
            self.manage("sync", **args)
        self.assertEqual(before, self.contents())
        self.reopen()
        self.assertEqual(before, self.contents())
        self.manage("sync", **args)

    def test_export_import_keeps_notes_archives_and_invalidates_old_ids(self):
        h = self.buy(self.first, mood="calm")["account"]["history"][0]
        with self.pool.use(self.first) as original:
            generation = original.wallets["replay"]["generation"]
            coach.handle(original, "replay", dict(op="annotate", id=h["id"], generation=generation,
                                                note="复盘标记", mood="calm"))
        second = self.new()
        self.manage("archive", id=self.first)
        backup = self.pool.export()
        with zipfile.ZipFile(io.BytesIO(backup)) as z:
            self.assertEqual(sorted(z.namelist()), sorted([self.first+".sqlite3", second+".sqlite3", "registry.json"]))
            manifest = json.loads(z.read("registry.json"))
            for k in manifest["items"]:
                self.assertEqual(manifest["hashes"][k], hashlib.sha256(z.read(k+".sqlite3")).hexdigest())
        self.manage("rename", id=second, name="更名")
        with self.pool.use(second), self.assertRaises(ValueError):
            self.pool.restore(backup)
        self.pool.restore(backup)
        self.assertNotIn(self.first, self.pool.desks)
        self.assertNotIn(second, self.pool.desks)
        self.assertEqual(self.pool.meta["items"][self.pool.active]["name"], "对照账户")
        self.assertTrue(any(p.name.startswith("before-restore-") for p in self.pool.files()))
        archived = next(k for k, row in self.pool.meta["items"].items() if row["archived"])
        self.manage("unarchive", id=archived)
        with self.pool.use(archived) as desk:
            self.assertNotEqual(desk.wallets["replay"]["generation"], generation)
            self.assertEqual(coach.handle(desk, "replay", {})["fills"][0]["note"], "复盘标记")
        self.reopen()
        self.assertEqual(self.pool.desks[archived].wallets["replay"]["account"]["history"][0]["mood"], "calm")

    def test_corrupt_backup_never_replaces_wallets(self):
        self.buy(self.first)
        other = self.new()
        self.buy(other)
        original = self.pool.export()
        before = self.contents()
        meta = copy.deepcopy(self.pool.meta)

        def invalid_db(index, files):
            files[other+".sqlite3"] = b"invalid sqlite"
            index["hashes"][other] = hashlib.sha256(files[other+".sqlite3"]).hexdigest()

        for edit in (lambda m,f:m.update(format=1), lambda m,f:f.pop(other+".sqlite3"),
                     lambda m,f:m["items"][m["active"]].update(archived=True),
                     lambda m,f:m["hashes"].update({other:"incorrect"}), invalid_db):
            with self.assertRaises(ValueError):
                self.pool.restore(modified(original, edit))
            self.assertEqual(self.pool.meta, meta)
            self.assertEqual(self.contents(), before)
        with self.assertRaises(ValueError):
            self.pool.restore(original[:80])
        self.assertEqual(self.contents(), before)
        self.reopen()
        self.assertEqual(self.contents(), before)

    def test_daily_rotation_does_not_remove_manual_copies_and_requires_restore_confirmation(self):
        manual = self.pool.backup("manual")
        for d in range(1, 10):
            with patch("profiles.today", return_value=f"2040-01-{d:02d}"):
                self.pool.daily()
                self.pool.daily()
        self.assertEqual(sum(p.name.startswith("daily-") for p in self.pool.files()), 7)
        self.assertTrue(manual.exists())
        with self.assertRaises(ValueError):
            self.manage("restore", name=manual.name)
        self.buy(self.first)
        restored = self.manage("restore", name=manual.name, confirm="RESTORE")
        self.assertEqual(restored["profiles"][0]["positions"], 0)
        self.assertNotEqual(self.first, self.pool.active)

    def test_prevent_concurrent_registry_writers(self):
        with self.assertRaises((RuntimeError, sqlite3.OperationalError)):
            profiles.Profiles(self.root, None, Desk)
