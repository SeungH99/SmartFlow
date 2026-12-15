# 배포

EC2 한 대에서 Docker Compose로 `compose.yaml`과 `compose.prod.yaml`을 겹쳐 실행합니다. 이미지는 GitHub Actions가 빌드해 GHCR에 올리고, EC2는 인증 없이 받습니다. SSH는 쓰지 않고 AWS Systems Manager(SSM)로 명령을 실행합니다.

호스트 이름, 인스턴스 ID, 역할 ARN은 저장소에 적지 않습니다. GitHub Secrets와 EC2의 `.env`에만 둡니다.

## 구성 요소

| 파일 | 역할 |
| --- | --- |
| `deploy/aws/skeleton.yaml` | EC2, 보안 그룹, Elastic IP, 인스턴스 역할, DB 백업 S3 버킷, GitHub OIDC 배포 역할을 만드는 CloudFormation 템플릿 |
| `deploy/nginx/prod.conf.template` | ERP 호스트의 80 → 443 리다이렉트, TLS, 모르는 Host 거부, 로그인 경로의 요청 제한, 화면 응답의 고정 보안 헤더 |
| `deploy/nginx/kh/` | KnowledgeHub(KH) 호스트의 서버 블록 템플릿(80, 443). 호스트 이름이 있을 때만 쓴다 |
| `deploy/nginx/30-kh-server.sh` | 컨테이너를 시작할 때 KH 템플릿을 설정(`conf.d/kh.conf`)으로 만든다. 인증서가 있을 때만 443 블록을 쓴다 |
| `deploy/nginx/40-reload-certificates.sh` | 12시간마다 KH 설정을 다시 만들고 nginx 설정을 다시 읽는다 |
| `deploy/issue-cert.sh` | EC2에서 Let's Encrypt 인증서 발급. 기본은 게이트웨이를 띄우기 전(standalone), `--webroot`는 게이트웨이가 떠 있는 상태 |
| `deploy/deploy.sh` | 한 커밋 배포: `deploy.lock` 잠금 → DB 스냅샷 → 이미지 받기 → migrate와 기동 → smoke → `LAST_GOOD` 기록, 실패하면 되돌리기 |
| `deploy/backup-db.sh` | DB를 `pg_dump`로 받아 S3 버킷의 `erp/db/`에 올림: `deploy.lock` 잠금 → 덤프 → 업로드 → 올린 크기 확인 |
| `deploy/smoke.sh` | 배포된 스택을 바깥에서 확인 |
| `deploy/dev-cert.sh` | 로컬과 CI용 자체 서명 인증서 |
| `deploy/tests/test_deploy.sh` | `deploy.sh`의 순서와 되돌리기, `issue-cert.sh`의 인자 처리 테스트(가짜 docker와 git 사용) |
| `deploy/tests/test_backup_db.sh` | `backup-db.sh`의 성공과 실패 경로 테스트(가짜 docker, aws, flock 사용) |
| `deploy/tests/test_gateway.sh` | 실제 nginx 이미지에 게이트웨이 설정을 올려 KH 호스트 설정과 ERP 호스트의 요청 제한, 보안 헤더를 확인(업스트림은 같은 이미지의 대역, `deploy/tests/gateway/`) |
| `.github/workflows/deploy.yml` | main push의 CI가 성공하면 자동 실행(수동 실행도 가능). 이미지 빌드, 비밀값 검사, GHCR push, SSM으로 `deploy.sh` 실행 |
| `.github/workflows/demo-reset.yml` | 매일 04:00 KST에 SSM으로 `manage.py reset_demo --yes` 실행(공개 데모 초기화) |
| `.github/workflows/db-backup.yml` | 매일 01:30 KST(16:30 UTC)에 SSM으로 `deploy/backup-db.sh` 실행(DB 백업, 수동 실행도 가능) |

## 처음 한 번 하는 준비

1. `deploy/aws/skeleton.yaml`로 CloudFormation 스택을 만듭니다. 출력에서 인스턴스 ID, Elastic IP, 배포 역할 ARN을 확인합니다.

   ```sh
   # 배포 역할의 신뢰 조건에 넣을 값. 저장소마다 형식이 다르므로 조회해서 씁니다.
   gh api repos/<owner>/<repo>/actions/oidc/customization/sub --jq .sub_claim_prefix

   # AMI ID는 만들 때 한 번 조회해 고정합니다. 업데이트 때 최신 AMI로 바뀌어 인스턴스가 교체되는 일을 막습니다.
   aws ssm get-parameter --region ap-southeast-2 --name /aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64 --query Parameter.Value --output text

   # 템플릿에 한글이 있으므로 Windows에서는 AWS_CLI_FILE_ENCODING=UTF-8을 먼저 설정합니다.
   aws cloudformation deploy --region ap-southeast-2 --stack-name <스택 이름>      --template-file deploy/aws/skeleton.yaml --capabilities CAPABILITY_IAM      --parameter-overrides GitHubRepository=<owner/repo> GitHubOidcSubjectPrefix=<위에서 조회한 값> ImageId=<위에서 조회한 AMI ID>
   ```

   인스턴스 유형의 기본값은 t3.medium이고 루트 볼륨은 30GB입니다. KnowledgeHub AI를 같은 인스턴스에 올리기로 해서 정한 값입니다(2026-12-09). 새로 만드는 스택 기준입니다.

   이미 있는 스택을 업데이트할 때:
   - `ImageId`는 최신 AMI를 다시 조회하지 말고 실행 중인 인스턴스의 값(`aws ec2 describe-instances --instance-ids <ID> --query 'Reservations[].Instances[].ImageId' --output text`)을 넘깁니다. 값이 달라지면 인스턴스가 교체됩니다.
   - `aws cloudformation deploy`는 넘기지 않은 파라미터에 이전 값을 씁니다. 인스턴스 유형을 바꾸려면 `InstanceType=t3.medium`을 명시합니다. 유형만 바뀌면 교체 없이 중지 후 시작합니다.
   - 루트 볼륨 크기를 바꾸는 업데이트(이 템플릿에서는 20GB에서 30GB로)는 인스턴스를 교체합니다. 데이터를 옮기는 계획 없이 적용하지 않습니다. 실행할 때는 `--no-execute-changeset`로 change set을 먼저 만들고 Instance의 Replacement 값을 확인합니다.

   백업 버킷을 더하는 업데이트는 인스턴스를 교체하지 않습니다(역할의 인라인 정책과 새 리소스만 바뀝니다). 그래도 `--no-execute-changeset`로 만든 change set에서 Instance의 Replacement가 없는지 확인한 뒤 실행합니다. 확인 방법은 "DB 백업"의 "처음 켜는 순서"에 있습니다.

   인스턴스의 첫 부팅 스크립트(docker, Compose, 저장소 clone)는 실패해도 스택 생성이 성공으로 끝납니다. SSM 세션에서 `/var/log/cloud-init-output.log`를 확인합니다.
