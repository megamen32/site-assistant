//! Opt-in wire experiment. Only a loopback model and the isolated Chrome fixture.
use super::*;
use crate::store::{Bill, init, load, report, reserve_call, settle};
use rusqlite::Connection;

fn first(path: &str, question: &Ask) -> Value {
    let task = json!({"request":question.goal,"controls":question.nodes}).to_string();
    let prompt = "Call set_checked once with the numeric id and boolean value. After the tool result reply OK without more tools. /no_think";
    let spec = json!({"name":"set_checked","description":"Set checkbox","parameters":SetChecked.input_schema()});
    let user = json!({"role":"user","content":task});
    match path {
        "chat/completions" => {
            json!({"max_tokens":768,"messages":[{"role":"system","content":prompt},user],"tools":[{"type":"function","function":spec}]})
        }
        "messages" => {
            json!({"max_tokens":768,"system":prompt,"messages":[user],"tools":[{"name":spec["name"],"description":spec["description"],"input_schema":spec["parameters"]}]})
        }
        "responses" => {
            json!({"max_output_tokens":768,"instructions":prompt,"input":[user],"tools":[{"type":"function","name":spec["name"],"description":spec["description"],"parameters":spec["parameters"]}]})
        }
        _ => unreachable!(),
    }
}

fn calls<'a>(path: &str, reply: &'a Value) -> Vec<&'a Value> {
    let (items, kind) = match path {
        "chat/completions" => (&reply["choices"][0]["message"]["tool_calls"], "function"),
        "messages" => (&reply["content"], "tool_use"),
        "responses" => (&reply["output"], "function_call"),
        _ => unreachable!(),
    };
    items
        .as_array()
        .into_iter()
        .flatten()
        .filter(|v| v["type"] == kind)
        .collect()
}

fn arguments(path: &str, call: &Value) -> anyhow::Result<Value> {
    let f = if path == "chat/completions" {
        &call["function"]
    } else {
        call
    };
    anyhow::ensure!(f["name"] == "set_checked");
    if path == "messages" {
        return Ok(f["input"].clone());
    }
    Ok(serde_json::from_str(f["arguments"].as_str().ok_or_else(
        || anyhow::anyhow!("missing function arguments"),
    )?)?)
}

fn continuation(path: &str, mut body: Value, reply: &Value, call: &Value, effect: Value) -> Value {
    let id = &call[if path == "responses" { "call_id" } else { "id" }];
    assert!(id.as_str().is_some_and(|s| !s.is_empty()));
    let result = effect.to_string();
    match path {
        "chat/completions" => {
            body["max_tokens"] = json!(256);
            body["messages"].as_array_mut().unwrap().extend([
                reply["choices"][0]["message"].clone(),
                json!({"role":"tool","tool_call_id":id,"content":result}),
            ]);
        }
        "messages" => {
            body["max_tokens"] = json!(256);
            body["messages"].as_array_mut().unwrap().extend([json!({"role":"assistant","content":reply["content"]}),json!({"role":"user","content":[{"type":"tool_result","tool_use_id":id,"content":result}]})]);
        }
        "responses" => {
            body["max_output_tokens"] = json!(256);
            let input = body["input"].as_array_mut().unwrap();
            input.extend(reply["output"].as_array().unwrap().iter().cloned());
            input.push(json!({"type":"function_call_output","call_id":id,"output":result}));
        }
        _ => unreachable!(),
    }
    body
}

async fn invoke(db: &mut Connection, bill: &Bill<'_>, mut body: Value) -> anyhow::Result<Value> {
    let p = load(db, bill.project).unwrap();
    reserve_call(db, bill, &p, 4096).unwrap();
    body["model"] = json!(bill.provider.model);
    body["stream"] = json!(false);
    body["temperature"] = json!(0);
    let response = reqwest::Client::new()
        .post(&bill.provider.url)
        .header("anthropic-version", "2023-06-01")
        .timeout(Duration::from_secs(90))
        .json(&body)
        .send()
        .await?;
    let status = response.status();
    let reply: Value = response.json().await?;
    anyhow::ensure!(status.is_success(), "{status}: {}", reply["error"]);
    let u = &reply["usage"];
    let tokens = |a: &str, b: &str| {
        u[a].as_i64()
            .or_else(|| u[b].as_i64())
            .filter(|n| *n > 0)
            .expect("missing usage")
    };
    settle(
        db,
        bill,
        tokens("input_tokens", "prompt_tokens"),
        tokens("output_tokens", "completion_tokens"),
        true,
    )
    .unwrap();
    Ok(reply)
}

