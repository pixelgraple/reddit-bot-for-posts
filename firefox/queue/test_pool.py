import asyncio
import json
from pathlib import Path
import tempfile
import unittest
import uuid

from pool import Fault, NOW, Pool, Worker


class QueueTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.pool = Pool(directory.name)
        self.addCleanup(self.pool.usage.close)
        self.worker = Worker("slot", {"name": "Test GPU"}, online=True, seen=NOW(), checked=NOW())
        self.pool.workers[self.worker.id] = self.worker

    def submit(self, client, nonce=None):
        return self.pool.submit({"requestId": nonce or str(uuid.uuid4()),
                                 "request": {"action": "chat", "messages": [{"role": "user", "content": "Private draft"}]}},
                                client, "test-network")

    async def test_fifo_and_aggregate_timings(self):
        entered = asyncio.Queue()
        release = asyncio.Queue()

        async def infer(worker, payload, receive):
            await entered.put(worker.active)
            await release.get()
            receive({"text": "Private answer"})
            receive({"done": True, "loadSeconds": .015})

        self.pool.rpc = infer
        a, b = self.submit("a"), self.submit("b")
        self.assertEqual(self.pool.ticket(b, 0)["position"], 2)
        runner = asyncio.create_task(self.pool.run())
        try:
            self.assertEqual(await asyncio.wait_for(entered.get(), 3), a.id)
            self.assertEqual(self.pool.ticket(b, 0)["position"], 1)
            status = self.pool.stats()
            self.assertEqual((status["onlineUsers"], status["running"], status["waiting"]), (2, 1, 1))
            self.assertIsNone(status["nextWaitSeconds"])
            await release.put(True)
            self.assertEqual(await asyncio.wait_for(entered.get(), 3), b.id)
            self.assertEqual(self.pool.ticket(a, 0)["packets"], [{"text": "Private answer"}])
            self.assertEqual(self.pool.ticket(a, 1)["packets"], [])
            self.assertFalse(a.payload)
            self.assertEqual(self.pool.stats()["lastDraft"]["modelLoadSeconds"], .015)
            self.assertNotIn("Private", json.dumps(self.pool.stats()))
            log = self.pool.usage.owner_rows(2**63-1, 10)
            self.assertEqual({r["kind"] for r in log}, {"chat"})
            self.assertNotIn("Private answer", json.dumps(log))
            self.assertNotIn("Private draft", json.dumps(log))
            await release.put(True)
            await asyncio.gather(*list(self.pool.tasks))
            self.assertEqual(b.state, "done")
        finally:
            runner.cancel()
            await asyncio.gather(runner, return_exceptions=True)
            for task in list(self.pool.tasks):
                task.cancel()
            await asyncio.gather(*list(self.pool.tasks), return_exceptions=True)

    def test_retries_cancel_and_offline(self):
        nonce = str(uuid.uuid4())
        first = self.submit("a", nonce)
        self.assertIs(self.submit("a", nonce), first)
        with self.assertRaises(Fault) as duplicate:
            self.submit("a")
        self.assertEqual(duplicate.exception.status, 429)
        self.assertIsNot(self.submit("b", nonce), first)
        self.pool.stop(first, "Cancelled")
        self.assertEqual(first.payload, {})
        self.assertEqual(first.state, "failed")
        self.worker.online = False
        with self.assertRaises(Fault) as offline:
            self.submit("c")
        self.assertEqual(offline.exception.status, 503)

    def test_removing_busy_worker_drains_and_keeps_registration_removed(self):
        self.worker.active = "finishing"
        self.pool.remove(self.worker.id)
        self.assertEqual(self.pool.stats()["capacity"], 0)
        self.assertIn(self.worker.id, self.pool.workers)
        self.assertEqual(json.loads(Path(self.pool.file).read_text()), {})
        self.worker.active = ""
        self.pool.reap_workers()
        self.assertNotIn(self.worker.id, self.pool.workers)


if __name__ == "__main__":
    unittest.main()
