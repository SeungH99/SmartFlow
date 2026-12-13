FROM python:3.12-slim AS base

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1
WORKDIR /app

COPY requirements.txt ./
RUN python -m pip install --no-cache-dir -r requirements.txt
EXPOSE 8000

# 로컬 실행과 테스트용. 증거 컨테이너가 마운트한 README.md를 고쳐 쓰므로 root로 둔다.
FROM base AS dev

COPY requirements-dev.txt ./
RUN python -m pip install --no-cache-dir -r requirements-dev.txt
COPY . .
CMD ["python", "manage.py", "runserver", "0.0.0.0:8000", "--noreload"]

# 운영용. 개발 의존성과 테스트 코드를 넣지 않고 root가 아닌 사용자로 gunicorn을 실행한다.
FROM base AS prod

RUN useradd --no-create-home --uid 10001 app
# 실행에 필요한 것만 복사한다. Django 앱을 새로 만들면 여기에 한 줄을 추가한다.
COPY manage.py ./
COPY config ./config
COPY organizations ./organizations
COPY catalog ./catalog
COPY customers ./customers
COPY members ./members
COPY inventory ./inventory
COPY sales ./sales
COPY purchasing ./purchasing
COPY dashboard ./dashboard
COPY idempotency ./idempotency
USER app
# 워커 수는 WEB_CONCURRENCY 환경 변수로 정한다(없으면 1).
# 하트비트 파일은 tmpfs인 /dev/shm에 둔다. 디스크에 두면 I/O가 밀릴 때 워커가 멈출 수 있다.
# 제어 소켓은 쓰지 않는다. 기본 위치가 홈 디렉터리인데 이 사용자에게는 홈이 없다.
CMD ["gunicorn", "config.wsgi", "--bind", "0.0.0.0:8000", "--worker-tmp-dir", "/dev/shm", "--no-control-socket"]