async fn trial(path: &str) -> anyhow::Result<(i64, i64)> {
    let provider = Provider {
        input_types: vec![],
        agent_output: None,
        context: 0,
        model: "qwen3.5:4b".into(),
        url: format!("http://127.0.0.1:11434/v1/{path}"),
        key_env: String::new(),
        input: 0,
        output: 0,
    };
    let mut db = init(":memory:", "https://probe.invalid", &provider.model)?;
    let mut browser = Command::new("node")
        .arg("tests/agent.mjs")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let mut send = browser.stdin.take().unwrap();
    let mut lines = BufReader::new(browser.stdout.take().unwrap()).lines();
    let mut receive = || lines.next().expect("Chrome fixture ended early");
    writeln!(
        send,
        "{}",
        json!(include_str!(concat!(env!("OUT_DIR"), "/v1.js")))
    )?;
    let question: Ask = serde_json::from_str(&receive()?)?;
    let bill = Bill {
        project: "demo",
        task: &question.task,
        op: &question.operation,
        provider: &provider,
    };
    let body = first(path, &question);
    let reply = invoke(&mut db, &bill, body.clone()).await?;
    let proposals = calls(path, &reply);
    let &[call] = proposals.as_slice() else {
        anyhow::bail!("{path}: expected one tool call, got {}", proposals.len())
    };
    let args = arguments(path, call)?;
    let plan = validate_plan(
        &json!({"steps":[args]}).to_string(),
        &question.nodes,
        &question.mode,
    )
    .expect("invalid proposal");
    assert_eq!(recover(&args, false, None), Ok(Decision::Use(1)));
    assert_eq!(recover(&args, true, None), Err("reconcile"));
    writeln!(send, "{}", json!({"plan":plan}))?;
    drop(send);
    let receipt: Value = serde_json::from_str(&receive()?)?;
    assert!(browser.wait()?.success());
    assert_eq!(receipt, json!({"checked":true,"changes":1}));
    assert!(matches!(
        recover(&args, true, receipt["checked"].as_bool()),
        Ok(Decision::Consult(_))
    ));
    let next = continuation(path, body, &reply, call, receipt);
    let end = invoke(
        &mut db,
        &Bill {
            op: "finish",
            ..bill
        },
        next,
    )
    .await?;
    let text = match path {
        "chat/completions" => &end["choices"][0]["message"]["content"],
        "messages" => &end["content"].as_array().unwrap().last().unwrap()["text"],
        _ => &end["output"].as_array().unwrap().last().unwrap()["content"][0]["text"],
    };
    anyhow::ensure!(
        calls(path, &end).is_empty() && text.as_str().is_some_and(|t| !t.trim().is_empty()),
        "{path}: incomplete follow-up"
    );
    let usage = &report(&db, "demo").unwrap()["usage"][0];
    assert_eq!(usage["pending"], 0);
    let sum =
        |key: &str| reply["usage"][key].as_i64().unwrap() + end["usage"][key].as_i64().unwrap();
    let (i, o) = if path == "chat/completions" {
        (sum("prompt_tokens"), sum("completion_tokens"))
    } else {
        (sum("input_tokens"), sum("output_tokens"))
    };
    assert_eq!(usage["input"], i);
    assert_eq!(usage["output"], o);
    Ok((i, o))
}

#[tokio::test]
#[ignore = "requires Chrome, npm ci and local Ollama qwen3.5:4b"]
async fn three_wire_formats() -> anyhow::Result<()> {
    for path in ["chat/completions", "responses", "messages"] {
        let totals = trial(path).await?;
        println!("{path}: one Chrome change; two calls; input/output {totals:?}");
    }
    Ok(())
}
