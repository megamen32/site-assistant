//! Opt-in experiment: only synthetic data and a new site on a disposable Umami instance.
use super::*;
use crate::store::{Event, collect, init};
use anyhow::{Context, Result};
use rusqlite::Connection;
use std::collections::{BTreeMap, BTreeSet};
use std::time::{SystemTime, UNIX_EPOCH};

fn ledger() -> Result<Connection> {
    let mut db = init(":memory:", "https://qa.invalid", "test")?;
    let rows = [
        ("a", "one", "widget", "start"),
        ("a", "one", "human", "click"),
        ("a", "one", "human", "click"),
        ("a", "one", "agent", "click"),
        ("a", "one", "widget", "verified"),
        ("a", "two", "widget", "start"),
        ("a", "two", "widget", "verified"),
        ("b", "three", "widget", "start"),
        ("b", "three", "widget", "failed"),
    ];
    let batch = rows
        .iter()
        .enumerate()
        .map(|(i, (visit, task, author, kind))| {
            serde_json::from_value(json!({
                "id":i.to_string(), "visit":visit, "task":task, "author":author, "kind":kind,
                "screen":"editor", "target":"private_marker"
            }))
        })
        .collect::<serde_json::Result<Vec<Event>>>()?;
    for project in ["demo", "demo", "other"] {
        collect(&mut db, project, &batch).unwrap();
    }
    let counts = db.query_row(
        "SELECT count(*),count(distinct visit),count(distinct task) FROM events WHERE project='demo'",
        [], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?)),
    )?;
    assert_eq!(counts, (9, 2, 3));
    Ok(db)
}

async fn read_report(request: reqwest::RequestBuilder) -> Result<Value> {
    Ok(request
        .bearer_auth(env::var("UMAMI_QA_TOKEN")?)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?)
}

fn payloads(db: &Connection, site: &str) -> Result<Vec<Value>> {
    let mut query =
        db.prepare("SELECT visit,author,kind FROM events WHERE project='demo' ORDER BY rowid")?;
    let events = query.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
        ))
    })?;
    events
        .map(|row| {
            let (visit, actor, kind) = row?;
            let name = match kind.as_str() {
                "click" => "sa_interaction",
                "start" => "sa_task_started",
                "verified" => "sa_goal",
                "failed" => "sa_task_ended",
                _ => anyhow::bail!("unexpected fixture event"),
            };
            Ok(json!({"type":"event", "payload":{
                "website":site, "hostname":"qa.invalid", "url":"/scenario/edit", "id":visit,
                "name":name, "data":{"v":1,"actor":actor,"kind":kind,"screen":"editor"}
            }}))
        })
        .collect()
}

#[tokio::test]
#[ignore = "creates a new site on a disposable Umami 3.5.1 QA server"]
async fn umami_round_trip() -> Result<()> {
    let db = ledger()?;
    let http = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .build()?;
    let api = format!("{}/api", env::var("UMAMI_QA_URL")?);
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis();
    let site = read_report(
        http.post(format!("{api}/websites"))
            .json(&json!({"name":format!("Site Assistant QA {now}"), "domain":"qa.invalid"})),
    )
    .await?;
    let id = site["id"].as_str().context("missing website id")?;
    let report = |path: &str| {
        http.get(format!("{api}/websites/{id}/{path}"))
            .query(&[("startAt", now - 60_000), ("endAt", now + 600_000)])
    };
    let mut visits = BTreeSet::new();
    let excluded: Value = http
        .post(format!("{api}/send"))
        .header("user-agent", "SiteAssistantQA/1.0")
        .json(&json!({"type":"event","payload":{"website":id,"url":"/qa","name":"excluded"}}))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    assert_eq!(excluded, json!({"beep":"boop"}));
    for event in payloads(&db, id)? {
        assert!(!event.to_string().contains("private_marker"));
        let receipt: Value = http
            .post(format!("{api}/send"))
            .header(
                "user-agent",
                "Mozilla/5.0 (compatible; Site Assistant QA/1.0)",
            )
            .json(&event)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        visits.insert(
            receipt["visitId"]
                .as_str()
                .context("missing visit receipt")?
                .to_owned(),
        );
    }
    assert_eq!(visits.len(), 2);
    let events = read_report(report("events")).await?;
    let rows = events["data"].as_array().context("missing events")?;
    assert_eq!(rows.len(), 9);
    assert!(!events.to_string().contains("private_marker"));
    let actors = read_report(
        report("event-data/values")
            .query(&[("eventName", "sa_interaction"), ("propertyName", "actor")]),
    )
    .await?;
    let clicks = actors
        .as_array()
        .context("missing actors")?
        .iter()
        .map(|r| (r["value"].as_str().unwrap(), r["total"].as_u64().unwrap()))
        .collect::<BTreeMap<_, _>>();
    assert_eq!(clicks, BTreeMap::from([("agent", 1), ("human", 2)]));
    let steps =
        json!([{"type":"event","value":"sa_task_started"},{"type":"event","value":"sa_goal"}]);
    let funnel = read_report(
        report("funnels/stats").query(&[("window", "60"), ("steps", &steps.to_string())]),
    )
    .await?;
    assert_eq!(funnel[0]["visitors"], 2);
    assert_eq!(funnel[1]["visitors"], 1);
    println!(
        "3 local tasks, {} stored events, {clicks:?}, funnel: {funnel}",
        rows.len()
    );
    Ok(())
}
