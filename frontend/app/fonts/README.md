# 서체 파일과 라이선스

세 서체 모두 SIL Open Font License 1.1(OFL)이다. 파일은 공식 저장소에서 받은 바이트 그대로이고 서브셋, 변환, 이름 변경으로 고친 내용이 없다. 받은 날은 모두 2026-12-08이다. 파일을 바꾸면 이 표와 `tests/fonts.test.mjs`의 크기와 sha256을 함께 고친다.

`.gitattributes`(이 폴더)가 줄 끝 변환을 막아 `.woff2`와 `*-OFL.txt`가 저장소에서도 받은 바이트와 같다.

| 파일 | 서체 | 출처 | 태그 또는 커밋 | 크기(B) | sha256 |
| --- | --- | --- | --- | --- | --- |
| `FamiljenGrotesk-Variable.woff2` | Familjen Grotesk 가변(wght 400..700) | https://raw.githubusercontent.com/googlefonts/Familjen-Grotesk/de7dfe09f6014e43bfad3724ac4a07b95972763c/fonts/fonts%2013.03.40/variable/FamiljenGrotesk%5Bwght%5D.woff2 | 커밋 `de7dfe09f6014e43bfad3724ac4a07b95972763c` | 33452 | `69d24575708ae0eaf4aabe199987fd45a1afea40106e386f15dc508a9ad0dc9c` |
| `IBMPlexMono-Regular.woff2` | IBM Plex Mono 400 | https://github.com/IBM/plex/releases/download/%40ibm/plex-mono%402.5.0/ibm-plex-mono.zip 안의 `ibm-plex-mono/fonts/complete/woff2/IBMPlexMono-Regular.woff2` | 태그 `@ibm/plex-mono@2.5.0`(2026-06-11) | 49248 | `ba204497f16b6d334cee9d1e963a831b73e3a56e1d6300a8489d18df7214b350` |
| `IBMPlexMono-Medium.woff2` | IBM Plex Mono 500 | 위 zip 안의 `ibm-plex-mono/fonts/complete/woff2/IBMPlexMono-Medium.woff2` | 태그 `@ibm/plex-mono@2.5.0` | 50400 | `33faf307fa6031fb4062276d7320a6d632de890cbb347576fd80cfa01077bc25` |
| `PretendardVariable.woff2` | Pretendard Variable(wght 45..920) | https://raw.githubusercontent.com/orioncactus/pretendard/v1.3.9/packages/pretendard/dist/web/variable/woff2/PretendardVariable.woff2 | 태그 `v1.3.9`(커밋 `5c41199ea0024a9e0b2cb31735265056e5472d76`, 2023-11-05) | 2057688 | `9599f12fd42fc0bce1cd50b47a0c022e108d7aa64dd0d1bb0ed44f3282d900b4` |

| 라이선스 파일 | 출처 | 크기(B) | sha256 |
| --- | --- | --- | --- |
| `FamiljenGrotesk-OFL.txt` | https://raw.githubusercontent.com/google/fonts/cd1cb0cc5a60f239acaa38ec7e255df09b17488d/ofl/familjengrotesk/OFL.txt (googlefonts/Familjen-Grotesk의 `OFL.txt`와 같은 바이트) | 4408 | `9708dd560d1f8aa1f006461aa447a31fda7b9aff662d152837654a388e0eb2ee` |
| `IBMPlexMono-OFL.txt` | https://raw.githubusercontent.com/IBM/plex/master/LICENSE.txt (태그 `@ibm/plex-mono@2.5.0`의 zip 안 `LICENSE.txt`와 같은 바이트) | 4456 | `7e6b2818edbd8f6a01ae80641cc8f16a51080d08fb4e532be3a0b6f74adb07da` |
| `Pretendard-OFL.txt` | https://raw.githubusercontent.com/orioncactus/pretendard/main/LICENSE | 4816 | `82e9c8a4b203261f10ddba1296422d64914ff3d4b7bd8a12896d03f0f088d70a` |

## 참고

- IBM Plex는 Reserved Font Name "Plex"가 있어 수정한 서체는 그 이름을 쓸 수 없다. 그래서 서브셋을 직접 만들지 않고 IBM이 낸 `complete` woff2를 그대로 쓴다. IBM의 `split` woff2는 유니코드 범위별 파일이라 `next/font/local`의 `src`로 나눠 싣지 못한다.
- Familjen Grotesk의 OFL에는 Reserved Font Name이 없다. 저장소에 가변 woff2가 있어 변환 없이 쓴다. 같은 저장소의 `fonts/variable/FamiljenGrotesk[wght].ttf`(Google Fonts가 배포하는 파일)와 폰트 버전 2.002, 글리프 698개, wght 400..700이 같다.
- Pretendard 라이선스는 `v1.3.9` 태그의 `LICENSE`(4418 B)보다 `main`의 것이 더 완전하다. `main`은 Pretendard가 포함한 다른 서체(Source, Inter, M PLUS 1)의 저작권 줄을 함께 적는다.
- Pretendard는 2MB를 넘는다. `preload: false`로 싣고(`app/fonts.ts`) 한글 서브셋은 T23 범위 밖이다.
