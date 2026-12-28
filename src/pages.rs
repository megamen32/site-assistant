use axum::{
    Router,
    http::{StatusCode, header},
    response::{Html, IntoResponse},
    routing::get,
};

const SDK: &str = include_str!(concat!(env!("OUT_DIR"), "/v1.js"));
const AGENT: &str = include_str!(concat!(env!("OUT_DIR"), "/agent.js"));
const MARKDOWN: &str = concat!(
    "/*!\n",
    include_str!("../node_modules/markdown-it/LICENSE"),
    "\n*/\n",
    include_str!(concat!(env!("OUT_DIR"), "/markdown.js"))
);

pub fn export_widget() {
    std::fs::write("v1.js", SDK).expect("export widget");
    std::fs::write("agent.js", AGENT).expect("export agent");
    std::fs::write("markdown.js", MARKDOWN).expect("export markdown");
}

fn script(body: impl IntoResponse) -> impl IntoResponse {
    (
        [
            (header::CONTENT_TYPE, "text/javascript; charset=utf-8"),
            (header::ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
            (header::CACHE_CONTROL, "no-cache"),
        ],
        body,
    )
}

async fn dev(file: &'static str, bundled: &'static str) -> impl IntoResponse {
    let dir = std::env::var("DEV_DIR").unwrap_or_else(|_| "dev".to_owned());
    match tokio::task::spawn_blocking(move || std::fs::read(std::path::Path::new(&dir).join(file)))
        .await
    {
        Ok(Ok(body)) => script(body).into_response(),
        Ok(Err(e)) if e.kind() == std::io::ErrorKind::NotFound => script(bundled).into_response(),
        _ => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

pub fn routes() -> Router<super::App> {
    Router::new()
        .route(
            "/widget.js",
            get(|| async { script(include_str!(concat!(env!("OUT_DIR"), "/loader.js"))) }),
        )
        .route("/v1.js", get(|| async { script(SDK) }))
        .route("/agent.js", get(|| async { script(AGENT) }))
        .route("/markdown.js", get(|| async { script(MARKDOWN) }))
        .route("/dev.js", get(|| dev("v1.js", SDK)))
        .route("/dev-agent.js", get(|| dev("agent.js", AGENT)))
        .route("/dev-markdown.js", get(|| dev("markdown.js", MARKDOWN)))
        .route(
            "/",
            get(|| async { Html(include_str!("../web/landing.html")) }),
        )
        .route(
            "/demo",
            get(|| async { Html(include_str!("../web/index.html")) }),
        )
        .route(
            "/admin",
            get(|| async {
                (
                    [
                        ("content-security-policy", "frame-ancestors 'none'"),
                        ("referrer-policy", "no-referrer"),
                    ],
                    Html(include_str!("../web/admin.html")),
                )
            }),
        )
        .route(
            "/landing",
            get(|uri: axum::http::Uri| async move {
                let target = uri
                    .query()
                    .map_or_else(|| "/".to_owned(), |q| format!("/?{q}"));
                axum::response::Redirect::temporary(&target)
            }),
        )
        .route(
            "/landing/report",
            get(|| async { Html(include_str!("../web/admin.html")) }),
        )
        .route(
            "/landing/demo",
            get(|| async { Html(include_str!("../web/trial.html")) }),
        )
        .route(
            "/trial.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!(concat!(env!("OUT_DIR"), "/trial.js")),
                )
            }),
        )
        .route(
            "/landing.css",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
                    include_str!("../web/landing.css"),
                )
            }),
        )
        .route(
            "/landing.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!(concat!(env!("OUT_DIR"), "/landing.js")),
                )
            }),
        )
        .route(
            "/landing2",
            get(|| async { axum::response::Redirect::temporary("/#example") }),
        )
        .route(
            "/landing2.css",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
                    include_str!("../web/landing2.css"),
                )
            }),
        )
        .route(
            "/landing2.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!(concat!(env!("OUT_DIR"), "/landing2.js")),
                )
            }),
        )
        .route(
            "/admin.css",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
                    concat!(
                        include_str!("../web/charts.css"),
                        include_str!("../web/admin.css")
                    ),
                )
            }),
        )
        .route(
            "/admin.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!(concat!(env!("OUT_DIR"), "/admin.js")),
                )
            }),
        )
}
