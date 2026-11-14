use hemx_test::{ProcessError, TestProcess};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::process::Command;
use std::time::{Duration, Instant};

fn current_test_command(helper: &str) -> Command {
    let mut command = Command::new(std::env::current_exe().expect("current test executable"));
    command.arg("--exact").arg(helper).arg("--nocapture");
    command
}

fn unused_loopback_addr() -> String {
    let reservation = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = reservation.local_addr().unwrap().to_string();
    drop(reservation);
    address
}

fn wait_until_closed(address: &str) {
    let deadline = Instant::now() + Duration::from_secs(2);
    while TcpStream::connect(address).is_ok() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
    }
    assert!(
        TcpStream::connect(address).is_err(),
        "child listener {address} must be closed"
    );
}

/// Output is captured by a reader thread; readiness (an open port) can be
/// observed before the line the helper prints next has been read.
fn captured_stdout_eventually(process: &TestProcess, expected: &str) -> bool {
    let deadline = Instant::now() + Duration::from_secs(2);
    while !process.stdout().contains(expected) && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
    }
    process.stdout().contains(expected)
}

#[test]
fn builder_waits_for_delayed_tcp_readiness_and_captures_output() {
    let address = unused_loopback_addr();
    let process = TestProcess::builder(current_test_command("helper_process_listens"))
        .label("delayed TCP helper")
        .env("HEMX_TEST_PROCESS_ADDR", &address)
        .env("HEMX_TEST_PROCESS_DELAY_MS", "75")
        .tcp(&address)
        .timeout(Duration::from_secs(2))
        .poll_interval(Duration::from_millis(10))
        .start()
        .expect("readiness must observe the helper listener");

    assert!(process.id().is_some());
    assert!(TcpStream::connect(&address).is_ok());
    assert!(captured_stdout_eventually(&process, "tcp helper ready"));
    drop(process);
    wait_until_closed(&address);
}

#[test]
fn builder_waits_for_successful_http_readiness() {
    let address = unused_loopback_addr();
    let process = TestProcess::builder(current_test_command("helper_process_serves_http"))
        .label("HTTP helper")
        .env("HEMX_TEST_PROCESS_ADDR", &address)
        .http(&address, "/health")
        .timeout(Duration::from_secs(2))
        .poll_interval(Duration::from_millis(10))
        .start()
        .expect("the second health response is successful");

    assert!(captured_stdout_eventually(&process, "http helper ready"));
    drop(process);
    wait_until_closed(&address);
}

#[test]
fn early_exit_reports_bounded_stdout_and_stderr() {
    let error = TestProcess::builder(current_test_command("helper_process_is_noisy"))
        .label("noisy helper")
        .env("HEMX_TEST_PROCESS_NOISY", "1")
        .tcp("127.0.0.1:9")
        .output_limit(256)
        .timeout(Duration::from_secs(2))
        .start()
        .unwrap_err();
    let message = error.to_string();

    assert!(matches!(error, ProcessError::EarlyExit { .. }));
    assert!(message.contains("noisy helper"), "{message}");
    assert!(message.contains("exited with"), "{message}");
    assert!(message.contains("earlier bytes omitted"), "{message}");
    assert!(message.contains("stdout marker"), "{message}");
    assert!(message.contains("stderr marker"), "{message}");
    assert!(
        message.len() < 1_500,
        "diagnostic was not bounded: {message}"
    );
}

#[test]
fn timeout_reports_readiness_attempts_output_and_cleanup() {
    let address = unused_loopback_addr();
    let error = TestProcess::builder(current_test_command("helper_process_stays_unready"))
        .label("unready HTTP helper")
        .env("HEMX_TEST_PROCESS_ADDR", &address)
        .http(&address, "/health")
        .timeout(Duration::from_millis(100))
        .poll_interval(Duration::from_millis(10))
        .start()
        .unwrap_err();
    let message = error.to_string();

    assert!(matches!(error, ProcessError::TimedOut { .. }));
    assert!(message.contains("timed out"), "{message}");
    assert!(message.contains("unready HTTP helper"), "{message}");
    assert!(message.contains("readiness attempts"), "{message}");
    assert!(message.contains("unready helper started"), "{message}");
}

