import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "companion"))
import gpu_manager as gui


class ManagerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = gui.Gtk.Application()
        cls.app.register(None)

    def setUp(self):
        home = tempfile.TemporaryDirectory()
        self.addCleanup(home.cleanup)
        self.owner = Path(home.name) / "owner"
        self.patch(gui.public_pool, "OWNER_FILE", self.owner)
        self.job = self.patch(gui.host, "job_state")
        self.job.return_value = {"state":"idle", "message":""}
        self.start = self.patch(gui.host, "start")
        self.api = self.patch(gui.public_pool, "api")
        self.api.return_value = {"workers":[{"name":"Test GPU", "id":"worker-1", "online":True}]}

    def patch(self, obj, key, *args):
        change = patch.object(obj, key, *args)
        self.addCleanup(change.stop)
        return change.start()

    def window(self):
        window = gui.GpuManager(self.app)
        self.addCleanup(window.destroy)
        return window

    def test_owner_can_add_and_manage_slots_from_desktop(self):
        self.owner.touch()
        window = self.window()
        self.assertFalse(window.add_button.get_sensitive())
        deadline = time.monotonic() + 3
        while window.loading and time.monotonic() < deadline:
            gui.GLib.MainContext.default().iteration(False)
            time.sleep(.01)
        label, remove = window.rows.get_children()[0].get_children()
        self.assertIn("Test GPU", label.get_text())
        self.job.return_value = {"state":"running", "message":"Checking the rental"}
        window.command.set_text("ssh -p 2222 root@203.0.113.5")
        window.name_entry.set_text("New GPU")
        window.add_button.clicked()
        self.start.assert_called_once_with({"op":"poolAdd", "command":"ssh -p 2222 root@203.0.113.5", "name":"New GPU"})
        self.assertFalse(window.add_button.get_sensitive())
        self.assertEqual(window.status.get_text(), "Checking the rental")
        self.job.return_value = {"state":"done", "message":"GPU added to the public queue."}
        window.watch_job()
        self.assertEqual(window.command.get_text(), "")
        remove.clicked()
        self.assertEqual(self.start.call_args.args[0], {"op":"poolRemove", "id":"worker-1"})

    def test_non_owner_has_no_management_actions(self):
        window = self.window()
        self.assertFalse(window.command.get_sensitive())
        window.start({"op":"poolRemove", "id":"worker-1"})
        self.start.assert_not_called()
        self.api.assert_not_called()


if __name__ == "__main__":
    unittest.main()
