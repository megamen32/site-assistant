use super::{Api, DENIED, INTERNAL, INVALID, LIMIT, Project, Provider, policy::*};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{PgPool, Row, postgres::PgPoolOptions};
use std::time::Duration;

pub async fn connect(url: &str) -> Result<PgPool, sqlx::Error> {
    let db = PgPoolOptions::new()
        .max_connections(8)
        .acquire_timeout(Duration::from_secs(5))
        .connect(url)
        .await?;
    let mut tx = db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(820556112)")
        .execute(&mut *tx)
        .await?;
    sqlx::raw_sql(include_str!("../migrations/0001_site_assistant.sql"))
        .execute(&mut *tx)
        .await?;
    sqlx::raw_sql(include_str!("../migrations/0002_agents.sql"))
        .execute(&mut *tx)
        .await?;
    sqlx::raw_sql(include_str!("../migrations/0003_traffic.sql"))
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(db)
}

pub async fn init(db: &PgPool, origin: &str, model: &str) -> Result<(), sqlx::Error> {
    let now = epoch();
    let mut tx = db.begin().await?;
    sqlx::query("DELETE FROM trace WHERE at<$1")
        .bind(now - RETENTION)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM events WHERE at<$1")
        .bind(now - RETENTION)
        .execute(&mut *tx)
        .await?;
    let demo = json!({"origin":origin,"name":"Помощник","model":model,"enabled":true,"analytics":true,"steps":12,"monthly":1000000,"per_task":24000,"instructions":"","confirm":true});
    sqlx::query("INSERT INTO projects VALUES('demo',$1) ON CONFLICT (id) DO NOTHING")
        .bind(demo.to_string())
        .execute(&mut *tx)
        .await?;
    tx.commit().await
}

pub const RETENTION: i64 = 30 * 86400;
pub fn epoch() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |time| time.as_secs() as i64)
}

fn project(raw: &str) -> Api<Project> {
    serde_json::from_str(raw).map_err(|_| INTERNAL)
}

pub async fn load(db: &PgPool, id: &str) -> Api<Project> {
    let raw: String = sqlx::query_scalar("SELECT settings FROM projects WHERE id=$1")
        .bind(id)
        .fetch_optional(db)
        .await
        .map_err(|_| INTERNAL)?
        .ok_or(DENIED)?;
    project(&raw)
}

pub async fn list(db: &PgPool) -> Api<Value> {
    let rows: Vec<(String, String)> =
        sqlx::query_as("SELECT id,settings FROM projects ORDER BY id")
            .fetch_all(db)
            .await
            .map_err(|_| INTERNAL)?;
    let mut out = json!({});
    for (id, raw) in rows {
        out[&id] = json!(project(&raw)?);
    }
    Ok(out)
}