2. 도메인 등록업체에서 배포할 호스트 이름의 A 레코드를 Elastic IP로 설정합니다.
3. SSM Session Manager로 인스턴스에 들어가 `/opt/smartflow/app/.env`를 만듭니다(아래 표). 파일 권한은 `chmod 600`으로 둡니다.
4. 같은 세션에서 인증서를 받습니다. DNS가 Elastic IP를 가리킨 뒤에 실행해야 합니다.

   ```sh
   cd /opt/smartflow/app
   SMARTFLOW_STATE_DIR=/opt/smartflow/state deploy/issue-cert.sh <호스트 이름>
   ```

5. GitHub 저장소 Secrets에 `AWS_DEPLOY_ROLE_ARN`, `DEPLOY_INSTANCE_ID`, `DEPLOY_HOST`를 넣습니다.
6. GitHub Actions에서 Deploy 워크플로를 `main`으로 수동 실행합니다. 첫 push 뒤 GHCR 패키지 두 개(`smartflow-backend`, `smartflow-frontend`)를 패키지 설정에서 공개로 바꿉니다. 공개 전환은 되돌릴 수 없습니다. 공개로 바꾸기 전의 첫 배포는 이미지를 받지 못해 실패하므로, 바꾼 뒤 워크플로를 다시 실행합니다.

### EC2의 `.env`

| 변수 | 값 |
| --- | --- |
| `COMPOSE_FILE` | `compose.yaml:compose.prod.yaml` |
| `SMARTFLOW_HOST` | 배포할 호스트 이름 |
| `SMARTFLOW_STATE_DIR` | `/opt/smartflow/state` |
| `SMARTFLOW_IMAGE_PREFIX` | `ghcr.io/<소문자 소유자>/smartflow` |
| `POSTGRES_PASSWORD` | 새로 만든 무작위 값 |
| `DJANGO_SECRET_KEY` | 새로 만든 무작위 값(50자 이상) |
| `DJANGO_ALLOWED_HOSTS` | `<호스트 이름>,127.0.0.1,backend` (`127.0.0.1`은 컨테이너 안의 상태 검사용, `backend`는 화면 서버가 내부에서 부르는 이름) |
| `DJANGO_SECURE_COOKIES` | `1` |
| `DJANGO_HSTS_SECONDS` | 처음에는 `300`. HTTPS가 안정된 뒤 늘립니다 |
| `SMARTFLOW_KH_HOST` | (선택) KH 호스트 이름. 비어 있거나 없으면 게이트웨이는 ERP 호스트만 받습니다. 값을 넣는 순서는 "KnowledgeHub 호스트" 절 |
| `SMARTFLOW_EDGE_NETWORK` | (선택) 게이트웨이와 KH가 만나는 공용 Docker 네트워크 이름. 기본값 `portfolio-edge` |
| `DJANGO_DEBUG` | `0` |
| `SMARTFLOW_BACKUP_BUCKET` | DB 백업을 올릴 S3 버킷 이름. 스택 출력 `BackupBucketName` 값입니다. 없으면 `deploy/backup-db.sh`가 실패합니다 |
| `SMARTFLOW_BACKUP_REGION` | (선택) 버킷의 리전. `ap-southeast-2`. 있으면 `backup-db.sh`가 `AWS_DEFAULT_REGION`으로 넘깁니다 |
| `DEMO_PASSWORD` | 데모 계정 공통 비밀번호. 공개 데모라 포트폴리오 페이지에 공개하는 값이지만 저장소에는 적지 않습니다. 없으면 `reset_demo`가 실패합니다 |

`.env.example`의 값은 로컬 가상 데이터용이므로 운영에 쓰지 않습니다.

## 배포와 되돌리기

Deploy 워크플로는 `main`에서만 AWS 역할을 맡을 수 있습니다.

- **자동 배포:** `main`에 push된 커밋의 CI가 성공하면 Deploy가 그 커밋을 배포합니다(`workflow_run`). CI가 검사한 커밋(`head_sha`)을 배포하므로 검사하지 않은 커밋은 올라가지 않습니다. 검사한 커밋이 그 시점 `main`의 끝이 아니면 배포하지 않습니다(오래된 CI를 다시 돌려 운영이 되돌아가는 것을 막음. 뒤의 커밋은 자기 CI가 끝나면 배포됩니다). PR의 CI, 수동으로 돌린 CI, 실패한 CI는 배포하지 않습니다.
- **수동 배포:** Actions에서 Deploy를 `main`으로 실행하면 그 시점 `main`의 최신 커밋을 배포합니다. CI 결과를 기다리지 않으므로, main CI가 초록인 것을 본 뒤에 씁니다.
- 배포 job은 한 번에 하나만 돕니다(job의 concurrency `deploy`). 진행 중인 배포는 취소하지 않습니다. 기다리는 배포가 둘이면 GitHub는 나중에 그룹에 들어온 쪽만 남깁니다. 배포하지 않는 실행은 job이 건너뛰어 그룹에 들어가지 않습니다.
- CI의 concurrency 그룹에는 이벤트 이름이 들어 있어, `main`에서 CI를 수동으로 돌려도 push CI가 취소되지 않습니다.

워크플로가 SSM으로 아래 명령을 실행합니다.

```sh
cd /opt/smartflow/app && git fetch --quiet origin && git checkout --quiet --detach <SHA> && deploy/deploy.sh <SHA>
```

- smoke까지 통과하면 `/opt/smartflow/state/LAST_GOOD`에 커밋 SHA를 적습니다.
- 이미지 받기, 기동, smoke 중 하나라도 실패하면 `LAST_GOOD` 커밋의 코드와 이미지로 다시 올리고 실패로 끝납니다.
- DB는 되돌리지 않습니다. 그래서 마이그레이션은 직전 배포의 코드와 호환돼야 합니다. 컬럼 삭제, 이름 변경, NOT NULL 추가는 두 번의 배포로 나눕니다.
- 배포 전 DB 스냅샷은 `/opt/smartflow/state/snapshots/`에 최근 5개가 남습니다. 스냅샷에 실패하면 배포를 시작하지 않습니다. 스냅샷으로 복원하는 것은 수동 최후 수단입니다.

- 배포에 성공하면 쓰지 않는 이전 이미지를 지웁니다. 되돌릴 때는 이미지를 GHCR에서 다시 받습니다.

직접 되돌릴 때는 SSM 세션에서 `deploy/deploy.sh <되돌릴 SHA>`를 실행합니다.

배포한 이미지의 태그는 `.env`에 적지 않습니다. SSM 세션에서 `docker compose` 명령을 직접 실행할 때는 태그를 함께 줍니다. 서버가 재부팅되면 컨테이너는 재시작 정책으로 스스로 다시 뜹니다.

