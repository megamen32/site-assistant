use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub struct Node {
    pub id: u16,
    pub role: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checked: Option<bool>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<String>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Step {
    pub id: u16,
    #[serde(default)]
    pub value: Value,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Plan {
    #[serde(default)]
    pub steps: Vec<Step>,
    #[serde(default)]
    pub message: String,
    #[serde(default)]
    pub more: bool,
}
pub fn validate_plan(raw: &str, nodes: &[Node], mode: &str) -> Option<Plan> {
    let plan: Plan = serde_json::from_str(raw).ok()?;
    if plan.message.chars().count() > 1800
        || plan.steps.len() > 12
        || (plan.steps.is_empty() && plan.message.trim().is_empty())
        || (mode == "explain" && !plan.steps.is_empty())
    {
        return None;
    }
    for (i, s) in plan.steps.iter().enumerate() {
        let n = nodes.iter().find(|n| n.id == s.id)?;
        if plan.steps[..i].iter().any(|t| t.id == s.id) {
            return None;
        }
        let valid = match n.role.as_str() {
            "text" => s
                .value
                .as_str()
                .is_some_and(|v| v.encode_utf16().count() <= 4096),
            "check" => s.value.is_boolean(),
            "select" => n.options.iter().any(|opt| s.value == *opt),
            "button" | "link" => s.value.is_null() && i + 1 == plan.steps.len(),
            _ => false,
        };
        if !valid {
            return None;
        }
    }
    Some(plan)
}
pub fn fits(used: i64, task: i64, extra: i64, monthly: i64, per_task: i64) -> bool {
    extra > 0 && used.saturating_add(extra) <= monthly && task.saturating_add(extra) <= per_task
}
pub fn slug(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 64
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
}
pub fn charge(input: i64, output: i64, price_in: i64, price_out: i64) -> i64 {
    // USD millionths, rates in USD millionths per 1k tokens.
    (input
        .saturating_mul(price_in)
        .saturating_add(output.saturating_mul(price_out))
        .saturating_add(999))
        / 1000
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn labels_and_prices() {
        for (s, ok) in [
            ("project-2", true),
            ("", false),
            ("abc/def", false),
            ("user@example.org", false),
        ] {
            assert_eq!(slug(s), ok)
        }
        for (a, b, cost) in [(500, 200, 1100), (1, 0, 1), (0, 0, 0)] {
            assert_eq!(charge(a, b, 1000, 3000), cost)
        }
    }
    #[test]
    fn caps_include_pending_calls_and_the_new_reservation() {
        for (used, task, extra, allowed) in [
            (0, 0, 12, true),
            (88, 8, 12, true),
            (89, 0, 12, false),
            (10, 10, 11, false),
            (0, 0, 0, false),
        ] {
            assert_eq!(fits(used, task, extra, 100, 20), allowed);
        }
    }
    #[test]
    fn only_current_controls_and_allowed_modes() {
        let nodes = vec![Node {
            id: 1,
            role: "text".into(),
            name: "Имя".into(),
            ..Default::default()
        }];
        for (raw, allowed) in [
            (r#"{"steps":[{"id":1,"value":"Саша"}]}"#, true),
            (r#"{"steps":[{"id":2,"value":"нет"}]}"#, false),
            (r#"{"steps":[{"id":1,"js":"eval"}]}"#, false),
            (r#"{"steps":[{"id":1,"value":true}]}"#, false),
        ] {
            assert_eq!(validate_plan(raw, &nodes, "do").is_some(), allowed);
        }
        assert!(
            validate_plan(r#"{"steps":[{"id":1,"value":"Саша"}]}"#, &nodes, "explain").is_none()
        );
    }
}
