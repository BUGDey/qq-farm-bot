# NapCat 基础镜像。
#
# 部分版本在直连仓库不可用，默认使用加速前缀；缓存和完整层是否可拉以实际 pull 为准。
# 想换源就在 .env 里改 NAPCAT_IMAGE，例如：
#   NAPCAT_IMAGE=docker.m.daocloud.io/mlikiowa/napcat-docker:v4.18.42
#   NAPCAT_IMAGE=docker.1ms.run/mlikiowa/napcat-docker:v4.18.42
#   NAPCAT_IMAGE=docker.xuanyuan.me/mlikiowa/napcat-docker:v4.18.42
# 本机已 docker load 过离线镜像时，写该镜像的 tag 即可（BuildKit 构建仍可能访问 registry）。
ARG NAPCAT_IMAGE=docker.m.daocloud.io/mlikiowa/napcat-docker:v4.18.42
FROM ${NAPCAT_IMAGE}

# QQ/Electron 镜像不保证提供独立 Node；supervisor 必须显式安装运行时。
ARG NODE_VERSION=20.20.2
ARG NODE_DOWNLOAD_BASE=https://npmmirror.com/mirrors/node
RUN set -eux; \
    arch="$(uname -m)"; \
    case "$arch" in \
      x86_64) node_arch=x64 ;; \
      aarch64|arm64) node_arch=arm64 ;; \
      *) echo "Unsupported Node architecture: $arch" >&2; exit 1 ;; \
    esac; \
    archive="node-v${NODE_VERSION}-linux-${node_arch}.tar.xz"; \
    base="${NODE_DOWNLOAD_BASE%/}/v${NODE_VERSION}"; \
    curl -fsSL --retry 3 --connect-timeout 20 "$base/$archive" -o /tmp/node.tar.xz; \
    curl -fsSL --retry 3 --connect-timeout 20 "$base/SHASUMS256.txt" -o /tmp/node-shasums.txt; \
    expected="$(awk -v name="$archive" '$2 == name { print $1 }' /tmp/node-shasums.txt)"; \
    test -n "$expected"; \
    printf '%s  /tmp/node.tar.xz\n' "$expected" | sha256sum -c -; \
    tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components=1 \
      --exclude=CHANGELOG.md --exclude=LICENSE --exclude=README.md; \
    rm -f /tmp/node.tar.xz /tmp/node-shasums.txt; \
    /usr/local/bin/node --version; \
    /usr/local/bin/npm --version
ENV PATH="/usr/local/bin:${PATH}"

COPY napcat/channel-supervisor.mjs /opt/qq-farm-bot/channel-supervisor.mjs
COPY napcat/plugins/qq-miniapp-openauth /opt/qq-farm-bot/plugins/qq-miniapp-openauth
COPY napcat/docker-entrypoint.sh /usr/local/bin/qq-farm-napcat-entrypoint

RUN chmod +x /usr/local/bin/qq-farm-napcat-entrypoint

ENTRYPOINT ["/usr/local/bin/qq-farm-napcat-entrypoint"]