```sh
cd /opt/smartflow/app
sudo SMARTFLOW_TAG=$(sudo cat /opt/smartflow/state/LAST_GOOD) docker compose ps
```

### 게이트웨이 설정 확인

nginx 설정 템플릿(`deploy/nginx/prod.conf.template`과 `deploy/nginx/kh/`)은 gateway 컨테이너가 시작할 때만 설정으로 바뀝니다(KH 설정은 12시간마다, 또는 아래 `--webroot` 발급 뒤에도 다시 만듭니다). 배포가 backend를 새로 만들면 gateway도 다시 시작해(`compose.yaml`의 `depends_on ... restart: true`) 새 템플릿이 반영됩니다. 반영됐는지는 SSM 세션에서 실행 중인 설정으로 확인합니다.

```sh
sudo docker exec $(sudo docker ps -qf name=gateway) nginx -T | grep client_max_body_size
```

반영되지 않았으면 gateway만 다시 시작합니다. 이때 태그 없이 `docker compose up`을 실행하지 않습니다. backend가 기본 태그의 이미지로 다시 만들어질 수 있습니다.

```sh
sudo docker restart $(sudo docker ps -qf name=gateway)
```

## 공개 데모 초기화

`.github/workflows/demo-reset.yml`이 매일 19:00 UTC(04:00 KST)에 실행됩니다. Deploy 워크플로와 같은 Secrets(`AWS_DEPLOY_ROLE_ARN`, `DEPLOY_INSTANCE_ID`)와 OIDC 역할을 쓰고 `main`에서만 돕니다. 새 AWS 설정은 필요 없습니다. SSM으로 아래 명령을 실행하고 종료 코드가 0이 아니면 작업이 실패합니다.

```sh
cd /opt/smartflow/app && flock --timeout 600 /opt/smartflow/state/deploy.lock sh -c 'SMARTFLOW_TAG=$(cat /opt/smartflow/state/LAST_GOOD); export SMARTFLOW_TAG; docker compose run --rm -T backend python manage.py help reset_demo > /dev/null || { echo reset_demo is not in the deployed image. Run the Deploy workflow once, then run this again. >&2; exit 1; }; docker compose run --rm -T backend python manage.py reset_demo --yes'
```

- 배포와 겹치지 않게 서버에서 막습니다. `deploy/deploy.sh`와 위 명령이 같은 파일(`/opt/smartflow/state/deploy.lock`)을 `flock`으로 잠그므로, 배포 중이면 초기화가, 초기화 중이면 배포가 최대 10분 기다립니다. 그래도 못 얻으면 실패합니다. 이미지 태그(`LAST_GOOD`)는 잠금을 얻은 뒤에 읽습니다. 워크플로의 `concurrency` 그룹은 `deploy`와 따로 `demo-reset`입니다. 그룹을 같이 쓰면 GitHub가 그룹마다 대기 실행을 하나만 두어서, 대기 중인 초기화가 대기 중인 배포를 밀어낼 수 있습니다.
- 이 워크플로를 병합한 뒤 Deploy를 한 번 실행해야 합니다. 서버에 있는 이전 이미지에는 `reset_demo`가 없어서 그전에는 매일 밤 작업이 실패합니다. 그때 로그에 "reset_demo is not in the deployed image"가 나옵니다.
- 방문자의 요청과 잠금이 엇갈려 PostgreSQL이 교착이나 직렬화 실패로 트랜잭션을 끊으면 `reset_demo`가 전체를 다시 합니다(최대 4번, 1초씩 늘려 기다림). 끊긴 시도는 아무것도 남기지 않습니다.

`reset_demo`는 데모 조직 둘의 주문, 입고, 원장, 멱등 키를 지우고 고정 시나리오를 다시 만들며, 데모 계정의 비밀번호를 `.env`의 `DEMO_PASSWORD`로 되돌리고 데모 계정의 로그인 세션을 지웁니다. 데모 조직이 아닌 조직은 건드리지 않습니다. 한 트랜잭션이라 실패하면 삭제도 되돌아갑니다. 첫 배포 뒤 `seed_demo`를 따로 실행하지 않아도 되고, 이 명령이 조직, 계정, 상품을 만듭니다.

바로 초기화하려면 Actions에서 Demo reset을 `main`으로 수동 실행하거나, SSM 세션에서 `sudo`로 같은 잠금을 잡고 실행합니다. DB 스냅샷은 만들지 않습니다. 데모 데이터는 가상이라 되살릴 필요가 없습니다.

```sh
cd /opt/smartflow/app
sudo flock --timeout 600 /opt/smartflow/state/deploy.lock sh -c 'SMARTFLOW_TAG=$(cat /opt/smartflow/state/LAST_GOOD) docker compose run --rm backend python manage.py reset_demo --yes'
```

## DB 백업

`.github/workflows/db-backup.yml`이 매일 16:30 UTC(01:30 KST)에 실행됩니다. 데모 초기화(19:00 UTC)보다 앞이라 초기화 전의 DB를 올립니다. 같은 EC2에서 도는 KnowledgeHub의 백업(17:30 UTC)과는 한 시간 띄웠습니다. GitHub의 예약 실행은 늦게 시작할 수 있어 간격을 넉넉히 둡니다. Deploy 워크플로와 같은 Secrets(`AWS_DEPLOY_ROLE_ARN`, `DEPLOY_INSTANCE_ID`)와 OIDC 역할을 쓰고 `main`에서만 돕니다. 새 Secrets는 없습니다. SSM으로 아래 명령을 실행하고 종료 코드가 0이 아니면 작업이 실패합니다.

```sh
cd /opt/smartflow/app && deploy/backup-db.sh
```

