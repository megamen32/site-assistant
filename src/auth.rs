use super::pg_store::epoch;
use super::{Api, App, DENIED, INTERNAL, INVALID, Js, load};
use axum::extract::Path;
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
};
use ring::{
    digest, pbkdf2,
    rand::{SecureRandom, SystemRandom},
};
use serde::Deserialize;
use serde_json::json;
use sqlx::{PgPool, Row};
use std::{io, num::NonZeroU32};

const ROUNDS: NonZeroU32 = NonZeroU32::new(600_000).unwrap();
const TTL: i64 = 30 * 86400;
const WRONG: (StatusCode, &str) = (StatusCode::UNAUTHORIZED, "Неверный логин или пароль");

fn random<const N: usize>() -> io::Result<[u8; N]> {
    let mut bytes = [0; N];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| io::Error::other("random source"))?;
    Ok(bytes)
}

pub async fn set_password(db: &PgPool) -> io::Result<()> {
    let mut input = String::new();
    io::stdin().read_line(&mut input)?;
    let password = input.trim_end_matches(['\r', '\n']);
    if password.trim().is_empty() || password.len() > 1024 {
        return Err(io::Error::other("Нужен непустой пароль до 1024 байт"));
    }
    let (salt, hash) = derive(password)?;
    let mut tx = db.begin().await.map_err(io::Error::other)?;
    sqlx::query("SELECT pg_advisory_xact_lock(820556113)")
        .execute(&mut *tx)
        .await
        .map_err(io::Error::other)?;
    sqlx::query("INSERT INTO owner_login VALUES(1,$1,$2) ON CONFLICT(id) DO UPDATE SET salt=EXCLUDED.salt,hash=EXCLUDED.hash")
        .bind(salt.as_slice()).bind(hash.as_slice()).execute(&mut *tx).await.map_err(io::Error::other)?;
    sqlx::query("DELETE FROM owner_sessions")
        .execute(&mut *tx)
        .await
        .map_err(io::Error::other)?;
    tx.commit().await.map_err(io::Error::other)
}

fn derive(password: &str) -> io::Result<([u8; 16], [u8; 32])> {
    let salt = random::<16>()?;
    let mut hash = [0; 32];
    pbkdf2::derive(
        pbkdf2::PBKDF2_HMAC_SHA256,
        ROUNDS,
        &salt,
        password.as_bytes(),
        &mut hash,
    );
    Ok((salt, hash))
}

pub(crate) fn digest(key: &str) -> digest::Digest {
    digest::digest(&digest::SHA256, key.as_bytes())
}

fn browser(h: &HeaderMap) -> Api<()> {
    if h.get("x-site-assistant").is_some_and(|v| v == "admin") {
        Ok(())
    } else {
        Err(DENIED)
    }
}

fn session(h: &HeaderMap) -> Option<digest::Digest> {
    h.get("cookie")?
        .to_str()
        .ok()?
        .split(';')
        .find_map(|c| c.trim().strip_prefix("sa_session=").map(digest))
}

pub async fn check(a: &App, h: &HeaderMap) -> Api<()> {
    browser(h)?;
    let key = session(h).ok_or(DENIED)?;
    let valid: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM owner_sessions WHERE digest=$1 AND expires>$2)",
    )
    .bind(key.as_ref())
    .bind(epoch())
    .fetch_one(&a.db)
    .await
    .map_err(|_| INTERNAL)?;
    if valid { Ok(()) } else { Err(DENIED) }
}

#[derive(Deserialize)]
pub struct Credentials {
    username: String,
    password: String,
    invite: Option<String>,
}

pub(crate) fn token() -> Api<String> {
    Ok(random::<32>()
        .map_err(|_| INTERNAL)?
        .map(|b| format!("{b:02x}"))
        .concat())
}

