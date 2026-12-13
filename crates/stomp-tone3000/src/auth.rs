use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rand::rngs::OsRng;
use rand::RngCore;
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::error::{Result, Tone3000Error};
use crate::types::{CallbackParams, TokenSet};
use crate::API_BASE;

pub struct Pkce {
    pub verifier: String,
    pub challenge: String,
}

pub fn generate_pkce() -> Pkce {
    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    let verifier = URL_SAFE_NO_PAD.encode(bytes);
    let digest = Sha256::digest(verifier.as_bytes());
    let challenge = URL_SAFE_NO_PAD.encode(digest);
    Pkce {
        verifier,
        challenge,
    }
}

pub fn random_state() -> String {
    let mut bytes = [0u8; 16];
    OsRng.fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

/// Build the authorize URL.
///
/// `prompt` is `Some("select_tone")` for the hosted catalog flow. Passing
/// `None` performs the standard account authorization, which returns only an
/// authorization code and lets the app show its own bounded list.
pub fn authorize_url(
    client_id: &str,
    redirect_uri: &str,
    state: &str,
    code_challenge: &str,
    gear: Option<&str>,
    format: Option<&str>,
    prompt: Option<&str>,
) -> String {
    let mut query = url::form_urlencoded::Serializer::new(String::new());
    query.append_pair("response_type", "code");
    query.append_pair("client_id", client_id);
    query.append_pair("redirect_uri", redirect_uri);
    query.append_pair("state", state);
    query.append_pair("code_challenge", code_challenge);
    query.append_pair("code_challenge_method", "S256");
    let select_flow = prompt == Some("select_tone");
    if let Some(prompt) = prompt.filter(|value| !value.trim().is_empty()) {
        query.append_pair("prompt", prompt);
    }
    if select_flow {
        query.append_pair("architecture", "2");
        query.append_pair("preview", "true");
        if let Some(gear) = gear.filter(|value| !value.trim().is_empty()) {
            query.append_pair("gears", gear);
        }
        if let Some(format) = format.filter(|value| !value.trim().is_empty()) {
            query.append_pair("format", format);
        }
    }
    format!("{API_BASE}/oauth/authorize?{}", query.finish())
}

pub fn parse_callback(query: &str) -> CallbackParams {
    let mut params = CallbackParams::default();
    for (key, value) in url::form_urlencoded::parse(query.as_bytes()) {
        let value = value.into_owned();
        match key.as_ref() {
            "code" => params.code = Some(value),
            "state" => params.state = Some(value),
            "tone_id" => params.tone_id = Some(value),
            "canceled" | "cancelled" => {
                params.canceled = value == "true" || value == "1";
            }
            "error" => params.error = Some(value),
            "error_description" => params.error_description = Some(value),
            _ => {}
        }
    }
    params
}

pub async fn exchange_code(
    http: &reqwest::Client,
    api_base: &str,
    client_id: &str,
    code: &str,
    code_verifier: &str,
    redirect_uri: &str,
) -> Result<TokenSet> {
    let form = [
        ("grant_type", "authorization_code"),
        ("code", code),
        ("code_verifier", code_verifier),
        ("redirect_uri", redirect_uri),
        ("client_id", client_id),
    ];
    token_request(http, api_base, &form).await
}

pub async fn refresh_token(
    http: &reqwest::Client,
    api_base: &str,
    client_id: &str,
    refresh_token: &str,
) -> Result<TokenSet> {
    let form = [
        ("grant_type", "refresh_token"),
        ("refresh_token", refresh_token),
        ("client_id", client_id),
    ];
    token_request(http, api_base, &form).await
}

async fn token_request(
    http: &reqwest::Client,
    api_base: &str,
    form: &[(&str, &str)],
) -> Result<TokenSet> {
    let response = http
        .post(format!("{}/oauth/token", api_base.trim_end_matches('/')))
        .header(reqwest::header::ACCEPT, "application/json")
        .form(form)
        .send()
        .await
        .map_err(|error| Tone3000Error::Http(error.to_string()))?;
    let status = response.status();
    let text = response
        .text()
        .await
        .map_err(|error| Tone3000Error::Http(error.to_string()))?;

    if status == reqwest::StatusCode::TOO_MANY_REQUESTS {
        return Err(Tone3000Error::RateLimited);
    }
    if !status.is_success() {
        let value: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
        let error = value
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("token request failed");
        // Status wins over the body: a 5xx that happens to carry an
        // `invalid_grant` body is a transient server failure, not proof that
        // the refresh token is dead.
        if status.is_server_error() {
            return Err(Tone3000Error::Server(format!(
                "token endpoint returned HTTP {status}"
            )));
        }
        if error == "invalid_grant" {
            return Err(Tone3000Error::InvalidGrant);
        }
        let description = value
            .get("error_description")
            .and_then(Value::as_str)
            .or_else(|| value.get("message").and_then(Value::as_str))
            .unwrap_or(error);
        // 401/403 means this refresh token can never succeed; the session must
        // ask the user to reconnect. Other unexpected statuses stay transient
        // so a still-valid refresh token is kept.
        if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
            return Err(Tone3000Error::Unauthorized);
        }
        return Err(Tone3000Error::Api(description.to_string()));
    }

    let value: Value =
        serde_json::from_str(&text).map_err(|_| Tone3000Error::InvalidResponse(text))?;
    let access_token = value
        .get("access_token")
        .and_then(Value::as_str)
        .ok_or_else(|| Tone3000Error::InvalidResponse("missing access_token".into()))?
        .to_string();
    Ok(TokenSet {
        access_token,
        refresh_token: value
            .get("refresh_token")
            .and_then(Value::as_str)
            .map(str::to_string),
        expires_in: value
            .get("expires_in")
            .and_then(Value::as_u64)
            .filter(|seconds| *seconds > 0)
            .unwrap_or(3600),
        token_type: value
            .get("token_type")
            .and_then(Value::as_str)
            .map(str::to_string),
        scope: value
            .get("scope")
            .and_then(Value::as_str)
            .map(str::to_string),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    async fn token_server(status: u16, body: &'static str) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buffer = [0u8; 4096];
            let _ = socket.read(&mut buffer).await;
            let reason = match status {
                401 => "Unauthorized",
                403 => "Forbidden",
                _ => "Service Unavailable",
            };
            let response = format!(
                "HTTP/1.1 {status} {reason}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = socket.write_all(response.as_bytes()).await;
        });
        format!("http://{address}")
    }

    #[tokio::test]
    async fn refresh_401_is_permanent_but_503_is_transient() {
        let http = reqwest::Client::new();
        let base = token_server(401, r#"{"error":"invalid_token"}"#).await;
        let error = refresh_token(&http, &base, "client", "refresh")
            .await
            .unwrap_err();
        assert!(matches!(error, Tone3000Error::Unauthorized), "{error}");

        let base = token_server(503, r#"{"error":"temporarily unavailable"}"#).await;
        let error = refresh_token(&http, &base, "client", "refresh")
            .await
            .unwrap_err();
        assert!(matches!(error, Tone3000Error::Server(_)), "{error}");
        assert!(error.retryable());

        // A 5xx body must not be able to turn into the destructive
        // `invalid_grant` path.
        let base = token_server(503, r#"{"error":"invalid_grant"}"#).await;
        let error = refresh_token(&http, &base, "client", "refresh")
            .await
            .unwrap_err();
        assert!(matches!(error, Tone3000Error::Server(_)), "{error}");
    }

    #[test]
    fn pkce_verifier_and_challenge_are_url_safe() {
        let pkce = generate_pkce();
        assert!(pkce.verifier.len() >= 43);
        assert_ne!(pkce.verifier, pkce.challenge);
        assert!(!pkce.verifier.contains('+'));
        assert!(!pkce.challenge.contains('/'));
    }

    #[test]
    fn authorize_url_carries_the_select_flow_parameters() {
        let url = authorize_url(
            "t3k_pub_test",
            "http://127.0.0.1:43210/callback",
            "state-value",
            "challenge-value",
            Some("amp-cab"),
            Some("nam"),
            Some("select_tone"),
        );
        assert!(url.starts_with("https://www.tone3000.com/api/v1/oauth/authorize?"));
        assert!(url.contains("prompt=select_tone"));
        assert!(url.contains("redirect_uri=http%3A%2F%2F127.0.0.1%3A43210%2Fcallback"));
        assert!(url.contains("code_challenge_method=S256"));
        assert!(url.contains("gears=amp-cab"));
        assert!(url.contains("format=nam"));
    }

    #[test]
    fn standard_authorize_url_omits_the_select_prompt() {
        let url = authorize_url(
            "t3k_pub_test",
            "http://127.0.0.1:43210/callback",
            "state-value",
            "challenge-value",
            None,
            None,
            None,
        );
        assert!(!url.contains("prompt=select_tone"));
        assert!(!url.contains("prompt="));
        assert!(!url.contains("architecture=2"));
        assert!(!url.contains("preview=true"));
        assert!(url.contains("response_type=code"));
    }

    #[test]
    fn parses_callback_cancel_and_tone_id() {
        let params = parse_callback("code=abc&state=xyz&tone_id=42&canceled=true");
        assert_eq!(params.code.as_deref(), Some("abc"));
        assert_eq!(params.state.as_deref(), Some("xyz"));
        assert_eq!(params.tone_id.as_deref(), Some("42"));
        assert!(params.canceled);
    }

    #[test]
    fn parses_callback_errors() {
        let params = parse_callback("error=access_denied&error_description=No+thanks");
        assert_eq!(params.error.as_deref(), Some("access_denied"));
        assert_eq!(params.error_description.as_deref(), Some("No thanks"));
    }
}
