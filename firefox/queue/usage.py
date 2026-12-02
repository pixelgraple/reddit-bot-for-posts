"""Durable, content-free accounting for operations accepted by the public GPU queue."""
import os
import sqlite3
import time


WINDOWS = {"24h": (24, 3600), "7d": (28, 21600), "30d": (30, 86400)}


def token_count(value):
    return value if type(value) is int and 0 <= value < 2**31 else None


class UsageLog:
    def __init__(self, directory):
        path = directory / "usage.sqlite3"
        os.close(os.open(path, os.O_CREAT | os.O_RDWR, 0o600))
        self.db = sqlite3.connect(path, timeout=0.25, isolation_level=None)
        self.db.row_factory = sqlite3.Row
        self.db.executescript("""
            PRAGMA journal_mode=WAL;
            PRAGMA synchronous=FULL;
            CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value BLOB NOT NULL);
            INSERT OR IGNORE INTO metadata VALUES ('client_key', randomblob(32));
            INSERT OR IGNORE INTO metadata VALUES ('since', strftime('%s','now'));
            CREATE TABLE IF NOT EXISTS operations (
                id INTEGER PRIMARY KEY, client TEXT NOT NULL, nonce TEXT NOT NULL, reddit TEXT,
                kind TEXT NOT NULL CHECK(kind IN ('chat','embed')), model TEXT NOT NULL,
                state TEXT NOT NULL CHECK(state IN ('queued','running','done','failed','cancelled','expired','interrupted')),
                queued INTEGER NOT NULL, started INTEGER, finished INTEGER, input_tokens INTEGER, output_tokens INTEGER,
                slot TEXT, wait_seconds REAL, run_seconds REAL, first_seconds REAL, load_seconds REAL,
                UNIQUE(client, nonce)
            );
            CREATE INDEX IF NOT EXISTS usage_time ON operations(queued);
            CREATE INDEX IF NOT EXISTS usage_recent_done ON operations(kind, finished) WHERE state='done';
        """)
        self.key = self.db.execute("SELECT value FROM metadata WHERE key='client_key'").fetchone()[0]
        self.since = int(self.db.execute("SELECT value FROM metadata WHERE key='since'").fetchone()[0])
        self.db.execute("""UPDATE operations SET state='interrupted', finished=?,
                        input_tokens=CASE WHEN started IS NULL THEN 0 END,
                        output_tokens=CASE WHEN started IS NULL OR kind='embed' THEN 0 END
                        WHERE state IN ('queued','running')""", (int(time.time()),))
        self.revision = 0
        self.cached = {}

    def close(self):
        self.db.close()

    def seen(self, client, nonce):
        return self.db.execute("SELECT 1 FROM operations WHERE client=? AND nonce=?", (client, nonce)).fetchone() is not None

    def accepted(self, job, model, reddit):
        row = self.db.execute("""INSERT INTO operations(client,nonce,reddit,kind,model,state,queued)
                              VALUES(?,?,?,?,?,'queued',?)""",
                              (job.client, job.nonce, reddit, job.action, model, int(time.time())))
        self.revision += 1
        return row.lastrowid

    def start(self, row, slot, wait):
        self.db.execute("UPDATE operations SET started=?,slot=?,wait_seconds=?,state='running' WHERE id=? AND state='queued'",
                        (int(time.time()), slot, wait, row))
        self.revision += 1

    def finish(self, row, state, input_tokens, output_tokens, elapsed, first, load, wait):
        self.db.execute("""UPDATE operations SET state=?,finished=?,input_tokens=?,output_tokens=?,run_seconds=?,
                        first_seconds=?,load_seconds=?,wait_seconds=? WHERE id=? AND state IN ('queued','running')""",
                        (state, int(time.time()), input_tokens, output_tokens, elapsed, first, load, wait, row))
        self.revision += 1

    def previous_timings(self, kind):
        rows = self.db.execute("""SELECT wait_seconds AS waitSeconds,run_seconds AS runSeconds,
                              first_seconds AS firstTextSeconds,load_seconds AS modelLoadSeconds FROM operations
                              WHERE kind=? AND state='done' ORDER BY finished DESC,id DESC LIMIT 80""", (kind,))
        return [dict(row) for row in rows][::-1]

    def owner_rows(self, before, limit):
        rows = self.db.execute("""SELECT id,kind,model,state,queued,started,finished,reddit AS redditUsername,
                              client AS browserId,slot,input_tokens AS inputTokens,output_tokens AS outputTokens,
                              wait_seconds AS waitSeconds,run_seconds AS runSeconds FROM operations
                              WHERE id < ? ORDER BY id DESC LIMIT ?""", (before, limit))
        return [dict(row) for row in rows]

    def report(self, period, now):
        bins, width = WINDOWS[period]
        end = int(now) // 60 * 60 + 60
        start = end - bins * width
        key = (self.revision, end)
        if period in self.cached and self.cached[period][0] == key:
            return self.cached[period][1]
        series = [{"at": start + i*width, "operations": 0, "inputTokens": 0, "outputTokens": 0} for i in range(bins)]
        totals = dict.fromkeys(("operations", "drafts", "embeddings", "completed", "unsuccessful",
                                "unmetered", "inputTokens", "outputTokens"), 0)
        rows = self.db.execute("""SELECT (queued-?)/? AS bucket, COUNT(*) AS operations,
                              SUM(kind='chat') AS drafts, SUM(kind='embed') AS embeddings,
                              SUM(state='done') AS completed, SUM(state IN ('failed','cancelled','expired','interrupted')) AS unsuccessful,
                              SUM(state NOT IN ('queued','running') AND (input_tokens IS NULL OR output_tokens IS NULL)) AS unmetered,
                              COALESCE(SUM(input_tokens),0) AS inputTokens, COALESCE(SUM(output_tokens),0) AS outputTokens
                              FROM operations WHERE queued>=? AND queued<? GROUP BY bucket""", (start,width,start,end))
        for row in rows:
            for name in totals:
                totals[name] += row[name]
            series[row["bucket"]].update({name: row[name] for name in ("operations","inputTokens","outputTokens")})
        recent = self.db.execute("""SELECT kind,state,queued AS at,input_tokens AS inputTokens,output_tokens AS outputTokens,
                                run_seconds AS runSeconds FROM operations WHERE queued>=? AND queued<?
                                ORDER BY queued DESC,id DESC LIMIT 30""", (start,end))
        data = {"period":period, "from":start, "until":end, "trackingSince":self.since, "bucketSeconds":width,
                "totals":totals, "series":series, "recent":[dict(row) for row in recent]}
        self.cached[period] = (key,data)
        return data
