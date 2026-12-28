use super::{
    Api, App, DENIED, INTERNAL, INVALID, Project, auth, oauth, pg_store, policy::slug, validate,
};
use axum::{
    Router,
    extract::Request,
    http::StatusCode,
    middleware::{Next, from_fn},
    response::IntoResponse,
};
use rmcp::{
    ErrorData, RoleServer, ServerHandler,
    model::*,
    service::{RequestContext, SubscriptionContext},
    transport::streamable_http_server::{
        StreamableHttpServerConfig, StreamableHttpService, session::local::LocalSessionManager,
    },
};
use serde_json::{Value, json};
use std::time::Duration;

const EVENTS: &str = "site-assistant://cabinet/changes";
type Context = RequestContext<RoleServer>;
#[derive(Clone)]
struct Agent(i64, String, Option<i64>);
fn identity(ctx: &Context) -> Result<Agent, ErrorData> {
    ctx.extensions
        .get::<axum::http::request::Parts>()
        .and_then(|p| p.extensions.get::<Agent>())
        .cloned()
        .ok_or_else(|| ErrorData::invalid_request("Missing agent", None))
}
pub fn routes(app: &App) -> Router<App> {
    let a = app.clone();
    let host = reqwest::Url::parse(&a.origin)
        .unwrap()
        .host_str()
        .unwrap()
        .to_string();
    let config = StreamableHttpServerConfig::default()
        .with_legacy_session_mode(false)
        .with_json_response(true)
        .with_allowed_hosts([host, "127.0.0.1".into(), "localhost".into()])
        .with_allowed_origins([a.origin.clone()])
        .with_max_request_body_bytes(super::TRANSPORT_MAX);
    let service: StreamableHttpService<App, LocalSessionManager> =
        StreamableHttpService::new(move || Ok(a.clone()), Default::default(), config);
    let a = app.clone();
    Router::new().route_service("/mcp",service).route_layer(from_fn(move|mut req:Request,next:Next|{
        let a=a.clone();async move{
            match oauth::actor(&a,req.headers()).await{
                Ok((id,name,exp))=>{req.extensions_mut().insert(Agent(id,name,exp));},
                Err(INTERNAL)=>return INTERNAL.into_response(),
                Err(_)=>return (StatusCode::UNAUTHORIZED,[("www-authenticate",format!("Bearer resource_metadata=\"{}/.well-known/oauth-protected-resource/mcp\"",a.origin))]).into_response()
            }
            req.headers_mut().remove("authorization");
            let mut response=next.run(req).await;
            response.headers_mut().insert("x-accel-buffering",axum::http::HeaderValue::from_static("no"));
            response.headers_mut().insert("cache-control",axum::http::HeaderValue::from_static("no-store"));
            response
        }
    }))
}
fn tools() -> Vec<Tool> {
    let fields = json!({"origin":{"type":"string"},"name":{"type":"string"},"model":{"type":"string"},"instructions":{"type":"string"},"monthly":{"type":"integer"},"per_task":{"type":"integer"},"request_kib":{"type":"integer"},"steps":{"type":"integer"},"enabled":{"type":"boolean"},"analytics":{"type":"boolean"},"confirm":{"type":"boolean"},"transcripts":{"type":"boolean"},"rybbit":{"type":"string"}});
    let settings =
        json!({"type":"object","additionalProperties":false,"properties":fields,"minProperties":1});
    let project = json!({"type":"string","description":"Project ID from projects_list"});
    let one = json!({"project":project});
    let danger = json!({"project":project,"confirm":{"type":"boolean","const":true}});
    [
        ("projects_list","List sites and available models",json!({}),true,false),
        ("project_get","Read settings and installation tag",one.clone(),true,false),
        ("project_create","Create a new site. Supply domain or HTTPS origin in settings.origin",json!({"settings":settings}),false,false),
        ("project_update","Patch only specified settings; returns saved settings and tag",json!({"project":project,"settings":settings}),false,false),
        ("project_delete","Danger: delete site settings and revoke guests. Retains usage history. Confirm explicitly.",danger.clone(),false,true),
        ("project_report","Recent tasks, usage, actions and outcomes",one.clone(),true,false),
        ("transcripts_list","List private transcript metadata",one.clone(),true,false),
        ("transcript_get","Read one private transcript",json!({"project":project,"id":{"type":"integer"}}),true,false),
        ("guests_list","List project guests and pending invitations",one.clone(),true,false),
        ("guest_invite","Danger: issue a one-time guest link for this site",danger,false,true),
        ("guest_revoke","Danger: revoke guest access or pending invite",json!({"project":project,"id":{"type":"integer"},"confirm":{"type":"boolean","const":true}}),false,true),
        ("changes_list","Recent agent audit entries",json!({}),true,false),
    ].into_iter().map(|(name,desc,properties,read,danger)|{
        let required=properties.as_object().unwrap().keys().collect::<Vec<_>>();
        let schema=json!({"type":"object","properties":properties,"required":required,"additionalProperties":false});
        Tool::new(name,desc,schema.as_object().unwrap().clone()).with_annotations(ToolAnnotations::new().read_only(read).destructive(danger))
    }).collect()
}
async fn changes(a: &App) -> Api<Value> {
    let records:Vec<(i64,String,String,String,String,Vec<String>)>=sqlx::query_as("SELECT seq,at::text,actor,action,project,fields FROM agent_log ORDER BY seq DESC LIMIT 100").fetch_all(&a.db).await.map_err(|_|INTERNAL)?;
    Ok(
        json!({"changes":records.into_iter().map(|(seq,at,actor,action,project,fields)|json!({"seq":seq,"at":at,"actor":actor,"action":action,"project":project,"fields":fields})).collect::<Vec<_>>()}),
    )
}
impl ServerHandler for App {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(
            ServerCapabilities::builder()
                .enable_tools()
                .enable_resources()
                .enable_resources_subscribe()
                .build(),
        )
        .with_server_info(Implementation::new(
            "site-assistant",
            env!("CARGO_PKG_VERSION"),
        ))
    }
    async fn list_tools(
        &self,
        _: Option<PaginatedRequestParams>,
        _: Context,
    ) -> Result<ListToolsResult, ErrorData> {
        Ok(ListToolsResult::with_all_items(tools()))
    }
    async fn call_tool(
        &self,
        r: CallToolRequestParams,
        ctx: Context,
    ) -> Result<CallToolResponse, ErrorData> {
        let actor = identity(&ctx)?;
        let args = Value::Object(r.arguments.unwrap_or_default());
        Ok(match execute(self, &actor, &r.name, args).await {
            Ok(v) => CallToolResult::structured(v),
            Err((_, message)) => CallToolResult::error(vec![ContentBlock::text(message)]),
        }
        .into())
    }
    async fn list_resources(
        &self,
        _: Option<PaginatedRequestParams>,
        _: Context,
    ) -> Result<ListResourcesResult, ErrorData> {
        Ok(ListResourcesResult::with_all_items(vec![Resource::new(
            EVENTS,
            "Cabinet changes",
        )]))
    }
    async fn read_resource(
        &self,
        r: ReadResourceRequestParams,
        _: Context,
    ) -> Result<ReadResourceResponse, ErrorData> {
        if r.uri != EVENTS {
            return Err(ErrorData::invalid_params("Unknown resource", None));
        }
        let data = changes(self)
            .await
            .map_err(|_| ErrorData::internal_error("Audit unavailable", None))?;
        Ok(ReadResourceResult::new(vec![ResourceContents::text(data.to_string(), EVENTS)]).into())
    }
    fn accepted_subscription_filter(&self, r: &SubscriptionFilter) -> Option<SubscriptionFilter> {
        let mut f = r.supported_by(&self.get_info().capabilities);
        if let Some(uris) = &mut f.resource_subscriptions {
            uris.retain(|u| u == EVENTS);
        }
        Some(f)
    }
    async fn listen(&self, ctx: SubscriptionContext) -> Result<(), ErrorData> {
        let agent = identity(ctx.request_context())?;
        let mut stream = self.changes.subscribe();
        if ctx
            .accepted()
            .resource_subscriptions
            .as_ref()
            .is_none_or(Vec::is_empty)
        {
            return Ok(());
        }
        loop {
            let ttl = agent.2.map_or(Duration::from_secs(86400), |exp| {
                Duration::from_secs((exp - pg_store::epoch()).max(0) as u64)
            });
            tokio::select! {
                _=ctx.cancelled()=>break,
                _=tokio::time::sleep(ttl)=>break,
                _=stream.changed()=>{
                    let live:bool=sqlx::query_scalar("SELECT EXISTS(SELECT FROM agent_keys WHERE id=$1)").bind(agent.0).fetch_one(&self.db).await.unwrap_or(false);
                    if !live || ctx.sink().notify_resource_updated(EVENTS).await.is_err(){break}
                }
            }
        }
        Ok(())
    }
}

