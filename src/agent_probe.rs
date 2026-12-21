use super::*;
use crate::store::{Bill, init, load, report, reserve_call, settle};
use rusqlite::Connection;
mod replay;
use agent_sdk::{
    AgentConfig, AgentInput, CancellationToken, ExternalToolResult, InMemoryEventStore,
    RetryConfig, SimpleTool, ThreadId, ToolContext, ToolRegistry, ToolResult, ToolRuntime,
    TurnOptions, UsageLimits, advanced::TurnOutcome, builder, providers::OpenAIProvider,
};
use std::{
    io::{BufRead, BufReader, Write},
    process::{Command, Stdio},
};

struct SetChecked;

impl SimpleTool<()> for SetChecked {
    fn name(&self) -> &'static str {
        "set_checked"
    }
    fn description(&self) -> &'static str {
        "Set one checkbox by numeric control id to the requested boolean value."
    }
    fn input_schema(&self) -> Value {
        json!({"type":"object", "additionalProperties":false, "required":["id","value"],
            "properties":{"id":{"type":"integer"}, "value":{"type":"boolean"}}})
    }
    async fn execute(&self, _: &ToolContext<()>, _: Value) -> anyhow::Result<ToolResult> {
        anyhow::bail!("only the browser can execute this tool")
    }
}

// Measure Ollama's per-request receipts independently of SDK summaries.
async fn measured_ollama() -> anyhow::Result<(String, tokio::sync::mpsc::UnboundedReceiver<Value>)>
{
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let url = format!("http://{}/v1", listener.local_addr()?);
    let route = post(move |Json(body): Json<Value>| async move {
        let reply = reqwest::Client::new()
            .post("http://127.0.0.1:11434/v1/chat/completions")
            .timeout(Duration::from_secs(100))
            .json(&body)
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .map_err(|_| StatusCode::BAD_GATEWAY)?
            .json::<Value>()
            .await
            .map_err(|_| StatusCode::BAD_GATEWAY)?;
        tx.send(reply["usage"].clone()).unwrap();
        Ok::<_, StatusCode>(Json(reply))
    });
    let app = Router::new().route("/v1/chat/completions", route);
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    Ok((url, rx))
}

#[tokio::test]
#[ignore = "requires Chrome, npm ci and local Ollama qwen3.5:4b"]
async fn browser_round_trip() -> anyhow::Result<()> {
    browser_trial(":memory:").await
}

#[tokio::test]
#[ignore = "requires Chrome, npm ci and local Ollama qwen3.5:4b"]
async fn restart_after_chrome_change() -> anyhow::Result<()> {
    let path = std::env::temp_dir().join(format!("site-assistant-{}.sqlite", std::process::id()));
    std::fs::File::create_new(&path)?;
    let result = browser_trial(path.to_str().unwrap()).await;
    std::fs::remove_file(path)?;
    result
}

