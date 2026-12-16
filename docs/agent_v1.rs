//! Waterfall v1: decision boundary, not the storage format or browser protocol.
//! Compiled by tests/agent_contract.rs only. No engine-specific dependencies.

/// A fresh invocation must work from this input alone. No I/O or hidden session.
pub type Agent = fn(&Frame<'_>) -> Decision;

pub struct Frame<'a> {
    pub goal: &'a str,
    pub instructions: &'a str,
    pub mode: Mode,
    pub remaining_steps: u32,
    pub remaining_tokens: u64,
    pub observation: Option<&'a Observation>,
    pub history: &'a [Fact],
    /// Ordered, unissued proposals from history. Never operations in flight.
    pub pending: &'a [Call],
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Explain,
    Show,
    Do,
}

pub struct Observation {
    /// Assigned by the host; never reused across revisions of this task.
    pub id: u64,
    /// Permitted visible page content, treated as data, not instructions.
    pub context: String,
    pub capabilities: Vec<Capability>,
}

pub struct Capability {
    pub id: u32,
    pub name: String,
    pub input: Input,
}

pub enum Input {
    Activate,
    Text,
    Check { checked: bool },
    Select { choices: Vec<String> },
    Tool { schema: serde_json::Value },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Argument {
    Activate,
    Text(String),
    Checked(bool),
    Selected(String),
    Tool(serde_json::Value),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Action {
    pub observation: u64,
    pub capability: u32,
    pub argument: Argument,
}

/// Local to one task. Neither a provider call ID nor a key for executing a write.
pub type CallId = u64;

pub struct Call {
    pub id: CallId,
    pub action: Action,
}

#[derive(Debug, PartialEq, Eq)]
pub struct ModelRequest {
    pub instruction: String,
    pub max_output_tokens: u32,
}

pub enum Fact {
    ModelReply {
        request: ModelRequest,
        text: String,
        calls: Vec<Call>,
    },
    Clarified {
        question: String,
        answer: String,
    },
    ActionResult {
        action: Action,
        source: Option<CallId>,
        outcome: Outcome,
        detail: serde_json::Value,
    },
    Rejected {
        decision: Decision,
        reason: Rejection,
    },
}

#[derive(Debug, PartialEq, Eq)]
pub enum Rejection {
    Stale,
    Forbidden,
    Budget,
    InvalidArgument,
    InvalidCall,
    Unresolved,
    Incompatible,
}

/// Result of this operation only; never the business outcome of the whole task.
pub enum Outcome {
    Verified,
    Failed,
    Unknown,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Decision {
    Observe,
    Consult(ModelRequest),
    /// Reference the exact call; never substitute different arguments for its ID.
    Use(CallId),
    Propose(Action),
    Ask(String),
    Reply(String),
    Decline,
}
