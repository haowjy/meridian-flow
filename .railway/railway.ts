import { bucket, database, defineRailway, empty, preserve, project, service } from "railway/iac";

const SERVICE_NAMES = ["server", "app", "www", "ingress"] as const;
const ENVIRONMENTS = ["staging", "production"] as const;

export default defineRailway((ctx) => {
  const environment = ctx.isEnvironment("production") ? "production" : "staging";
  const postgres = database("postgres", "postgres", {
    image: "ghcr.io/railwayapp-templates/postgres-ssl:16",
    output: "DATABASE_URL",
    defaultMountPath: "/var/lib/postgresql/data",
    region: "us-east4",
  });
  const uploads = bucket("uploads", { region: "iad" });
  const backups = bucket("backups", { region: "iad" });

  const web = (
    name: (typeof SERVICE_NAMES)[number],
    dockerfilePath: string,
    healthcheckPath: string,
  ) =>
    service(name, {
      source: empty(),
      build: { builder: "DOCKERFILE", dockerfilePath, watchPatterns: ["/**"] },
      deploy: {
        restartPolicyType: "ON_FAILURE",
        drainingSeconds: 30,
        overlapSeconds: 0,
        numReplicas: 1,
        region: "us-east4",
        healthcheckPath,
        healthcheckTimeout: 300,
        ...(name === "server" ? { preDeployCommand: ["node", "/app/release/release.mjs"] } : {}),
      },
      env: {
        NODE_ENV: "production",
        APP_ENV: environment,
        HOST: "::",
        MERIDIAN_RELEASE_SHA: preserve(),
        ...(name === "server"
          ? {
              DATABASE_URL: postgres.env.DATABASE_URL,
              BACKUP_S3_BUCKET: "backups",
              BACKUP_S3_REGION: "iad",
              BACKUP_S3_ENDPOINT: preserve(),
              BACKUP_S3_FORCE_PATH_STYLE: "false",
              BACKUP_S3_ACCESS_KEY: preserve(),
              BACKUP_S3_SECRET_KEY: preserve(),
              BACKUP_S3_PREFIX: environment,
              OBJECT_STORE_PROVIDER: "s3",
              S3_BUCKET: "uploads",
              S3_REGION: "iad",
              S3_ENDPOINT: preserve(),
              S3_FORCE_PATH_STYLE: "false",
              S3_ACCESS_KEY: preserve(),
              S3_SECRET_KEY: preserve(),
              WORKOS_API_KEY: preserve(),
              WORKOS_CLIENT_ID: preserve(),
              WORKOS_COOKIE_PASSWORD: preserve(),
            }
          : {}),
        ...(name === "app"
          ? {
              MERIDIAN_API_ORIGIN: "http://server.railway.internal:3000",
              WORKOS_API_KEY: preserve(),
              WORKOS_CLIENT_ID: preserve(),
              WORKOS_COOKIE_PASSWORD: preserve(),
              WORKOS_REDIRECT_URI: preserve(),
            }
          : {}),
        ...(name === "ingress"
          ? {
              APP_UPSTREAM: "app.railway.internal:3000",
              SERVER_UPSTREAM: "server.railway.internal:3000",
            }
          : {}),
      },
    });

  const server = web("server", "apps/server/Dockerfile", "/readyz");
  const app = web("app", "apps/app/Dockerfile", "/login");
  const www = web("www", "apps/www/Dockerfile", "/");
  const ingress = web("ingress", "tools/deploy/ingress/Dockerfile", "/_ingress/health");

  // Domain names are undecided; Railway domain creation requires a chosen
  // hostname, so attach public domains manually to ingress and www only.
  return project("meridian-flow", {
    environments: [...ENVIRONMENTS],
    resources: [postgres, uploads, backups, server, app, www, ingress],
  });
});
