# Builds the contracts as CI's Linux x86_64 runner does, so the Wasm hashes equal CI's.
FROM ubuntu:26.04@sha256:2431ef40ba297198424288808116592542a461063c4abe97e2bbe048582b8d49

# Certificates first, to reach the snapshot over HTTPS; the snapshot pins the rest.
ARG UBUNTU_SNAPSHOT=20261201T000000Z
RUN apt-get update -o Acquire::Retries=5 \
	&& apt-get install -y --no-install-recommends -o Acquire::Retries=5 ca-certificates \
	&& for attempt in 1 2 3 4 5; do \
		if apt-get update --snapshot "$UBUNTU_SNAPSHOT" \
				-o Acquire::Retries=5 \
				-o Acquire::https::Pipeline-Depth=0 \
				-o Acquire::Queue-Mode=access \
			&& apt-get install --snapshot "$UBUNTU_SNAPSHOT" -y --no-install-recommends \
				-o Acquire::Retries=5 \
				-o Acquire::https::Pipeline-Depth=0 \
				-o Acquire::Queue-Mode=access \
				curl gcc libc6-dev libdbus-1-3 libudev1; then \
			break; \
		fi; \
		[ "$attempt" -lt 5 ]; \
		sleep "$((attempt * 10))"; \
	done \
	&& rm -rf /var/lib/apt/lists/*

ENV RUSTUP_HOME=/usr/local/rustup \
	CARGO_HOME=/usr/local/cargo \
	PATH=/usr/local/cargo/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

ARG RUSTUP_INIT_VERSION=1.29.3
ARG RUSTUP_INIT_SHA256=b1c8cb14e30889e7e2999e6b69e62d9e9b9ffc0f4df8180564d306d9680e6c55
RUN curl -fsSL --retry 3 -o /tmp/rustup-init \
		"https://static.rust-lang.org/rustup/archive/$RUSTUP_INIT_VERSION/x86_64-unknown-linux-gnu/rustup-init" \
	&& echo "$RUSTUP_INIT_SHA256  /tmp/rustup-init" | sha256sum --check --strict \
	&& chmod +x /tmp/rustup-init \
	&& /tmp/rustup-init -y --no-modify-path --profile minimal --default-toolchain none \
	&& rm /tmp/rustup-init

COPY rust-toolchain.toml /toolchain/
RUN cd /toolchain && rustup toolchain install && rustc --version

COPY scripts/ci/install-tools.sh /tmp/
RUN INSTALL_DIR=/usr/local/bin bash /tmp/install-tools.sh stellar && rm /tmp/install-tools.sh && stellar --version