pub async fn save_project(db: &PgPool, id: &str, p: &Project) -> Api<()> {
    sqlx::query("INSERT INTO projects VALUES($1,$2) ON CONFLICT (id) DO UPDATE SET settings=EXCLUDED.settings")
        .bind(id).bind(json!(p).to_string()).execute(db).await.map_err(|_| INTERNAL)?;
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
                *out = json!(format!(
                    "{}…[обрезано, {} символов]",
                    &s[..s.floor_char_boundary(CAP)],
                    s.len()
                ));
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

pub struct Bill<'a> {
    pub project: &'a str,
    pub task: &'a str,
    pub op: &'a str,
    pub provider: &'a Provider,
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

pub async fn record_trace(db: &PgPool, t: &Trace<'_>) -> Api<()> {
    let mut shaped = (t.request.clone(), t.response.clone());
    compact(t.request, &mut shaped.0);
    compact(t.response, &mut shaped.1);
    let mut tx = db.begin().await.map_err(|_| INTERNAL)?;
    sqlx::query("INSERT INTO trace(project,task,model,tokens,status,request,response) VALUES($1,$2,$3,$4,$5,$6,$7)")
        .bind(t.project).bind(t.task).bind(t.model).bind(t.tokens).bind(t.status)
        .bind(shaped.0.to_string()).bind(shaped.1.to_string()).execute(&mut *tx).await.map_err(|_| INTERNAL)?;
    sqlx::query("DELETE FROM trace WHERE project=$1 AND (at<$2 OR id NOT IN (SELECT id FROM trace WHERE project=$1 ORDER BY id DESC LIMIT 300))")
        .bind(t.project).bind(epoch()-RETENTION).execute(&mut *tx).await.map_err(|_| INTERNAL)?;
    tx.commit().await.map_err(|_| INTERNAL)
}

pub async fn trace_list(db: &PgPool, project: &str) -> Api<Value> {
    let rows = sqlx::query("SELECT id,task,at,model,tokens,status FROM trace WHERE project=$1 ORDER BY id DESC LIMIT 200")
        .bind(project).fetch_all(db).await.map_err(|_| INTERNAL)?;
    Ok(json!(rows.into_iter().map(|r| json!({"id":r.get::<i64,_>(0),"task":r.get::<String,_>(1),
        "at":r.get::<i64,_>(2),"model":r.get::<Option<String>,_>(3),"tokens":r.get::<Option<i64>,_>(4),
        "status":r.get::<String,_>(5)})).collect::<Vec<_>>()))
}

pub async fn trace_get(db: &PgPool, project: &str, id: i64) -> Api<Value> {
    let r = sqlx::query(
        "SELECT request,response,at,model,tokens,status FROM trace WHERE project=$1 AND id=$2",
    )
    .bind(project)
    .bind(id)
    .fetch_optional(db)
    .await
    .map_err(|_| INTERNAL)?
    .ok_or(DENIED)?;
    let decode = |key| {
        serde_json::from_str::<Value>(&r.get::<String, _>(key))
            .unwrap_or_else(|_| json!({"error":"повреждено"}))
    };
    Ok(
        json!({"request":decode(0),"response":decode(1),"at":r.get::<i64,_>(2),
        "model":r.get::<Option<String>,_>(3),"tokens":r.get::<Option<i64>,_>(4),"status":r.get::<String,_>(5)}),
    )
}

pub async fn reserve_call(db: &PgPool, b: &Bill<'_>, p: &Project, reserve: i64) -> Api<()> {
    let mut tx = db.begin().await.map_err(|_| INTERNAL)?;
    // Serialize the budget check per project, including across replicas.
    sqlx::query("SELECT id FROM projects WHERE id=$1 FOR UPDATE")
        .bind(b.project)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|_| INTERNAL)?
        .ok_or(DENIED)?;
    let (used,task,count):(i64,i64,i64) = sqlx::query_as(
        "SELECT coalesce(sum(tokens),0)::bigint,coalesce(sum(tokens) FILTER(WHERE task=$2),0)::bigint,count(*) FILTER(WHERE task=$2)
         FROM calls WHERE project=$1 AND at>=extract(epoch from date_trunc('month', statement_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')::bigint")
        .bind(b.project).bind(b.task).fetch_one(&mut *tx).await.map_err(|_| INTERNAL)?;
    if !fits(used, task, reserve, p.monthly, p.per_task) || count >= p.steps as i64 {
        return Err(LIMIT);
    }
    let n=sqlx::query("INSERT INTO calls(project,op,task,model,tokens) VALUES($1,$2,$3,$4,$5) ON CONFLICT (project,op) DO NOTHING")
        .bind(b.project).bind(b.op).bind(b.task).bind(&b.provider.model).bind(reserve)
        .execute(&mut *tx).await.map_err(|_| INTERNAL)?.rows_affected();
    if n != 1 {
        return Err((axum::http::StatusCode::CONFLICT, "Повтор операции отклонён"));
    }
    tx.commit().await.map_err(|_| INTERNAL)
}

pub async fn settle(db: &PgPool, b: &Bill<'_>, input: i64, output: i64, ok: bool) -> Api<()> {
    let cost = charge(input, output, b.provider.input, b.provider.output);
    sqlx::query("UPDATE calls SET tokens=$1,input=$2,output=$3,cost=$4,status=$5 WHERE project=$6 AND op=$7 AND status='pending'")
        .bind(input.saturating_add(output)).bind(input).bind(output).bind(cost)
        .bind(if ok {"ok"} else {"invalid"}).bind(b.project).bind(b.op).execute(db).await.map_err(|_| INTERNAL)?;
    Ok(())
}

pub async fn collect(db: &PgPool, project: &str, batch: &[Event]) -> Api<()> {
    if batch.len() > 50 {
        return Err(INVALID);
    }
    let mut tx = db.begin().await.map_err(|_| INTERNAL)?;
    let cutoff = epoch() - RETENTION;
    sqlx::query("DELETE FROM events WHERE project=$1 AND at<$2")
        .bind(project)
        .bind(cutoff)
        .execute(&mut *tx)
        .await
        .map_err(|_| INTERNAL)?;
    sqlx::query("DELETE FROM call_details WHERE project=$1 AND at<$2")
        .bind(project)
        .bind(cutoff)
        .execute(&mut *tx)
        .await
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
            sqlx::query("INSERT INTO call_details(project,op,details) SELECT project,op,$1 FROM calls WHERE project=$2 AND op=$3 AND task=$4 ON CONFLICT(project,op) DO NOTHING")
                .bind(json!(call).to_string()).bind(project).bind(&call.operation).bind(&e.task)
                .execute(&mut *tx).await.map_err(|_| INTERNAL)?;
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
                    | "feedback"
                    | "purpose"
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
        sqlx::query("INSERT INTO events(project,id,visit,task,screen,target,author,kind) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(project,id) DO NOTHING")
            .bind(project).bind(&e.id).bind(&e.visit).bind(&e.task).bind(&e.screen).bind(&e.target).bind(&e.author).bind(&e.kind)
            .execute(&mut *tx).await.map_err(|_| INTERNAL)?;
    }
    tx.commit().await.map_err(|_| INTERNAL)
}

pub async fn report(db: &PgPool, id: &str) -> Api<Value> {
    let intents = sqlx::query("SELECT (array_agg(screen ORDER BY seq) FILTER(WHERE kind='start'))[1],
        (array_agg(target ORDER BY seq) FILTER(WHERE kind='start'))[1],
        (array_agg(target ORDER BY seq DESC) FILTER(WHERE kind='purpose'))[1],
        (array_agg(target ORDER BY seq DESC) FILTER(WHERE kind='feedback'))[1],
        (array_agg(kind ORDER BY seq DESC) FILTER(WHERE kind IN ('verified','failed','answer','unknown','stop','paused')))[1],max(at)
        FROM events WHERE project=$1 AND at>=$2 AND author='widget' AND task!='none'
        GROUP BY visit,task HAVING bool_or(kind='start') ORDER BY max(seq) DESC LIMIT 100")
        .bind(id).bind(epoch()-RETENTION).fetch_all(db).await.map_err(|_| INTERNAL)?
        .into_iter().map(|r|json!({"screen":r.get::<String,_>(0),"mode":r.get::<String,_>(1),"purpose":r.get::<Option<String>,_>(2),"feedback":r.get::<Option<String>,_>(3),"result":r.get::<Option<String>,_>(4),"at":r.get::<i64,_>(5)})).collect::<Vec<_>>();
    let events=sqlx::query("SELECT author,kind,screen,target,count(*),count(distinct visit) FROM events WHERE project=$1 AND at>=$2 GROUP BY 1,2,3,4 ORDER BY 5 DESC LIMIT 500")
        .bind(id).bind(epoch()-RETENTION).fetch_all(db).await.map_err(|_| INTERNAL)?
        .into_iter().map(|r|json!({"author":r.get::<String,_>(0),"kind":r.get::<String,_>(1),"screen":r.get::<String,_>(2),
            "target":r.get::<String,_>(3),"count":r.get::<i64,_>(4),"visits":r.get::<i64,_>(5)})).collect::<Vec<_>>();
    let usage=sqlx::query("SELECT model,to_char(to_timestamp(at) AT TIME ZONE 'UTC','YYYY-MM-DD'),sum(tokens)::bigint,
        coalesce(sum(input),0)::bigint,coalesce(sum(output),0)::bigint,coalesce(sum(cost),0)::bigint,count(distinct task),
        count(*) FILTER (WHERE status='pending') FROM calls WHERE project=$1
        AND at>=extract(epoch from date_trunc('month',statement_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')::bigint
        GROUP BY 1,2 ORDER BY 2 DESC")
        .bind(id).fetch_all(db).await.map_err(|_| INTERNAL)?
        .into_iter().map(|r|json!({"model":r.get::<String,_>(0),"day":r.get::<String,_>(1),"budget_used":r.get::<i64,_>(2),
            "input":r.get::<i64,_>(3),"output":r.get::<i64,_>(4),"micro_usd":r.get::<i64,_>(5),"tasks":r.get::<i64,_>(6),"pending":r.get::<i64,_>(7)})).collect::<Vec<_>>();
    Ok(json!({"intents":intents,"events":events,"usage":usage,"trace":recent_calls(db,id).await?}))
}

async fn recent_calls(db: &PgPool, project: &str) -> Api<Vec<Value>> {
    sqlx::query("SELECT d.details,c.task,c.model,c.at,c.input,c.output,c.cost,
        (SELECT kind FROM events e WHERE e.project=c.project AND e.task=c.task
          AND e.author='widget' AND e.kind NOT IN ('start','purpose','feedback') ORDER BY e.seq DESC LIMIT 1),
        (SELECT count(*) FROM events e WHERE e.project=c.project AND e.task=c.task AND e.author='agent')
        FROM call_details d JOIN calls c ON c.project=d.project AND c.op=d.op
        WHERE d.project=$1 AND d.at>=$2 ORDER BY d.at DESC,d.seq DESC LIMIT 100")
        .bind(project).bind(epoch()-RETENTION).fetch_all(db).await.map_err(|_| INTERNAL)?
        .into_iter().map(|r| {
            let mut item:Value=serde_json::from_str(&r.get::<String,_>(0)).map_err(|_|INTERNAL)?;
            for (name,value) in [("task",json!(r.get::<String,_>(1))),("model",json!(r.get::<String,_>(2))),
                ("at",json!(r.get::<i64,_>(3))),("input",json!(r.get::<Option<i64>,_>(4))),
                ("output",json!(r.get::<Option<i64>,_>(5))),("cost",json!(r.get::<Option<i64>,_>(6))),
                ("outcome",json!(r.get::<Option<String>,_>(7))),("actions",json!(r.get::<i64,_>(8)))] { item[name]=value; }
            Ok(item)
        }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    #[ignore = "requires a disposable PostgreSQL database"]
    async fn postgres_contract() {
        let url = std::env::var("SITE_ASSISTANT_POSTGRES_TEST_URL").unwrap();
        let db = connect(&url).await.unwrap();
        init(&db, "https://example.test", "qa").await.unwrap();
        let mut p = load(&db, "demo").await.unwrap();
        p.monthly = 100;
        p.per_task = 100;
        p.steps = 3;
        save_project(&db, "demo", &p).await.unwrap();
        let provider = Provider {
            input_types: vec![],
            agent_output: None,
            context: 0,
            model: "qa".into(),
            url: String::new(),
            key_env: String::new(),
            input: 1000,
            output: 3000,
        };
        let a = Bill {
            project: "demo",
            task: "a",
            op: "one",
            provider: &provider,
        };
        let b = Bill {
            project: "demo",
            task: "b",
            op: "two",
            provider: &provider,
        };
        let (ar, br) = tokio::join!(reserve_call(&db, &a, &p, 75), reserve_call(&db, &b, &p, 75));
        assert!(ar.is_ok() ^ br.is_ok());
        let (winner, loser) = if ar.is_ok() { (&a, &b) } else { (&b, &a) };
        let before = report(&db, "demo").await.unwrap();
        assert_eq!(before["usage"][0]["budget_used"], 75);
        assert_eq!(before["usage"][0]["pending"], 1);
        settle(&db, winner, 18, 2, true).await.unwrap();
        settle(&db, winner, 1, 1, true).await.unwrap();
        assert_eq!(
            reserve_call(&db, winner, &p, 1).await.unwrap_err().0,
            axum::http::StatusCode::CONFLICT
        );
        reserve_call(&db, loser, &p, 80).await.unwrap();
        let after = report(&db, "demo").await.unwrap();
        assert_eq!(after["usage"][0]["budget_used"], 100);
        assert_eq!(after["usage"][0]["micro_usd"], 24);
        let batch:Vec<Event>=serde_json::from_value(json!([{"id":"a","visit":"v","task":"t","screen":"form","target":"save","author":"human","kind":"click"}])).unwrap();
        collect(&db, "demo", &batch).await.unwrap();
        collect(&db, "demo", &batch).await.unwrap();
        assert_eq!(report(&db, "demo").await.unwrap()["events"][0]["count"], 1);
        assert!(
            report(&db, "other").await.unwrap()["events"]
                .as_array()
                .unwrap()
                .is_empty()
        );
        let trace = Trace {
            project: "demo",
            task: "t",
            model: "qa",
            tokens: 1,
            status: "ok",
            request: &json!({"note":format!("x{}","я".repeat(1500))}),
            response: &json!({"ok":true}),
        };
        record_trace(&db, &trace).await.unwrap();
        let rows = trace_list(&db, "demo").await.unwrap();
        let id = rows[0]["id"].as_i64().unwrap();
        assert_eq!(
            trace_get(&db, "demo", id).await.unwrap()["response"]["ok"],
            true
        );
        assert_eq!(trace_get(&db, "other", id).await.unwrap_err(), DENIED);
    }
}
