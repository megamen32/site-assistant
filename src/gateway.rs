use super::*;

#[derive(Deserialize)]
pub(super) struct Turn {
    task: String,
    operation: String,
    model: String,
    messages: Vec<Value>,
    #[serde(default)]
    tools: Vec<Value>,
}

pub(super) async fn completion(
    State(app): State<App>,
    Path(id): Path<String>,
    headers: HeaderMap,
    raw: axum::body::Bytes,
) -> Js {
    let project = app.project(&headers, &id).await?;
    if raw.len() > project.request_kib * 1024 {
        return Err((
            StatusCode::PAYLOAD_TOO_LARGE,
            "Запрос превышает лимит проекта.",
        ));
    }
    let turn: Turn = serde_json::from_slice(&raw).map_err(|_| INVALID)?;
    if !slug(&turn.task)
        || !slug(&turn.operation)
        || turn.model != project.model
        || turn.messages.is_empty()
        || turn.tools.len() > 32
        || turn.tools.iter().any(|t| {
            t["type"] != "function"
                || !t["function"]["name"].as_str().is_some_and(slug)
                || t["function"]["parameters"]["type"] != "object"
        })
    {
        return Err(INVALID);
    }
    let provider = app
        .profiles
        .iter()
        .find(|p| p.model == project.model)
        .ok_or(MODEL)?;
    let output = provider.agent_output.filter(|n| *n > 0).ok_or(DENIED)?;
    for m in &turn.messages {
        if let Some(parts) = m["content"].as_array() {
            for part in parts {
                if part["type"] == "text" {
                    continue;
                }
                if part["type"] != "image_url"
                    || m["role"] != "user"
                    || !provider.input_types.iter().any(|t| t == "image")
                    || !part["image_url"]["url"].as_str().is_some_and(|url| {
                        url.starts_with("data:image/jpeg;base64,") && url.len() <= 10000
                    })
                {
                    return Err(INVALID);
                }
            }
        }
    }
    let mut messages = turn.messages;
    let after_tool = messages.last().is_some_and(|m| m["role"] == "tool");
    if !project.instructions.trim().is_empty() {
        messages.insert(0, json!({"role":"system","content":project.instructions}));
    }
    let trace_request = project
        .transcripts
        .then(|| json!({"messages":messages.clone()}));
    let mut body = json!({"model":provider.model,"messages":messages,"temperature":0,"stream":false,"max_tokens":output});
    if !turn.tools.is_empty() {
        body["tools"] = json!(turn.tools);
    }
    let mut request = app.http.post(&provider.url).json(&body);
    if !provider.key_env.is_empty() {
        request = request.bearer_auth(env::var(&provider.key_env).map_err(|_| MODEL)?);
    }
    let slot = app.slots.clone().try_acquire_owned().map_err(|_| LIMIT)?;
    let reserve = body.to_string().len() as i64 + i64::from(output);
    reserve_call(
        &app.db,
        &Bill {
            project: &id,
            task: &turn.task,
            op: &turn.operation,
            provider,
        },
        &project,
        reserve,
    )
    .await?;
    // Keep settling this individual call even if the visitor stops the browser loop.
    tokio::spawn(async move {
        let _slot = slot;
        let provider = app
            .profiles
            .iter()
            .find(|p| p.model == project.model)
            .ok_or(MODEL)?;
        let bill = Bill {
            project: &id,
            task: &turn.task,
            op: &turn.operation,
            provider,
        };
        let response = request.send().await.map_err(|_| MODEL)?;
        // Only release a reservation on an explicit rejection, not an ambiguous timeout.
        if matches!(
            response.status().as_u16(),
            400 | 401 | 403 | 404 | 413 | 422 | 429
        ) {
            settle(&app.db, &bill, 0, 0, false).await?;
            if let Some(request) = &trace_request {
                let _ = pg_store::record_trace(
                    &app.db,
                    &pg_store::Trace {
                        project: &id,
                        task: &turn.task,
                        model: &project.model,
                        tokens: 0,
                        status: "rejected",
                        request,
                        response: &json!({"error":format!("поставщик отклонил: {}", response.status())}),
                    },
                ).await;
            }
            return Err(if response.status() == StatusCode::TOO_MANY_REQUESTS {
                LIMIT
            } else {
                MODEL
            });
        }
        let reply = response
            .error_for_status()
            .map_err(|_| MODEL)?
            .json::<Value>()
            .await
            .map_err(|_| MODEL)?;
        let usage = &reply["usage"];
        let input = usage["prompt_tokens"]
            .as_i64()
            .filter(|n| *n > 0)
            .ok_or(MODEL)?;
        let output = usage["completion_tokens"]
            .as_i64()
            .filter(|n| *n >= 0)
            .ok_or(MODEL)?;
        let choice = &reply["choices"][0];
        let mut msg = choice["message"].clone();
        if let Some(fields) = msg.as_object_mut() {
            fields.retain(|key, _| matches!(key.as_str(), "role" | "content" | "tool_calls"));
        }
        // A terminal step can have no prose. Only the widget can verify the actual page change.
        let ok = msg["content"]
            .as_str()
            .is_some_and(|s| !s.trim().is_empty())
            || msg["tool_calls"].as_array().is_some_and(|a| !a.is_empty())
            || (after_tool && msg["role"] == "assistant" && choice["finish_reason"] == "stop");
        settle(&app.db, &bill, input, output, ok).await?;
        if let Some(request) = &trace_request {
            let _ = pg_store::record_trace(
                &app.db,
                &pg_store::Trace {
                    project: &id,
                    task: &turn.task,
                    model: &project.model,
                    tokens: input + output,
                    status: if ok { "ok" } else { "invalid" },
                    request,
                    response: &json!({"message":msg.clone(),"finish_reason":choice["finish_reason"],"usage":usage}),
                },
            ).await;
        }
        if !ok {
            return Err(MODEL);
        }
        let current = app.project(&headers, &id).await?;
        if current.model != project.model || current.confirm != project.confirm {
            return Err(DENIED);
        }
        Ok(Json(json!({
            "model":project.model,
            "micro_usd":(provider.input > 0 || provider.output > 0).then(|| charge(input,output,provider.input,provider.output)),
            "choices":[{"index":0,"message":msg,"finish_reason":choice["finish_reason"]}],
            "usage":usage
        })))
    })
    .await
    .map_err(|_| INTERNAL)?
}