pub async fn scope(a: &App, h: &HeaderMap) -> Api<Option<String>> {
    match a.owner(h).await {
        Ok(()) => return Ok(None),
        Err(e) if e == INTERNAL => return Err(e),
        Err(_) => {}
    }
    browser(h)?;
    let key = session(h).ok_or(DENIED)?;
    sqlx::query_scalar("SELECT project FROM viewer_sessions s JOIN viewers v ON s.viewer=v.id WHERE s.digest=$1 AND s.expires>$2")
        .bind(key.as_ref()).bind(epoch()).fetch_optional(&a.db).await.map_err(|_|INTERNAL)?.map(Some).ok_or(DENIED)
}
pub async fn viewers(State(a): State<App>, h: HeaderMap, Path(project): Path<String>) -> Js {
    a.owner(&h).await?;
    guest_rows(&a.db, &project).await
}
pub async fn guest_rows(db: &PgPool, project: &str) -> Js {
    let rows=sqlx::query("SELECT id,username FROM viewers WHERE project=$1 AND (invite IS NULL OR expires>$2) ORDER BY id DESC")
        .bind(project).bind(epoch()).fetch_all(db).await.map_err(|_|INTERNAL)?;
    Ok(Json(json!(
        rows.into_iter()
            .map(|r| json!({"id":r.get::<i64,_>(0),"name":r.get::<Option<String>,_>(1)}))
            .collect::<Vec<_>>()
    )))
}
pub async fn invite(State(a): State<App>, h: HeaderMap, Path(project): Path<String>) -> Js {
    a.owner(&h).await?;
    load(&a.db, &project).await?;
    let key = insert_invite(&mut *a.db.acquire().await.map_err(|_| INTERNAL)?, &project).await?;
    Ok(Json(json!({"invite":key})))
}
pub async fn insert_invite(db: &mut sqlx::PgConnection, project: &str) -> Api<String> {
    let key = token()?;
    sqlx::query("INSERT INTO viewers(project,invite,expires) VALUES($1,$2,$3)")
        .bind(project)
        .bind(digest(&key).as_ref())
        .bind(epoch() + 86400)
        .execute(db)
        .await
        .map_err(|_| INTERNAL)?;
    Ok(key)
}
pub async fn revoke(
    State(a): State<App>,
    h: HeaderMap,
    Path((project, id)): Path<(String, i64)>,
) -> Js {
    a.owner(&h).await?;
    sqlx::query("DELETE FROM viewers WHERE project=$1 AND id=$2")
        .bind(project)
        .bind(id)
        .execute(&a.db)
        .await
        .map_err(|_| INTERNAL)?;
    Ok(Json(json!({"revoked":true})))
}

async fn viewer_login(
    a: &App,
    c: Credentials,
    slot: tokio::sync::OwnedSemaphorePermit,
) -> Api<Cookie> {
    let name = c.username.trim();
    if name.is_empty()
        || name.len() > 64
        || name.eq_ignore_ascii_case("admin")
        || c.password.trim().is_empty()
        || c.password.len() > 1024
    {
        return Err(INVALID);
    }
    let pw = c.password;
    let key = token()?;
    let id = if let Some(invite) = c.invite {
        let (salt, hash) = tokio::task::spawn_blocking(move || {
            let _slot = slot;
            derive(&pw)
        })
        .await
        .map_err(|_| INTERNAL)?
        .map_err(|_| INTERNAL)?;
        sqlx::query_scalar("UPDATE viewers SET username=$1,salt=$2,hash=$3,invite=NULL WHERE invite=$4 AND expires>$5 RETURNING id")
            .bind(name).bind(salt.as_slice()).bind(hash.as_slice()).bind(digest(&invite).as_ref()).bind(epoch())
            .fetch_optional(&a.db).await.map_err(|e|if e.as_database_error().is_some_and(|x|x.is_unique_violation()){
                (StatusCode::CONFLICT,"Логин занят")
            }else{INTERNAL})?.ok_or((StatusCode::BAD_REQUEST,"Ссылка недействительна или уже использована"))?
    } else {
        let (id, salt, hash): (i64, Vec<u8>, Vec<u8>) =
            sqlx::query_as("SELECT id,salt,hash FROM viewers WHERE username=$1")
                .bind(name)
                .fetch_optional(&a.db)
                .await
                .map_err(|_| INTERNAL)?
                .ok_or(WRONG)?;
        tokio::task::spawn_blocking(move || {
            let _slot = slot;
            pbkdf2::verify(
                pbkdf2::PBKDF2_HMAC_SHA256,
                ROUNDS,
                &salt,
                pw.as_bytes(),
                &hash,
            )
        })
        .await
        .map_err(|_| INTERNAL)?
        .map_err(|_| WRONG)?;
        id
    };
    let mut tx = a.db.begin().await.map_err(|_| INTERNAL)?;
    sqlx::query("DELETE FROM viewer_sessions WHERE expires<=$1")
        .bind(epoch())
        .execute(&mut *tx)
        .await
        .map_err(|_| INTERNAL)?;
    sqlx::query("INSERT INTO viewer_sessions VALUES($1,$2,$3)")
        .bind(digest(&key).as_ref())
        .bind(epoch() + TTL)
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(|_| INTERNAL)?;
    tx.commit().await.map_err(|_| INTERNAL)?;
    Ok(cookie(a, &key, TTL))
}