- **무엇을 어디에 올리나:** `pg_dump --format=custom`으로 받은 DB 전체를 S3 버킷의 `erp/db/<UTC 시각>.dump`에 올립니다(예: `erp/db/20260101T173000Z.dump`). 덤프는 상태 디렉터리의 임시 파일(권한 0600)로 받고, 성공하고 크기가 0보다 클 때만 다음으로 갑니다. 올리기 전에 `pg_restore --file=/dev/null`로 덤프 전체가 읽히는지 확인해(DB에는 쓰지 않습니다), 디스크가 차서 끝이 잘린 덤프를 거릅니다. 목차만 읽는 `--list`는 뒤가 잘린 덤프도 통과시켜서 쓰지 않습니다. 올린 뒤 `head-object`로 S3의 크기가 로컬 파일과 같은지 확인하고, 임시 파일은 성공하든 실패하든 지웁니다. 덤프, 전체 읽기 확인, 업로드, 크기 확인 중 하나라도 실패하면 0이 아닌 코드로 끝나고 실패한 덤프는 올리지 않습니다.
- **DB가 실행 중이 아니면 실패합니다.** 배포 전 스냅샷과 달리 건너뛰지 않습니다. 백업이 조용히 빠지면 안 되기 때문입니다.
- **배포와 겹치지 않습니다.** `deploy/deploy.sh`, 데모 초기화와 같은 `deploy.lock`을 `flock -w 600`으로 잡으므로 서로 최대 10분 기다립니다. 워크플로의 `concurrency` 그룹은 `db-backup`이고 진행 중인 실행을 취소하지 않습니다.
- **로그에는 버킷 이름이 남지 않습니다.** 저장소가 공개라서 스크립트는 객체 키와 크기만 한 줄로 출력하고, 실패 메시지에서는 버킷 이름, ARN(`arn:aws...`), 12자리 계정 ID를 가립니다. 오류 코드와 연산 이름(`AccessDenied`, `PutObject` 등)은 남깁니다.
- **7일 보관은 버킷의 수명 주기 규칙이 지킵니다.** `erp/db/`와 `kh/` 접두의 객체를 만든 지 7일 뒤에 만료하고, 끝나지 않은 multipart 업로드는 1일 뒤 정리합니다. S3는 만료를 하루에 한 번쯤 비동기로 처리하므로 7일을 조금 넘겨 남을 수 있습니다. 인스턴스 역할에 `s3:DeleteObject`가 없어 스크립트와 인스턴스에서는 객체를 지울 수 없습니다. 다만 `s3:PutObject`로 같은 키를 덮어쓸 수는 있습니다. 버전 관리는 켜지 않았습니다(켜면 이전 버전을 만료하는 규칙이 따로 필요합니다).
- **버킷은 KnowledgeHub AI와 같이 씁니다.** KnowledgeHub AI는 같은 버킷의 `kh/` 접두를 씁니다(DB는 `kh/db/`, 원본 문서 묶음은 `kh/originals/`). `kh/` 아래 전체에 같은 7일 만료 규칙이 걸려 있습니다. 인스턴스 역할의 버킷 권한(목록, 올리기, 내려받기)은 접두를 가리지 않으므로 두 서비스가 함께 씁니다. 버킷 이름은 스택 출력 `BackupBucketName`입니다.
- **버킷은 스택을 지워도 남습니다**(`DeletionPolicy: Retain`). 필요 없어지면 객체를 비우고 직접 지웁니다.

### 처음 켜는 순서

1. 이 변경을 `main`에 병합하고 Deploy를 한 번 실행합니다. 서버의 저장소에 `deploy/backup-db.sh`가 있어야 합니다. 그전에는 스케줄 실행이 파일이 없어 실패합니다.
2. CloudFormation 스택을 업데이트합니다. 먼저 change set을 만들어 인스턴스가 교체되지 않는지 확인합니다. 기존 "이미 있는 스택을 업데이트할 때" 안내와 같은 방법입니다.

   ```sh
   # 템플릿에 한글이 있으므로 Windows에서는 AWS_CLI_FILE_ENCODING=UTF-8을 먼저 설정합니다.
   # ImageId는 실행 중인 인스턴스의 값을 넘깁니다. 나머지 파라미터는 이전 값을 씁니다.
   aws cloudformation deploy --region ap-southeast-2 --stack-name <스택 이름> \
     --template-file deploy/aws/skeleton.yaml --capabilities CAPABILITY_IAM \
     --parameter-overrides ImageId=<실행 중인 인스턴스의 AMI ID> \
     --no-execute-changeset

   # change set 이름은 위 명령이 출력합니다. Instance의 Replacement가 없어야 합니다.
   aws cloudformation describe-change-set --region ap-southeast-2 --stack-name <스택 이름> --change-set-name <change set 이름> \
     --query 'Changes[].ResourceChange.[LogicalResourceId,Action,Replacement]' --output table
   ```

   기대하는 변경은 `BackupBucket`과 `BackupBucketPolicy`의 Add, `InstanceRole`의 Modify입니다. `Instance`가 보이면 실행하지 말고 원인을 찾습니다. 확인한 뒤 같은 명령에서 `--no-execute-changeset`만 빼고 실행하거나, 콘솔에서 change set을 실행합니다.
3. 스택 출력의 `BackupBucketName`을 확인합니다.

   ```sh
   aws cloudformation describe-stacks --region ap-southeast-2 --stack-name <스택 이름> \
     --query 'Stacks[0].Outputs[?OutputKey==`BackupBucketName`].OutputValue' --output text
   ```
4. SSM 세션에서 `/opt/smartflow/app/.env`에 `SMARTFLOW_BACKUP_BUCKET=<위에서 확인한 버킷 이름>`과 `SMARTFLOW_BACKUP_REGION=ap-southeast-2`를 더합니다. 리전을 적지 않으면 인스턴스의 AWS CLI 기본 리전 설정을 씁니다. 설정돼 있지 않으면 업로드가 실패합니다.
5. Actions에서 DB backup을 `main`으로 수동 실행해 확인합니다. 로그에 `백업 완료: erp/db/<시각>.dump (<크기> 바이트)`가 나오면 성공입니다. 객체는 "복원"의 목록 명령으로도 볼 수 있습니다.

수동 실행은 Actions의 DB backup(`workflow_dispatch`)이나, SSM 세션에서 `cd /opt/smartflow/app && sudo deploy/backup-db.sh`입니다.

### 복원

복원은 운영 DB를 백업 시점의 내용으로 바꾸는 수동 작업입니다. 백업 뒤에 생긴 데이터는 사라집니다. 복원 연습은 자동으로 하지 않습니다. 필요할 때만 SSM 세션에서 root 셸(`sudo -i`)을 열어 실행합니다.

덤프를 새 DB에 먼저 복원하고, 성공했을 때만 운영 DB와 이름을 바꿔 끼웁니다. 복원이 실패하면 운영 DB는 그대로이고, 끼운 뒤에도 이전 DB가 `<DB 이름>_before_restore`로 남아 되돌릴 수 있습니다. 운영 DB 위에 바로 `pg_restore --clean`을 하지 않습니다. 백업 뒤에 배포된 마이그레이션이 만든 표가 있으면 일부만 지워진 채 실패하고, 마이그레이션 기록과 실제 표가 어긋난 DB가 남습니다.

새 DB를 만드는 동안 DB가 쓰는 디스크가 잠시 두 배가 됩니다.

