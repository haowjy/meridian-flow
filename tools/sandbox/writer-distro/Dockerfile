FROM ubuntu:24.04

COPY install-writer-distro.sh version.json /tmp/
RUN chmod +x /tmp/install-writer-distro.sh \
    && /tmp/install-writer-distro.sh \
    && rm -f /tmp/install-writer-distro.sh /tmp/version.json

RUN mkdir -p /workspaces
WORKDIR /workspaces
