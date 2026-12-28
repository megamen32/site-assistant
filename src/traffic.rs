use super::*;
use axum::extract::Query;
use reqwest::{Client, Url};

const OFFLINE: ErrResp = (StatusCode::SERVICE_UNAVAILABLE, "Rybbit недоступен");

// In managed mode only enable may introduce a tracking ID. Legacy settings
// remain editable without contacting Rybbit, even during an outage.
pub fn check_settings(old: &Value, p: &Project) -> Api<()> {
    if env::var_os("RYBBIT_ORG").is_some()
        && !p.rybbit.is_empty()
        && (old["origin"] != p.origin || old["rybbit"] != p.rybbit)
    {
        return Err(DENIED);
    }
    Ok(())
}

struct Rybbit {
    client: Client,
    base: String,
    org: String,
    key: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Site {
    id: String,
    site_id: u64,
    organization_id: String,
    domain: String,
    r#type: Option<String>,
}

fn domain(p: &Project) -> Api<String> {
    let url = Url::parse(&p.origin).map_err(|_| INVALID)?;
    if url.scheme() != "https"
        || url.origin().ascii_serialization() != p.origin
        || url.port().is_some()
    {
        return Err(INVALID);
    }
    Ok(url
        .domain()
        .filter(|s| s.contains('.') && !s.ends_with('.'))
        .ok_or(INVALID)?
        .to_owned())
}

impl Rybbit {
    fn config() -> Api<Self> {
        let setting = |name| env::var(name).ok().filter(|v| !v.is_empty()).ok_or(OFFLINE);
        let base = setting("RYBBIT_URL")?;
        let url = Url::parse(&base).map_err(|_| OFFLINE)?;
        let org = setting("RYBBIT_ORG")?;
        if !slug(&org)
            || url.origin().ascii_serialization() != base
            || !(url.scheme() == "https"
                || url.scheme() == "http" && url.host_str() == Some("127.0.0.1"))
        {
            return Err(OFFLINE);
        }
        let client = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(4))
            .build()
            .map_err(|_| OFFLINE)?;
        Ok(Self {
            base,
            org,
            key: setting("RYBBIT_KEY")?,
            client,
        })
    }

    async fn request(&self, b: reqwest::RequestBuilder) -> Api<Value> {
        let r = b.bearer_auth(&self.key).send().await.map_err(|_| OFFLINE)?;
        if !r.status().is_success() {
            return Err(OFFLINE);
        }
        r.json().await.map_err(|_| OFFLINE)
    }

    fn sites(&self) -> String {
        format!("{}/api/organizations/{}/sites", self.base, self.org)
    }

