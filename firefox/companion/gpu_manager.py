#!/usr/bin/python3
"""Ubuntu owner window for the public GPU queue."""
import os
from pathlib import Path
from threading import Thread

import gi
gi.require_version("Gtk", "3.0")
from gi.repository import GLib, Gtk

import host
import public_pool


class GpuManager(Gtk.ApplicationWindow):
    def __init__(self, app):
        super().__init__(application=app, title="Manage GPUs")
        self.set_default_size(490, 440)
        self.set_position(Gtk.WindowPosition.CENTER)
        self.set_icon_from_file(str(Path(__file__).resolve().parents[1] / "extension/icons/128.png"))
        self.owner = public_pool.OWNER_FILE.is_file()
        self.loading = self.running = self.pending_add = self.closed = False
        self.refresh_pending = False

        header = Gtk.HeaderBar(title="Manage GPUs", subtitle="My Voice public queue", show_close_button=True)
        self.set_titlebar(header)
        layout = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=9, border_width=20)
        self.add(layout)

        layout.add(Gtk.Label(xalign=0, label="Rental SSH command"))
        self.command = Gtk.Entry(placeholder_text="Paste the SSH command from Vast", max_length=2048)
        layout.add(self.command)
        layout.add(Gtk.Label(xalign=0, label="Public display name (optional)"))
        self.name_entry = Gtk.Entry(placeholder_text="Use the GPU model name", max_length=64)
        layout.add(self.name_entry)
        self.add_button = Gtk.Button(label="Set up & add GPU", halign=Gtk.Align.START)
        self.add_button.get_style_context().add_class("suggested-action")
        layout.add(self.add_button)
        self.add_button.connect("clicked", self.add_gpu)
        for entry in (self.command, self.name_entry):
            entry.connect("activate", self.add_gpu)
        self.command.connect("changed", lambda *_: self.sync_controls())

        self.status = Gtk.Label(xalign=0, wrap=True, selectable=True)
        layout.add(self.status)
        heading = Gtk.Box(spacing=12)
        heading.pack_start(Gtk.Label(xalign=0, label="Connected GPUs"), True, True, 0)
        self.refresh_button = Gtk.Button(label="Refresh")
        self.refresh_button.connect("clicked", self.refresh)
        heading.add(self.refresh_button)
        layout.add(heading)
        self.rows = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6)
        scroll = Gtk.ScrolledWindow(min_content_height=48)
        scroll.set_policy(Gtk.PolicyType.NEVER, Gtk.PolicyType.AUTOMATIC)
        scroll.add(self.rows)
        layout.pack_start(scroll, True, True, 0)
        self.connect("destroy", self.on_destroy)
        self.show_all()
        self.command.grab_focus()
        self.sync_controls()
        if self.owner:
            self.refresh()
            self.watch_job()
            GLib.timeout_add(900, self.watch_job)
        else:
            self.status.set_text("Open Manage GPUs on the Ubuntu account authorized to manage the public queue.")

    def on_destroy(self, *_):
        self.closed = True

    def sync_controls(self):
        editable = self.owner and not self.running
        self.command.set_sensitive(editable)
        self.name_entry.set_sensitive(editable)
        self.add_button.set_sensitive(editable and bool(self.command.get_text().strip()))
        self.refresh_button.set_sensitive(self.owner and not self.loading)
        self.rows.set_sensitive(editable)

    def refresh(self, *_):
        if not self.owner:
            return
        if self.loading:
            self.refresh_pending = True
            return
        self.loading = True
        self.sync_controls()

        def fetch():
            try:
                workers = public_pool.api("GET", "")["workers"]
                GLib.idle_add(self.render_workers, workers, "")
            except Exception as error:
                GLib.idle_add(self.render_workers, [], str(error))
        Thread(target=fetch, daemon=True).start()

    def render_workers(self, workers, error):
        if self.closed:
            return False
        self.loading = False
        for row in self.rows.get_children():
            row.destroy()
        if error or not workers:
            self.rows.add(Gtk.Label(xalign=0, wrap=True, label=error or "No public GPUs connected yet."))
        for worker in workers:
            row = Gtk.Box(spacing=10)
            state = "Online" if worker["online"] else "Offline"
            row.pack_start(Gtk.Label(xalign=0, wrap=True, label=worker["name"] + " · " + state), True, True, 0)
            remove = Gtk.Button(label="Remove slot")
            remove.connect("clicked", lambda _button, ident: self.start({"op":"poolRemove", "id":ident}), worker["id"])
            row.add(remove)
            self.rows.add(row)
        self.rows.show_all()
        self.sync_controls()
        if self.refresh_pending:
            self.refresh_pending = False
            self.refresh()
        return False

    def add_gpu(self, *_):
        if self.add_button.get_sensitive():
            self.start({"op":"poolAdd", "command":self.command.get_text().strip(), "name":self.name_entry.get_text().strip()})

    def start(self, request):
        if self.running or not self.owner:
            return
        try:
            host.start(request)
        except (ValueError, OSError) as error:
            self.status.set_text(str(error))
            return
        self.running = True
        self.pending_add = request["op"] == "poolAdd"
        self.watch_job()

    def watch_job(self):
        if self.closed:
            return False
        job = host.job_state()
        was_running = self.running
        self.running = job["state"] == "running"
        if self.running or was_running:
            self.status.set_text(job["message"])
        if was_running and not self.running:
            if self.pending_add and job["state"] == "done":
                self.command.set_text("")
                self.name_entry.set_text("")
            self.pending_add = False
            self.refresh()
        self.sync_controls()
        return True


def activate(app):
    window = app.get_active_window() or GpuManager(app)
    window.present()


if __name__ == "__main__":
    os.umask(0o077)
    app = Gtk.Application(application_id="io.myvoice.GpuManager")
    app.connect("activate", activate)
    raise SystemExit(app.run())
