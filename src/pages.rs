use axum::{Router, http::header, response::Html, routing::get};

pub fn routes() -> Router<super::App> {
    Router::new()
        .route(
            "/",
            get(|| async { Html(include_str!("../web/index.html")) }),
        )
        .route(
            "/admin",
            get(|| async { Html(include_str!("../web/admin.html")) }),
        )
        .route(
            "/landing",
            get(|| async { Html(include_str!("../web/landing.html")) }),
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
}
