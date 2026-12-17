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
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::json;
use std::{io, num::NonZeroU32};

const ROUNDS: NonZeroU32 = NonZeroU32::new(600_000).unwrap();
const TTL: i64 = 30 * 86400;
const WRONG: (StatusCode, &str) = (StatusCode::UNAUTHORIZED, "Неверный логин или пароль");

pub fn init(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS owner_login(id INTEGER PRIMARY KEY CHECK(id=1),salt BLOB NOT NULL,hash BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS owner_sessions(digest BLOB PRIMARY KEY,expires INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS viewers(id INTEGER PRIMARY KEY AUTOINCREMENT,project TEXT NOT NULL,invite BLOB UNIQUE,expires INTEGER NOT NULL,username TEXT UNIQUE,salt BLOB,hash BLOB);
        CREATE TABLE IF NOT EXISTS viewer_sessions(digest BLOB PRIMARY KEY,expires INTEGER NOT NULL,viewer INTEGER NOT NULL REFERENCES viewers(id) ON DELETE CASCADE);")
}

fn random<const N: usize>() -> io::Result<[u8; N]> {
    let mut bytes = [0; N];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| io::Error::other("random source"))?;
    Ok(bytes)
}

pub fn set_password(path: &str) -> io::Result<()> {
    let mut input = String::new();
    io::stdin().read_line(&mut input)?;
    let password = input.trim_end_matches(['\r', '\n']);
    if password.trim().is_empty() || password.len() > 1024 {
        return Err(io::Error::other("Нужен непустой пароль до 1024 байт"));
    }
    let (salt, hash) = derive(password)?;
    let mut db = Connection::open(path).map_err(io::Error::other)?;
    init(&db).map_err(io::Error::other)?;
    let tx = db.transaction().map_err(io::Error::other)?;
    tx.execute(
        "INSERT OR REPLACE INTO owner_login VALUES(1,?,?)",
        params![salt, hash],
    )
    .map_err(io::Error::other)?;
    tx.execute("DELETE FROM owner_sessions", [])
        .map_err(io::Error::other)?;
    tx.commit().map_err(io::Error::other)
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

fn digest(key: &str) -> digest::Digest {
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

pub fn check(a: &App, h: &HeaderMap) -> Api<()> {
    browser(h)?;
    let key = session(h).ok_or(DENIED)?;
    let valid: bool = a
        .db()?
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM owner_sessions WHERE digest=? AND expires>unixepoch())",
            [key.as_ref()],
            |r| r.get(0),
        )
        .map_err(|_| INTERNAL)?;
    if valid { Ok(()) } else { Err(DENIED) }
}

#[derive(Deserialize)]
pub struct Credentials {
    username: String,
    password: String,
    invite: Option<String>,
}

fn token() -> Api<String> {
    Ok(random::<32>()
        .map_err(|_| INTERNAL)?
        .map(|b| format!("{b:02x}"))
        .concat())
}

pub fn scope(a: &App, h: &HeaderMap) -> Api<Option<String>> {
    if a.owner(h).is_ok() {
        return Ok(None);
    }
    browser(h)?;
    let key = session(h).ok_or(DENIED)?;
    a.db()?.query_row("SELECT project FROM viewer_sessions s JOIN viewers v ON s.viewer=v.id WHERE s.digest=? AND s.expires>unixepoch()",[key.as_ref()],|r|r.get(0)).map(Some).map_err(|_|DENIED)
}

pub async fn viewers(State(a): State<App>, h: HeaderMap, Path(project): Path<String>) -> Js {
    a.owner(&h)?;
    let db = a.db()?;
    let mut stmt=db.prepare("SELECT id,username FROM viewers WHERE project=? AND (invite IS NULL OR expires>unixepoch()) ORDER BY id DESC").map_err(|_|INTERNAL)?;
    let rows = stmt
        .query_map([project], |r| {
            Ok(json!({"id":r.get::<_,i64>(0)?,"name":r.get::<_,Option<String>>(1)?}))
        })
        .map_err(|_| INTERNAL)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| INTERNAL)?;
    Ok(Json(json!(rows)))
}
pub async fn invite(State(a): State<App>, h: HeaderMap, Path(project): Path<String>) -> Js {
    a.owner(&h)?;
    let db = a.db()?;
    load(&db, &project)?;
    let key = token()?;
    db.execute(
        "INSERT INTO viewers(project,invite,expires) VALUES(?,?,unixepoch()+86400)",
        params![project, digest(&key).as_ref()],
    )
    .map_err(|_| INTERNAL)?;
    Ok(Json(json!({"invite":key})))
}
pub async fn revoke(
    State(a): State<App>,
    h: HeaderMap,
    Path((project, id)): Path<(String, i64)>,
) -> Js {
    a.owner(&h)?;
    a.db()?
        .execute(
            "DELETE FROM viewers WHERE project=? AND id=?",
            params![project, id],
        )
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
        a.db()?.query_row("UPDATE viewers SET username=?,salt=?,hash=?,invite=NULL WHERE invite=? AND expires>unixepoch() RETURNING id",params![name,salt,hash,digest(&invite).as_ref()],|r|r.get::<_,i64>(0)).map_err(|e|if e.sqlite_error_code()==Some(rusqlite::ErrorCode::ConstraintViolation){(StatusCode::CONFLICT,"Логин занят")}else{(StatusCode::BAD_REQUEST,"Ссылка недействительна или уже использована")})?
    } else {
        let (id, salt, hash): (i64, Vec<u8>, Vec<u8>) = a
            .db()?
            .query_row(
                "SELECT id,salt,hash FROM viewers WHERE username=?",
                [name],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .map_err(|_| WRONG)?;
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
    let db = a.db()?;
    db.execute("DELETE FROM viewer_sessions WHERE expires<=unixepoch()", [])
        .map_err(|_| INTERNAL)?;
    db.execute(
        "INSERT INTO viewer_sessions VALUES(?,unixepoch()+?,?)",
        params![digest(&key).as_ref(), TTL, id],
    )
    .map_err(|_| INTERNAL)?;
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
    let account: Option<([u8; 16], Vec<u8>)> = a
        .db()?
        .query_row("SELECT salt,hash FROM owner_login WHERE id=1", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .optional()
        .map_err(|_| INTERNAL)?;
    let salt = account.as_ref().map(|(salt, _)| *salt);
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
    let db = a.db()?;
    db.execute("DELETE FROM owner_sessions WHERE expires<=unixepoch()", [])
        .map_err(|_| INTERNAL)?;
    if db
        .execute(
            "INSERT INTO owner_sessions SELECT ?,unixepoch()+? WHERE (SELECT salt FROM owner_login WHERE id=1) IS ?",
            params![digest(&key).as_ref(), TTL, salt],
        )
        .map_err(|_| INTERNAL)?
        != 1
    {
        return Err(WRONG);
    }
    Ok(cookie(&a, &key, TTL))
}

pub async fn logout(State(a): State<App>, h: HeaderMap) -> Api<Cookie> {
    browser(&h)?;
    if let Some(key) = session(&h) {
        a.db()?
            .execute("DELETE FROM viewer_sessions WHERE digest=?", [key.as_ref()])
            .map_err(|_| INTERNAL)?;
        a.db()?
            .execute("DELETE FROM owner_sessions WHERE digest=?", [key.as_ref()])
            .map_err(|_| INTERNAL)?;
    }
    Ok(cookie(&a, "", 0))
}
