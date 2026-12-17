use super::{Api, DENIED, INTERNAL, INVALID, LIMIT, Project, Provider, policy::*};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

pub fn init(path: &str, origin: &str, model: &str) -> rusqlite::Result<Connection> {
    let db = Connection::open(path)?;
    db.execute_batch("PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, settings TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS calls(project TEXT, op TEXT, task TEXT, model TEXT, at INTEGER DEFAULT (unixepoch()), tokens INTEGER, input INTEGER, output INTEGER, cost INTEGER, status TEXT DEFAULT 'pending', PRIMARY KEY(project,op));
 CREATE INDEX IF NOT EXISTS calls_window ON calls(project,at);
 CREATE TABLE IF NOT EXISTS events(project TEXT,id TEXT, at INTEGER DEFAULT (unixepoch()),visit TEXT, task TEXT, screen TEXT, target TEXT, author TEXT, kind TEXT, PRIMARY KEY(project,id));
 CREATE INDEX IF NOT EXISTS event_window ON events(project,at);
 CREATE INDEX IF NOT EXISTS event_task ON events(project,task);
 CREATE TABLE IF NOT EXISTS call_details(project TEXT, op TEXT, at INTEGER DEFAULT (unixepoch()), details TEXT, PRIMARY KEY(project,op));
 CREATE INDEX IF NOT EXISTS details_window ON call_details(project,at);
 CREATE TABLE IF NOT EXISTS trace(id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, task TEXT NOT NULL, at INTEGER DEFAULT (unixepoch()), model TEXT, tokens INTEGER DEFAULT 0, status TEXT NOT NULL, request TEXT NOT NULL, response TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS trace_window ON trace(project,at);
 DELETE FROM trace WHERE at<unixepoch('now','-30 days');
 DELETE FROM events WHERE at<unixepoch('now','-30 days');")?;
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

// Transcripts keep what the model saw, bounded: images become size markers,
// long strings are cut, and only the newest rows per project survive.
fn compact(value: &Value, out: &mut Value) {
    const CAP: usize = 2000;
    match value {
        Value::String(s) => {
            if s.starts_with("data:image") {
                *out = json!(format!("[image {} Б]", s.len()));
            } else if s.len() > CAP {
                *out = json!(format!("{}…[обрезано, {} символов]", &s[..CAP], s.len()));
            }
        }
        Value::Array(a) => {
            let list = out.as_array_mut().expect("shaped");
            for (item, slot) in a.iter().zip(list.iter_mut()) {
                compact(item, slot);
            }
        }
        Value::Object(o) => {
            let map = out.as_object_mut().expect("shaped");
            for (key, item) in o {
                if let Some(slot) = map.get_mut(key) {
                    compact(item, slot);
                }
            }
        }
        _ => {}
    }
}

/// One stored model exchange: what the model saw and what it answered.
pub struct Trace<'a> {
    pub project: &'a str,
    pub task: &'a str,
    pub model: &'a str,
    pub tokens: i64,
    pub status: &'a str,
    pub request: &'a Value,
    pub response: &'a Value,
}

pub fn record_trace(db: &Connection, t: &Trace) -> Api<()> {
    let mut shaped = (t.request.clone(), t.response.clone());
    compact(t.request, &mut shaped.0);
    compact(t.response, &mut shaped.1);
    db.execute(
        "INSERT INTO trace(project,task,model,tokens,status,request,response) VALUES(?,?,?,?,?,?,?)",
        params![
            t.project,
            t.task,
            t.model,
            t.tokens,
            t.status,
            shaped.0.to_string(),
            shaped.1.to_string()
        ],
    )
    .map_err(|_| INTERNAL)?;
    db.execute(
        "DELETE FROM trace WHERE project=? AND (at<unixepoch('now','-30 days') OR id NOT IN (SELECT id FROM trace WHERE project=? ORDER BY id DESC LIMIT 300))",
        params![t.project, t.project],
    )
    .map_err(|_| INTERNAL)?;
    Ok(())
}

pub fn trace_list(db: &Connection, project: &str) -> Api<Value> {
    let mut stmt = db
        .prepare("SELECT id,task,at,model,tokens,status FROM trace WHERE project=? ORDER BY id DESC LIMIT 200")
        .map_err(|_| INTERNAL)?;
    let rows = stmt
        .query_map([project], |r| {
            Ok(json!({
                "id":r.get::<_,i64>(0)?,"task":r.get::<_,String>(1)?,"at":r.get::<_,i64>(2)?,
                "model":r.get::<_,Option<String>>(3)?,"tokens":r.get::<_,Option<i64>>(4)?,"status":r.get::<_,String>(5)?
            }))
        })
        .map_err(|_| INTERNAL)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| INTERNAL)?;
    Ok(json!(rows))
}

pub fn trace_get(db: &Connection, project: &str, id: i64) -> Api<Value> {
    db.query_row(
        "SELECT request,response,at,model,tokens,status FROM trace WHERE project=? AND id=?",
        params![project, id],
        |r| {
            Ok(json!({
                "request":serde_json::from_str::<Value>(&r.get::<_,String>(0)?).unwrap_or_else(|_|json!({"error":"повреждено"})),
                "response":serde_json::from_str::<Value>(&r.get::<_,String>(1)?).unwrap_or_else(|_|json!({"error":"повреждено"})),
                "at":r.get::<_,i64>(2)?,"model":r.get::<_,Option<String>>(3)?,
                "tokens":r.get::<_,Option<i64>>(4)?,"status":r.get::<_,String>(5)?
            }))
        },
    )
    .map_err(|_| DENIED)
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
    call: Option<CallSummary>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct CallSummary {
    operation: String,
    status: u16,
    ms: u32,
    messages: u16,
    images: u16,
    tools: Vec<String>,
    requested: Vec<String>,
    completed: Option<String>,
}

fn valid_summary(call: &CallSummary) -> bool {
    slug(&call.operation)
        && call.completed.as_deref().is_none_or(slug)
        && (call.status == 0 || (100..600).contains(&call.status))
        && [&call.tools, &call.requested]
            .iter()
            .all(|names| names.len() <= 32 && names.iter().all(|n| slug(n)))
}

pub fn collect(db: &mut Connection, project: &str, batch: &[Event]) -> Api<()> {
    if batch.len() > 50 {
        return Err(INVALID);
    }
    let tx = db.transaction().map_err(|_| INTERNAL)?;
    tx.execute(
        "DELETE FROM events WHERE project=? AND at<unixepoch('now','-30 days')",
        [project],
    )
    .map_err(|_| INTERNAL)?;
    tx.execute(
        "DELETE FROM call_details WHERE project=? AND at<unixepoch('now','-30 days')",
        [project],
    )
    .map_err(|_| INTERNAL)?;
    for e in batch {
        if let Some(call) = &e.call {
            if e.kind != "inference"
                || e.author != "agent"
                || !slug(&e.task)
                || !valid_summary(call)
            {
                return Err(INVALID);
            }
            // Only enrich an existing call. Usage and prices always come from the gateway.
            tx.execute(
                "INSERT OR IGNORE INTO call_details(project,op,details)
                SELECT project,op,? FROM calls WHERE project=? AND op=? AND task=?",
                params![json!(call).to_string(), project, call.operation, e.task],
            )
            .map_err(|_| INTERNAL)?;
            continue;
        }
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
    let mut counts=db.prepare("SELECT author,kind,screen,target,count(*),count(distinct visit) FROM events WHERE project=? AND at>=unixepoch('now','-30 days') GROUP BY 1,2,3,4 ORDER BY 5 DESC LIMIT 500").map_err(|_|INTERNAL)?;
    let events=counts.query_map([id],|r|Ok(json!({"author":r.get::<_,String>(0)?,"kind":r.get::<_,String>(1)?,"screen":r.get::<_,String>(2)?,"target":r.get::<_,String>(3)?,"count":r.get::<_,i64>(4)?,"visits":r.get::<_,i64>(5)?}))).map_err(|_|INTERNAL)?.collect::<Result<Vec<_>,_>>().map_err(|_|INTERNAL)?;
    let mut stmt=db.prepare("SELECT model,date(at,'unixepoch'),sum(tokens),coalesce(sum(input),0),coalesce(sum(output),0),coalesce(sum(cost),0),count(distinct task),sum(status='pending') FROM calls WHERE project=? AND at>=unixepoch('now','start of month') GROUP BY 1,2 ORDER BY 2 DESC").map_err(|_|INTERNAL)?;
    let usage=stmt.query_map([id],|r|Ok(json!({"model":r.get::<_,String>(0)?,"day":r.get::<_,String>(1)?,"budget_used":r.get::<_,i64>(2)?,"input":r.get::<_,i64>(3)?,"output":r.get::<_,i64>(4)?,"micro_usd":r.get::<_,i64>(5)?,"tasks":r.get::<_,i64>(6)?,"pending":r.get::<_,i64>(7)?}))).map_err(|_|INTERNAL)?.collect::<Result<Vec<_>,_>>().map_err(|_|INTERNAL)?;
    Ok(json!({"events":events,"usage":usage,"trace":recent_calls(db,id)?}))
}

fn recent_calls(db: &Connection, project: &str) -> Api<Vec<Value>> {
    let mut stmt=db.prepare("SELECT d.details,c.task,c.model,c.at,c.input,c.output,c.cost,
        (SELECT kind FROM events e WHERE e.project=c.project AND e.task=c.task
          AND e.author='widget' AND e.kind!='start' ORDER BY e.rowid DESC LIMIT 1),
        (SELECT count(*) FROM events e WHERE e.project=c.project AND e.task=c.task AND e.author='agent')
        FROM call_details d JOIN calls c ON c.project=d.project AND c.op=d.op
        WHERE d.project=? AND d.at>=unixepoch('now','-30 days') ORDER BY d.at DESC,d.rowid DESC LIMIT 100").map_err(|_|INTERNAL)?;
    stmt.query_map([project], |row| {
        let details: String = row.get(0)?;
        let mut item: Value =
            serde_json::from_str(&details).map_err(|_| rusqlite::Error::InvalidQuery)?;
        item["task"] = json!(row.get::<_, String>(1)?);
        item["model"] = json!(row.get::<_, String>(2)?);
        item["at"] = json!(row.get::<_, i64>(3)?);
        item["input"] = json!(row.get::<_, Option<i64>>(4)?);
        item["output"] = json!(row.get::<_, Option<i64>>(5)?);
        item["cost"] = json!(row.get::<_, Option<i64>>(6)?);
        item["outcome"] = json!(row.get::<_, Option<String>>(7)?);
        item["actions"] = json!(row.get::<_, i64>(8)?);
        Ok(item)
    })
    .map_err(|_| INTERNAL)?
    .collect::<Result<Vec<_>, _>>()
    .map_err(|_| INTERNAL)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_recent_clicks_once_per_event_and_project() {
        let mut db = init(":memory:", "https://example.org", "test").unwrap();
        let batch: Vec<Event> = serde_json::from_value(json!([
            {"id":"a","visit":"v","task":"none","screen":"form","target":"save","author":"human","kind":"click"},
            {"id":"b","visit":"v","task":"t","screen":"form","target":"save","author":"agent","kind":"click"}
        ])).unwrap();
        for project in ["demo", "demo", "other"] {
            collect(&mut db, project, &batch).unwrap()
        }
        let report_rows = |id| {
            report(&db, id).unwrap()["events"]
                .as_array()
                .unwrap()
                .clone()
        };
        let events = report_rows("demo");
        assert_eq!(events.len(), 2);
        assert!(events.iter().all(|e| e["count"] == 1));
        db.execute(
            "UPDATE events SET at=unixepoch('now','-31 days') WHERE project='demo'",
            [],
        )
        .unwrap();
        assert!(report_rows("demo").is_empty());
        assert_eq!(report_rows("other").len(), 2);
    }

    #[test]
    fn concurrent_tasks_share_remaining_budget_and_settlement_is_final() {
        let mut db = init(":memory:", "https://example.org", "test").unwrap();
        let mut p = load(&db, "demo").unwrap();
        p.monthly = 100;
        p.per_task = 80;
        let provider = Provider {
            input_types: vec![],
            agent_output: None,
            context: 0,
            model: "test".into(),
            url: String::new(),
            key_env: String::new(),
            input: 1000,
            output: 3000,
        };
        let first = Bill {
            project: "demo",
            task: "first",
            op: "a",
            provider: &provider,
        };
        let second = Bill {
            task: "second",
            op: "b",
            ..first
        };
        reserve_call(&mut db, &first, &p, 75).unwrap();
        assert!(reserve_call(&mut db, &first, &p, 1).is_err());
        assert_eq!(reserve_call(&mut db, &second, &p, 26), Err(LIMIT));
        settle(&db, &first, 18, 2, true).unwrap();
        settle(&db, &first, 19, 3, true).unwrap();
        reserve_call(&mut db, &second, &p, 80).unwrap();
        let usage = &report(&db, "demo").unwrap()["usage"][0];
        assert_eq!(usage["budget_used"], 100);
        assert_eq!(usage["pending"], 1);
        assert_eq!(usage["micro_usd"], 24);
    }
}
