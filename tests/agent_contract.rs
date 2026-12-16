//! Design examples. This small host models one checkbox, not the production policy.
#[path = "../docs/agent_v1.rs"]
pub mod v1;

use v1::*;

const CHECK: Action = Action {
    observation: 7,
    capability: 2,
    argument: Argument::Checked(true),
};

fn request() -> ModelRequest {
    ModelRequest {
        instruction: "Выбери одно действие".into(),
        max_output_tokens: 128,
    }
}

fn consult(_: &Frame<'_>) -> Decision {
    Decision::Consult(request())
}

fn follow(frame: &Frame<'_>) -> Decision {
    match (frame.pending, frame.history.last()) {
        ([call, ..], _) => Decision::Use(call.id),
        (
            [],
            Some(Fact::ActionResult {
                outcome: Outcome::Verified,
                action,
                ..
            }),
        ) if *action == CHECK => Decision::Reply("Флаг установлен".into()),
        _ => Decision::Decline,
    }
}

fn view(id: u64, checked: bool) -> Observation {
    Observation {
        id,
        context: "Заказ".into(),
        capabilities: vec![Capability {
            id: 2,
            name: "Доставка".into(),
            input: Input::Check { checked },
        }],
    }
}

fn frame<'a>(observation: &'a Observation, history: &'a [Fact]) -> Frame<'a> {
    Frame {
        goal: "Включи доставку",
        instructions: "",
        mode: Mode::Do,
        remaining_steps: 3,
        remaining_tokens: 512,
        observation: Some(observation),
        history,
        pending: match history.last() {
            Some(Fact::ModelReply { calls, .. }) => calls,
            _ => &[],
        },
    }
}

fn reply() -> Fact {
    Fact::ModelReply {
        request: request(),
        text: String::new(),
        calls: vec![Call {
            id: 11,
            action: CHECK,
        }],
    }
}

fn receipt(outcome: Outcome) -> Fact {
    Fact::ActionResult {
        action: CHECK,
        source: Some(11),
        outcome,
        detail: serde_json::Value::Null,
    }
}

// Preconditions supplied by the coordinator, never by the selected agent.
fn handoff(
    next: Agent,
    compatible: bool,
    settled: bool,
    frame: &Frame<'_>,
) -> Result<Decision, Rejection> {
    if !settled
        || matches!(
            frame.history.last(),
            Some(Fact::ActionResult {
                outcome: Outcome::Unknown,
                ..
            })
        )
    {
        return Err(Rejection::Unresolved);
    }
    if !compatible {
        return Err(Rejection::Incompatible);
    }
    let decision = next(frame);
    let action = match &decision {
        Decision::Use(id) => {
            &frame
                .pending
                .first()
                .filter(|c| c.id == *id)
                .ok_or(Rejection::InvalidCall)?
                .action
        }
        Decision::Propose(_) | Decision::Consult(_) if !frame.pending.is_empty() => {
            return Err(Rejection::InvalidCall);
        }
        Decision::Propose(action) => action,
        Decision::Consult(r) if u64::from(r.max_output_tokens) > frame.remaining_tokens => {
            return Err(Rejection::Budget);
        }
        _ => return Ok(decision),
    };
    if frame.mode == Mode::Explain {
        return Err(Rejection::Forbidden);
    }
    let current = frame
        .observation
        .filter(|o| o.id == action.observation)
        .ok_or(Rejection::Stale)?;
    if !current.capabilities.iter().any(|c| {
        c.id == action.capability
            && matches!(
                (&c.input, &action.argument),
                (Input::Check { .. }, Argument::Checked(_))
            )
    }) {
        return Err(Rejection::InvalidArgument);
    }
    Ok(decision)
}

#[test]
fn switch_after_a_model_reply_without_reissuing_it() {
    let page = view(7, false);
    assert_eq!(
        handoff(consult, true, true, &frame(&page, &[])),
        Ok(Decision::Consult(request()))
    );
    let history = [reply()];
    let input = frame(&page, &history);
    assert_eq!(
        handoff(consult, true, true, &input),
        Err(Rejection::InvalidCall)
    );
    let first = handoff(follow, true, true, &input);
    assert_eq!(first, Ok(Decision::Use(11)));
    assert_eq!(handoff(follow, true, true, &input), first);
    let history = [reply(), receipt(Outcome::Verified)];
    let page = view(8, true);
    let completed = frame(&page, &history);
    assert!(matches!(
        handoff(follow, true, true, &completed),
        Ok(Decision::Reply(_))
    ));
    assert_eq!(
        handoff(|_| Decision::Use(11), true, true, &completed),
        Err(Rejection::InvalidCall)
    );
}

#[test]
fn a_batch_is_not_permission_to_issue_the_second_action() {
    let calls = vec![
        Call {
            id: 11,
            action: CHECK,
        },
        Call {
            id: 12,
            action: Action {
                capability: 3,
                argument: Argument::Activate,
                ..CHECK
            },
        },
    ];
    let history = [
        Fact::ModelReply {
            request: request(),
            calls,
            text: String::new(),
        },
        receipt(Outcome::Verified),
    ];
    let Fact::ModelReply { calls, .. } = &history[0] else {
        unreachable!()
    };
    let page = view(8, true);
    let input = Frame {
        pending: &calls[1..],
        ..frame(&page, &history)
    };
    assert_eq!(
        handoff(|_| Decision::Use(11), true, true, &input),
        Err(Rejection::InvalidCall)
    );
    assert_eq!(handoff(follow, true, true, &input), Err(Rejection::Stale));
}

#[test]
fn the_host_blocks_a_stale_control_a_forbidden_action_and_overspending() {
    let history = [reply()];
    assert_eq!(
        handoff(follow, true, true, &frame(&view(8, false), &history)),
        Err(Rejection::Stale)
    );
    let page = view(7, false);
    let explain = Frame {
        mode: Mode::Explain,
        ..frame(&page, &history)
    };
    assert_eq!(
        handoff(follow, true, true, &explain),
        Err(Rejection::Forbidden)
    );
    let empty = Frame {
        remaining_tokens: 0,
        ..frame(&page, &[])
    };
    assert_eq!(handoff(consult, true, true, &empty), Err(Rejection::Budget));
    let invalid: Agent = |_| {
        Decision::Propose(Action {
            argument: Argument::Activate,
            ..CHECK
        })
    };
    assert_eq!(
        handoff(invalid, true, true, &empty),
        Err(Rejection::InvalidArgument)
    );
}

#[test]
fn do_not_even_call_the_replacement_while_reconciling_or_incompatible() {
    let never: Agent = |_| panic!("unsafe handoff");
    let page = view(7, false);
    let history = [reply()];
    let input = frame(&page, &history);
    assert_eq!(
        handoff(never, false, true, &input),
        Err(Rejection::Incompatible)
    );
    assert_eq!(
        handoff(never, true, false, &input),
        Err(Rejection::Unresolved)
    );
    let history = [reply(), receipt(Outcome::Unknown)];
    assert_eq!(
        handoff(never, true, true, &frame(&page, &history)),
        Err(Rejection::Unresolved)
    );
}
