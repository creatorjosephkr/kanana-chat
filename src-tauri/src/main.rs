#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, RunEvent};

const SERVER_PORT: u16 = 8765;

struct BackendProcess(Mutex<Option<Child>>);

#[derive(Clone, Serialize)]
struct SetupProgress {
    title: String,
    message: String,
    percent: Option<u8>,
}

fn emit_progress(app: &AppHandle, title: &str, message: &str, percent: Option<u8>) {
    let _ = app.emit(
        "setup-progress",
        SetupProgress {
            title: title.to_string(),
            message: message.to_string(),
            percent,
        },
    );
}

fn copy_dir_all(src: &Path, dst: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let ty = entry.file_type()?;
        if ty.is_dir() {
            copy_dir_all(&entry.path(), &dst.join(entry.file_name()))?;
        } else {
            fs::copy(entry.path(), dst.join(entry.file_name()))?;
        }
    }
    Ok(())
}

fn find_or_install_uv(app: &AppHandle, bin_dir: &Path) -> Result<PathBuf, String> {
    let uv_name = if cfg!(windows) { "uv.exe" } else { "uv" };
    let local_uv = bin_dir.join(uv_name);
    if local_uv.exists() {
        return Ok(local_uv);
    }

    // Check if uv is already on PATH
    if let Ok(output) = Command::new(uv_name).arg("--version").output() {
        if output.status.success() {
            return Ok(PathBuf::from(uv_name));
        }
    }

    // Auto-install uv into app_data_dir/bin without requiring user action
    emit_progress(
        app,
        "실행 도구를 준비하고 있어요",
        "초경량 패키지 매니저(uv)를 자동 설치 중...",
        Some(15),
    );
    fs::create_dir_all(bin_dir).map_err(|e| e.to_string())?;

    let status = if cfg!(windows) {
        Command::new("powershell")
            .args([
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-Command",
                &format!(
                    "$env:UV_INSTALL_DIR='{}'; irm https://astral.sh/uv/install.ps1 | iex",
                    bin_dir.display()
                ),
            ])
            .status()
    } else {
        Command::new("sh")
            .args([
                "-c",
                &format!(
                    "UV_INSTALL_DIR='{}' curl -LsSf https://astral.sh/uv/install.sh | sh",
                    bin_dir.display()
                ),
            ])
            .status()
    };

    match status {
        Ok(s) if s.success() && local_uv.exists() => Ok(local_uv),
        Ok(s) => Err(format!("uv 자동 설치 실패 (code: {:?})", s.code())),
        Err(e) => Err(format!("uv 자동 설치 실행 오류: {}", e)),
    }
}