#[test]
fn configuration_spawn_and_occupied_http_fail_honestly() {
    let missing_readiness = TestProcess::builder(current_test_command("helper_process_sleeps"))
        .label("unconfigured helper")
        .start()
        .unwrap_err();
    assert!(matches!(
        missing_readiness,
        ProcessError::Configuration { .. }
    ));

    let invalid_http = TestProcess::builder(current_test_command("helper_process_sleeps"))
        .label("invalid HTTP helper")
        .http("127.0.0.1:9", "health")
        .start()
        .unwrap_err();
    assert!(invalid_http
        .to_string()
        .contains("path must start with '/'"));

    let spawn = TestProcess::builder(Command::new("/definitely/not/a/hemx/executable"))
        .label("missing helper")
        .tcp("127.0.0.1:9")
        .start()
        .unwrap_err();
    assert!(matches!(spawn, ProcessError::Spawn { .. }));
    assert!(spawn.to_string().contains("failed to spawn missing helper"));

    let occupied = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = occupied.local_addr().unwrap().to_string();
    let occupied_error = TestProcess::builder(current_test_command("helper_process_sleeps"))
        .label("HTTP ownership helper")
        .env("HEMX_TEST_PROCESS_SLEEP", "1")
        .http(&address, "/health")
        .timeout(Duration::from_millis(100))
        .poll_interval(Duration::from_millis(10))
        .start()
        .unwrap_err();
    assert!(matches!(occupied_error, ProcessError::TimedOut { .. }));
    drop(occupied);
}

#[test]
fn explicit_shutdown_and_drop_after_panic_reap_the_child() {
    let address = unused_loopback_addr();
    let mut process = TestProcess::builder(current_test_command("helper_process_listens"))
        .env("HEMX_TEST_PROCESS_ADDR", &address)
        .tcp(&address)
        .start()
        .unwrap();
    process.shutdown().unwrap();
    process.shutdown().unwrap();
    assert!(process.id().is_none());
    assert!(process.exit_status().is_some());
    wait_until_closed(&address);

    let panic_address = unused_loopback_addr();
    let result = std::panic::catch_unwind(|| {
        let _process = TestProcess::builder(current_test_command("helper_process_listens"))
            .env("HEMX_TEST_PROCESS_ADDR", &panic_address)
            .tcp(&panic_address)
            .start()
            .unwrap();
        panic!("exercise panic cleanup");
    });
    assert!(result.is_err());
    wait_until_closed(&panic_address);
}

#[test]
fn helper_process_listens() {
    let Ok(address) = std::env::var("HEMX_TEST_PROCESS_ADDR") else {
        return;
    };
    if let Ok(delay) = std::env::var("HEMX_TEST_PROCESS_DELAY_MS") {
        std::thread::sleep(Duration::from_millis(delay.parse().unwrap()));
    }
    let _listener = TcpListener::bind(address).expect("bind helper listener");
    println!("tcp helper ready");
    std::thread::sleep(Duration::from_secs(10));
}

