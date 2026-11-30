# syntax=docker/dockerfile:1
# Kinux MCP server, with every solver it needs, in one image.
#
#   docker build -t kinux-mcp .
#   docker run -i --rm --user "$(id -u):$(id -g)" -v "$PWD":/work -p 127.0.0.1:7777:7777 kinux-mcp \
#       --design board.kicad_sch --checks checks.md
#
# Tool versions are the ones Kinux's tests run against: ngspice 42, CalculiX 2.21 and Gmsh 4.12.1 from Ubuntu
# 24.04, KiCad 10 from the KiCad PPA, Node 22.23.5 from nodejs.org (checked against its published SHA-256), the
# npm packages pinned in package-lock.json, and build123d 0.13.0 with its packages pinned in docker/requirements-cad.txt.
# The base image is pinned by digest so a rebuild cannot silently move them. `--doctor` prints what is inside.
#
# Behind a network that intercepts TLS, pass its CA for the build only (it is removed before the layer ends),
# and the proxy as a build argument (Docker does not keep proxy build arguments in the image):
#   docker build --secret id=extra_ca,src=/path/to/ca.crt --build-arg https_proxy=http://proxy:port -t kinux-mcp .

FROM ubuntu:24.04@sha256:562111b88caa79c71391c0c4d3c2114a7d5c35915c20561fd893cb1e07929e6b

ARG NODE_VERSION=22.23.5
ARG TARGETARCH
ENV DEBIAN_FRONTEND=noninteractive

# The KiCad PPA, with its signing key written out rather than fetched from the Launchpad API. It is served
# over HTTPS, so it is enabled only after ca-certificates is installed.
COPY docker/kicad-10.0-releases.sources /tmp/kicad-10.0-releases.sources

RUN --mount=type=secret,id=extra_ca,required=false set -eu; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates curl xz-utils; \
    if [ -s /run/secrets/extra_ca ]; then cp /run/secrets/extra_ca /usr/local/share/ca-certificates/kinux-build-extra.crt; update-ca-certificates; fi; \
    mv /tmp/kicad-10.0-releases.sources /etc/apt/sources.list.d/; \
    apt-get update; \
    apt-get install -y --no-install-recommends ngspice calculix-ccx gmsh kicad kicad-symbols kicad-footprints python3 python3-venv; \
    case "${TARGETARCH:-amd64}" in \
      amd64) arch=x64;   sum=cdeb8670a0c81f51b4dc4ac61919f9b1ad917b304bf8221eb939570663d240f8 ;; \
      arm64) arch=arm64; sum=2babb9eb5264860d540849f4b064a6fbdebcdc323657d9d382ce23d313fd5e09 ;; \
      *) echo "unsupported architecture ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    f="node-v${NODE_VERSION}-linux-${arch}.tar.xz"; \
    curl -fsSLo "/tmp/$f" "https://nodejs.org/dist/v${NODE_VERSION}/$f"; \
    echo "$sum  /tmp/$f" | sha256sum -c -; \
    mkdir -p /opt/node; tar -xJf "/tmp/$f" -C /opt/node --strip-components=1; rm -f "/tmp/$f"; \
    ln -s /opt/node/bin/node /usr/local/bin/node; \
    rm -f /usr/local/share/ca-certificates/kinux-build-extra.crt; update-ca-certificates --fresh; \
    apt-get purge -y curl xz-utils; apt-get autoremove -y; rm -rf /var/lib/apt/lists/*; \
    node --version; ngspice --version | head -2; ccx -v 2>&1 | head -2 || true; gmsh --version; kicad-cli version

WORKDIR /opt/kinux
# Kinux's runtime packages (ajv, which checks every run against the file contracts), at the exact versions
# in package-lock.json. npm is used for this step only and then removed, so the image ships `node` alone.
COPY package.json package-lock.json ./
RUN --mount=type=secret,id=extra_ca,required=false set -eu; \
    if [ -s /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; \
    /opt/node/bin/npm ci --ignore-scripts --no-audit --no-fund; \
    rm -rf /opt/node/lib/node_modules/npm /opt/node/bin/npm /opt/node/bin/npx /opt/node/bin/corepack /opt/node/lib/node_modules/corepack /root/.npm
# The part worker's CAD kernel (build123d on OpenCascade), in its own virtualenv, every package pinned.
COPY docker/requirements-cad.txt /opt/kinux-cad-requirements.txt
RUN --mount=type=secret,id=extra_ca,required=false set -eu; \
    if [ -s /run/secrets/extra_ca ]; then export PIP_CERT=/run/secrets/extra_ca; fi; \
    python3 -m venv /opt/kinux-cad; \
    /opt/kinux-cad/bin/pip install --no-cache-dir --no-deps -r /opt/kinux-cad-requirements.txt; \
    /opt/kinux-cad/bin/python -I -c "import build123d; print('build123d', build123d.__version__)"
ENV KINUX_PYTHON=/opt/kinux-cad/bin/python

COPY . .

# Inside a container the viewer must listen on all interfaces; publish it to your own machine only:
#   -p 127.0.0.1:7777:7777
ENV KINUX_VIEWER_HOST=0.0.0.0 \
    KINUX_VIEWER_PORT=7777 \
    HOME=/tmp \
    KICAD_CONFIG_HOME=/tmp/kicad
EXPOSE 7777
WORKDIR /work

# Not root. Run with --user "$(id -u):$(id -g)" so files written into your project belong to you.
USER 1000:1000

ENTRYPOINT ["node", "/opt/kinux/docker/entrypoint.mjs"]