```sh
sudo -i
cd /opt/smartflow/app

# 1. 지금 상태를 한 번 더 백업합니다. 2단계보다 먼저 합니다(이 스크립트도 같은 잠금을 잡습니다).
deploy/backup-db.sh

# 2. 배포, 데모 초기화, 예약 백업이 끼어들지 않게 잠급니다. 이 셸에서 나가면(exit) 풀립니다.
exec 9> /opt/smartflow/state/deploy.lock
flock -w 600 9

# 3. 객체 목록을 보고(파일 이름의 시각이 UTC 백업 시각입니다) 복원할 객체를 내려받습니다.
#    내려받은 덤프 전체가 읽히는지 확인합니다. 0이 아닌 코드로 끝나면 다른 객체를 고릅니다.
aws s3 ls s3://<버킷 이름>/erp/db/ --region ap-southeast-2
aws s3 cp s3://<버킷 이름>/erp/db/<시각>.dump /opt/smartflow/state/restore.dump --region ap-southeast-2
docker compose exec -T db pg_restore --file=/dev/null < /opt/smartflow/state/restore.dump

# 4. 새 DB(restore_new)에 복원합니다. 0이 아닌 코드로 끝나면 여기서 멈춥니다. 운영 DB는 바뀌지 않았습니다.
#    다시 하려면 먼저 dropdb로 restore_new를 지웁니다.
docker compose exec -T db sh -c 'createdb -U "$POSTGRES_USER" restore_new'
docker compose exec -T db sh -c 'pg_restore --no-owner --single-transaction --exit-on-error -U "$POSTGRES_USER" -d restore_new' < /opt/smartflow/state/restore.dump

# 5. backend를 멈춥니다. DB에 붙은 연결이 있으면 6단계가 실패합니다.
#    docker compose 명령에는 배포한 이미지의 태그를 함께 줍니다("배포와 되돌리기" 참고).
export SMARTFLOW_TAG=$(cat /opt/smartflow/state/LAST_GOOD)
docker compose stop backend

# 6. 이름을 바꿔 끼웁니다. 두 문장이 한 트랜잭션이라 둘 다 되거나 둘 다 안 됩니다.
#    "being accessed by other users" 오류가 나면 운영 DB는 바뀌지 않았습니다. 연결을 끊고 다시 실행합니다.
docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 -c "ALTER DATABASE \"$POSTGRES_DB\" RENAME TO \"${POSTGRES_DB}_before_restore\"; ALTER DATABASE restore_new RENAME TO \"$POSTGRES_DB\";"'

# 7. backend를 다시 올립니다. 백업이 지금 코드보다 앞선 스키마이면 migrate가 그 뒤의 마이그레이션을 적용합니다.
docker compose up --detach --no-build --wait backend

# 8. 화면에서 데이터를 확인한 뒤 내려받은 파일과 이전 DB를 지우고 root 셸에서 나옵니다.
rm /opt/smartflow/state/restore.dump
docker compose exec -T db sh -c 'dropdb -U "$POSTGRES_USER" "${POSTGRES_DB}_before_restore"'
exit
```

8단계에서 이전 DB를 지우기 전이라면 되돌릴 수 있습니다. backend를 멈추고, 6단계의 명령에서 이름만 바꿔(지금 DB를 다른 이름으로, `<DB 이름>_before_restore`를 원래 이름으로) 실행한 뒤 backend를 다시 올립니다.

## ERP 호스트

ERP 호스트의 443 서버 블록(`deploy/nginx/prod.conf.template`)이 아래를 맡습니다. 로컬 개발용 게이트웨이(`deploy/nginx/default.conf`)에는 요청 제한과 고정 보안 헤더가 없습니다. 요청 제한은 E2E가 한 IP에서 로그인을 되풀이하므로 두지 않습니다. CSP는 Next.js가 붙이므로 로컬에서도 붙습니다.

### 로그인 요청 제한

| 항목 | 값 | 적용 |
| --- | --- | --- |
| 로그인 제한 | IP당 `30r/m`, `burst=10 nodelay`, 존 `erp_login` | `/api/v1/auth/login/`만. 다른 API와 화면 경로에는 제한이 없음 |

- 사람은 비밀번호를 분당 몇 번 칩니다. 분당 30회와 burst 10은 그보다 훨씬 넉넉해서 정상 사용은 걸리지 않고, 비밀번호 무차별 대입은 느려집니다. 값은 KH 호스트의 로그인 제한과 같습니다.
- 값은 측정 전의 잠정값입니다. 바꾸면 `deploy/nginx/prod.conf.template`과 이 절을 함께 고칩니다.
- 존 이름은 KH의 `kh_*`와 겹치지 않게 `erp_`로 시작합니다. 같은 IP가 ERP와 KH를 쓰더라도 한도는 따로 셉니다.
- `limit_req_status 429`와 `error_page 429 @erp_429`는 server 수준에 한 번만 적습니다. location 안에 `error_page`를 하나라도 적으면 server 수준의 것이 상속되지 않아 그 location의 429가 nginx 기본 HTML이 되므로, location 안에는 적지 않습니다.
- 한도를 넘으면 nginx가 직접 429를 냅니다. `Content-Type: application/problem+json`, `Cache-Control: no-store`, `Retry-After: 10`(초), 화면 응답과 같은 `Strict-Transport-Security`, `X-Request-ID`(본문 `request_id`와 같은 nginx의 `$request_id`, 하이픈 없는 32자 16진수)를 붙입니다. 본문은 ERP `problem_response`와 같은 필드(`type`, `title`, `status`, `detail`, `code`, `request_id`, `recovery`)이고 `code`는 `RATE_LIMITED`, `type`은 `urn:smartflow:problem:rate-limited`입니다. `title`, `detail`, `recovery`의 문구는 `backend/config/problems.py`의 `RATE_LIMITED`와 같습니다(`frontend/tests/api.test.mjs`가 두 곳이 같은지 확인합니다). 문구를 바꾸면 `@erp_429`도 함께 바꿉니다.
- 로그인 화면은 이 429를 비밀번호 오류와 따로 다룹니다. 서버의 `title`, `detail`, `recovery`를 그대로 보이고 입력한 계정과 비밀번호는 지우지 않습니다.
- 앱이 낸 429는 가로채지 않습니다(`proxy_intercept_errors`를 켜지 않습니다).

### 화면 응답의 보안 헤더

