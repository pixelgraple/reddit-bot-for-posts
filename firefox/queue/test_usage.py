import json
from pathlib import Path
import tempfile
import time
import unittest
import uuid
from unittest.mock import patch
import sys
import sqlite3

from pool import Fault, NOW, Pool, Worker
sys.path.insert(0,str(Path(__file__).resolve().parents[1] / "companion"))
from model_rpc import completion


class UsageTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.make_pool()

    def make_pool(self):
        self.pool = Pool(self.root)
        self.addCleanup(self.pool.usage.close)
        self.worker = Worker("slot", {"name":"GPU"}, online=True, seen=NOW(), checked=NOW())
        self.pool.workers["slot"] = self.worker

    def submit(self, kind="chat", user=None, nonce=None, client="opaque-browser"):
        payload = {"action":kind,"messages":[{"role":"user","content":"secret prompt"}],"input":["secret passage"]}
        return self.pool.submit({"request":payload, "requestId":nonce or str(uuid.uuid4()),"redditUsername":user},
                                client, "secret-network")

    async def run_one(self, job, packet=None, fail=False):
        async def rpc(worker, req, receive):
            if fail:
                raise RuntimeError("private worker details")
            if req["action"]=="chat":
                receive({"text":"secret output"})
            receive(packet or {"done":True})
        self.pool.rpc=rpc
        job.state,job.started,self.worker.active="running",NOW(),job.id
        self.pool.usage.start(job.usage_id,self.worker.id,0)
        await self.pool.execute(self.worker,job)

    async def test_exact_private_and_public_totals_across_restart(self):
        nonce=str(uuid.uuid4())
        chat=self.submit(user="ExampleTester",nonce=nonce)
        self.assertIs(chat,self.submit(nonce=nonce))
        await self.run_one(chat,completion({"prompt_eval_count":10,"eval_count":5,"load_duration":5000000},"chat"))
        self.assertEqual(self.pool.ticket(chat,0)["usage"],{"inputTokens":10,"outputTokens":5})
        await self.run_one(self.submit("embed"),completion({"prompt_eval_count":7},"embed"))
        await self.run_one(self.submit(),{"done":True})  # An older worker.
        await self.run_one(self.submit(),fail=True)
        queued=self.submit()
        self.pool.stop(queued,"No longer needed")
        self.submit()  # Simulate power loss while still queued.
        key=self.pool.usage.key
        self.pool.usage.close()
        self.make_pool()
        self.assertEqual(self.pool.usage.key,key)
        with self.assertRaises(Fault) as duplicate:
            self.submit(nonce=nonce)
        self.assertEqual(duplicate.exception.status,409)
        rows=self.pool.usage.owner_rows(2**63-1,10)
        self.assertEqual(len(rows),6)
        self.assertEqual(rows[-1]["redditUsername"],"ExampleTester")
        self.assertEqual((rows[-1]["inputTokens"],rows[-1]["outputTokens"]),(10,5))
        self.assertEqual(rows[0]["state"],"interrupted")
        self.assertEqual(rows[1]["state"],"cancelled")
        self.assertEqual(self.pool.last["modelLoadSeconds"],None)
        report=self.pool.usage.report("24h",time.time())
        totals=report["totals"]
        self.assertEqual((totals["inputTokens"],totals["outputTokens"],totals["operations"]),(17,5,6))
        self.assertEqual((totals["completed"],totals["unmetered"],totals["unsuccessful"]),(3,2,3))
        self.assertEqual(sum(b["inputTokens"] for b in report["series"]),17)
        self.assertEqual(sum(b["operations"] for b in report["series"]),6)
        for private in ("secret","ExampleTester","opaque-browser",nonce):
            self.assertNotIn(private,json.dumps(report))
        self.assertFalse(any("secret" in json.dumps(r) for r in rows))
        self.assertEqual(self.pool.usage.owner_rows(rows[1]["id"],1)[0]["id"],rows[2]["id"])

    async def test_rolling_range_and_uncounted_partial_response(self):
        old=time.time()-4*86400
        with patch("usage.time.time",return_value=old):
            await self.run_one(self.submit(),completion({"prompt_eval_count":0,"eval_count":3},"chat"))
        await self.run_one(self.submit(),{"done":True,"inputTokens":12,"outputTokens":-10})
        for window,expected in (("24h",0),("7d",3),("30d",3)):
            totals=self.pool.usage.report(window,time.time())["totals"]
            self.assertEqual(totals["outputTokens"],expected)
            self.assertEqual(totals["inputTokens"],12)
            self.assertEqual(totals["unmetered"],1)
        with self.assertRaises(Fault): self.submit(user="invalid private text")
        self.assertIsNone(completion({"prompt_eval_count":True},"chat")["inputTokens"])

    async def test_person_report_separates_consent_and_counts_completed_drafts(self):
        usage = self.pool.usage
        now = int(time.time())
        def add(client, reddit, kind, state, incoming, outgoing, age=0):
            usage.db.execute("""INSERT INTO operations(client,nonce,reddit,kind,model,state,queued,finished,
                             input_tokens,output_tokens) VALUES(?,?,?,?,'fixture',?,?,?,?,?)""",
                             (client,str(uuid.uuid4()),reddit,kind,state,now-age,now-age,incoming,outgoing))
        add("a"*64,None,"chat","done",8,2,40*86400)
        add("a"*64,"RiverNotes","chat","done",11,3)
        add("b"*64,"rivernotes","embed","done",4,0)
        add("a"*64,"RiverNotes","chat","failed",7,None)
        add("a"*64,"NewAccount","chat","cancelled",0,0)
        add("b"*64,None,"chat","running",None,None)
        data = usage.people("all","",1,25,now)
        self.assertEqual(data["summary"], {"identities":4,"tokens":35,"drafts":2,"incomplete":1,"pending":1})
        first = data["people"][0]
        self.assertEqual((first["redditUsername"],first["browserLabel"],first["tokens"],first["drafts"]),
                         ("RiverNotes",None,25,1))
        self.assertEqual(usage.people("30d","",1,25,now)["summary"]["tokens"],25)
        anonymous = usage.people("all","browser aaaa",1,25,now)["people"]
        self.assertEqual(len(anonymous),1)
        self.assertEqual((anonymous[0]["redditUsername"],anonymous[0]["browserLabel"],anonymous[0]["drafts"]),
                         (None,"a"*12,1))
        self.assertEqual(usage.people("24h","U/RIVer",1,25,now)["summary"]["drafts"],1)
        self.assertEqual(usage.people("24h","%",1,25,now)["summary"]["identities"],0)
        for page in (1,2):
            section = usage.people("all","",page,2,now)
            self.assertEqual((section["page"],section["pages"],len(section["people"])),(page,2,2))
        self.assertEqual(usage.people("all","",9999,2,now)["page"],2)
        self.assertTrue(all(row["browserId"] is None for row in usage.owner_rows(2**63-1,20) if row["redditUsername"]))
        self.pool.samples["chat"].extend(usage.previous_timings("chat"))
        self.assertIsNone(self.pool.stats()["typicalDraftSeconds"])
        self.pool.samples["chat"].append({"runSeconds":1.25})
        self.assertEqual(self.pool.stats()["typicalDraftSeconds"],1.25)

    async def test_retries_a_temporarily_unwritable_completion(self):
        job=self.submit()
        with patch.object(self.pool.usage,"finish",side_effect=sqlite3.OperationalError("locked")):
            await self.run_one(job,{"done":True,"inputTokens":8,"outputTokens":2})
            self.assertIn(job.usage_id,self.pool.pending_usage)
            self.assertFalse(self.pool.resume_usage(NOW()))
        self.assertTrue(self.pool.resume_usage(NOW()+3))
        self.assertFalse(self.pool.pending_usage)
        row=self.pool.usage.owner_rows(2**63-1,1)[0]
        self.assertEqual((row["state"],row["inputTokens"],row["outputTokens"]),("done",8,2))
