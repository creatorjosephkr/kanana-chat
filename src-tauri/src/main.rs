#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use std::ffi::OsStr;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, RunEvent, WindowEvent};

const SERVER_PORT: u16 = 8765;

fn new_command<S: AsRef<OsStr>>(program: S) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

struct BackendProcess(Mutex<Option<Child>>);

#[derive(Clone, Serialize)]
struct SetupProgress {
    title: String,
    message: String,
    percent: Option<u8>,
}

fn kill_backend(app: &AppHandle) {
    if let Some(state) = app.try_state::<BackendProcess>() {
        if let Ok(mut guard) = state.0.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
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

fn find_existing_uv(bin_dir: &Path) -> Option<PathBuf> {
    let uv_name = if cfg!(windows) { "uv.exe" } else { "uv" };
    let mut candidates: Vec<PathBuf> = vec![bin_dir.join(uv_name)];

    if !cfg!(windows) {
        candidates.push(PathBuf::from("/opt/homebrew/bin/uv"));
        candidates.push(PathBuf::from("/usr/local/bin/uv"));
        if let Ok(home) = std::env::var("HOME") {
            let h = PathBuf::from(home);
            candidates.push(h.join(".local/bin/uv"));
            candidates.push(h.join(".cargo/bin/uv"));
        }
    } else if let Ok(profile) = std::env::var("USERPROFILE") {
        let p = PathBuf::from(profile);
        candidates.push(p.join(".local\\bin\\uv.exe"));
        candidates.push(p.join(".cargo\\bin\\uv.exe"));
    }

    for path in candidates {
        if path.exists() {
            return Some(path);
        }
    }

    if let Ok(output) = Command::new(uv_name).arg("--version").output() {
        if output.status.success() {
            return Some(PathBuf::from(uv_name));
        }
    }
    None
}

fn download_uv_binary(app: &AppHandle, bin_dir: &Path) -> Result<PathBuf, String> {
    emit_progress(
        app,
        "실행 도구를 준비하고 있어요",
        "초경량 패키지 매니저(uv)를 다운로드 중...",
        Some(15),
    );
    fs::create_dir_all(bin_dir).map_err(|e| format!("bin 폴더 생성 실패: {}", e))?;

    let (url, archive_name, inner_subpath) = if cfg!(target_os = "macos") {
        if cfg!(target_arch = "aarch64") {
            (
                "https://github.com/astral-sh/uv/releases/latest/download/uv-aarch64-apple-darwin.tar.gz",
                "uv.tar.gz",
                "uv-aarch64-apple-darwin/uv",
            )
        } else {
            (
                "https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-apple-darwin.tar.gz",
                "uv.tar.gz",
                "uv-x86_64-apple-darwin/uv",
            )
        }
    } else if cfg!(target_os = "windows") {
        (
            "https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-pc-windows-msvc.zip",
            "uv.zip",
            "uv.exe",
        )
    } else {
        (
            "https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-unknown-linux-gnu.tar.gz",
            "uv.tar.gz",
            "uv-x86_64-unknown-linux-gnu/uv",
        )
    };

    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(120))
        .user_agent("KananaGom/1.1.0")
        .build()
        .map_err(|e| format!("HTTP 클라이언트 오류: {}", e))?;

    let bytes = client
        .get(url)
        .send()
        .and_then(|r| r.error_for_status())
        .and_then(|r| r.bytes())
        .map_err(|e| format!("uv 다운로드 실패: {}", e))?;

    let archive_path = bin_dir.join(archive_name);
    let mut f = fs::File::create(&archive_path).map_err(|e| format!("임시 파일 생성 실패: {}", e))?;
    f.write_all(&bytes).map_err(|e| format!("임시 파일 쓰기 실패: {}", e))?;
    drop(f);

    let uv_name = if cfg!(windows) { "uv.exe" } else { "uv" };
    let target_uv = bin_dir.join(uv_name);

    if cfg!(windows) {
        let out = new_command("powershell")
            .args([
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-Command",
                &format!(
                    "Expand-Archive -Path '{}' -DestinationPath '{}' -Force",
                    archive_path.display(),
                    bin_dir.display()
                ),
            ])
            .output()
            .map_err(|e| format!("압축 해제 실행 실패: {}", e))?;
        if !out.status.success() {
            return Err(format!(
                "uv 압축 해제 실패: {}",
                String::from_utf8_lossy(&out.stderr)
            ));
        }
    } else {
        let out = new_command("/usr/bin/tar")
            .args([
                "-xzf",
                archive_path.to_str().unwrap_or("uv.tar.gz"),
                "-C",
                bin_dir.to_str().unwrap_or("."),
            ])
            .output()
            .map_err(|e| format!("tar 실행 실패: {}", e))?;
        if !out.status.success() {
            return Err(format!(
                "uv 압축 해제 실패: {}",
                String::from_utf8_lossy(&out.stderr)
            ));
        }
        let extracted = bin_dir.join(inner_subpath);
        if extracted.exists() {
            let _ = fs::copy(&extracted, &target_uv);
            let _ = fs::remove_dir_all(extracted.parent().unwrap_or(bin_dir));
        }
    }

    let _ = fs::remove_file(&archive_path);

    if target_uv.exists() {
        Ok(target_uv)
    } else {
        Err("uv 바이너리를 찾지 못했습니다.".to_string())
    }
}

fn find_or_install_uv(app: &AppHandle, bin_dir: &Path) -> Result<PathBuf, String> {
    if let Some(existing) = find_existing_uv(bin_dir) {
        return Ok(existing);
    }
    download_uv_binary(app, bin_dir)
}

fn copy_bundled_resources(app: &AppHandle, backend_dir: &Path, frontend_dir: &Path) -> Result<(), String> {
    if let Ok(res_dir) = app.path().resource_dir() {
        let backend_candidates = [
            res_dir.join("_up_").join("backend"),
            res_dir.join("backend"),
            res_dir.clone(),
        ];
        for cand in &backend_candidates {
            if cand.join("server.py").exists() && cand.join("pyproject.toml").exists() {
                fs::copy(cand.join("server.py"), backend_dir.join("server.py"))
                    .map_err(|e| format!("server.py 복사 실패: {}", e))?;
                fs::copy(cand.join("pyproject.toml"), backend_dir.join("pyproject.toml"))
                    .map_err(|e| format!("pyproject.toml 복사 실패: {}", e))?;
                break;
            }
        }

        let frontend_candidates = [
            res_dir.join("_up_").join("frontend"),
            res_dir.join("frontend"),
        ];
        for cand in &frontend_candidates {
            if cand.join("index.html").exists() {
                copy_dir_all(cand, frontend_dir)
                    .map_err(|e| format!("frontend 복사 실패: {}", e))?;
                break;
            }
        }
    }

    // Fallback for local cargo dev mode
    if !backend_dir.join("server.py").exists() {
        let dev_root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..");
        if dev_root.join("backend/server.py").exists() {
            let _ = fs::copy(dev_root.join("backend/server.py"), backend_dir.join("server.py"));
            let _ = fs::copy(
                dev_root.join("backend/pyproject.toml"),
                backend_dir.join("pyproject.toml"),
            );
            let _ = copy_dir_all(&dev_root.join("frontend"), frontend_dir);
        }
    }

    if !backend_dir.join("server.py").exists() || !backend_dir.join("pyproject.toml").exists() {
        return Err("앱 번들 내부 백엔드 리소스를 찾지 못했습니다.".to_string());
    }
    Ok(())
}

fn bootstrap_and_spawn(app: AppHandle) {
    // Give the WebView a moment to register setup-progress event listeners
    thread::sleep(Duration::from_millis(400));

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
    let uv_cache = data_dir.join("uv-cache");

    if let Err(e) = fs::create_dir_all(&backend_dir) {
        emit_progress(&app, "폴더 생성 실패", &e.to_string(), Some(100));
        return;
    }
    let _ = fs::create_dir_all(&hf_home);
    let _ = fs::create_dir_all(&uv_cache);

    if let Err(e) = copy_bundled_resources(&app, &backend_dir, &frontend_dir) {
        emit_progress(&app, "리소스 준비 실패", &e, Some(100));
        return;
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

        let sync_out = new_command(&uv_bin)
            .args(["sync", "--python", "3.12", "--no-dev"])
            .current_dir(&backend_dir)
            .env("UV_LINK_MODE", "copy")
            .env("UV_CACHE_DIR", &uv_cache)
            .output();

        match sync_out {
            Ok(out) if out.status.success() => {}
            Ok(out) => {
                let err_txt = String::from_utf8_lossy(&out.stderr);
                let tail: String = err_txt.lines().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join(" | ");
                emit_progress(
                    &app,
                    "의존성 설치 실패",
                    &format!("uv sync 오류: {}", tail),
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
        "카나나곰 엔진을 깨우고 있어요",
        "카나나-2-o 모델을 불러오는 중...",
        Some(80),
    );

    let venv_python = if cfg!(windows) {
        backend_dir.join(".venv").join("Scripts").join("python.exe")
    } else {
        backend_dir.join(".venv").join("bin").join("python")
    };

    let child = if venv_python.exists() {
        new_command(&venv_python)
            .arg("server.py")
            .current_dir(&backend_dir)
            .env("KANANA_HOST", "127.0.0.1")
            .env("KANANA_PORT", SERVER_PORT.to_string())
            .env("KANANA_DATA_DIR", &data_dir)
            .env("KANANA_FRONTEND_DIR", &frontend_dir)
            .env("HF_HOME", &hf_home)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
    } else {
        new_command(&uv_bin)
            .args(["run", "python", "server.py"])
            .current_dir(&backend_dir)
            .env("KANANA_HOST", "127.0.0.1")
            .env("KANANA_PORT", SERVER_PORT.to_string())
            .env("KANANA_DATA_DIR", &data_dir)
            .env("KANANA_FRONTEND_DIR", &frontend_dir)
            .env("HF_HOME", &hf_home)
            .env("UV_CACHE_DIR", &uv_cache)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
    };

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
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { .. } = event {
                let handle = window.app_handle().clone();
                kill_backend(&handle);
                handle.exit(0);
            }
        })
        .setup(|app| {
            let handle = app.handle().clone();
            thread::spawn(move || bootstrap_and_spawn(handle));
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to build KananaGom app");

    app.run(|app_handle, event| {
        match event {
            RunEvent::ExitRequested { .. } | RunEvent::Exit => {
                kill_backend(app_handle);
            }
            _ => {}
        }
    });
}