- `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, `X-Frame-Options: DENY`는 화면 경로(`location /`)의 응답에 nginx가 `always`로 붙입니다. `add_header`는 location에 하나라도 적으면 바깥 수준의 것이 상속되지 않으므로 HSTS와 같은 location에 모두 적습니다. API(`/api/v1/`) 응답의 같은 종류 헤더는 Django가 붙이므로 nginx는 붙이지 않습니다.
- Content-Security-Policy는 nginx가 아니라 Next.js의 `frontend/proxy.ts`가 화면 응답마다 붙입니다. Next의 인라인 스크립트에 요청마다 다른 nonce가 필요한데 nginx는 그 값을 알 수 없고, nonce는 Next가 렌더링할 때 요청 헤더의 CSP에서 읽어 스크립트에 붙입니다. 정책은 `frontend/lib/csp.ts`가 만들고 `script-src 'self' 'nonce-<값>' 'strict-dynamic'`, `style-src 'self' 'unsafe-inline'`, `img-src 'self' blob: data:`, `connect-src 'self'`, `frame-ancestors 'none'` 등을 둡니다. 개발 서버(`next dev`)에서만 `script-src`에 `'unsafe-eval'`이 더해집니다. `upgrade-insecure-requests`는 두지 않습니다(로컬 스택과 E2E가 평문 http로 돕니다).
- nonce는 동적으로 그린 화면에만 붙으므로 모든 화면이 요청마다 그려져야 합니다. 루트 레이아웃이 쿠키를 읽어 지금은 그렇습니다(빌드 출력에서 앱의 라우트가 모두 동적(`ƒ`)입니다). 쿠키나 헤더를 읽지 않는 정적 화면을 더하면 그 화면은 nonce 없이 나가 스크립트가 막힙니다. 예외는 Next.js가 빌드할 때 만들어 두는 500 화면(`_global-error`)입니다. 이 화면은 정적이라 스크립트에 nonce가 없고, 고정 문구만 보입니다.
- 배포 smoke(`deploy/smoke.sh`)가 `/login` 응답에 nonce가 든 CSP와 고정 보안 헤더가 있는지 확인합니다.
- `/api`, `/healthz`, `/_next/static`, `/_next/image`, `favicon.ico`와 미리 가져오기 요청에는 CSP를 붙이지 않습니다(`proxy.ts`의 `matcher`).

### 정적 파일 캐시

`/_next/static/` 파일은 Next가 `Cache-Control: public, max-age=31536000, immutable`로 내보냅니다(파일 이름에 내용 해시가 들어 있습니다). nginx는 이 헤더를 그대로 넘기고 따로 캐시 설정을 두지 않습니다. `frontend/tests/e2e/a29-csp.spec.ts`가 이 헤더를 확인합니다.

## KnowledgeHub 호스트

같은 EC2의 KH 컨테이너로 가는 요청도 이 게이트웨이가 80과 443에서 받습니다. 호스트 이름(`Host`)으로 ERP와 KH를 나누고, 모르는 Host는 그대로 거부합니다. KH의 운영 구성과 배포는 KH 저장소가 맡습니다.

### 공용 네트워크

- 이름은 `portfolio-edge`입니다(`SMARTFLOW_EDGE_NETWORK`로 바꿀 수 있습니다). 외부(`external`) 네트워크라서 Compose가 만들거나 지우지 않습니다.
- 만드는 쪽은 이 저장소의 `deploy/deploy.sh`입니다. `release`가 `up` 전에 네트워크가 없으면 만들고, 있으면 그대로 둡니다. KH의 배포 스크립트도 같은 이름을 같은 방식으로 만들므로 동시에 실행돼 만들기가 겹쳐도(이미 있다는 오류) 네트워크가 있으면 성공으로 봅니다. 배포 스크립트 없이 직접 올릴 때는 `docker network create portfolio-edge`를 먼저 실행합니다.
- 이 저장소에서는 게이트웨이만 이 네트워크에 붙습니다. ERP의 backend, frontend, db는 붙지 않습니다.
- 게이트웨이를 띄우지 않는 명령(`docker compose run --rm backend ...`, 매일 도는 데모 초기화)은 이 네트워크가 없어도 실행됩니다.

### KH 쪽이 맞춰야 하는 것

- KH의 backend와 frontend 둘만 공용 네트워크에 붙고, 별칭은 `kh-backend`(포트 8000)와 `kh-frontend`(포트 3000)입니다. DB와 워커는 붙이지 않습니다.
- Compose는 서비스가 붙은 모든 네트워크에 서비스 이름을 별칭으로 올립니다. KH의 서비스 이름도 `backend`, `frontend`라서 공용 네트워크에서는 이 이름이 ERP와 KH 두 주소로 풀릴 수 있습니다. 그래서 이 저장소의 게이트웨이는 ERP를 ERP 내부 네트워크(`app`)에만 있는 별칭 `erp-backend`, `erp-frontend`로 부릅니다(`compose.prod.yaml`). KH 쪽은 이 이름을 쓰지 않으면 됩니다.
- 요청의 `Host`는 바꾸지 않고 넘깁니다. KH의 `DJANGO_ALLOWED_HOSTS`와 `DJANGO_CSRF_TRUSTED_ORIGINS`에 KH 호스트 이름(`https://<KH 호스트>`)이 들어 있어야 합니다.
- 게이트웨이와 KH 사이의 프록시는 1단입니다. KH의 `KH_NUM_PROXIES=1`로 둡니다.
- KH 응답의 보안 헤더(`X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`)는 KH 앱이 붙입니다. 화면 응답은 KH의 Next.js가, API 응답은 Django가 붙이고 Django는 API 응답에 `Strict-Transport-Security`도 붙입니다. 게이트웨이의 KH 블록에는 이 세 헤더를 더하지 않습니다. 더하면 응답에 두 번 붙습니다. 게이트웨이가 KH 호스트에 붙이는 것은 화면 경로(`location /`)와 직접 내는 413, 429의 `Strict-Transport-Security`뿐입니다. `deploy/tests/test_gateway.sh`가 KH 화면 응답에 게이트웨이가 세 헤더를 붙이지 않는지 확인합니다.

게이트웨이가 KH로 넘기는 헤더는 ERP 블록과 같습니다.

| 헤더 | 값 |
| --- | --- |
| `Host`, `X-Forwarded-Host` | 클라이언트가 보낸 `Host`(포트를 포함) |
| `X-Forwarded-Proto` | `https` |
| `X-Forwarded-For` | 연결한 클라이언트의 주소 하나(클라이언트가 보낸 값은 덮어씀) |
| `X-Real-IP` | 연결한 클라이언트의 주소 |
| `X-Forwarded-Port`, `X-Forwarded-Prefix`, `Forwarded` | 비움 |

경로는 `/api/v1/`이 `kh-backend:8000`, 그 밖은 `kh-frontend:3000`입니다. 업스트림 이름은 요청 시점에 Docker의 DNS(`127.0.0.11`, 캐시 10초)로 찾습니다. 그래서 KH가 없어도 게이트웨이는 뜨고, KH가 내려가 있는 동안 KH 호스트의 요청만 502가 됩니다(ERP 호스트는 영향이 없습니다). KH를 다시 띄우면 게이트웨이를 다시 시작하지 않아도 이름 캐시가 지나는 대로(수 초) 응답합니다.

### KH 설정이 잘못됐을 때

KH 쪽 문제로 게이트웨이가 뜨지 못하면 안 됩니다. 아래 경우에 게이트웨이는 시작을 멈추지 않고, ERP만 받으면서 이유를 시작 로그에 남깁니다.

