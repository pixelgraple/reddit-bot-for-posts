"""Durable, content-free accounting for operations accepted by the public GPU queue."""
from contextlib import closing, contextmanager
import os
import sqlite3
import time


WINDOWS = {"24h": (24, 3600), "7d": (28, 21600), "30d": (30, 86400)}
IP_RETENTION_SECONDS = 30 * 86400


def token_count(value):
    return value if type(value) is int and 0 <= value < 2**31 else None


class UsageLog:
    def __init__(self, directory):
        path = directory / "usage.sqlite3"
        self.read_uri = path.resolve().as_uri() + "?mode=ro"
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
            CREATE TABLE IF NOT EXISTS bans (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                kind TEXT NOT NULL CHECK(kind IN ('browser','reddit')),
                target TEXT NOT NULL, reason TEXT NOT NULL, created INTEGER NOT NULL,
                UNIQUE(kind,target)
            );
            CREATE TABLE IF NOT EXISTS browser_ips (
                client TEXT PRIMARY KEY, ip TEXT NOT NULL, last_seen INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS browser_ips_last_seen ON browser_ips(last_seen);
        """)
        self.key = self.db.execute("SELECT value FROM metadata WHERE key='client_key'").fetchone()[0]
        self.since = int(self.db.execute("SELECT value FROM metadata WHERE key='since'").fetchone()[0])
        self.db.execute("""UPDATE operations SET state='interrupted', finished=?,
                        input_tokens=CASE WHEN started IS NULL THEN 0 END,
                        output_tokens=CASE WHEN started IS NULL OR kind='embed' THEN 0 END
                        WHERE state IN ('queued','running')""", (int(time.time()),))
        self.purge_ips()
        self.revision = 0
        self.cached = {}

    def close(self):
        self.db.close()

    @contextmanager
    def read_snapshot(self):
        # A separate connection lets the web report scan history off the queue's
        # event loop. Both the count and the page use the same SQLite snapshot.
        with closing(sqlite3.connect(self.read_uri, uri=True, timeout=2)) as db:
            db.row_factory = sqlite3.Row
            db.execute("BEGIN")
            yield db

    def seen(self, client, nonce):
        return self.db.execute("SELECT 1 FROM operations WHERE client=? AND nonce=?", (client, nonce)).fetchone() is not None

    def remember_ip(self, client, ip):
        self.db.execute("""INSERT INTO browser_ips(client,ip,last_seen) VALUES(?,?,?)
                        ON CONFLICT(client) DO UPDATE SET ip=excluded.ip,last_seen=excluded.last_seen""",
                        (client, ip, int(time.time())))

    def purge_ips(self):
        self.db.execute("DELETE FROM browser_ips WHERE last_seen < ?", (int(time.time()) - IP_RETENTION_SECONDS,))

    def addresses(self, clients, now):
        """Read recent addresses for active browsers without blocking the queue loop."""
        if not clients:
            return {}
        found = {}
        with self.read_snapshot() as db:
            for offset in range(0, len(clients), 400):
                batch = clients[offset:offset+400]
                placeholders = ','.join('?' for _ in batch)
                rows = db.execute(f"SELECT client,ip,last_seen FROM browser_ips WHERE client IN ({placeholders}) AND last_seen >= ?",
                                  (*batch, int(now) - IP_RETENTION_SECONDS))
                found.update({row['client']: {'ipAddress': row['ip'], 'ipLastSeen': row['last_seen']} for row in rows})
        return found

    def restricted(self, client, reddit=None):
        return self.db.execute("""SELECT 1 FROM bans WHERE (kind='browser' AND target=?)
                               OR (kind='reddit' AND target=lower(?)) LIMIT 1""",
                               (client, reddit)).fetchone() is not None

    def ban(self, kind, target, reason):
        self.db.execute("""INSERT INTO bans(kind,target,reason,created) VALUES(?,?,?,?)
                        ON CONFLICT(kind,target) DO NOTHING""", (kind, target, reason, int(time.time())))

    def unban(self, ban_id):
        return bool(self.db.execute("DELETE FROM bans WHERE id=?", (ban_id,)).rowcount)

    def bans(self, page, limit=25):
        with self.read_snapshot() as db:
            total = db.execute("SELECT COUNT(*) FROM bans").fetchone()[0]
            pages = max(1, (total + limit - 1) // limit)
            page = min(page, pages)
            rows = db.execute("""SELECT id,kind,CASE WHEN kind='browser' THEN substr(target,1,12)
                              ELSE target END AS label,reason,created FROM bans ORDER BY id DESC
                              LIMIT ? OFFSET ?""", (limit, (page-1)*limit)).fetchall()
        return {"page": page, "pages": pages, "total": total, "bans": [dict(row) for row in rows]}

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
                              CASE WHEN reddit IS NULL THEN client END AS browserId,slot,
                              input_tokens AS inputTokens,output_tokens AS outputTokens,
                              wait_seconds AS waitSeconds,run_seconds AS runSeconds FROM operations
                              WHERE id < ? ORDER BY id DESC LIMIT ?""", (before, limit))
        return [dict(row) for row in rows]

    def people(self, period, query, page, limit, now):
        # Consent belongs to the individual operation. A later opt-in must never
        # attach earlier anonymous operations from a shared browser to a name.
        cutoff = self.since if period == "all" else int(now) - WINDOWS[period][0] * WINDOWS[period][1]
        where = "" if period == "all" else "WHERE queued >= :cutoff"
        grouped = f"""
            WITH identities AS (
                SELECT CASE WHEN o.reddit IS NULL THEN 'b:' || o.client ELSE 'r:' || lower(o.reddit) END AS identity,
                       MIN(o.reddit) AS redditUsername,
                       CASE WHEN o.reddit IS NULL THEN substr(o.client,1,12) END AS browserLabel,
                       CASE WHEN o.reddit IS NULL THEN MAX(ips.ip) END AS ipAddress,
                       CASE WHEN o.reddit IS NULL THEN MAX(ips.last_seen) END AS ipLastSeen,
                       COUNT(*) AS operations,
                       SUM(kind='chat' AND state='done') AS drafts,
                       COALESCE(SUM(input_tokens),0) AS inputTokens,
                       COALESCE(SUM(output_tokens),0) AS outputTokens,
                       SUM(state NOT IN ('queued','running') AND
                           (input_tokens IS NULL OR output_tokens IS NULL)) AS incomplete,
                       SUM(state IN ('queued','running')) AS pending,
                       MAX(COALESCE(finished,started,queued)) AS lastActive
                FROM operations o LEFT JOIN browser_ips ips
                     ON ips.client=o.client AND ips.last_seen >= :ipCutoff
                {where} GROUP BY identity
            ), matched AS (
                SELECT *, inputTokens + outputTokens AS tokens FROM identities
                WHERE instr(lower(CASE WHEN redditUsername IS NULL THEN 'browser ' || browserLabel
                                       ELSE 'u/' || redditUsername END), :query) > 0
            ) """
        params = {"cutoff": cutoff, "ipCutoff": int(now) - IP_RETENTION_SECONDS,
                  "query": query.strip().lower(), "limit": limit}
        with self.read_snapshot() as db:
            wait = dict(db.execute(f"""SELECT AVG(wait_seconds) AS averageSeconds, COUNT(*) AS count
                                   FROM operations WHERE started IS NOT NULL AND wait_seconds IS NOT NULL
                                   AND wait_seconds >= 0 {'AND queued >= :cutoff' if period != 'all' else ''}""", params).fetchone())
            summary = dict(db.execute(grouped + """
                SELECT COUNT(*) AS identities, COALESCE(SUM(drafts),0) AS drafts,
                       COALESCE(SUM(tokens),0) AS tokens, COALESCE(SUM(incomplete),0) AS incomplete,
                       COALESCE(SUM(pending),0) AS pending FROM matched""", params).fetchone())
            pages = max(1, (summary["identities"] + limit - 1) // limit)
            page = min(page, pages)
            params["offset"] = (page - 1) * limit
            rows = db.execute(grouped + """
                SELECT redditUsername,browserLabel,ipAddress,ipLastSeen,drafts,inputTokens,outputTokens,tokens,incomplete,pending,
                       operations,lastActive,substr(identity,3) AS banTarget,bans.id AS banId FROM matched
                LEFT JOIN bans ON bans.kind=CASE WHEN redditUsername IS NULL THEN 'browser' ELSE 'reddit' END
                               AND bans.target=substr(identity,3)
                ORDER BY tokens DESC,drafts DESC,identity LIMIT :limit OFFSET :offset""", params).fetchall()
        return {"range": period, "page": page, "pages": pages, "trackingSince": self.since,
                "summary": summary, "queueWait": wait, "people": [dict(row) for row in rows]}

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
        with self.read_snapshot() as db:
            rows = db.execute("""SELECT (queued-?)/? AS bucket, COUNT(*) AS operations,
                              SUM(kind='chat') AS drafts, SUM(kind='embed') AS embeddings,
                              SUM(state='done') AS completed, SUM(state IN ('failed','cancelled','expired','interrupted')) AS unsuccessful,
                              SUM(state NOT IN ('queued','running') AND (input_tokens IS NULL OR output_tokens IS NULL)) AS unmetered,
                              COALESCE(SUM(input_tokens),0) AS inputTokens, COALESCE(SUM(output_tokens),0) AS outputTokens
                              FROM operations WHERE queued>=? AND queued<? GROUP BY bucket""", (start,width,start,end)).fetchall()
            recent = db.execute("""SELECT kind,state,queued AS at,input_tokens AS inputTokens,output_tokens AS outputTokens,
                                run_seconds AS runSeconds FROM operations WHERE queued>=? AND queued<?
                                ORDER BY queued DESC,id DESC LIMIT 30""", (start,end)).fetchall()
        for row in rows:
            for name in totals:
                totals[name] += row[name]
            series[row["bucket"]].update({name: row[name] for name in ("operations","inputTokens","outputTokens")})
        data = {"period":period, "from":start, "until":end, "trackingSince":self.since, "bucketSeconds":width,
                "totals":totals, "series":series, "recent":[dict(row) for row in recent]}
        self.cached[period] = (key,data)
        return data