async fn browser_trial(path: &str) -> anyhow::Result<()> {
    let mut browser = Command::new("node")
        .arg("tests/agent.mjs")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let mut send = browser.stdin.take().unwrap();
    let mut lines = BufReader::new(browser.stdout.take().unwrap()).lines();
    let mut receive = || {
        lines
            .next()
            .expect("browser ended before reporting the result")
    };
    writeln!(
        send,
        "{}",
        json!(include_str!(concat!(env!("OUT_DIR"), "/v1.js")))
    )?;
    let q: Ask = serde_json::from_str(&receive()?)?;
    let (url, mut receipts) = measured_ollama().await?;
    let provider = Provider {
        input_types: vec![],
        agent_output: None,
        context: 0,
        model: "qwen3.5:4b".into(),
        url,
        key_env: String::new(),
        input: 0,
        output: 0,
    };
    let mut db = init(path, "https://probe.invalid", &provider.model)?;
    let project = load(&db, "demo").unwrap();
    let mut tools = ToolRegistry::new();
    tools.register_simple(SetChecked);
    let agent = builder::<()>()
        .provider(OpenAIProvider::with_base_url("local", &provider.model, &provider.url))
        .tools(tools)
        .event_store(Arc::new(InMemoryEventStore::new()))
        .config(AgentConfig {
            model: provider.model.clone(),
            system_prompt: "Call set_checked once to fulfill the request. After its result reply OK without more tools. /no_think".into(),
            max_tokens: Some(768),
            max_turns: Some(2),
            retry: RetryConfig { max_retries: 0, ..Default::default() },
            usage_limits: Some(UsageLimits { max_total_tokens: Some(project.per_task as u64), ..Default::default() }),
            ..Default::default()
        })
        .build();
    let thread = ThreadId::new();
    let turn = |input| {
        agent.run_turn(
            thread.clone(),
            input,
            ToolContext::new(()),
            CancellationToken::new(),
            TurnOptions {
                tool_runtime: ToolRuntime::External,
                strict_durability: true,
            },
        )
    };
    let first = Bill {
        project: "demo",
        task: &q.task,
        op: &q.operation,
        provider: &provider,
    };
    reserve_call(&mut db, &first, &project, 4096).unwrap();
    let prompt = json!({"request":q.goal, "controls":q.nodes});
    let pending = turn(AgentInput::Text(prompt.to_string())).await;
    let TurnOutcome::PendingToolCalls {
        tool_calls,
        continuation,
        total_usage: before,
        ..
    } = pending
    else {
        anyhow::bail!("expected a browser action, got {pending:?}");
    };
    let [call] = tool_calls.as_slice() else {
        anyhow::bail!("expected one action")
    };
    assert_eq!(call.name, "set_checked");
    let raw = json!({"steps":[call.input]}).to_string();
    let plan = validate_plan(&raw, &q.nodes, &q.mode).expect("invalid browser action");
    let (i, o) = (before.input_tokens, before.output_tokens);
    let first_usage = receipts.try_recv()?;
    assert_eq!(first_usage["prompt_tokens"], i);
    assert_eq!(first_usage["completion_tokens"], o);
    settle(&db, &first, i.into(), o.into(), true).unwrap();
    if path != ":memory:" {
        drop(continuation);
        let execute = |args: Value| -> anyhow::Result<Value> {
            assert_eq!(args, call.input);
            writeln!(send, "{}", json!({"plan":plan, "input":i, "output":o}))?;
            drop(send);
            let receipt = serde_json::from_str(&receive()?)?;
            assert!(browser.wait()?.success());
            Ok(receipt)
        };
        let (receipt, summary) = replay::restart(&db, &call.input, execute)?;
        let second = Bill {
            op: "resume",
            ..first
        };
        reserve_call(&mut db, &second, &project, 4096).unwrap();
        let reply = reqwest::Client::new().post(format!("{}/chat/completions",provider.url))
            .json(&json!({"model":provider.model,"stream":false,"max_tokens":summary.max_output_tokens,
                "messages":[{"role":"system","content":summary.instruction},
                            {"role":"user","content":json!({"request":q.goal,"observed":receipt}).to_string()}]}))
            .send().await?.error_for_status()?.json::<Value>().await?;
        let actual = receipts.try_recv()?;
        assert_eq!(actual, reply["usage"]);
        assert!(receipts.is_empty());
        let input = actual["prompt_tokens"].as_i64().unwrap();
        let output = actual["completion_tokens"].as_i64().unwrap();
        assert!(input > 0 && output > 0);
        settle(&db, &second, input, output, true).unwrap();
        let usage = &report(&db, "demo").unwrap()["usage"][0];
        assert_eq!(usage["pending"], 0);
        assert_eq!(usage["input"], i as i64 + input);
        assert_eq!(usage["output"], o as i64 + output);
        println!("Bipa → Agentyk: Chrome {receipt}; 2 model calls, ledger {usage}");
        return Ok(());
    }
    let saved = serde_json::to_vec(&continuation)?;
    writeln!(send, "{}", json!({"plan":plan, "input":i, "output":o}))?;
    drop(send);
    let receipt: Value = serde_json::from_str(&receive()?)?;
    assert!(browser.wait()?.success());
    assert_eq!(receipt["checked"], call.input["value"]);
    let second = Bill {
        op: "resume",
        ..first
    };
    reserve_call(&mut db, &second, &project, 4096).unwrap();
    let done = turn(AgentInput::SubmitToolResults {
        continuation: serde_json::from_slice(&saved)?,
        results: vec![ExternalToolResult {
            tool_call_id: call.id.clone(),
            result: ToolResult::success(receipt.to_string()),
        }],
    })
    .await;
    let TurnOutcome::Done { total_usage, .. } = done else {
        anyhow::bail!("expected completion, got {done:?}");
    };
    // In 0.18.0 Done.summary.turn_usage includes earlier turns too.
    let input = total_usage.input_tokens.checked_sub(i).unwrap();
    let output = total_usage.output_tokens.checked_sub(o).unwrap();
    let second_usage = receipts.try_recv()?;
    assert_eq!(second_usage["prompt_tokens"], input);
    assert_eq!(second_usage["completion_tokens"], output);
    assert!(receipts.is_empty() && i > 0 && o > 0 && input > 0 && output > 0);
    settle(&db, &second, input.into(), output.into(), true).unwrap();
    let report = &report(&db, "demo").unwrap()["usage"][0];
    assert_eq!(report["tasks"], 1);
    assert_eq!(report["pending"], 0);
    assert_eq!(report["input"], total_usage.input_tokens);
    assert_eq!(report["output"], total_usage.output_tokens);
    println!("Chrome {receipt}, SDK and ledger agree: {report}");
    Ok(())
}