- `SMARTFLOW_KH_HOST`가 호스트 이름 형식이 아니거나 `SMARTFLOW_HOST`와 같은 값이면 KH 서버 블록을 쓰지 않습니다(값이 비었을 때와 같은 동작).
- KH 인증서(`fullchain.pem`, `privkey.pem`)가 손상됐거나 키와 인증서가 서로 짝이 아니면 443 블록 없이 80 블록만 둡니다. `30-kh-server.sh`가 443 블록을 포함한 설정을 `nginx -t`로 확인하고, 실패하면 80 블록만으로 다시 씁니다. 12시간 주기와 `docker exec`로 다시 실행할 때도 같습니다.
- 80 블록만으로도 `nginx -t`가 실패하면 KH 설정 때문이 아니므로 그대로 두고, nginx가 자기 오류로 멈춥니다.

이유는 아래 명령으로 확인합니다. 올바른 값이나 인증서로 고친 뒤 다음 12시간 주기에, 또는 `issue-cert.sh --webroot` 뒤에 KH 블록이 켜집니다. 바로 켜려면 게이트웨이 컨테이너에서 `sh /docker-entrypoint.d/30-kh-server.sh && nginx -t && nginx -s reload`를 실행합니다(`sudo docker exec $(sudo docker ps -qf name=gateway) sh -c '...'`).

```sh
sudo docker logs $(sudo docker ps -qf name=gateway) 2>&1 | grep 30-kh-server.sh
```

### 한도와 시간

값은 모두 측정 전의 잠정값입니다.

| 항목 | 값 | 적용 |
| --- | --- | --- |
| 본문 크기 | `client_max_body_size 26m` | KH 호스트의 `/api/v1/`. 가장 큰 파일 상한(25 MiB)에 multipart 경계와 필드 여유 1 MiB를 더한 값. 로그인, 시연 로그인, 질의 경로와 화면 경로는 nginx 기본값(1m) |
| 읽기 시간 | `proxy_read_timeout 300s` | KH 호스트 전체. KH gunicorn의 `--timeout 240`보다 길어서, 앱의 시간 제한이 먼저 걸려 앱이 응답을 냄 |
| 일반 요청 제한 | IP당 `20r/s`, `burst=100 nodelay` | KH 호스트의 모든 경로 |
| 로그인 제한 | IP당 `30r/m`, `burst=10 nodelay` | `/api/v1/auth/login/`. 일반 제한에 더해 둘 다 걸림 |
| 시연 로그인 제한 | IP당 `30r/m`, `burst=10 nodelay` | `/api/v1/auth/demo-login/`. 로그인과 따로 셈. 일반 제한에 더해 둘 다 걸림 |
| 질의 경로 | `proxy_buffering off`, `gzip off` | `POST /api/v1/organizations/<조직 ID>/queries/`만(SSE) |

근거:

- KH 앱은 로그인과 시연 로그인을 IP당 분당 10회로 제한합니다. 앞단은 그 3배(분당 30회)로 두어 평소에는 앱의 429가 먼저 나오게 하고, 그보다 많은 요청은 gunicorn 스레드(프로세스당 8개)를 쓰기 전에 nginx가 끊습니다. burst 10은 한 번에 몰린 재시도를 받아 줍니다.
- 일반 제한의 burst 100은 화면 첫 로드의 정적 파일 묶음과 묶음 업로드를 받아 주는 값입니다. 묶음 하나의 최대 파일 수는 50개(KH `UPLOAD_BATCH_MAX_FILES`)이고 파일마다 요청이 하나라서, 화면이 동시에 내는 요청을 더해도 100 안에 들어옵니다. 초당 20회는 한 IP의 지속 사용량보다 충분히 큽니다. KH의 묶음 상한이 50개보다 커지면 burst를 다시 정합니다.
- 질의 경로만 버퍼링을 끄는 이유는 응답이 SSE라서 조각이 도착하는 대로 브라우저에 가야 하기 때문입니다. 지금은 압축(`gzip`)을 켜지 않았지만, 나중에 켜도 이 경로는 빠지도록 `gzip off`를 적어 둡니다.
- 한도는 측정 전 값이라 바꿀 수 있습니다. 바꾸면 `deploy/nginx/kh/kh-https.conf.template`과 이 표를 함께 고칩니다.
- 근거가 되는 KH의 값(파일 상한 25 MiB, 묶음 50개, gunicorn 240초, 로그인과 시연 로그인 분당 10회, `FILE_TOO_LARGE`와 `RATE_LIMITED`의 문구와 필드)은 KH 저장소의 `backend/tests/test_edge_contract.py`가 고정합니다. 그 시험이 바뀌면 이 표와 템플릿을 다시 맞춥니다.

### nginx가 직접 내는 413과 429

두 응답 모두 `Content-Type: application/problem+json`, `Cache-Control: no-store`, 화면 응답과 같은 `Strict-Transport-Security`, 그리고 `X-Request-ID`(본문 `request_id`와 같은 nginx의 `$request_id`)를 붙입니다. 본문 필드는 KH `problem_body`가 내는 것(`type`, `title`, `status`, `detail`, `code`, `request_id`, `recovery`)과 같습니다.

| 상태 | `code` | 언제 | 추가 |
| --- | --- | --- | --- |
| 413 | `FILE_TOO_LARGE` | 요청 본문이 그 경로의 한도를 넘음(`/api/v1/`은 26 MiB, 로그인·시연 로그인·질의·화면 경로는 1 MiB) | `next_action: REPLACE_FILE`, `type: urn:knowledgehub:problem:file-too-large` |
| 429 | `RATE_LIMITED` | 위 요청 제한을 넘음(KH 호스트의 모든 경로) | `Retry-After: 10`(초), `type: urn:knowledgehub:problem:rate-limited` |

`title`, `detail`, `recovery`의 문구는 KH의 `FILE_TOO_LARGE`, `RATE_LIMITED`와 같습니다. KH 앱이 내는 응답과 다른 점은 아래와 같습니다.

- `request_id`는 nginx의 `$request_id`(하이픈 없는 32자 16진수)라서 KH의 UUID 표기와 모양이 다릅니다.
- 본문 한도가 1 MiB인 경로(로그인, 시연 로그인, 질의, 화면)의 413도 `FILE_TOO_LARGE` 문구와 `next_action: REPLACE_FILE`로 나갑니다. 이 경로들은 파일을 받지 않지만 nginx는 경로별 의미를 구분하지 않습니다.
- 25 MiB와 26 MiB 사이의 요청은 nginx를 지나 KH 앱이 판정합니다(파일 형식별 상한과 `PDF_TOO_LARGE`도 앱이 정합니다).

413과 429의 `error_page`는 KH 서버 블록 수준에 한 번만 적습니다. location 안에 `error_page`를 하나라도 적으면 서버 수준의 것이 상속되지 않아 그 location의 429나 413이 nginx 기본 HTML이 되므로, location 안에는 적지 않습니다. 화면 경로의 413도 같은 problem+json입니다. KH 앱이 낸 413과 429는 가로채지 않고 그대로 넘깁니다. KH가 이 코드의 문구나 필드를 바꾸면 `deploy/nginx/kh/kh-https.conf.template`의 `@kh_413`, `@kh_429`도 맞춥니다.