fn view(a: &App, id: &str, p: &Project) -> Value {
    json!({"project":id,"settings":p,"tag":format!(r#"<script async src="{}/v1.js" data-project="{id}"></script>"#,a.origin)})
}
fn patch(a: &App, id: &str, mut original: Value, fields: &JsonObject) -> Api<Project> {
    if fields.is_empty() {
        return Err(INVALID);
    }
    for (field, value) in fields {
        let slot = original.get_mut(field).ok_or(INVALID)?;
        *slot = value.clone();
    }
    let mut p: Project = serde_json::from_value(original).map_err(|_| INVALID)?;
    if fields.contains_key("origin") {
        if !p.origin.contains("://") {
            p.origin = format!("https://{}", p.origin.trim());
        }
        let u = reqwest::Url::parse(&p.origin).map_err(|_| INVALID)?;
        if !u.username().is_empty() || u.password().is_some() {
            return Err(INVALID);
        }
        p.origin = u.origin().ascii_serialization();
    }
    validate(a, id, &p)?;
    Ok(p)
}
async fn execute(a: &App, actor: &Agent, name: &str, args: Value) -> Api<Value> {
    if name == "projects_list" {
        let sites: Vec<(String, String)> =
            sqlx::query_as("SELECT id,settings::json->>'origin' FROM projects ORDER BY id")
                .fetch_all(&a.db)
                .await
                .map_err(|_| INTERNAL)?;
        return Ok(
            json!({"projects":sites.into_iter().map(|(id,origin)|json!({"project":id,"origin":origin})).collect::<Vec<_>>(),"models":a.profiles.iter().map(|p|&p.model).collect::<Vec<_>>()}),
        );
    }
    if name == "changes_list" {
        return changes(a).await;
    }
    let new = name == "project_create";
    let id = if new {
        auth::token()?
    } else {
        args["project"]
            .as_str()
            .filter(|id| slug(id))
            .ok_or(INVALID)?
            .to_owned()
    };
    let row = || args["id"].as_i64().ok_or(INVALID);
    if !new {
        let p = pg_store::load(&a.db, &id).await?;
        match name {
            "project_get" => return Ok(view(a, &id, &p)),
            "project_report" => return pg_store::report(&a.db, &id).await,
            "transcripts_list" => {
                return Ok(json!({"transcripts":pg_store::trace_list(&a.db,&id).await?}));
            }
            "transcript_get" => return pg_store::trace_get(&a.db, &id, row()?).await,
            "guests_list" => return Ok(json!({"guests":auth::guest_rows(&a.db,&id).await?.0})),
            "project_update" => (),
            "guest_invite" | "guest_revoke" | "project_delete" if args["confirm"] == true => (),
            _ => return Err(INVALID),
        }
    }
    let mut tx = a.db.begin().await.map_err(|_| INTERNAL)?;
    let mut fields = Vec::<String>::new();
    let current = if new {
        json!({"origin":"","name":"Помощник","model":a.profiles[0].model,"instructions":"","enabled":true,"analytics":false,"rybbit":"","monthly":1000000,"per_task":24000,"steps":12,"confirm":true,"transcripts":true,"request_kib":super::default_request_kib()})
    } else {
        let raw: String =
            sqlx::query_scalar("SELECT settings FROM projects WHERE id=$1 FOR UPDATE")
                .bind(&id)
                .fetch_optional(&mut *tx)
                .await
                .map_err(|_| INTERNAL)?
                .ok_or(DENIED)?;
        json!(serde_json::from_str::<Project>(&raw).map_err(|_| INTERNAL)?)
    };
    let result = match name {
        "project_create" | "project_update" => {
            let changes = args["settings"].as_object().ok_or(INVALID)?;
            fields = changes.keys().cloned().collect();
            let p = patch(a, &id, current.clone(), changes)?;
            super::traffic::check_settings(&current, &p)?;
            let sql = if new {
                "INSERT INTO projects(id,settings) VALUES($1,$2) RETURNING settings"
            } else {
                "UPDATE projects SET settings=$2 WHERE id=$1 RETURNING settings"
            };
            let raw: String = sqlx::query_scalar(sql)
                .bind(&id)
                .bind(json!(p).to_string())
                .fetch_one(&mut *tx)
                .await
                .map_err(|_| INTERNAL)?;
            view(a, &id, &serde_json::from_str(&raw).map_err(|_| INTERNAL)?)
        }
        "guest_invite" => {
            let key = auth::insert_invite(&mut tx, &id).await?;
            json!({"link":format!("{}/admin#invite={key}",a.origin)})
        }
        "guest_revoke" => {
            let n = sqlx::query("DELETE FROM viewers WHERE project=$1 AND id=$2")
                .bind(&id)
                .bind(row()?)
                .execute(&mut *tx)
                .await
                .map_err(|_| INTERNAL)?
                .rows_affected();
            json!({"revoked":n==1})
        }
        "project_delete" if id != "demo" => {
            sqlx::query("DELETE FROM viewers WHERE project=$1")
                .bind(&id)
                .execute(&mut *tx)
                .await
                .map_err(|_| INTERNAL)?;
            sqlx::query("DELETE FROM projects WHERE id=$1")
                .bind(&id)
                .execute(&mut *tx)
                .await
                .map_err(|_| INTERNAL)?;
            json!({"deleted":id})
        }
        _ => return Err(INVALID),
    };
    sqlx::query("INSERT INTO agent_log(actor,project,action,fields) VALUES($1,$2,$3,$4)")
        .bind(format!("{} #{}", actor.1, actor.0))
        .bind(id)
        .bind(name)
        .bind(fields)
        .execute(&mut *tx)
        .await
        .map_err(|_| INTERNAL)?;
    tx.commit().await.map_err(|_| INTERNAL)?;
    a.changes.send_replace(());
    Ok(result)
}
