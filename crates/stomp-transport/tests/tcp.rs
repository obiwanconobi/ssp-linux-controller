use std::io::Write;
use std::net::TcpListener;
use std::time::Duration;

use stomp_protocol::ProtocolError;
use stomp_transport::{TcpTransport, Transport};

#[test]
fn eof_returns_connection_closed() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let handle = std::thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        socket.write_all(b"x").unwrap();
        socket.shutdown(std::net::Shutdown::Both).unwrap();
    });
    let mut transport = TcpTransport::new("127.0.0.1", port);
    transport.open().unwrap();
    let mut buffer = [0u8; 8];
    assert_eq!(
        transport
            .read(&mut buffer, Duration::from_millis(500))
            .unwrap(),
        1
    );
    let error = transport
        .read(&mut buffer, Duration::from_millis(500))
        .unwrap_err();
    assert!(matches!(error, ProtocolError::ConnectionClosed), "{error}");
    handle.join().unwrap();
}

#[test]
fn a_read_timeout_is_not_an_eof() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let handle = std::thread::spawn(move || {
        let (_socket, _) = listener.accept().unwrap();
        std::thread::sleep(Duration::from_millis(500));
    });
    let mut transport = TcpTransport::new("127.0.0.1", port);
    transport.open().unwrap();
    let mut buffer = [0u8; 8];
    assert_eq!(
        transport
            .read(&mut buffer, Duration::from_millis(50))
            .unwrap(),
        0
    );
    handle.join().unwrap();
}
