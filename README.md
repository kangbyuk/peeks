# PEEKS

<p align="center">
  <img src="assets/PEEKS_AppIcon_1024.png" width="96" alt="PEEKS 아이콘" /><br/>
  <strong>직장인들의 몰래보는 스포츠</strong><br/>
  <sub>회의 중에도, 탭만 잘 쌓아두면… 물론 업무에 집중하시는 거죠? 🙃</sub>
</p>

<p align="center">
  <a href="https://github.com/kangbyuk/peeks/releases/latest/download/PEEKS-mac.dmg"><img src="https://img.shields.io/badge/macOS-다운로드-111?style=for-the-badge&logo=apple&logoColor=white" alt="macOS 다운로드" /></a>
  <a href="https://github.com/kangbyuk/peeks/releases/latest/download/PEEKS-windows-setup.exe"><img src="https://img.shields.io/badge/Windows-다운로드-0078D4?style=for-the-badge&logo=windows&logoColor=white" alt="Windows 다운로드" /></a>
</p>

<p align="center">
  <a href="https://github.com/kangbyuk/peeks/releases/latest"><img src="https://img.shields.io/github/v/release/kangbyuk/peeks?label=%EC%B5%9C%EC%8B%A0%20%EB%B2%84%EC%A0%84&color=2ea043" alt="최신 버전" /></a>
  <img src="https://img.shields.io/badge/NBA%20·%20MLB%20·%20KBO%20·%20축구-지원-555" alt="지원 리그" />
</p>

---

회사 PC 화면 구석에 **항상 위**에 떠 있는 스포츠 위젯입니다.
**NBA · MLB · KBO · 축구**(EPL, 라리가, 분데스리가, 세리에 A, UCL, UEL, FA컵)까지 **응원 팀 경기 · 스코어 · 순위 · 선수 기록**을 한 창에서 봅니다.

<p align="center">
  <img src="docs/screenshots/home.png" width="420" alt="홈 — 응원 팀 카드와 전체 경기" />
  &nbsp;
  <img src="docs/screenshots/boxscore.png" width="420" alt="경기를 누르면 선수별 기록이 펼쳐짐" />
</p>

---

## 🕵️ 몰래보기 모드 4종 — PEEKS의 핵심

상황에 맞춰 **한 번에 켜고 끄거나 조합**할 수 있습니다. *(설정 → 몰래보기 탭)*

| 모드 | 이렇게 쓰면 좋아요 |
|------|---------------------|
| **투명도** | 위젯 전체를 **10%～100%**로 조절합니다. 뒤에 열어 둔 문서·브라우저가 비치면 "그냥 배경"처럼 보입니다. |
| **고스트 모드** | 평소엔 **살짝 흐릿하게** 두고, **마우스만 올리면 선명**해집니다. 지나가는 사람 눈에는 덜 띄고, 볼 때만 또렷하게. |
| **모노크롬** | 화면 전체를 **흑백 위장**합니다. 스포츠 앱 같지 않고, 그냥 **단조로운 정보 창**처럼 보입니다. |
| **The Coder Mode** | 로고 대신 **모노스페이스 + 다크 톤**. 스코어를 **터미널 로그**처럼 보여 줘서 **개발자 책상**에 자연스럽게 녹습니다. |

<p align="center">
  <img src="docs/screenshots/coder.png" width="420" alt="코더 모드 — 스코어가 터미널 로그처럼 보임" /><br/>
  <sub>코더 모드: 누가 봐도 서버 로그 보는 중</sub>
</p>

네 가지를 **겹쳐 쓰면** "흐릿한 반투명 터미널 창" 같은 조합도 됩니다. 그리고 급할 땐 **Esc 두 번**으로 바로 최소화.

---

## ✨ 주요 기능

