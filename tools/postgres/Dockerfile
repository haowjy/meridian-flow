# Meridian Flow Postgres: postgres:19.0 plus pg_bigm, WAL-G and supercronic.
# Dev (tools/dev/docker-compose.yml) and CI run this image with backups off
# (WALG_S3_PREFIX unset); Fly staging and production enable continuous WAL
# archiving, daily base backups, archive health checks and weekly restore drills
# by setting WALG_S3_PREFIX and S3/R2 credentials. See README.md for the interface.
FROM postgres:19.0

COPY install-pg-bigm.sh install-backup-tools.sh /tmp/
RUN apt-get update \
    && apt-get install -y --no-install-recommends build-essential postgresql-server-dev-19 libicu-dev ca-certificates curl \
    && /tmp/install-pg-bigm.sh \
    && /tmp/install-backup-tools.sh \
    && apt-get purge -y --auto-remove build-essential postgresql-server-dev-19 libicu-dev \
    && rm -rf /var/lib/apt/lists/* /tmp/install-pg-bigm.sh /tmp/install-backup-tools.sh

COPY scripts/env.sh /usr/local/lib/meridian-pg/env.sh
COPY scripts/meridian-entrypoint.sh /usr/local/bin/meridian-entrypoint.sh
COPY scripts/pg-backup.sh /usr/local/bin/pg-backup
COPY scripts/pg-archive-check.sh /usr/local/bin/pg-archive-check
COPY scripts/pg-restore-drill.sh /usr/local/bin/pg-restore-drill
COPY crontab /etc/meridian/crontab

RUN chmod 0755 \
    /usr/local/lib/meridian-pg/env.sh \
    /usr/local/bin/meridian-entrypoint.sh \
    /usr/local/bin/pg-backup \
    /usr/local/bin/pg-archive-check \
    /usr/local/bin/pg-restore-drill \
    && chmod 0644 /etc/meridian/crontab

# On the command line, not postgresql.conf: a data volume created before this image
# keeps its old postgresql.conf. Do not override ENTRYPOINT or CMD in Fly config
# when backups are enabled (meridian-entrypoint.sh appends archive settings and
# supervises postgres + supercronic).
ENTRYPOINT ["/usr/local/bin/meridian-entrypoint.sh"]
CMD ["postgres", "-c", "shared_preload_libraries=pg_bigm"]