#[test]
fn helper_process_serves_http() {
    let Ok(address) = std::env::var("HEMX_TEST_PROCESS_ADDR") else {
        return;
    };
    let listener = TcpListener::bind(address).expect("bind HTTP helper listener");
    println!("http helper ready");
    for status in ["503 Service Unavailable", "204 No Content"] {
        let (mut stream, _) = listener.accept().unwrap();
        let mut request = [0_u8; 512];
        let read = stream.read(&mut request).unwrap();
        assert!(String::from_utf8_lossy(&request[..read]).starts_with("GET /health HTTP/1.1"));
        write!(
            stream,
            "HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        )
        .unwrap();
    }
    std::thread::sleep(Duration::from_secs(10));
}

#[test]
fn helper_process_stays_unready() {
    let Ok(address) = std::env::var("HEMX_TEST_PROCESS_ADDR") else {
        return;
    };
    let listener = TcpListener::bind(address).expect("bind unready helper listener");
    println!("unready helper started");
    loop {
        let (mut stream, _) = listener.accept().unwrap();
        let mut request = [0_u8; 512];
        let _ = stream.read(&mut request);
        write!(
            stream,
            "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        )
        .unwrap();
    }
}

#[test]
fn helper_process_is_noisy() {
    if std::env::var_os("HEMX_TEST_PROCESS_NOISY").is_none() {
        return;
    }
    println!("{}\nstdout marker", "o".repeat(4_096));
    eprintln!("{}\nstderr marker", "e".repeat(4_096));
}

#[test]
fn helper_process_sleeps() {
    if std::env::var_os("HEMX_TEST_PROCESS_SLEEP").is_some() {
        println!("sleeping helper started");
        std::thread::sleep(Duration::from_secs(10));
    }
}

/// Whether a process id still names a live (not yet reaped) process.
#[cfg(unix)]
fn alive(pid: i32) -> bool {
    // SAFETY: signal 0 only checks that the process exists.
    unsafe { libc::kill(pid, 0) == 0 }
}

/// The pid a launcher helper printed for the descendant it left running.
#[cfg(unix)]
fn descendant_pid(output: &str) -> i32 {
    output
        .lines()
        .find_map(|line| line.strip_prefix("descendant "))
        .and_then(|pid| pid.trim().parse().ok())
        .unwrap_or_else(|| panic!("no descendant pid in {output:?}"))
}

#[cfg(unix)]
fn wait_until_gone(pid: i32) -> bool {
    let deadline = Instant::now() + Duration::from_secs(3);
    while alive(pid) && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
    }
    !alive(pid)
}

// A launcher that starts a long-lived process sharing its output pipes must
// not make cleanup hang or leave that process running.
#[cfg(unix)]
#[test]
fn cleanup_ends_descendants_that_share_the_output_pipes() {
    let address = unused_loopback_addr();
    let mut process = TestProcess::builder(current_test_command("helper_process_launches"))
        .env("HEMX_TEST_PROCESS_ADDR", &address)
        .tcp(&address)
        .timeout(Duration::from_secs(5))
        .start()
        .unwrap();
    assert!(captured_stdout_eventually(&process, "descendant "));
    let descendant = descendant_pid(&process.stdout());
    let started = Instant::now();
    process.shutdown().unwrap();
    assert!(started.elapsed() < Duration::from_secs(3));
    assert!(wait_until_gone(descendant));

    // The same holds when the launcher exits on its own before it is ready.
    let started = Instant::now();
    let error = TestProcess::builder(current_test_command("helper_process_launches"))
        .env("HEMX_TEST_PROCESS_LAUNCH_ONLY", "1")
        .tcp(unused_loopback_addr())
        .timeout(Duration::from_secs(5))
        .start()
        .unwrap_err();
    let ProcessError::EarlyExit { failure, .. } = error else {
        panic!("expected an early exit, got {error}");
    };
    assert!(started.elapsed() < Duration::from_secs(4));
    assert!(wait_until_gone(descendant_pid(&failure.stdout)));
}

#[test]
// The descendant is deliberately left running: cleanup must end it.
#[allow(clippy::zombie_processes)]
fn helper_process_launches() {
    if std::env::var_os("HEMX_TEST_PROCESS_ADDR").is_none()
        && std::env::var_os("HEMX_TEST_PROCESS_LAUNCH_ONLY").is_none()
    {
        return;
    }
    // The descendant inherits stdout and stderr, as a launched server does.
    let descendant = Command::new("sleep").arg("30").spawn().unwrap();
    println!("descendant {}", descendant.id());
    if std::env::var_os("HEMX_TEST_PROCESS_LAUNCH_ONLY").is_some() {
        return;
    }
    let address = std::env::var("HEMX_TEST_PROCESS_ADDR").unwrap();
    let _listener = TcpListener::bind(address).expect("bind launcher listener");
    std::thread::sleep(Duration::from_secs(10));
}