- **응원 팀 카드** — 오늘 경기 · 실시간 스코어 · 다음 경기 · 순위를 카드 한 장에. 드래그로 순서 변경
- **전체 경기** — 리그 전체 스코어보드. 🏀 ⚾ ⚽ 종목 순서도 드래그로 바꿀 수 있어요
- **선수 기록 (박스스코어)** — 응원 팀 카드나 경기 목록에서 끝났거나 진행 중인 경기를 누르면 양 팀 선수 기록이 펼쳐집니다. 경기 중엔 30초마다 갱신
- **주간 달력** — 응원 팀의 이번 주 일정을 한 화면에. 지난 경기도 눌러서 선수 기록 확인
- **순위** — NBA 동·서부(플레이오프 대진 포함), MLB, 축구 리그별 테이블. 내 팀은 하이라이트, 팀을 누르면 응원 팀에 바로 추가
- **현지 시각 보기** — 한국 시각(기본) 또는 경기장 현지 시각(PST·EST 등)으로 표시
- **시즌 끝난 팀 자동 숨김** — 비시즌 팀 카드는 접어 두고, 새 시즌 일정이 잡히면 다시 등장
- **창 크기에 맞춘 화면** — 작게 줄이면 로고·점수만, 넓히면 여러 열로 정리
- **창** — 항상 위, 크기·위치 기억, macOS 반투명 글래스 디자인

<p align="center">
  <img src="docs/screenshots/calendar.png" width="420" alt="주간 달력" />
  &nbsp;
  <img src="docs/screenshots/standings.png" width="420" alt="NBA 순위" />
</p>

---

## 🚀 설치

### macOS

1. 위의 **macOS 다운로드** 버튼으로 `PEEKS-mac.dmg`를 받습니다. (Apple Silicon · Intel 모두 지원)
2. DMG를 열고 **PEEKS**를 **Applications** 폴더로 드래그합니다.
3. 처음 실행할 때 **"확인되지 않은 개발자"** 경고가 뜨면:
   Applications에서 PEEKS를 **우클릭 → 열기**, 또는 **시스템 설정 → 개인정보 보호 및 보안 → 그래도 열기**.

> 개인이 만든 앱이라 Apple 서명이 없어서 뜨는 경고입니다. 한 번만 허용하면 다음부터는 바로 열립니다.

### Windows

1. 위의 **Windows 다운로드** 버튼으로 설치 파일을 받아 실행합니다.
2. **"Windows의 PC 보호"** 창이 뜨면 **추가 정보 → 실행**을 누릅니다.

### 업데이트

새 버전은 [Releases](https://github.com/kangbyuk/peeks/releases)에 올라갑니다. 앱을 종료하고 새 버전을 같은 방법으로 설치하면 됩니다(macOS는 "대치"). **응원 팀과 설정은 그대로 유지됩니다.**

⭐ **Watch → Custom → Releases**를 켜 두면 새 버전이 나올 때 알림을 받을 수 있어요.

---

## 🛠 개발자

```bash
git clone https://github.com/kangbyuk/peeks.git
cd peeks
npm install
npm start
```

설치 파일 만들기: `npm run build` (산출물은 `dist/`)

버그 제보 · 기능 제안은 [Issues](https://github.com/kangbyuk/peeks/issues)로 남겨 주세요.

---

## ⚠️ 면책

- 경기 데이터는 **ESPN**과 **네이버 스포츠**의 공개 웹 엔드포인트를 사용합니다. 공식 API가 아니어서 제공사 사정에 따라 일부 정보가 바뀌거나 멈출 수 있습니다.
- 팀 이름·로고의 권리는 각 리그와 구단에 있습니다.
- **업무 시간 집중**은 여러분의 선택입니다. 이 README는 유머와 UX 소개용입니다.

## 📄 라이선스

[MIT](LICENSE) — 자유롭게 쓰고, 고치고, 나눠도 됩니다. 저작권 표시만 남겨 주세요.

---

<p align="center">
  <b>PEEKS</b> — 직장인들의 몰래보는 스포츠 🏀⚾⚽<br/>
  <i>Star 한 번이면, 다음 스프린트에 행운이… 있을지도.</i> ⭐
</p>
