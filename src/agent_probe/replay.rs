//! Narrow, test-only adapter for the delivery fixture. Never dispatch from SDK state alone.
mod protocols;
use super::*;
use agentyk_core::{
    event::{EventData, EventRequest},
    id::{EventId, MessageId, SessionId, TurnId},
    message::{Message, ToolCall},
    tool::ToolOutput,
    turn::{TurnAction, TurnState},
};
#[path = "../../docs/agent_v1.rs"]
#[allow(dead_code)]
mod v1;
use v1::{Action, Argument, Call, Decision, Fact, Frame, Mode, ModelRequest, Outcome};

fn request() -> ModelRequest {
    ModelRequest {
        instruction: "Включи доставку".into(),
        max_output_tokens: 768,
    }
}

// Rebuild the isolated turn from facts. No TurnState::start or generated IDs on replay.
fn decide(frame: &Frame<'_>) -> Decision {
    let [Fact::ModelReply { calls, .. }, rest @ ..] = frame.history else {
        return Decision::Decline;
    };
    let [proposal] = calls.as_slice() else {
        return Decision::Decline;
    };
    let Argument::Checked(value) = proposal.action.argument else {
        return Decision::Decline;
    };
    let call = ToolCall {
        id: proposal.id.to_string(),
        name: "set_checked".into(),
        arguments: json!({"id":proposal.action.capability,"value":value}),
    };
    let turn = TurnId::from_uuid(Default::default());
    let session = SessionId::from_uuid(Default::default());
    let events = [
        EventData::TurnStarted { max_iterations: 2 },
        EventData::OutputMessageCompleted {
            message_id: MessageId::from_uuid(Default::default()),
            message: Message::assistant_with_calls("", vec![call.clone()]),
            usage: Default::default(),
        },
    ]
    .into_iter()
    .enumerate()
    .map(|(i, data)| {
        let id = EventId::from_uuid(format!("{:032x}", i + 1).parse().unwrap());
        EventRequest::with_turn(session, turn, data).into_event(
            id,
            Default::default(),
            i as u64 + 1,
        )
    })
    .collect::<Vec<_>>();
    let Ok(mut state) = TurnState::replay(&events, turn) else {
        return Decision::Decline;
    };
    match rest {
        [] => (),
        [
            Fact::ActionResult {
                source: Some(id),
                action,
                outcome: Outcome::Verified,
                detail,
            },
        ] if *id == proposal.id && *action == proposal.action => {
            state.on_tool_started(&call.id);
            state.on_tool_completed(&call.id, &ToolOutput::text(detail.to_string()));
        }
        _ => return Decision::Decline,
    }
    match state.next_action() {
        TurnAction::ExecuteTool { call: next } if next == call && frame.pending.len() == 1 => {
            Decision::Use(proposal.id)
        }
        TurnAction::Reason if frame.pending.is_empty() => Decision::Consult(ModelRequest {
            instruction: "Сообщи результат без новых действий".into(),
            max_output_tokens: 256,
        }),
        _ => Decision::Decline,
    }
}

fn recover(
    response: &Value,
    issued: bool,
    receipt: Option<bool>,
) -> Result<Decision, &'static str> {
    let step: Step = serde_json::from_value(response.clone()).map_err(|_| "invalid")?;
    let expected = step.value.as_bool().ok_or("invalid")?;
    match (issued, receipt) {
        (true, None) => return Err("reconcile"),
        (false, Some(_)) => return Err("unissued"),
        (_, Some(actual)) if actual != expected => return Err("conflict"),
        _ => (),
    }
    let action = Action {
        observation: 1,
        capability: step.id.into(),
        argument: Argument::Checked(expected),
    };
    let mut history = vec![Fact::ModelReply {
        request: request(),
        text: String::new(),
        calls: vec![Call {
            id: 1,
            action: action.clone(),
        }],
    }];
    if let Some(checked) = receipt {
        history.push(Fact::ActionResult {
            action,
            source: Some(1),
            outcome: Outcome::Verified,
            detail: json!({"checked":checked}),
        });
    }
    let pending = match history.last() {
        Some(Fact::ModelReply { calls, .. }) => calls.as_slice(),
        _ => &[],
    };
    let agent: v1::Agent = decide;
    Ok(agent(&Frame {
        goal: "Включи доставку",
        mode: Mode::Do,
        instructions: "",
        remaining_steps: 1,
        remaining_tokens: 4096,
        observation: None,
        pending,
        history: &history,
    }))
}