fn bootstrap_and_spawn(app: AppHandle) {
    let data_dir = match app.path().app_data_dir() {
        Ok(d) => d,
        Err(e) => {
            emit_progress(&app, "초기화 오류", &e.to_string(), Some(100));
            return;
        }
    };

    let backend_dir = data_dir.join("backend");
    let frontend_dir = data_dir.join("frontend");
    let bin_dir = data_dir.join("bin");
    let hf_home = data_dir.join("huggingface");

    if let Err(e) = fs::create_dir_all(&backend_dir) {
        emit_progress(&app, "폴더 생성 실패", &e.to_string(), Some(100));
        return;
    }
    let _ = fs::create_dir_all(&hf_home);

    // Copy bundled resources (server.py, pyproject.toml, frontend) into app_data_dir
    if let Ok(res_dir) = app.path().resource_dir() {
        for fname in ["server.py", "pyproject.toml"] {
            let src_direct = res_dir.join(fname);
            let src_nested = res_dir.join("backend").join(fname);
            let src = if src_direct.exists() {
                src_direct
            } else {
                src_nested
            };
            if src.exists() {
                let _ = fs::copy(&src, backend_dir.join(fname));
            }
        }
        let fe_src = res_dir.join("frontend");
        if fe_src.exists() {
            let _ = copy_dir_all(&fe_src, &frontend_dir);
        }
    }

    // Fallback for local dev mode
    if !backend_dir.join("server.py").exists() {
        let dev_root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..");
        let _ = fs::copy(dev_root.join("backend/server.py"), backend_dir.join("server.py"));
        let _ = fs::copy(
            dev_root.join("backend/pyproject.toml"),
            backend_dir.join("pyproject.toml"),
        );
        let _ = copy_dir_all(&dev_root.join("frontend"), &frontend_dir);
    }

    let uv_bin = match find_or_install_uv(&app, &bin_dir) {
        Ok(p) => p,
        Err(e) => {
            emit_progress(&app, "설치 실패", &e, Some(100));
            return;
        }
    };

    let venv_marker = backend_dir.join(".venv");
    if !venv_marker.exists() {
        emit_progress(
            &app,
            "AI 실행 환경을 자동 설치 중이에요",
            "Python 3.12와 PyTorch, 카나나 라이브러리를 설치하고 있어요 (최초 1회)...",
            Some(45),
        );

        let sync_status = Command::new(&uv_bin)
            .args(["sync", "--python", "3.12"])
            .current_dir(&backend_dir)
            .env("UV_LINK_MODE", "copy")
            .status();

        match sync_status {
            Ok(s) if s.success() => {}
            Ok(s) => {
                emit_progress(
                    &app,
                    "의존성 설치 실패",
                    &format!("uv sync 실패 (exit {:?})", s.code()),
                    Some(100),
                );
                return;
            }
            Err(e) => {
                emit_progress(&app, "의존성 설치 오류", &e.to_string(), Some(100));
                return;
            }
        }
    }

    emit_progress(
        &app,
        "나나곰 엔진을 깨우고 있어요",
        "카나나-2-o 모델을 불러오는 중...",
        Some(80),
    );

    let child = Command::new(&uv_bin)
        .args(["run", "python", "server.py"])
        .current_dir(&backend_dir)
        .env("KANANA_HOST", "127.0.0.1")
        .env("KANANA_PORT", SERVER_PORT.to_string())
        .env("KANANA_DATA_DIR", &data_dir)
        .env("KANANA_FRONTEND_DIR", &frontend_dir)
        .env("HF_HOME", &hf_home)
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .spawn();

    match child {
        Ok(proc_child) => {
            if let Some(state) = app.try_state::<BackendProcess>() {
                if let Ok(mut guard) = state.0.lock() {
                    *guard = Some(proc_child);
                }
            }
        }
        Err(e) => {
            emit_progress(&app, "서버 실행 실패", &e.to_string(), Some(100));
            return;
        }
    }

    // Wait for HTTP server to accept connections, then redirect WebView to localhost
    let health_url = format!("http://127.0.0.1:{}/api/health", SERVER_PORT);
    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(2))
        .build()
        .unwrap();

    for _ in 0..120 {
        if let Ok(resp) = client.get(&health_url).send() {
            if resp.status().is_success() {
                if let Some(win) = app.get_webview_window("main") {
                    let target = format!("http://127.0.0.1:{}/", SERVER_PORT);
                    let _ = win.eval(&format!("window.location.replace('{}');", target));
                }
                return;
            }
        }
        thread::sleep(Duration::from_millis(500));
    }

    emit_progress(
        &app,
        "연결 시간 초과",
        "로컬 서버 응답이 지연되고 있어요. 앱을 다시 실행해 주세요.",
        Some(100),
    );
}

fn main() {
    let app = tauri::Builder::default()
        .manage(BackendProcess(Mutex::new(None)))
        .setup(|app| {
            let handle = app.handle().clone();
            thread::spawn(move || bootstrap_and_spawn(handle));
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to build KananaBear app");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            if let Some(state) = app_handle.try_state::<BackendProcess>() {
                if let Ok(mut guard) = state.0.lock() {
                    if let Some(mut child) = guard.take() {
                        let _ = child.kill();
                    }
                }
            }
        }
    });
}
