use super::{Api, DENIED, INTERNAL, INVALID, LIMIT, Project, Provider, policy::*};
use rusqlite::{Connection, params};
use serde::Deserialize;
use serde_json::{Value, json};

pub fn init(path: &str, origin: &str, model: &str) -> rusqlite::Result<Connection> {
    let db = Connection::open(path)?;
    db.execute_batch("PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, settings TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS calls(project TEXT, op TEXT, task TEXT, model TEXT, at INTEGER DEFAULT (unixepoch()), tokens INTEGER, input INTEGER, output INTEGER, cost INTEGER, status TEXT DEFAULT 'pending', PRIMARY KEY(project,op));
 CREATE INDEX IF NOT EXISTS calls_window ON calls(project,at);
 CREATE TABLE IF NOT EXISTS events(project TEXT,id TEXT, at INTEGER DEFAULT (unixepoch()),visit TEXT, task TEXT, screen TEXT, target TEXT, author TEXT, kind TEXT, PRIMARY KEY(project,id));
 CREATE INDEX IF NOT EXISTS event_window ON events(project,at);
 DELETE FROM events WHERE at<unixepoch('-30 days');")?;
    let demo = json!({"origin":origin,"name":"Помощник","model":model,"enabled":true,"analytics":true,"steps":12,"monthly":1000000,"per_task":24000,"instructions":"","confirm":true});
    db.execute(
        "INSERT OR IGNORE INTO projects VALUES('demo',?1)",
        [demo.to_string()],
    )?;
    Ok(db)
}
pub fn load(db: &Connection, id: &str) -> Api<Project> {
    let raw: String = db
        .query_row("SELECT settings FROM projects WHERE id=?", [id], |r| {
            r.get(0)
        })
        .map_err(|_| DENIED)?;
    serde_json::from_str(&raw).map_err(|_| INTERNAL)
}
pub fn list(db: &Connection) -> Api<Value> {
    let mut out = json!({});
    let mut s = db
        .prepare("SELECT id FROM projects ORDER BY id")
        .map_err(|_| INTERNAL)?;
    let rows = s
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|_| INTERNAL)?;
    for row in rows {
        let id = row.map_err(|_| INTERNAL)?;
        out[&id] = json!(load(db, &id)?);
    }
    Ok(out)
}
pub fn save_project(db: &Connection, id: &str, p: &Project) -> Api<()> {
    db.execute(
        "INSERT OR REPLACE INTO projects VALUES(?,?)",
        params![id, json!(p).to_string()],
    )
    .map_err(|_| INTERNAL)?;
    Ok(())
}

pub struct Bill<'a> {
    pub project: &'a str,
    pub task: &'a str,
    pub op: &'a str,
    pub provider: &'a Provider,
}
pub fn reserve_call(db: &mut Connection, b: &Bill, p: &Project, reserve: i64) -> Api<()> {
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|_| INTERNAL)?;
    let (used,task,count):(i64,i64,usize)=tx.query_row("SELECT coalesce(sum(tokens),0),coalesce(sum(tokens) FILTER(WHERE task=?2),0),count(*) FILTER(WHERE task=?2) FROM calls WHERE project=?1 AND at>=unixepoch('now','start of month')",params![b.project,b.task],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(|_|INTERNAL)?;
    if !fits(used, task, reserve, p.monthly, p.per_task) || count >= p.steps {
        return Err(LIMIT);
    }
    let n = tx
        .execute(
            "INSERT OR IGNORE INTO calls(project,op,task,model,tokens) VALUES(?,?,?,?,?)",
            params![b.project, b.op, b.task, b.provider.model, reserve],
        )
        .map_err(|_| INTERNAL)?;
    if n != 1 {
        return Err((axum::http::StatusCode::CONFLICT, "Повтор операции отклонён"));
    }
    tx.commit().map_err(|_| INTERNAL)
}
pub fn settle(db: &Connection, b: &Bill, input: i64, output: i64, ok: bool) -> Api<()> {
    let cost = charge(input, output, b.provider.input, b.provider.output);
    db.execute("UPDATE calls SET tokens=?,input=?,output=?,cost=?,status=? WHERE project=? AND op=? AND status='pending'",params![input.saturating_add(output),input,output,cost,if ok{"ok"}else{"invalid"},b.project,b.op]).map_err(|_|INTERNAL)?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Event {
    id: String,
    visit: String,
    task: String,
    screen: String,
    target: String,
    author: String,
    kind: String,
}
pub fn collect(db: &mut Connection, project: &str, batch: &[Event]) -> Api<()> {
    if batch.len() > 50 {
        return Err(INVALID);
    }
    let tx = db.transaction().map_err(|_| INTERNAL)?;
    for e in batch {
        if ![&e.id, &e.visit, &e.task, &e.screen, &e.target]
            .iter()
            .all(|s| slug(s))
            || !matches!(
                e.kind.as_str(),
                "click"
                    | "change"
                    | "start"
                    | "verified"
                    | "stop"
                    | "paused"
                    | "failed"
                    | "answer"
                    | "unknown"
            )
            || !matches!(e.author.as_str(), "human" | "agent" | "unknown" | "widget")
        {
            return Err(INVALID);
        }
        tx.execute("INSERT OR IGNORE INTO events(project,id,visit,task,screen,target,author,kind) VALUES(?,?,?,?,?,?,?,?)",params![project,e.id,e.visit,e.task,e.screen,e.target,e.author,e.kind]).map_err(|_|INTERNAL)?;
    }
    tx.commit().map_err(|_| INTERNAL)
}
pub fn report(db: &Connection, id: &str) -> Api<Value> {
    let mut counts=db.prepare("SELECT author,kind,screen,target,count(*),count(distinct visit) FROM events WHERE project=? AND at>=unixepoch('-30 days') GROUP BY 1,2,3,4 ORDER BY 5 DESC LIMIT 500").map_err(|_|INTERNAL)?;
    let events=counts.query_map([id],|r|Ok(json!({"author":r.get::<_,String>(0)?,"kind":r.get::<_,String>(1)?,"screen":r.get::<_,String>(2)?,"target":r.get::<_,String>(3)?,"count":r.get::<_,i64>(4)?,"visits":r.get::<_,i64>(5)?}))).map_err(|_|INTERNAL)?.collect::<Result<Vec<_>,_>>().map_err(|_|INTERNAL)?;
    let mut stmt=db.prepare("SELECT model,date(at,'unixepoch'),sum(tokens),coalesce(sum(input),0),coalesce(sum(output),0),coalesce(sum(cost),0),count(distinct task),sum(status='pending') FROM calls WHERE project=? AND at>=unixepoch('now','start of month') GROUP BY 1,2 ORDER BY 2 DESC").map_err(|_|INTERNAL)?;
    let usage=stmt.query_map([id],|r|Ok(json!({"model":r.get::<_,String>(0)?,"day":r.get::<_,String>(1)?,"budget_used":r.get::<_,i64>(2)?,"input":r.get::<_,i64>(3)?,"output":r.get::<_,i64>(4)?,"micro_usd":r.get::<_,i64>(5)?,"tasks":r.get::<_,i64>(6)?,"pending":r.get::<_,i64>(7)?}))).map_err(|_|INTERNAL)?.collect::<Result<Vec<_>,_>>().map_err(|_|INTERNAL)?;
    Ok(json!({"events":events,"usage":usage}))
}