#[test]
fn started_is_not_permission_to_repeat_or_skip() {
    let a = ToolCall {
        id: "a".into(),
        name: "set_checked".into(),
        arguments: json!({"id":2,"value":true}),
    };
    let b = ToolCall {
        id: "b".into(),
        arguments: json!({"id":3,"value":true}),
        ..a.clone()
    };
    let turn = TurnId::from_uuid(Default::default());
    let session = SessionId::from_uuid(Default::default());
    let mut log = vec![
        EventData::TurnStarted { max_iterations: 2 },
        EventData::OutputMessageCompleted {
            message_id: MessageId::from_uuid(Default::default()),
            message: Message::assistant_with_calls("", vec![a.clone(), b.clone()]),
            usage: Default::default(),
        },
    ];
    let replay = |log: &[EventData]| {
        let events = log
            .iter()
            .cloned()
            .enumerate()
            .map(|(i, data)| {
                let id = EventId::from_uuid(format!("{:032x}", i + 1).parse().unwrap());
                EventRequest::with_turn(session, turn, data).into_event(
                    id,
                    Default::default(),
                    i as u64 + 1,
                )
            })
            .collect::<Vec<_>>();
        TurnState::replay(&events, turn).unwrap()
    };
    log.extend(replay(&log).on_tool_started("a"));
    let mut interrupted = replay(&log);
    assert!(matches!(interrupted.next_action(),TurnAction::ExecuteTool{call} if call==a));
    assert!(
        matches!(interrupted.pending_tool_actions().as_slice(),[TurnAction::ExecuteTool{call}] if call==&b)
    );
    log.extend(interrupted.on_tool_completed("a", &ToolOutput::text("checked")));
    let mut resumed = replay(&log);
    assert!(matches!(resumed.next_action(),TurnAction::ExecuteTool{call} if call==b));
    log.extend(resumed.on_tool_started("b"));
    log.extend(resumed.on_tool_completed("b", &ToolOutput::text("checked")));
    assert!(matches!(replay(&log).next_action(), TurnAction::Reason));
}

#[test]
fn replay_must_not_redispatch_an_unacknowledged_action() {
    let response = json!({"id":2,"value":true});
    assert_eq!(recover(&response, false, None), Ok(Decision::Use(1)));
    assert_eq!(recover(&response, true, None), Err("reconcile"));
    assert_eq!(recover(&response, true, Some(false)), Err("conflict"));
    assert!(matches!(
        recover(&response, true, Some(true)),
        Ok(Decision::Consult(_))
    ));
}

// One private database, one task, one operation. Only the decision worker is killed.
#[test]
#[ignore = "child of restart_after_chrome_change"]
fn decision_worker() -> anyhow::Result<()> {
    let db = Connection::open(std::env::var("SA_REPLAY_DB")?)?;
    let (args, issued, checked): (String, bool, Option<bool>) =
        db.query_row("SELECT args,issued,checked FROM trial", [], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })?;
    let args: Value = serde_json::from_str(&args)?;
    match recover(&args, issued, checked) {
        Ok(Decision::Use(1)) => {
            assert_eq!(
                db.execute("UPDATE trial SET issued=1 WHERE issued=0", [])?,
                1
            );
            println!("\nNEXT {}", json!({"action":args}));
            std::io::stdout().flush()?;
            std::io::stdin().read_line(&mut String::new())?;
            anyhow::bail!("expected forced termination");
        }
        Err("reconcile") => println!("\nNEXT null"),
        Ok(Decision::Consult(r)) => println!(
            "\nNEXT {}",
            json!({"instruction":r.instruction,"max":r.max_output_tokens})
        ),
        other => anyhow::bail!("unexpected worker decision: {other:?}"),
    }
    Ok(())
}

fn worker(db: &Connection) -> anyhow::Result<(std::process::Child, Value)> {
    let mut process = Command::new(std::env::current_exe()?)
        .args([
            "--ignored",
            "--exact",
            "agent_probe::replay::decision_worker",
            "--nocapture",
        ])
        .env("SA_REPLAY_DB", db.path().unwrap())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let mut lines = BufReader::new(process.stdout.as_mut().unwrap()).lines();
    for line in &mut lines {
        if let Some(raw) = line?.strip_prefix("NEXT ") {
            return Ok((process, serde_json::from_str(raw)?));
        }
    }
    anyhow::bail!("worker ended without a decision: {}", process.wait()?)
}

fn record(db: &Connection, checked: bool) -> anyhow::Result<bool> {
    let inserted = db.execute(
        "UPDATE trial SET checked=? WHERE issued=1 AND checked IS NULL",
        [checked],
    )?;
    let saved: bool = db.query_row("SELECT checked FROM trial", [], |r| r.get(0))?;
    anyhow::ensure!(saved == checked, "conflicting receipt");
    Ok(inserted == 1)
}

pub(super) fn restart(
    db: &Connection,
    args: &Value,
    execute: impl FnOnce(Value) -> anyhow::Result<Value>,
) -> anyhow::Result<(Value, ModelRequest)> {
    db.execute(
        "CREATE TABLE trial(args TEXT, issued INTEGER DEFAULT 0, checked INTEGER)",
        [],
    )?;
    db.execute("INSERT INTO trial(args) VALUES (?)", [args.to_string()])?;
    let (mut original, action) = worker(db)?;
    let receipt = execute(action["action"].clone());
    original.kill()?;
    assert!(!original.wait()?.success());
    let receipt = receipt?;
    assert_eq!(receipt["changes"], 1);
    let (mut resumed, next) = worker(db)?;
    assert!(next.is_null() && resumed.wait()?.success());
    let checked = receipt["checked"].as_bool().unwrap();
    assert_eq!(args["value"], checked);
    assert!(record(db, checked)?);
    assert!(!record(db, checked)?);
    assert_eq!(
        record(db, !checked).unwrap_err().to_string(),
        "conflicting receipt"
    );
    let (mut reconciled, summary) = worker(db)?;
    assert!(reconciled.wait()?.success());
    println!(
        "worker killed after change; fresh worker paused; duplicate ignored, conflict rejected"
    );
    Ok((
        receipt,
        ModelRequest {
            instruction: serde_json::from_value(summary["instruction"].clone())?,
            max_output_tokens: serde_json::from_value(summary["max"].clone())?,
        },
    ))
}
