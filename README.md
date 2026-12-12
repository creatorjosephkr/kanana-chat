# 🐻 나나곰 (Kanana Bear) — 카나나-2-o 미니 챗봇

[`kakaocorp/kanana-2-o-1.3b`](https://huggingface.co/kakaocorp/kanana-2-o-1.3b) 모델을 사용한 카카오톡 테마 초간결 옴니모달(텍스트·이미지·음성) 챗봇입니다.

## 주요 기능
- **옴니모달 대화**: 텍스트, 이미지 첨부(버튼/드래그&드롭/붙여넣기), 마이크 음성 입력(16kHz WAV 직접 인식)
- **카카오톡 컬러 테마 & 귀여운 곰돌이 캐릭터**: 상태별(대기/녹음 중/생각 중) 표정 변화
- **개인화 설정**: 챗봇 이름, 사용자 이름, 호칭 설정 시 모든 답변에 자동 반영
- **원클릭 크로스 플랫폼 설치**: Windows(x64), macOS Apple Silicon(arm64), macOS Intel(x64) Tauri 데스크톱 앱 + 최초 실행 자동 환경/모델 설치

## 로컬 빠른 실행
```bash
./run_local.sh
```
실행 후 브라우저에서 `http://127.0.0.1:8765` 접속

## 설치 파일 빌드 (Tauri 2.0)
```bash
cargo install tauri-cli --version "^2"
cargo tauri build
```
GitHub Actions(`.github/workflows/build-installers.yml`)를 통해 `v*` 태그 푸시 또는 수동 실행으로 Windows / macOS(arm64) / macOS(x64) 설치 파일을 일괄 빌드할 수 있습니다.