    async fn resolve(&self, host: &str, tracker: &str) -> Api<Option<Site>> {
        let mut data = self.request(self.client.get(self.sites())).await?;
        let sites: Vec<Site> = serde_json::from_value(data["sites"].take()).map_err(|_| OFFLINE)?;
        let mut matches = sites.into_iter().filter(|s| {
            s.domain.eq_ignore_ascii_case(host)
                && matches!(s.r#type.as_deref(), None | Some("web"))
                && (tracker.is_empty() || s.id == tracker)
        });
        match matches.next() {
            None if tracker.is_empty() => Ok(None),
            Some(s)
                if matches.next().is_none()
                    && s.organization_id == self.org
                    && s.site_id > 0
                    && s.id.len() == 12
                    && s.id.bytes().all(|b| b.is_ascii_hexdigit()) =>
            {
                Ok(Some(s))
            }
            _ => Err(DENIED),
        }
    }
}

async fn binding(a: &App, id: &str, p: &Project, api: &Rybbit) -> Api<Option<String>> {
    let row: Option<(String, String, Option<String>)> =
        sqlx::query_as("SELECT project,organization,tracker FROM traffic_sites WHERE origin=$1")
            .bind(&p.origin)
            .fetch_optional(&a.db)
            .await
            .map_err(|_| INTERNAL)?;
    match row {
        Some((project, org, tracker))
            if project == id
                && org == api.org
                && (p.rybbit.is_empty() || tracker.as_ref().is_none_or(|v| v == &p.rybbit)) =>
        {
            Ok(tracker)
        }
        Some(_) => Err(DENIED),
        None => Ok(None),
    }
}

pub async fn enable(State(a): State<App>, Path(id): Path<String>, h: HeaderMap) -> Js {
    a.owner(&h).await?;
    let p = load(&a.db, &id).await?;
    let host = domain(&p)?;
    let api = Rybbit::config()?;
    let saved = binding(&a, &id, &p, &api).await?;
    if saved.is_none() && sqlx::query_scalar::<_,bool>(
        "SELECT EXISTS(SELECT FROM projects WHERE id<>$1 AND settings::jsonb->>'origin'=$2 AND settings::jsonb->>'rybbit'<>'')"
    ).bind(&id).bind(&p.origin).fetch_one(&a.db).await.map_err(|_|INTERNAL)? {
        return Err(DENIED);
    }
    let expected = saved.as_deref().unwrap_or(&p.rybbit);
    let mut site = api.resolve(&host, expected).await?;
    let reserved=sqlx::query("INSERT INTO traffic_sites(project,origin,organization) VALUES($1,$2,$3) ON CONFLICT DO NOTHING")
        .bind(&id).bind(&p.origin).bind(&api.org).execute(&a.db).await.map_err(|_|INTERNAL)?.rows_affected()==1;
    if !reserved {
        binding(&a, &id, &p, &api).await?;
    }
    if site.is_none() {
        if reserved {
            // Never repeat a create after a timeout. The next enable lists again.
            let _ = api
                .request(
                    api.client
                        .post(api.sites())
                        .json(&json!({"domain":host,"name":host,"public":false})),
                )
                .await;
        }
        site = api.resolve(&host, expected).await?;
    }
    let Some(site) = site else {
        return Ok(Json(json!({"status":"pending"})));
    };
    let mut tx = a.db.begin().await.map_err(|_| INTERNAL)?;
    let updated=sqlx::query("UPDATE projects SET settings=(settings::jsonb || jsonb_build_object('rybbit',$2::text,'analytics',true))::text WHERE id=$1 AND settings::jsonb->>'origin'=$3 AND coalesce(settings::jsonb->>'rybbit','') IN ($4,$2)")
        .bind(&id).bind(&site.id).bind(&p.origin).bind(&p.rybbit).execute(&mut *tx).await.map_err(|_|INTERNAL)?;
    let bound=sqlx::query("UPDATE traffic_sites SET tracker=$1 WHERE project=$2 AND origin=$3 AND organization=$4 AND (tracker IS NULL OR tracker=$1)")
        .bind(&site.id).bind(&id).bind(&p.origin).bind(&api.org).execute(&mut *tx).await.map_err(|_|DENIED)?;
    if updated.rows_affected() != 1 || bound.rows_affected() != 1 {
        return Err(DENIED);
    }
    tx.commit().await.map_err(|_| INTERNAL)?;
    a.changes.send_replace(());
    Ok(Json(json!({"status":"enabled","rybbit":site.id})))
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Range {
    from: String,
    to: String,
    timezone: String,
}

fn rows(data: &Value, field: &str) -> Api<Vec<Value>> {
    data["data"]["data"]
        .as_array()
        .ok_or(OFFLINE)?
        .iter()
        .take(10)
        .map(|r| {
            let value = r["value"]
                .as_str()
                .ok_or(OFFLINE)?
                .split(['?', '#'])
                .next()
                .unwrap_or_default();
            Ok(json!({"value":value,"count":r[field].as_u64().ok_or(OFFLINE)?}))
        })
        .collect()
}

async fn summary(a: &App, id: &str, p: &Project, range: &Range, owner: bool) -> Js {
    let api = Rybbit::config()?;
    let host = domain(p)?;
    if binding(a, id, p, &api).await?.is_none() {
        return Ok(Json(json!({"status":"unlinked"})));
    }
    let site = api.resolve(&host, &p.rybbit).await?.ok_or(DENIED)?;
    let filters = json!([{"parameter":"hostname","type":"equals","value":[host]}]).to_string();
    let get = |path: &str| {
        api.client
            .get(format!("{}/api/sites/{}/{path}", api.base, site.site_id))
            .query(&[
                ("start_date", &range.from),
                ("end_date", &range.to),
                ("time_zone", &range.timezone),
                ("filters", &filters),
            ])
    };
    let metric =
        |param: &str| api.request(get("metric").query(&[("parameter", param), ("limit", "10")]));
    let (overview, sources, pages) = tokio::try_join!(
        api.request(get("overview")),
        metric("referrer"),
        metric("pathname")
    )?;
    let visitors = overview["data"]["users"].as_u64().ok_or(OFFLINE)?;
    let views = overview["data"]["pageviews"].as_u64().ok_or(OFFLINE)?;
    let mut result = json!({"range":range,"status":if views==0 && visitors==0 {"empty"}else{"ok"},"visitors":visitors,"views":views,"sources":rows(&sources,"count")?,"pages":rows(&pages,"pageviews")?});
    if owner {
        result["dashboard"] = json!(format!("{}/{}/main", api.base, site.site_id));
    }
    Ok(Json(result))
}

pub async fn report(
    State(a): State<App>,
    Path(id): Path<String>,
    h: HeaderMap,
    Query(range): Query<Range>,
) -> Js {
    let scope = auth::scope(&a, &h).await?;
    if scope.as_ref().is_some_and(|v| v != &id) {
        return Err(DENIED);
    }
    let p = load(&a.db, &id).await?;
    let valid=sqlx::query_scalar::<_,bool>("SELECT to_char($1::text::date,'YYYY-MM-DD')=$1 AND to_char($2::text::date,'YYYY-MM-DD')=$2 AND $2::text::date-$1::text::date BETWEEN 0 AND 365 AND EXISTS(SELECT FROM pg_timezone_names WHERE name=$3)")
        .bind(&range.from).bind(&range.to).bind(&range.timezone).fetch_one(&a.db).await.map_err(|_|INVALID)?;
    if !valid {
        return Err(INVALID);
    }
    if !p.analytics || p.rybbit.is_empty() {
        return Ok(Json(json!({"status":"disabled"})));
    }
    match summary(&a, &id, &p, &range, scope.is_none()).await {
        Err(OFFLINE) => Ok(Json(json!({"status":"unavailable"}))),
        other => other,
    }
}