### 처음 여는 순서

1. 도메인 등록업체에서 KH 호스트 이름의 A 레코드를 Elastic IP로 설정합니다.
2. EC2의 `.env`에 `SMARTFLOW_KH_HOST=<KH 호스트>`를 더합니다.
3. 게이트웨이가 새 환경 변수로 다시 만들어지는 배포를 합니다(Deploy 워크플로 실행). `.env` 값이 바뀌면 `docker compose up`이 게이트웨이를 다시 만들고, 그때 KH의 80 블록이 생깁니다. 인증서가 아직 없으므로 443 블록은 없고, 시작 로그에 이유가 한 줄 남습니다.
4. 게이트웨이가 떠 있는 상태에서 KH 인증서를 받습니다. DNS가 Elastic IP를 가리킨 뒤에 실행해야 합니다.

   ```sh
   cd /opt/smartflow/app
   sudo SMARTFLOW_STATE_DIR=/opt/smartflow/state deploy/issue-cert.sh --webroot <KH 호스트>
   ```

   발급되면 게이트웨이 컨테이너에서 KH 설정을 다시 만들고 `nginx -t` 뒤에 설정을 다시 읽습니다. 게이트웨이를 찾지 못하거나 다시 읽기가 실패하면 직접 실행할 명령을 출력하고 1로 끝납니다(인증서는 이미 발급된 뒤입니다). 이 단계를 건너뛰어도 다음 12시간 주기에 게이트웨이가 새 인증서를 읽습니다.
5. KH 저장소의 배포로 KH를 올립니다. KH가 공용 네트워크에 붙으면 게이트웨이가 이름 캐시가 지나는 대로 찾습니다.

ERP 호스트의 인증서는 지금처럼 게이트웨이를 띄우기 전에 `deploy/issue-cert.sh <호스트>`로 받습니다(위 "처음 한 번 하는 준비").

### 이전 커밋으로 되돌릴 때

공용 네트워크에 붙는 설정은 이 변경이 들어간 커밋의 `compose.prod.yaml`에 있습니다. 이 변경 이전의 커밋으로 되돌리면(`deploy.sh`의 자동 되돌리기 포함) 게이트웨이가 공용 네트워크에서 빠지고 KH 서버 블록도 없는 설정으로 다시 만들어집니다. ERP는 그대로 동작하고, KH 호스트는 모르는 Host로 처리되어 응답하지 않습니다. 네트워크 자체와 KH 컨테이너는 그대로 남습니다. 이 변경 이후의 커밋으로 다시 배포하면 돌아옵니다.

## 인증서 갱신

`certbot` 서비스가 12시간마다 갱신을 시도하고, 게이트웨이가 12시간마다 KH 설정을 다시 만들고 설정을 다시 읽습니다. 갱신 대상은 ERP 호스트와 KH 호스트의 인증서 둘 다입니다(`certbot renew`가 상태 디렉터리의 인증서를 모두 확인합니다). 갱신 확인 요청(`/.well-known/acme-challenge/`)만 80 포트에서 평문으로 받습니다. 두 호스트가 같은 `acme` 폴더를 씁니다.

## 알려진 한계

- 배포 전 DB 스냅샷은 인스턴스 디스크에만 있습니다(최근 5개). 하루 한 번의 S3 백업("DB 백업")은 7일치만 남습니다. 백업을 더 자주 하거나 더 오래 두려면 워크플로의 시각과 버킷의 수명 주기 규칙을 바꿔야 합니다.
- 백업 복원 연습은 자동으로 하지 않습니다. 백업이 실제로 복원되는지는 사람이 확인해야 하고, 복원은 운영 DB를 덮어쓰는 수동 작업입니다. 스크립트는 덤프 전체가 읽히는지(`pg_restore --file=/dev/null`)와 올린 객체의 크기만 확인하고, DB에 복원해 보지는 않습니다.
- 인스턴스 역할은 백업 객체를 지울 수 없지만 같은 키를 덮어쓸 수는 있습니다. 버전 관리를 켜지 않아 덮어쓴 내용은 되돌릴 수 없습니다.
- KH 호스트의 요청 한도와 시간 값, ERP 호스트의 로그인 한도는 측정 전의 잠정값입니다.
- KH 호스트의 요청 제한과 ERP 호스트의 로그인 제한은 IP 단위입니다. 같은 공인 IP(회사, 학교 등 NAT 뒤)의 사용자는 한도를 함께 씁니다. ERP 로그인은 분당 30회(burst 10)라서, 한 IP에서 로그인이 한꺼번에 몰리는 행사나 교육에서는 429가 날 수 있습니다.
- ERP 화면의 CSP는 `style-src`에 `'unsafe-inline'`을 둡니다. React가 `style` 속성을 쓰고 Radix가 스타일을 넣기 때문이며, nonce를 `style-src`에 두면 브라우저가 `'unsafe-inline'`을 무시해 이들이 막힙니다. 스크립트는 nonce와 `'strict-dynamic'`으로만 실행되지만, 스타일 주입은 막지 못합니다.
- ERP 화면의 CSP는 Next.js가 붙이므로 화면 서버(frontend 컨테이너)를 거치지 않고 nginx가 직접 내는 응답(429, 502 등)에는 붙지 않습니다.
- 게이트웨이의 ERP 업스트림 이름은 시작할 때 한 번 풀립니다. ERP의 backend나 frontend 컨테이너가 다시 만들어지면 게이트웨이도 다시 시작합니다(`compose.yaml`의 `depends_on ... restart: true`).
- KH 컨테이너가 내려가 있는 동안 KH 호스트의 요청은 nginx 기본 502 화면입니다(problem+json이 아닙니다).
- `SMARTFLOW_KH_HOST` 값이나 KH 인증서가 잘못되면 게이트웨이는 ERP만 받고 뜨며, KH 호스트가 응답하지 않는 이유는 시작 로그에서 확인합니다("KH 설정이 잘못됐을 때"). 이 경우 배포 smoke는 ERP 호스트만 확인하므로 통과합니다.
- smoke는 로그인에 성공한 뒤의 세션 쿠키를 확인하지 않습니다. 같은 설정을 쓰는 CSRF 쿠키의 속성과, 없는 계정의 로그인 거부만 확인합니다.
- CloudFormation 스택을 지우면 인스턴스 디스크의 DB 데이터도 사라집니다.
- `ImageId`나 루트 볼륨(크기, 유형)을 바꾸는 업데이트는 인스턴스를 교체합니다. 옛 인스턴스는 지워지지 않고 남아 계속 과금되므로, 업데이트 전에 change set을 확인하고 교체된 뒤에는 데이터를 옮기고 직접 종료합니다.
- 배포 역할은 인스턴스에서 root로 명령을 실행할 수 있습니다. `main` 브랜치에 push할 수 있는 사람이 곧 서버를 바꿀 수 있는 사람입니다.
