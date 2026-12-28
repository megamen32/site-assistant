use super::{
    Api, App, DENIED, INTERNAL, INVALID, Js,
    auth::{digest, token},
    pg_store::epoch,
};
use axum::{
    Form, Json, Router,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Redirect},
    routing::{delete, get, post},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use reqwest::Url;
use serde::Deserialize;
use serde_json::json;
use sqlx::Row;

pub fn routes() -> Router<App> {
    Router::new()
        .route("/.well-known/oauth-protected-resource/mcp", get(resource))
        .route("/.well-known/oauth-protected-resource", get(resource))
        .route("/.well-known/oauth-authorization-server", get(metadata))
        .route("/oauth/register", post(register))
        .route("/oauth/authorize", get(authorize))
        .route("/oauth/token", post(exchange))
        .route("/admin/approve", post(approve))
        .route("/admin/agents", get(keys).post(issue))
        .route("/admin/agents/{id}", delete(revoke))
        .layer(axum::middleware::map_response(
            |mut r: axum::response::Response| async move {
                r.headers_mut().insert(
                    "cache-control",
                    axum::http::HeaderValue::from_static("no-store"),
                );
                r
            },
        ))
}
async fn resource(State(a): State<App>) -> Js {
    Ok(Json(
        json!({"resource":format!("{}/mcp",a.origin),"authorization_servers":[a.origin],"bearer_methods_supported":["header"],"scopes_supported":["cabinet"]}),
    ))
}
async fn metadata(State(a): State<App>) -> Js {
    let base = a.origin;
    Ok(Json(
        json!({"issuer":base,"authorization_endpoint":format!("{base}/oauth/authorize"),"token_endpoint":format!("{base}/oauth/token"),"registration_endpoint":format!("{base}/oauth/register"),"response_types_supported":["code"],"grant_types_supported":["authorization_code","refresh_token"],"code_challenge_methods_supported":["S256"],"token_endpoint_auth_methods_supported":["none"],"scopes_supported":["cabinet"]}),
    ))
}
#[derive(Deserialize)]
struct Registration {
    client_name: Option<String>,
    redirect_uris: Vec<String>,
}
fn redirect(s: &str) -> Api<Url> {
    let u = Url::parse(s).map_err(|_| INVALID)?;
    if u.fragment().is_some()
        || !u.username().is_empty()
        || u.password().is_some()
        || !(u.scheme() == "https"
            || u.scheme() == "http"
                && matches!(u.host_str(), Some("127.0.0.1" | "[::1]" | "localhost")))
    {
        return Err(INVALID);
    }
    Ok(u)
}
async fn register(
    State(a): State<App>,
    Json(r): Json<Registration>,
) -> Result<impl IntoResponse, super::ErrResp> {
    if r.redirect_uris.is_empty() {
        return Err(INVALID);
    }
    for u in &r.redirect_uris {
        redirect(u)?;
    }
    let id = token()?;
    let name = r.client_name.unwrap_or_else(|| "MCP".into());
    sqlx::query("INSERT INTO agent_clients(id,redirects,name) VALUES($1,$2,$3)")
        .bind(&id)
        .bind(&r.redirect_uris)
        .bind(&name)
        .execute(&a.db)
        .await
        .map_err(|_| INTERNAL)?;
    Ok((
        StatusCode::CREATED,
        Json(
            json!({"client_id":id,"client_name":name,"redirect_uris":r.redirect_uris,"token_endpoint_auth_method":"none","grant_types":["authorization_code","refresh_token"],"response_types":["code"]}),
        ),
    ))
}
#[derive(Deserialize)]
struct Consent {
    client_id: String,
    redirect_uri: String,
    code_challenge: String,
    code_challenge_method: String,
    response_type: String,
    state: Option<String>,
    resource: Option<String>,
    scope: Option<String>,
}
fn valid_resource(a: &App, resource: Option<&str>) -> bool {
    resource.is_none_or(|r| r == format!("{}/mcp", a.origin))
}
async fn client(a: &App, c: &Consent) -> Api<String> {
    if c.response_type != "code"
        || c.code_challenge_method != "S256"
        || URL_SAFE_NO_PAD
            .decode(&c.code_challenge)
            .map_or(true, |v| v.len() != 32)
        || !valid_resource(a, c.resource.as_deref())
        || c.scope
            .as_deref()
            .is_some_and(|s| !matches!(s, "" | "cabinet"))
    {
        return Err(INVALID);
    }
    sqlx::query_scalar("SELECT name FROM agent_clients WHERE id=$1 AND $2=ANY(redirects)")
        .bind(&c.client_id)
        .bind(&c.redirect_uri)
        .fetch_optional(&a.db)
        .await
        .map_err(|_| INTERNAL)?
        .ok_or(INVALID)
}
async fn authorize(
    State(a): State<App>,
    Query(c): Query<Consent>,
    uri: axum::http::Uri,
) -> Api<Redirect> {
    client(&a, &c).await?;
    Ok(Redirect::to(&format!(
        "/admin?{}#access",
        uri.query().ok_or(INVALID)?
    )))
}
async fn approve(State(a): State<App>, h: HeaderMap, Json(c): Json<Consent>) -> Js {
    super::auth::check(&a, &h).await?;
    client(&a, &c).await?;
    let code = token()?;
    let mut dest = redirect(&c.redirect_uri)?;
    sqlx::query("DELETE FROM agent_codes WHERE expires<=$1")
        .bind(epoch())
        .execute(&a.db)
        .await
        .map_err(|_| INTERNAL)?;
    sqlx::query("INSERT INTO agent_codes VALUES($1,$2,$3,$4,$5)")
        .bind(digest(&code).as_ref())
        .bind(c.client_id)
        .bind(c.redirect_uri)
        .bind(c.code_challenge)
        .bind(epoch() + 300)
        .execute(&a.db)
        .await
        .map_err(|_| INTERNAL)?;
    dest.query_pairs_mut().append_pair("code", &code);
    if let Some(s) = c.state {
        dest.query_pairs_mut().append_pair("state", &s);
    }
    Ok(Json(json!({"redirect":dest.as_str()})))
}
#[derive(Deserialize)]
struct Grant {
    client_id: String,
    grant_type: String,
    code: Option<String>,
    code_verifier: Option<String>,
    redirect_uri: Option<String>,
    refresh_token: Option<String>,
    resource: Option<String>,
}
async fn exchange(State(a): State<App>, Form(g): Form<Grant>) -> axum::response::Response {
    match redeem(&a, g).await {
        Ok(body) => body.into_response(),
        Err(e) if e == INTERNAL => e.into_response(),
        Err(_) => (
            StatusCode::BAD_REQUEST,
            Json(json!({"error":"invalid_grant"})),
        )
            .into_response(),
    }
}
async fn redeem(a: &App, g: Grant) -> Js {
    if !valid_resource(a, g.resource.as_deref()) {
        return Err(INVALID);
    }
    let (key, refresh) = (token()?, token()?);
    let now = epoch();
    let mut tx = a.db.begin().await.map_err(|_| INTERNAL)?;
    let q = match g.grant_type.as_str() {
        "authorization_code" => {
            let v = g.code_verifier.ok_or(INVALID)?;
            if !(43..=128).contains(&v.len())
                || !v
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-._~".contains(&b))
            {
                return Err(INVALID);
            }
            let challenge = URL_SAFE_NO_PAD.encode(digest(&v).as_ref());
            sqlx::query("DELETE FROM agent_codes WHERE digest=$1 AND client=$2 AND redirect=$3 AND challenge=$4 AND expires>$5 RETURNING client").bind(digest(&g.code.ok_or(INVALID)?).as_ref()).bind(&g.client_id).bind(g.redirect_uri).bind(challenge).bind(now).fetch_optional(&mut *tx).await.map_err(|_|INTERNAL)?.ok_or(INVALID)?;
            sqlx::query(
                "INSERT INTO agent_keys(name,digest,refresh,expires,refresh_until,client) SELECT 'OAuth: '||name,$1,$2,$3,$4,id FROM agent_clients WHERE id=$5",
            )
        }
        "refresh_token" => sqlx::query(
            "UPDATE agent_keys SET digest=$1,refresh=$2,expires=$3,refresh_until=$4 WHERE client=$5 AND refresh=$6 AND refresh_until>$7",
        ),
        _ => return Err(INVALID),
    };
    let q = q
        .bind(digest(&key).as_ref().to_vec())
        .bind(digest(&refresh).as_ref().to_vec())
        .bind(now + 3600)
        .bind(now + 30 * 86400)
        .bind(g.client_id);
    let q = if g.grant_type == "refresh_token" {
        q.bind(digest(&g.refresh_token.ok_or(INVALID)?).as_ref().to_vec())
            .bind(now)
    } else {
        q
    };
    if q.execute(&mut *tx)
        .await
        .map_err(|_| INTERNAL)?
        .rows_affected()
        != 1
    {
        return Err(INVALID);
    }
    tx.commit().await.map_err(|_| INTERNAL)?;
    Ok(Json(
        json!({"access_token":key,"token_type":"Bearer","refresh_token":refresh,"expires_in":3600,"scope":"cabinet"}),
    ))
}
#[derive(Deserialize)]
struct Key {
    name: String,
}
async fn issue(State(a): State<App>, h: HeaderMap, Json(k): Json<Key>) -> Js {
    a.owner(&h).await?;
    if k.name.trim().is_empty() {
        return Err(INVALID);
    }
    let key = token()?;
    let id: i64 =
        sqlx::query_scalar("INSERT INTO agent_keys(name,digest) VALUES($1,$2) RETURNING id")
            .bind(k.name.trim())
            .bind(digest(&key).as_ref())
            .fetch_one(&a.db)
            .await
            .map_err(|_| INTERNAL)?;
    Ok(Json(json!({"token":key,"id":id})))
}
async fn keys(State(a): State<App>, h: HeaderMap) -> Js {
    a.owner(&h).await?;
    let keys: Vec<(i64, String)> =
        sqlx::query_as("SELECT id,name FROM agent_keys ORDER BY id DESC")
            .fetch_all(&a.db)
            .await
            .map_err(|_| INTERNAL)?;
    let log:Vec<String>=sqlx::query_scalar("SELECT at::text||' · '||actor||' · '||action||' · '||project||' · '||array_to_string(fields,', ') FROM agent_log ORDER BY seq DESC LIMIT 100").fetch_all(&a.db).await.map_err(|_|INTERNAL)?;
    Ok(Json(json!({"keys":keys,"log":log})))
}
async fn revoke(State(a): State<App>, Path(id): Path<i64>, h: HeaderMap) -> Js {
    a.owner(&h).await?;
    sqlx::query("DELETE FROM agent_keys WHERE id=$1")
        .bind(id)
        .execute(&a.db)
        .await
        .map_err(|_| INTERNAL)?;
    a.changes.send_replace(());
    Ok(Json(json!({"revoked":true})))
}
pub async fn actor(a: &App, h: &HeaderMap) -> Api<(i64, String, Option<i64>)> {
    let key = h
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .ok_or(DENIED)?;
    let r=sqlx::query("SELECT id,name,expires FROM agent_keys WHERE digest=$1 AND (expires IS NULL OR expires>$2)").bind(digest(key).as_ref()).bind(epoch()).fetch_optional(&a.db).await.map_err(|_|INTERNAL)?.ok_or(DENIED)?;
    Ok((r.get(0), r.get(1), r.get(2)))
}
