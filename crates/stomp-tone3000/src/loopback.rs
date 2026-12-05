use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use crate::error::{Result, Tone3000Error};

const CALLBACK_PAGE: &str = "<!doctype html><html><head><meta charset=\"utf-8\"><title>StompStation</title></head><body style=\"font-family: sans-serif; background: #12110f; color: #f5ecdd; display: grid; place-items: center; height: 100vh; margin: 0;\"><main style=\"max-width: 450px; padding: 32px; border: 1px solid #403a31; border-radius: 10px; background: #1c1a16;\"><h1 style=\"font-size: 20px;\">You can close this tab.</h1><p>Return to StompStation to finish.</p></main></body></html>";

pub struct LoopbackListener {
    listener: TcpListener,
    port: u16,
}

impl LoopbackListener {
    pub async fn bind() -> Result<Self> {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
        let port = listener.local_addr()?.port();
        Ok(Self { listener, port })
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    pub fn redirect_uri(&self) -> String {
        format!("http://127.0.0.1:{}/callback", self.port)
    }

    /// Accept one browser callback, ignoring unrelated requests such as
    /// favicons, then return the encoded query string.
    pub async fn wait_for_callback(self, timeout: Duration) -> Result<String> {
        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            if remaining.is_zero() {
                return Err(Tone3000Error::Timeout);
            }
            let (mut socket, _) =
                match tokio::time::timeout(remaining, self.listener.accept()).await {
                    Ok(Ok(connection)) => connection,
                    Ok(Err(error)) => return Err(Tone3000Error::Io(error)),
                    Err(_) => return Err(Tone3000Error::Timeout),
                };

            let request = match tokio::time::timeout(remaining, read_request(&mut socket)).await {
                Ok(Ok(request)) => request,
                Ok(Err(error)) => return Err(Tone3000Error::Io(error)),
                Err(_) => return Err(Tone3000Error::Timeout),
            };

            let first_line = request.lines().next().unwrap_or_default();
            let mut parts = first_line.split_whitespace();
            let method = parts.next().unwrap_or_default();
            let target = parts.next().unwrap_or_default();

            if method != "GET" {
                let _ = respond(&mut socket, 405, "Method Not Allowed", "Method not allowed").await;
                continue;
            }

            let (path, query) = target.split_once('?').unwrap_or((target, ""));
            if path != "/callback" && path != "/" {
                let _ = respond(&mut socket, 404, "Not Found", "Not found").await;
                continue;
            }

            let _ = respond(&mut socket, 200, "OK", CALLBACK_PAGE).await;
            return Ok(query.to_string());
        }
    }
}

async fn read_request(socket: &mut TcpStream) -> std::io::Result<String> {
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 1024];
    loop {
        let read = socket.read(&mut chunk).await?;
        if read == 0 {
            break;
        }
        buffer.extend_from_slice(&chunk[..read]);
        if buffer.windows(4).any(|window| window == b"\r\n\r\n") || buffer.len() >= 16_384 {
            break;
        }
    }
    Ok(String::from_utf8_lossy(&buffer).into_owned())
}

async fn respond(
    socket: &mut TcpStream,
    status: u16,
    reason: &str,
    body: &str,
) -> std::io::Result<()> {
    let response = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    socket.write_all(response.as_bytes()).await?;
    socket.shutdown().await
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpStream;

    #[tokio::test]
    async fn accepts_the_callback_and_returns_the_query() {
        let listener = LoopbackListener::bind().await.unwrap();
        let port = listener.port();
        let wait = tokio::spawn(async move {
            listener
                .wait_for_callback(Duration::from_secs(5))
                .await
                .unwrap()
        });

        let mut socket = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        socket
            .write_all(b"GET /callback?code=abc&state=xyz HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
            .await
            .unwrap();
        let mut response = String::new();
        socket.read_to_string(&mut response).await.unwrap();
        assert!(response.starts_with("HTTP/1.1 200 OK"));
        assert_eq!(wait.await.unwrap(), "code=abc&state=xyz");
    }

    #[tokio::test]
    async fn ignores_unrelated_paths_and_times_out() {
        let listener = LoopbackListener::bind().await.unwrap();
        let port = listener.port();
        let wait =
            tokio::spawn(
                async move { listener.wait_for_callback(Duration::from_millis(250)).await },
            );

        let mut socket = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        socket
            .write_all(b"GET /favicon.ico HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
            .await
            .unwrap();
        let mut response = String::new();
        socket.read_to_string(&mut response).await.unwrap();
        assert!(response.starts_with("HTTP/1.1 404 Not Found"));
        assert!(matches!(wait.await.unwrap(), Err(Tone3000Error::Timeout)));
    }
}