type Cookie = [(&'static str, String); 2];
fn cookie(a: &App, key: &str, age: i64) -> Cookie {
    let secure = if a.secure { "; Secure" } else { "" };
    [
        (
            "set-cookie",
            format!(
                "sa_session={key}; Path=/admin; Max-Age={age}; HttpOnly; SameSite=Strict{secure}"
            ),
        ),
        ("cache-control", "no-store".into()),
    ]
}

pub async fn login(State(a): State<App>, h: HeaderMap, Json(c): Json<Credentials>) -> Api<Cookie> {
    browser(&h)?;
    let slot = a.login_slots.clone().try_acquire_owned().map_err(|_| {
        (
            StatusCode::TOO_MANY_REQUESTS,
            "Повторите вход через несколько секунд",
        )
    })?;
    if c.invite.is_some() || c.username != "admin" {
        return viewer_login(&a, c, slot).await;
    }
    let account: Option<(Vec<u8>, Vec<u8>)> =
        sqlx::query_as("SELECT salt,hash FROM owner_login WHERE id=1")
            .fetch_optional(&a.db)
            .await
            .map_err(|_| INTERNAL)?;
    let salt = account.as_ref().map(|(salt, _)| salt.clone());
    let legacy = a.admin.clone();
    let verified = tokio::task::spawn_blocking(move || {
        let _slot = slot;
        // Existing installations keep access only until the first password is set.
        let Some((salt, hash)) = account else {
            return !legacy.is_empty() && c.username == "admin" && c.password == *legacy;
        };
        pbkdf2::verify(
            pbkdf2::PBKDF2_HMAC_SHA256,
            ROUNDS,
            &salt,
            c.password.as_bytes(),
            &hash,
        )
        .is_ok()
            && c.username == "admin"
    })
    .await
    .map_err(|_| INTERNAL)?;
    if !verified {
        return Err(WRONG);
    }
    let key = token()?;
    let mut tx = a.db.begin().await.map_err(|_| INTERNAL)?;
    sqlx::query("SELECT pg_advisory_xact_lock(820556113)")
        .execute(&mut *tx)
        .await
        .map_err(|_| INTERNAL)?;
    sqlx::query("DELETE FROM owner_sessions WHERE expires<=$1")
        .bind(epoch())
        .execute(&mut *tx)
        .await
        .map_err(|_| INTERNAL)?;
    let n=sqlx::query("INSERT INTO owner_sessions SELECT $1,$2 WHERE (SELECT salt FROM owner_login WHERE id=1) IS NOT DISTINCT FROM $3")
        .bind(digest(&key).as_ref()).bind(epoch()+TTL).bind(salt).execute(&mut *tx).await.map_err(|_|INTERNAL)?.rows_affected();
    if n != 1 {
        return Err(WRONG);
    }
    tx.commit().await.map_err(|_| INTERNAL)?;
    Ok(cookie(&a, &key, TTL))
}

pub async fn logout(State(a): State<App>, h: HeaderMap) -> Api<Cookie> {
    browser(&h)?;
    if let Some(key) = session(&h) {
        let mut tx = a.db.begin().await.map_err(|_| INTERNAL)?;
        sqlx::query("DELETE FROM viewer_sessions WHERE digest=$1")
            .bind(key.as_ref())
            .execute(&mut *tx)
            .await
            .map_err(|_| INTERNAL)?;
        sqlx::query("DELETE FROM owner_sessions WHERE digest=$1")
            .bind(key.as_ref())
            .execute(&mut *tx)
            .await
            .map_err(|_| INTERNAL)?;
        tx.commit().await.map_err(|_| INTERNAL)?;
    }
    Ok(cookie(&a, "", 0))
}
